import { env, fetchMock } from 'cloudflare:test';
import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import worker from '../src/index.js';
import { bodyProof, headerProof, enforceCaptcha } from '../src/helpers/captcha.js';
import { enforceRateLimit } from '../src/helpers/ratelimit.js';
import { signJWT } from '../src/helpers/crypto.js';
import { getClientIP } from '../src/helpers/audit.js';

const fixture = { CAPTCHALA_APP_KEY: 'app_fixture', CAPTCHALA_APP_SECRET: 'fixture-server-secret' };
const ip = '192.0.2.40';
let admin;
let user;
beforeAll(async () => {
	for (const sql of env.TEST_SCHEMA.split(';')) if (sql.trim()) await env.DB.prepare(sql).run();
	fetchMock.activate();
	fetchMock.disableNetConnect();
});
beforeEach(async () => {
	await env.TOKENS.put('TURNSTILE_SECRET_KEY', 'fixture-turnstile-secret');
	await env.TOKENS.put('TURNSTILE_SITE_KEY', 'fixture-turnstile-site-key');
	admin = await signJWT({ sub: 'admin', role: 'admin' }, env.JWT_SECRET);
	user = await signJWT({ sub: 'alice', role: 'user' }, env.JWT_SECRET);
});
afterEach(() => fetchMock.assertNoPendingInterceptors());

function incoming(path = '/auth/login', { method = 'GET', data, body, headers = {}, country = 'US' } = {}) {
	return new Request(`https://local.test${path}`, {
		method,
		cf: country === null ? undefined : { country },
		headers: {
			Origin: 'http://localhost:5173',
			'CF-Connecting-IP': ip,
			...(data !== undefined ? { 'Content-Type': 'application/json' } : {}),
			...headers,
		},
		body: data !== undefined ? JSON.stringify(data) : body,
	});
}
function request(path, options = {}) {
	return worker.fetch(incoming(path, options), { ...env, ...fixture, ...options.bindings });
}
async function mode(value) {
	await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
		.bind('captcha_mode', value)
		.run();
}
function answer(provider = 'turnstile', overrides = {}) {
	const data = { action: 'login', hostname: 'localhost', challenge_ts: new Date().toISOString(), ...overrides };
	return provider === 'turnstile' ? { success: true, ...data } : { code: 0, data: { valid: true, ...data } };
}
function mockVendor(provider = 'turnstile', response = answer(provider), options = {}) {
	return fetchMock
		.get(provider === 'turnstile' ? 'https://challenges.cloudflare.com' : 'https://verify.captcha.la')
		.intercept({ path: provider === 'turnstile' ? '/turnstile/v0/siteverify' : '/v1/validate', method: 'POST', ...options.match })
		.reply(options.status || 200, typeof response === 'string' ? response : JSON.stringify(response), {
			headers: { 'Content-Type': 'application/json', ...options.headers },
		});
}
function gate(proof = { provider: 'turnstile', token: 'fresh-token' }, action = 'login', bindings = {}, options = {}) {
	return enforceCaptcha({ ...env, ...fixture, ...bindings }, proof, ip, incoming('/', options), action);
}
async function config(country = 'US', action = 'login', bindings = {}) {
	return request(`/captcha/config?action=${action}`, { country, bindings });
}
function issue(action = 'login') {
	fetchMock
		.get('https://verify.captcha.la')
		.intercept({
			path: '/v1/server/challenge/issue',
			method: 'POST',
			headers: { 'X-App-Key': fixture.CAPTCHALA_APP_KEY, 'X-App-Secret': fixture.CAPTCHALA_APP_SECRET },
			body: new URLSearchParams({ action, ttl: '300', max_uses: '1' }).toString(),
		})
		.reply(200, JSON.stringify({ code: 0, data: { server_token: 'sct_fixture', expires_in: 300 } }), {
			headers: { 'Content-Type': 'application/json' },
		});
}

describe('administrator mode and fixed geography policy', () => {
	it('defaults to Turnstile and returns only configuration booleans to the administrator', async () => {
		const response = await request('/admin/settings', { headers: { Authorization: `Bearer ${admin}` } });
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data).toEqual({
			registration_enabled: 'true',
			captcha_mode: 'turnstile',
			captcha_configured: { turnstile: true, captchala: true },
		});
		expect(JSON.stringify(data)).not.toContain(fixture.CAPTCHALA_APP_SECRET);
	});
	it.each(['turnstile', 'captchala', 'auto'])('saves %s without changing registration', async (value) => {
		const response = await request('/admin/settings', {
			method: 'POST',
			headers: { Authorization: `Bearer ${admin}` },
			data: { captcha_mode: value },
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ captcha_mode: value });
		expect(await (await request('/public-config')).json()).toEqual({ registrationEnabled: true });
	});
	it.each([undefined, 'user'])('rejects mode changes without administrator authorization (%s)', async (role) => {
		const response = await request('/admin/settings', {
			method: 'POST',
			data: { captcha_mode: 'captchala' },
			headers: role ? { Authorization: `Bearer ${user}` } : {},
		});
		expect(response.status).toBe(403);
	});
	it.each(['off', false, null, 'CAPTCHA', {}, []])('rejects an invalid mode %j without partial registration writes', async (value) => {
		const response = await request('/admin/settings', {
			method: 'POST',
			headers: { Authorization: `Bearer ${admin}` },
			data: { registration_enabled: 'false', captcha_mode: value },
		});
		expect(response.status).toBe(400);
		expect(await (await request('/public-config')).json()).toEqual({ registrationEnabled: true });
	});
	it('rejects arbitrary settings and missing providers', async () => {
		const options = { method: 'POST', headers: { Authorization: `Bearer ${admin}` } };
		expect((await request('/admin/settings', { ...options, data: { TURNSTILE_ENFORCE: 'false' } })).status).toBe(400);
		expect(
			(await request('/admin/settings', { ...options, data: { captcha_mode: 'auto' }, bindings: { CAPTCHALA_APP_SECRET: '' } })).status,
		).toBe(400);
	});
	it.each(['US', 'HK', 'MO', 'TW', 'JP', 'DE', null])('automatically selects Turnstile for country %s', async (country) => {
		await mode('auto');
		const response = await config(country);
		expect(response.status).toBe(200);
		expect((await response.json()).provider).toBe('turnstile');
		expect(response.headers.get('Cache-Control')).toBe('no-store');
	});
	it('selects Captcha.la only for mainland China and issues a single-use server token', async () => {
		await mode('auto');
		issue();
		const response = await config('CN');
		expect(await response.json()).toEqual({
			provider: 'captchala',
			siteKey: fixture.CAPTCHALA_APP_KEY,
			action: 'login',
			serverToken: 'sct_fixture',
		});
	});
	it('ignores client-supplied country headers and does not accept a country override parameter', async () => {
		await mode('auto');
		const response = await request('/captcha/config?action=login', { country: 'US', headers: { 'CF-IPCountry': 'CN', 'X-Country': 'CN' } });
		expect((await response.json()).provider).toBe('turnstile');
		expect((await request('/captcha/config?action=login&country=CN')).status).toBe(400);
	});
	it.each([
		['turnstile', 'CN'],
		['captchala', 'US'],
	])('forced %s ignores country %s', async (provider, country) => {
		await mode(provider);
		if (provider === 'captchala') issue();
		expect((await (await config(country)).json()).provider).toBe(provider);
	});
	it('rejects a stale or substituted provider even when the alternative token would be valid', async () => {
		await mode('auto');
		expect((await gate({ provider: 'turnstile', token: 'fresh-token' }, 'login', {}, { country: 'CN' })).status).toBe(400);
		await mode('captchala');
		expect((await gate()).status).toBe(400);
	});
	it('fails closed on invalid persisted modes, provider faults, and configuration storage faults', async () => {
		await mode('off');
		expect((await config()).status).toBe(503);
		expect((await gate()).status).toBe(503);
		await mode('captchala');
		fetchMock.get('https://verify.captcha.la').intercept({ path: '/v1/server/challenge/issue', method: 'POST' }).reply(503, 'unavailable');
		expect((await config()).status).toBe(503);
		expect((await config('US', 'login', { CAPTCHALA_APP_SECRET: '' })).status).toBe(503);
	});
});

describe('strict proof validation', () => {
	it.each(['turnstile', 'captchala'])('validates %s with exact action, host, expiry and single-use semantics', async (provider) => {
		await mode(provider);
		mockVendor(
			provider,
			answer(provider),
			provider === 'captchala'
				? {
						match: {
							body: JSON.stringify({
								pass_token: 'pt_fresh',
								client_ip: ip,
								keep_token: false,
								expected_action: 'login',
								expected_hostname: 'localhost',
							}),
						},
					}
				: {},
		);
		expect(await gate({ provider, token: provider === 'captchala' ? 'pt_fresh' : 'fresh' })).toBeNull();
	});
	it.each(['login', 'register', 'pickup', 'download'])('enforces the %s action in both providers', async (action) => {
		for (const provider of ['turnstile', 'captchala']) {
			await mode(provider);
			mockVendor(provider, answer(provider, { action }));
			expect(await gate({ provider, token: `${provider === 'captchala' ? 'pt_' : ''}${action}_${provider}` }, action)).toBeNull();
		}
	});
	it.each([
		{ action: 'register' },
		{ action: '' },
		{ hostname: 'evil.test' },
		{ hostname: null },
		{ challenge_ts: 'invalid' },
		{ challenge_ts: null },
		{ challenge_ts: 'past' },
		{ challenge_ts: 'future' },
	])('rejects mismatched or stale context %j in both providers', async (fields) => {
		for (const provider of ['turnstile', 'captchala']) {
			await mode(provider);
			// Compute relative times when this case runs, not while the full suite is collected.
			const current = ['past', 'future'].includes(fields.challenge_ts)
				? { ...fields, challenge_ts: new Date(Date.now() + (fields.challenge_ts === 'past' ? -360000 : 60000)).toISOString() }
				: fields;
			mockVendor(provider, answer(provider, current));
			expect((await gate({ provider, token: provider === 'captchala' ? 'pt_fresh' : 'fresh' })).status).toBe(403);
		}
	});
	it('rejects truthy non-boolean success fields', async () => {
		mockVendor('turnstile', answer('turnstile', { success: 'true' }));
		expect((await gate()).status).toBe(403);
		await mode('captchala');
		mockVendor('captchala', answer('captchala', { valid: 'true' }));
		expect((await gate({ provider: 'captchala', token: 'pt_truthy' })).status).toBe(403);
	});
	it.each(['dg_degraded', 'co_client_only', 'offline_unverified', 'sct_input', 'pt_test_dummy'])(
		'rejects non-production pass token %s before calling the vendor',
		async (token) => {
			await mode('captchala');
			expect((await gate({ provider: 'captchala', token })).status).toBe(403);
		},
	);
	it.each([{ test: true }, { degraded: true }, { valid: false }])('never accepts a test/degraded/failed response %j', async (fields) => {
		await mode('captchala');
		mockVendor('captchala', answer('captchala', fields));
		expect((await gate({ provider: 'captchala', token: 'pt_response' })).status).toBe(403);
	});
	it.each([
		false,
		[],
		{},
		{ provider: 'off', token: 'x' },
		{ provider: 'turnstile', token: {} },
		{ provider: 'turnstile', token: 'a b' },
		{ provider: 'turnstile', token: 'x'.repeat(2049) },
		{ provider: 'turnstile', token: 'x', extra: true },
	])('rejects malformed proofs %j', async (proof) => {
		expect((await gate(proof)).status).toBe(400);
	});
	it('does not disable verification through the old local bypass flag', async () => {
		expect((await gate(null, 'login', { TURNSTILE_ENFORCE: 'false' })).status).toBe(400);
	});
	it('refuses public test credentials on a non-loopback deployment even with the testing flag', async () => {
		expect(
			(
				await config('US', 'login', {
					TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
					CAPTCHA_ALLOW_TEST_KEYS: 'true',
					FRONTEND_URL: 'https://pan.example.test',
				})
			).status,
		).toBe(503);
		await mode('captchala');
		expect((await config('US', 'login', { CAPTCHALA_APP_KEY: 'test_pass_public', CAPTCHA_ALLOW_TEST_KEYS: 'true' })).status).toBe(503);
	});
	it.each(['http://evil.test', 'not-a-url', 'https://user:password@example.test'])(
		'fails closed for invalid frontend configuration %s',
		async (url) => {
			expect((await gate(undefined, 'login', { FRONTEND_URL: url })).status).toBe(503);
		},
	);
	it.each([301, 403, 429, 500])('fails closed for vendor HTTP %s, without following redirects', async (status) => {
		mockVendor('turnstile', {}, { status, headers: { Location: 'https://untrusted.test' } });
		expect((await gate()).status).toBe(503);
	});
	it.each(['{broken', JSON.stringify([]), JSON.stringify({ x: 'x'.repeat(17000) })])(
		'fails closed for malformed or oversized vendor JSON',
		async (response) => {
			mockVendor('turnstile', response);
			expect((await gate()).status).toBe(503);
		},
	);
	it('fails closed on provider transport errors', async () => {
		fetchMock
			.get('https://challenges.cloudflare.com')
			.intercept({ path: '/turnstile/v0/siteverify', method: 'POST' })
			.replyWithError(new Error('network unavailable'));
		expect((await gate()).status).toBe(503);
	});
	it('aborts a stalled provider and burns the proof rather than bypassing verification', async () => {
		mockVendor('turnstile').delay(9000);
		expect((await gate()).status).toBe(503);
		expect((await gate()).status).toBe(403);
	}, 15000);
});

describe('atomic anti-replay and brute-force protection', () => {
	it('does not accept client forwarding headers as new rate-limit identities', () => {
		const headers = { 'X-Forwarded-For': '192.0.2.1', 'X-Real-IP': '192.0.2.2', 'X-Client-IP': '192.0.2.3' };
		expect(getClientIP(new Request('https://local.test', { headers }))).toBe('unknown');
		expect(getClientIP(incoming('/', { headers }))).toBe(ip);
	});
	it.each(['turnstile', 'captchala'])('allows only one concurrent redemption with %s', async (provider) => {
		await mode(provider);
		mockVendor(provider);
		const proof = { provider, token: provider === 'captchala' ? 'pt_concurrent' : 'concurrent' };
		const results = await Promise.all(Array.from({ length: 5 }, () => gate(proof)));
		expect(results.filter((response) => response === null)).toHaveLength(1);
		expect(results.filter((response) => response?.status === 403)).toHaveLength(4);
		expect((await gate(proof, 'download')).status).toBe(403);
	});
	it('burns rejected tokens, storing only digests and redacted audit context', async () => {
		mockVendor('turnstile', { success: false });
		expect((await gate()).status).toBe(403);
		expect((await gate()).status).toBe(403);
		const rows = await env.DB.prepare("SELECT key FROM rate_limits WHERE key LIKE 'used:captcha:%'").all();
		expect(rows.results).toHaveLength(1);
		expect(rows.results[0].key).toMatch(/^used:captcha:[a-f0-9]{64}$/);
		const audit = await env.DB.prepare('SELECT details, error_message FROM audit_trail').all();
		expect(JSON.stringify(audit)).not.toContain('fresh-token');
		expect(JSON.stringify(audit)).not.toContain(fixture.CAPTCHALA_APP_SECRET);
	});
	it('fails closed if the atomic replay store fails, even with a valid provider response', async () => {
		const db = {
			prepare(sql) {
				if (sql.includes('DO NOTHING RETURNING key')) throw new Error('replay storage unavailable');
				return env.DB.prepare(sql);
			},
		};
		expect((await gate(undefined, 'login', { DB: db })).status).toBe(503);
	});
	it('uses a single rate-limit decision per atomic update under concurrency', async () => {
		const results = await Promise.all(Array.from({ length: 10 }, () => enforceRateLimit(env, 'atomic-test', 3, 60000, incoming())));
		expect(results.filter((response) => response === null)).toHaveLength(3);
		expect(results.filter((response) => response?.status === 429)).toHaveLength(7);
	});
	it('keeps the shared verification limit when providers or actions change', async () => {
		await env.DB.prepare('INSERT INTO rate_limits (key, count, window_start) VALUES (?, 60, ?)')
			.bind(`rl:captcha:ip:${ip}`, Date.now())
			.run();
		expect((await gate()).status).toBe(429);
		await mode('captchala');
		const response = await gate({ provider: 'captchala', token: 'pt_limit' }, 'pickup');
		expect(response.status).toBe(429);
		expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
	});
	it('limits config issuance before any upstream or key lookups', async () => {
		await env.DB.prepare('INSERT INTO rate_limits (key, count, window_start) VALUES (?, 30, ?)')
			.bind(`rl:captcha-config:ip:${ip}`, Date.now())
			.run();
		await mode('captchala');
		expect((await config()).status).toBe(429);
	});
	it('preserves login account and IP limits before expensive verification', async () => {
		await env.DB.prepare('INSERT INTO rate_limits (key, count, window_start) VALUES (?, 10, ?)')
			.bind('rl:login:user:alice', Date.now())
			.run();
		expect((await request('/auth/login', { method: 'POST', data: { username: 'alice', password: 'password123' } })).status).toBe(429);
		await mode('captchala');
		expect((await request('/auth/login', { method: 'POST', data: { username: 'alice', password: 'password123' } })).status).toBe(429);
	});
	it('counts malformed pickup attempts before parsing or validating the code', async () => {
		await env.DB.prepare('INSERT INTO rate_limits (key, count, window_start) VALUES (?, 30, ?)')
			.bind(`rl:pickup:ip:${ip}`, Date.now())
			.run();
		expect((await request('/pickup', { method: 'POST', body: '{invalid' })).status).toBe(429);
	});
});

describe('request contracts and protected entrypoints', () => {
	it.each(['login', 'register', 'pickup', 'download'])('requires proof on the %s entrypoint', async (action) => {
		const path = action === 'download' ? '/r/unknown' : action === 'pickup' ? '/pickup' : `/auth/${action}`;
		const options = action === 'download' ? {} : { method: 'POST', data: { username: 'alice', password: 'password123', code: 'ABCD2345' } };
		expect((await request(path, options)).status).toBe(400);
	});
	it.each(['login', 'register', 'pickup', 'download'])('accepts the new Captcha.la proof contract on %s', async (action) => {
		await mode('captchala');
		mockVendor('captchala', answer('captchala', { action }));
		const captcha = { provider: 'captchala', token: `pt_route_${action}` };
		const path = action === 'download' ? '/r/unknown' : action === 'pickup' ? '/pickup' : `/auth/${action}`;
		const options =
			action === 'download'
				? { headers: { 'X-Captcha-Provider': captcha.provider, 'X-Captcha-Token': captcha.token } }
				: { method: 'POST', data: { username: 'alice', password: 'password123', code: 'ABCD2345', captcha } };
		expect((await request(path, options)).status).toBe({ login: 401, register: 200, pickup: 404, download: 404 }[action]);
	});
	it('rejects ambiguous legacy/new proofs and query-string verification credentials', () => {
		expect(bodyProof({ captcha: { provider: 'captchala', token: 'pt_a' }, turnstileToken: 'old' })).toBe(false);
		expect(headerProof(incoming('/r/a?turnstile=old'))).toBe(false);
		expect(
			headerProof(
				incoming('/r/a', { headers: { 'X-Captcha-Provider': 'captchala', 'X-Captcha-Token': 'pt_a', 'X-Turnstile-Token': 'old' } }),
			),
		).toBe(false);
	});
	it.each(['?action=login&action=register', '?action=unknown', '', '?action=login&provider=captchala'])(
		'rejects invalid configuration selectors %s',
		async (suffix) => {
			expect((await request('/captcha/config' + suffix)).status).toBe(400);
		},
	);
	it('does not issue registration challenges when registration is closed', async () => {
		await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').bind('registration_enabled', 'false').run();
		await mode('captchala');
		expect((await config('CN', 'register')).status).toBe(403);
	});
	it.each(['/auth/login', '/auth/register', '/pickup'])('bounds JSON input at %s', async (path) => {
		expect((await request(path, { method: 'POST', data: { huge: 'x'.repeat(9000) } })).status).toBe(413);
		expect((await request(path, { method: 'POST', body: '{bad', headers: { 'Content-Type': 'application/json' } })).status).toBe(400);
		expect((await request(path, { method: 'POST', body: '[]', headers: { 'Content-Type': 'application/json' } })).status).toBe(400);
		expect((await request(path, { method: 'POST', body: '{}' })).status).toBe(415);
		expect((await request(path, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/jsonp' } })).status).toBe(415);
	});
	it('restricts methods and advertises the new CORS headers without widening origins', async () => {
		expect((await request('/captcha/config?action=login', { method: 'POST' })).status).toBe(405);
		expect((await request('/r/unknown', { method: 'POST' })).status).toBe(405);
		const response = await request('/r/unknown', { method: 'OPTIONS' });
		expect(response.headers.get('Access-Control-Allow-Headers')).toContain('X-Captcha-Provider');
		expect(response.headers.get('Access-Control-Allow-Headers')).toContain('X-Captcha-Token');
		expect(
			(await request('/captcha/config?action=login', { headers: { Origin: 'https://evil.test' } })).headers.get(
				'Access-Control-Allow-Origin',
			),
		).toBeNull();
	});
});
