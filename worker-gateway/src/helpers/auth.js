import { verifyJWT } from './crypto.js';

var requestEnv = /* @__PURE__ */ new WeakMap();
function setRequestEnv(req, env) {
	try {
		requestEnv.set(req, env);
	} catch (e) {}
}
async function requireAuth(req, env) {
	const auth = req.headers.get('Authorization') || '';
	if (!auth.startsWith('Bearer ')) return null;
	const token = auth.slice(7);
	return await verifyJWT(token, env.JWT_SECRET);
}
function getAllowedOrigins(env) {
	const envOrigins = env.ALLOWED_ORIGINS || env.CORS_ORIGINS || '';
	const origins = envOrigins
		? envOrigins.split(',').map((origin) => origin.trim())
		: [
				'http://localhost:5173',
				// for local development
				'http://localhost:3000',
				'http://127.0.0.1:5173',
			];
	return origins;
}
function getCorsHeaders(origin, env) {
	const allowedOrigins = getAllowedOrigins(env);
	const isAllowed = !!origin && allowedOrigins.includes(origin);
	const headers = {
		'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
		'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Turnstile-Token, X-Captcha-Provider, X-Captcha-Token, X-Upload-Token, Range, If-Range',
		'Access-Control-Expose-Headers':
			'Content-Disposition, Content-Length, Content-Range, Accept-Ranges, ETag, Retry-After, X-File-Size, X-File-Name, X-Original-Name, X-Is-Executable, X-Remaining-Downloads, X-Expires-In',
		'Access-Control-Max-Age': '86400',
		// 24 hours
		Vary: 'Origin',
	};
	if (isAllowed) {
		headers['Access-Control-Allow-Origin'] = origin;
		headers['Access-Control-Allow-Credentials'] = 'true';
	}
	return headers;
}
function handleCorsPrelight(req, env) {
	const origin = req.headers.get('Origin');
	const corsHeaders = getCorsHeaders(origin, env);
	return new Response(null, {
		status: 204,
		headers: corsHeaders,
	});
}
function addCorsHeaders(response, req, env) {
	const origin = req.headers.get('Origin');
	const corsHeaders = getCorsHeaders(origin, env);
	Object.entries(corsHeaders).forEach(([key, value]) => {
		response.headers.set(key, value);
	});
	return response;
}
function jsonResponse(data, status = 200, req = null, env = null) {
	const response = new Response(JSON.stringify(data), {
		status,
		headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
	});
	if (req && !env) {
		env = requestEnv.get(req) || req.env || null;
	}
	if (req && env) {
		return addCorsHeaders(response, req, env);
	} else if (req) {
		const origin = req.headers.get('Origin');
		const fallbackOrigins = ['http://localhost:5173', 'http://localhost:3000', 'http://127.0.0.1:5173'];
		const isAllowed = !!origin && fallbackOrigins.includes(origin);
		const corsHeaders = {
			'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
			'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
			'Access-Control-Max-Age': '86400',
			Vary: 'Origin',
		};
		if (isAllowed) {
			corsHeaders['Access-Control-Allow-Origin'] = origin;
			corsHeaders['Access-Control-Allow-Credentials'] = 'true';
		}
		Object.entries(corsHeaders).forEach(([key, value]) => {
			response.headers.set(key, value);
		});
	}
	return response;
}
function errorResponse(message, status = 400, req = null, env = null) {
	return jsonResponse({ error: message }, status, req, env);
}

export { addCorsHeaders, errorResponse, handleCorsPrelight, jsonResponse, requireAuth, setRequestEnv };
