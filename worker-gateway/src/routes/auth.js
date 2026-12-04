import { errorResponse, jsonResponse, requireAuth } from '../helpers/auth.js';
import { getClientIP, logAuditEvent } from '../helpers/audit.js';
import { enforceRateLimit } from '../helpers/ratelimit.js';
import { getSetting } from '../helpers/settings.js';
import { bodyProof, enforceCaptcha } from '../helpers/captcha.js';
import { readLimitedJson } from '../helpers/request.js';
import { hashPassword, signJWT, verifyPassword } from '../helpers/crypto.js';

async function handleRegister(req, env) {
	if (req.method !== 'POST') {
		return errorResponse('Method not allowed', 405, req);
	}
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	const registerIpLimit = await enforceRateLimit(env, `rl:register:ip:${ipAddress}`, 10, 60 * 60 * 1e3, req);
	if (registerIpLimit) return registerIpLimit;
	try {
		const body = await readLimitedJson(req);
		const { username, password, name } = body;
		if (!username || !password) {
			await logAuditEvent(env, {
				action: 'register_user',
				resourceType: 'user',
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'Missing credentials',
			});
			return errorResponse('Missing credentials', 400, req);
		}
		if (typeof username !== 'string' || !/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
			await logAuditEvent(env, {
				action: 'register_user',
				resourceType: 'user',
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'Invalid username format',
			});
			return errorResponse('Username must be 3-32 characters using letters, digits, dot, underscore or hyphen', 400, req);
		}
		if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
			await logAuditEvent(env, {
				action: 'register_user',
				resourceType: 'user',
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'Invalid password length',
			});
			return errorResponse('Password must be between 8 and 128 characters', 400, req);
		}
		const registrationEnabled = (await getSetting(env, 'registration_enabled', 'true')) !== 'false';
		if (!registrationEnabled) {
			await logAuditEvent(env, {
				action: 'register_user',
				resourceType: 'user',
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'Registration disabled',
			});
			return errorResponse('Registration is disabled', 403, req);
		}
		const turnstileGate = await enforceCaptcha(env, bodyProof(body), ipAddress, req, 'register');
		if (turnstileGate) {
			await logAuditEvent(env, {
				action: 'register_user',
				resourceType: 'user',
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'Security verification failed',
			});
			return turnstileGate;
		}
		const { results } = await env.DB.prepare('SELECT username FROM users WHERE username = ?').bind(username).all();
		if (results.length > 0) {
			await logAuditEvent(env, {
				action: 'register_user',
				resourceType: 'user',
				resourceId: username,
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'User already exists',
			});
			return errorResponse('Unable to register with the provided details', 400, req);
		}
		const hash = await hashPassword(password);
		await env.DB.prepare('INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)')
			.bind(username, hash, 'user', Date.now())
			.run();
		const token = await signJWT({ sub: username, username, role: 'user' }, env.JWT_SECRET);
		await logAuditEvent(env, {
			userId: username,
			action: 'register_user',
			resourceType: 'user',
			resourceId: username,
			ipAddress,
			userAgent,
			success: true,
		});
		return jsonResponse(
			{
				message: 'User registered successfully',
				token,
				user: {
					username,
					name: name || username,
					role: 'user',
				},
			},
			200,
			req,
		);
	} catch (error) {
		if (error.status) return errorResponse(error.message, error.status, req, env);
		console.error('Registration error:', error);
		await logAuditEvent(env, {
			action: 'register_user',
			resourceType: 'user',
			ipAddress,
			userAgent,
			success: false,
			errorMessage: error.message,
		});
		return errorResponse('Registration failed', 500, req);
	}
}
async function handleLogin(req, env) {
	if (req.method !== 'POST') {
		return errorResponse('Method not allowed', 405, req);
	}
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	const loginIpLimit = await enforceRateLimit(env, `rl:login:ip:${ipAddress}`, 30, 5 * 60 * 1e3, req);
	if (loginIpLimit) return loginIpLimit;
	try {
		const body = await readLimitedJson(req);
		const { username, password } = body;
		if (typeof username !== 'string' || !/^[a-zA-Z0-9_.-]{3,32}$/.test(username) ||
			typeof password !== 'string' || password.length < 8 || password.length > 128) {
			return errorResponse('Invalid credentials', 400, req, env);
		}
		const loginUserLimit = await enforceRateLimit(env, `rl:login:user:${username}`, 10, 15 * 60 * 1e3, req);
		if (loginUserLimit) return loginUserLimit;
		const turnstileGate = await enforceCaptcha(env, bodyProof(body), ipAddress, req, 'login');
		if (turnstileGate) {
			await logAuditEvent(env, {
				action: 'login_user',
				resourceType: 'user',
				resourceId: username,
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'Security verification failed',
			});
			return turnstileGate;
		}
		const { results } = await env.DB.prepare('SELECT username, password_hash, role FROM users WHERE username = ?').bind(username).all();
		if (results.length === 0) {
			await logAuditEvent(env, {
				action: 'login_user',
				resourceType: 'user',
				resourceId: username,
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'User not found',
			});
			return errorResponse('Invalid credentials', 401, req);
		}
		const user = results[0];
		const { ok, needsRehash } = await verifyPassword(password, user.password_hash);
		if (!ok) {
			await logAuditEvent(env, {
				action: 'login_user',
				resourceType: 'user',
				resourceId: username,
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'Invalid password',
			});
			return errorResponse('Invalid credentials', 401, req);
		}
		if (needsRehash) {
			try {
				const upgraded = await hashPassword(password);
				await env.DB.prepare('UPDATE users SET password_hash = ? WHERE username = ?').bind(upgraded, user.username).run();
			} catch (e) {
				console.error('Password rehash failed:', e);
			}
		}
		await env.DB.prepare('UPDATE users SET last_login = ? WHERE username = ?').bind(Date.now(), user.username).run();
		const authToken = await signJWT({ sub: user.username, username: user.username, role: user.role }, env.JWT_SECRET);
		await logAuditEvent(env, {
			userId: user.username,
			action: 'login_user',
			resourceType: 'user',
			resourceId: username,
			ipAddress,
			userAgent,
			success: true,
		});
		return jsonResponse(
			{
				token: authToken,
				user: {
					username: user.username,
					role: user.role,
				},
			},
			200,
			req,
		);
	} catch (error) {
		if (error.status) return errorResponse(error.message, error.status, req, env);
		console.error('Login error:', error);
		await logAuditEvent(env, {
			action: 'login_user',
			resourceType: 'user',
			ipAddress,
			userAgent,
			success: false,
			errorMessage: error.message,
		});
		return errorResponse('Login failed', 500, req);
	}
}
async function handleProfile(req, env) {
	if (req.method !== 'GET') {
		return errorResponse('Method not allowed', 405, req);
	}
	const authUser = await requireAuth(req, env);
	if (!authUser) {
		return errorResponse('Unauthorized', 401, req);
	}
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	await logAuditEvent(env, {
		userId: authUser.sub,
		action: 'view_profile',
		resourceType: 'user',
		resourceId: authUser.sub,
		ipAddress,
		userAgent,
		success: true,
	});
	return jsonResponse(authUser, 200, req);
}

export { handleLogin, handleProfile, handleRegister };
