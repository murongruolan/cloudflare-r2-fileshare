import { errorResponse, jsonResponse } from './auth.js';
import { getClientIP, logAuditEvent } from './audit.js';
import { enforceRateLimit } from './ratelimit.js';
import { readLimitedJson } from './request.js';
import { getSetting } from './settings.js';

const MODES = ['turnstile', 'captchala', 'auto'];
const ACTIONS = ['login', 'register', 'pickup', 'download'];
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

function expectedHostname(env) {
	const url = new URL(env.FRONTEND_URL);
	if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) throw new Error('Invalid frontend URL');
	if (url.protocol !== 'https:' && !LOOPBACK.includes(url.hostname)) throw new Error('Frontend must use HTTPS');
	return url.hostname;
}

function allowTestKeys(env, req) {
	return env.CAPTCHA_ALLOW_TEST_KEYS === 'true' && LOOPBACK.includes(expectedHostname(env)) && LOOPBACK.includes(new URL(req.url).hostname);
}

async function getCaptchaMode(env) {
	const mode = await getSetting(env, 'captcha_mode', 'turnstile');
	if (!MODES.includes(mode)) throw new Error('Invalid verification mode');
	return mode;
}

function selectProvider(mode, req) {
	// Only platform metadata is trusted; never a country query/header from the client.
	return mode === 'auto' ? (req.cf?.country === 'CN' ? 'captchala' : 'turnstile') : mode;
}

async function providerConfig(provider, env) {
	if (provider === 'turnstile') {
		return {
			siteKey: env.TURNSTILE_SITE_KEY || (await env.TOKENS.get('TURNSTILE_SITE_KEY')) || '',
			secret: env.TURNSTILE_SECRET_KEY || (await env.TOKENS.get('TURNSTILE_SECRET_KEY')) || '',
		};
	}
	return { siteKey: env.CAPTCHALA_APP_KEY || '', secret: env.CAPTCHALA_APP_SECRET || '' };
}

function configured(provider, config, testAllowed = false) {
	if (!config.secret || (provider === 'captchala' && !config.siteKey)) return false;
	const testing = /^(?:[123]x0{10,}|test_)/.test(config.siteKey) || /^(?:[123]x0{10,}|test_)/.test(config.secret);
	return !testing || testAllowed;
}

async function getCaptchaSettings(env, req) {
	const mode = await getCaptchaMode(env);
	expectedHostname(env);
	const testing = allowTestKeys(env, req);
	const turnstile = configured('turnstile', await providerConfig('turnstile', env), testing);
	const captchala = configured('captchala', await providerConfig('captchala', env), testing);
	return { captcha_mode: mode, captcha_configured: { turnstile, captchala } };
}

async function vendorJson(url, options) {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 8000);
	try {
		const response = await fetch(url, { ...options, signal: controller.signal, redirect: 'manual' });
		if (!response.ok) {
			await response.body?.cancel();
			throw new Error('Verification provider unavailable');
		}
		return await readLimitedJson(response, 16384);
	} finally {
		clearTimeout(timeout);
	}
}

async function issueServerToken(config, action) {
	const result = await vendorJson('https://verify.captcha.la/v1/server/challenge/issue', {
		method: 'POST',
		headers: { 'X-App-Key': config.siteKey, 'X-App-Secret': config.secret, 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ action, ttl: '300', max_uses: '1' }),
	});
	if (result.code !== 0 || typeof result.data?.server_token !== 'string' || !/^sct_[\w-]{1,2044}$/.test(result.data.server_token)) {
		throw new Error('Verification provider unavailable');
	}
	return result.data.server_token;
}

async function handleCaptchaConfig(req, env) {
	if (req.method !== 'GET') return errorResponse('Method not allowed', 405, req, env);
	const ip = getClientIP(req);
	const limit = await enforceRateLimit(env, `rl:captcha-config:ip:${ip}`, 30, 5 * 60 * 1000, req);
	if (limit) return limit;
	const url = new URL(req.url);
	const action = url.searchParams.get('action');
	if (url.searchParams.size !== 1 || !ACTIONS.includes(action)) return errorResponse('Invalid verification action', 400, req, env);
	try {
		if (action === 'register' && (await getSetting(env, 'registration_enabled', 'true')) === 'false') {
			return errorResponse('Registration is disabled', 403, req, env);
		}
		const mode = await getCaptchaMode(env);
		const provider = selectProvider(mode, req);
		expectedHostname(env);
		const config = await providerConfig(provider, env);
		if (!configured(provider, config, allowTestKeys(env, req))) throw new Error('Missing verification configuration');
		if (provider === 'captchala') {
			// Shared across every IP, scene and mode: rotating proxies must not mint unlimited paid challenges.
			const hourly = await enforceRateLimit(env, 'rl:captcha-issue:hour', 300, 60 * 60 * 1000, req);
			if (hourly) return hourly;
			const daily = await enforceRateLimit(env, 'rl:captcha-issue:day', 1000, 24 * 60 * 60 * 1000, req);
			if (daily) return daily;
		}
		const serverToken = provider === 'captchala' ? await issueServerToken(config, action) : undefined;
		return jsonResponse({ provider, siteKey: config.siteKey, action, serverToken }, 200, req, env);
	} catch {
		return errorResponse('Human verification is temporarily unavailable. Please try again later.', 503, req, env);
	}
}

function bodyProof(body) {
	if (Object.hasOwn(body, 'captcha')) {
		return Object.hasOwn(body, 'turnstileToken') ? false : body.captcha;
	}
	return Object.hasOwn(body, 'turnstileToken') ? { provider: 'turnstile', token: body.turnstileToken } : null;
}

function headerProof(req) {
	const url = new URL(req.url);
	if (['turnstile', 'captcha', 'captcha_token', 'captchaToken'].some((key) => url.searchParams.has(key))) return false;
	const provider = req.headers.get('X-Captcha-Provider');
	const token = req.headers.get('X-Captcha-Token');
	const legacy = req.headers.get('X-Turnstile-Token');
	if ((provider || token) && legacy) return false;
	return provider || token ? { provider, token } : legacy ? { provider: 'turnstile', token: legacy } : null;
}

function freshResult(result) {
	const timestamp = typeof result.challenge_ts === 'string' ? Date.parse(result.challenge_ts) : NaN;
	return Number.isFinite(timestamp) && timestamp <= Date.now() + 30000 && Date.now() - timestamp <= 300000;
}

async function validateProof(proof, config, env, req, action, ip) {
	const hostname = expectedHostname(env);
	const testing = allowTestKeys(env, req);
	if (proof.provider === 'turnstile') {
		const result = await vendorJson('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ secret: config.secret, response: proof.token, remoteip: ip }),
		});
		return result.success === true && result.action === action && result.hostname === hostname && freshResult(result);
	}
	if (!/^pt_[\w.-]+$/.test(proof.token) || (!testing && proof.token.startsWith('pt_test_'))) return false;
	const result = await vendorJson('https://verify.captcha.la/v1/validate', {
		method: 'POST',
		headers: { 'X-App-Key': config.siteKey, 'X-App-Secret': config.secret, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			pass_token: proof.token,
			client_ip: ip,
			keep_token: false,
			expected_action: action,
			expected_hostname: hostname,
		}),
	});
	const data = result.data;
	return (
		result.code === 0 &&
		data?.valid === true &&
		!data.degraded &&
		(!data.test || testing) &&
		data.action === action &&
		data.hostname === hostname &&
		freshResult(data)
	);
}

async function enforceCaptcha(env, proof, ip, req, action) {
	const limit = await enforceRateLimit(env, `rl:captcha:ip:${ip}`, 60, 60 * 1000, req);
	if (limit) return limit;
	let status = 403;
	let message = 'Security verification failed';
	let provider = 'unknown';
	try {
		const mode = await getCaptchaMode(env);
		provider = selectProvider(mode, req);
		const config = await providerConfig(provider, env);
		expectedHostname(env);
		if (!configured(provider, config, allowTestKeys(env, req))) throw new Error('Missing verification configuration');
		if (proof == null) {
			status = 400;
			message = 'Security verification required';
		} else if (
			!proof ||
			typeof proof !== 'object' ||
			Array.isArray(proof) ||
			Object.keys(proof).some((key) => !['provider', 'token'].includes(key)) ||
			proof.provider !== provider ||
			!ACTIONS.includes(action) ||
			typeof proof.token !== 'string' ||
			!proof.token ||
			proof.token.length > (provider === 'turnstile' ? 2048 : 4096) ||
			/\s/.test(proof.token)
		) {
			status = 400;
			message = 'Invalid or outdated verification. Please verify again.';
		} else if (
			provider === 'captchala' &&
			(!/^pt_[\w.-]+$/.test(proof.token) || (!allowTestKeys(env, req) && proof.token.startsWith('pt_test_')))
		) {
			// Reject obviously non-pass tokens before spending a shared vendor budget or replay row.
			status = 403;
		} else {
			const minute = await enforceRateLimit(env, 'rl:captcha-validate:minute', 120, 60 * 1000, req);
			if (minute) return minute;
			const daily = await enforceRateLimit(env, 'rl:captcha-validate:day', 3000, 24 * 60 * 60 * 1000, req);
			if (daily) return daily;
			// Atomic, globally shared consume-before-verify also closes provider convergence races.
			// Only a digest is retained; the existing daily cleanup expires these rows.
			const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(proof.token));
			const key = 'used:captcha:' + Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
			const claim = await env.DB.prepare(
				'INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?) ON CONFLICT(key) DO NOTHING RETURNING key',
			)
				.bind(key, Date.now())
				.first();
			if (claim && (await validateProof(proof, config, env, req, action, ip))) return null;
		}
	} catch {
		status = 503;
		message = 'Human verification is temporarily unavailable. Please try again later.';
	}
	await logAuditEvent(env, {
		action: 'human_verification',
		resourceType: 'security',
		ipAddress: ip,
		details: { provider, scene: action },
		success: false,
		errorMessage: message,
	});
	return errorResponse(message, status, req, env);
}

export { MODES, bodyProof, headerProof, enforceCaptcha, getCaptchaMode, getCaptchaSettings, handleCaptchaConfig };
