import { errorResponse } from './auth.js';

async function validateTurnstileToken(token, env, remoteip = null) {
	if (!token) {
		console.error('Turnstile validation failed: No token provided');
		return false;
	}
	try {
		const secretKey = await env.TOKENS.get('TURNSTILE_SECRET_KEY');
		if (!secretKey) {
			console.error('Turnstile validation failed: TURNSTILE_SECRET_KEY not found in KV store');
			return false;
		}
		const formData = new FormData();
		formData.append('secret', secretKey);
		formData.append('response', token);
		if (remoteip) {
			formData.append('remoteip', remoteip);
		}
		const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
			method: 'POST',
			body: formData,
		});
		if (!response.ok) {
			console.error('Turnstile API request failed:', response.status, response.statusText);
			return false;
		}
		const result = await response.json();
		if (result.success) {
			return true;
		}
		console.error('Turnstile validation failed:', result['error-codes']);
		return false;
	} catch (error) {
		console.error('Turnstile validation error:', error);
		return false;
	}
}
async function isTurnstileConfigured(env) {
	try {
		const secretKey = await env.TOKENS.get('TURNSTILE_SECRET_KEY');
		return !!secretKey;
	} catch (error) {
		console.error('Error checking Turnstile configuration:', error);
		return false;
	}
}
function isTurnstileEnforced(env) {
	return String(env.TURNSTILE_ENFORCE || 'true').toLowerCase() !== 'false';
}
async function enforceTurnstile(env, token, remoteip, req) {
	if (!isTurnstileEnforced(env)) {
		return null;
	}
	const configured = await isTurnstileConfigured(env);
	if (!configured) {
		console.error('Turnstile enforcement is ON but TURNSTILE_SECRET_KEY is not configured. Failing closed.');
		return errorResponse('Human verification is not configured on the server', 503, req, env);
	}
	if (!token) {
		return errorResponse('Security verification required', 400, req, env);
	}
	const isValid = await validateTurnstileToken(token, env, remoteip);
	if (!isValid) {
		return errorResponse('Security verification failed', 403, req, env);
	}
	return null;
}

export { enforceTurnstile };
