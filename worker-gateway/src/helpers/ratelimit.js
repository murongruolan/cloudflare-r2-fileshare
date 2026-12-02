import { errorResponse } from './auth.js';

async function rateLimit(env, key, limit, windowMs) {
	const now = Date.now();
	const windowFloor = now - windowMs;
	try {
		await env.DB.prepare(
			`INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)
			 ON CONFLICT(key) DO UPDATE SET
			   count = CASE WHEN window_start <= ? THEN 1 ELSE count + 1 END,
			   window_start = CASE WHEN window_start <= ? THEN ? ELSE window_start END`,
		)
			.bind(key, now, windowFloor, windowFloor, now)
			.run();
		const row = await env.DB.prepare('SELECT count, window_start FROM rate_limits WHERE key = ?').bind(key).first();
		const count = row ? row.count : 1;
		const windowStart = row ? row.window_start : now;
		const allowed = count <= limit;
		const retryAfter = allowed ? 0 : Math.max(1, Math.ceil((windowStart + windowMs - now) / 1e3));
		return { allowed, remaining: Math.max(0, limit - count), retryAfter };
	} catch (error) {
		console.error('rateLimit error:', error);
		return { allowed: false, remaining: 0, retryAfter: 60, unavailable: true };
	}
}
async function enforceRateLimit(env, key, limit, windowMs, req) {
	const result = await rateLimit(env, key, limit, windowMs);
	if (!result.allowed) {
		const response = errorResponse(
			result.unavailable ? 'Request protection is temporarily unavailable' : 'Too many requests. Please try again later.',
			result.unavailable ? 503 : 429,
			req,
			env,
		);
		response.headers.set('Retry-After', String(result.retryAfter));
		return response;
	}
	return null;
}

export { enforceRateLimit };
