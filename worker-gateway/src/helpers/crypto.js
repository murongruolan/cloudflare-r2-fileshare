var PBKDF2_ITERATIONS = 1e5;
var PBKDF2_KEYLEN_BYTES = 32;
var PBKDF2_HASH = 'SHA-256';
function bufToB64(buf) {
	const bytes = new Uint8Array(buf);
	let binary = '';
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}
function b64ToBuf(b64) {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}
async function pbkdf2Derive(password, saltBytes, iterations) {
	const enc = new TextEncoder();
	const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), { name: 'PBKDF2' }, false, ['deriveBits']);
	const bits = await crypto.subtle.deriveBits(
		{ name: 'PBKDF2', salt: saltBytes, iterations, hash: PBKDF2_HASH },
		keyMaterial,
		PBKDF2_KEYLEN_BYTES * 8,
	);
	return new Uint8Array(bits);
}
async function legacySha256Hex(password) {
	const enc = new TextEncoder();
	const hash = await crypto.subtle.digest('SHA-256', enc.encode(password));
	return Array.from(new Uint8Array(hash))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}
function timingSafeEqualBytes(a, b) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}
function timingSafeEqualStr(a, b) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}
async function hashPassword(password) {
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const derived = await pbkdf2Derive(password, salt, PBKDF2_ITERATIONS);
	return `pbkdf2$${PBKDF2_ITERATIONS}$${bufToB64(salt)}$${bufToB64(derived)}`;
}
async function verifyPassword(password, stored) {
	if (!stored || typeof stored !== 'string') {
		return { ok: false, needsRehash: false };
	}
	if (stored.startsWith('pbkdf2$')) {
		const parts = stored.split('$');
		if (parts.length !== 4) return { ok: false, needsRehash: false };
		const iterations = parseInt(parts[1], 10);
		const salt = b64ToBuf(parts[2]);
		const expected = b64ToBuf(parts[3]);
		const derived = await pbkdf2Derive(password, salt, iterations);
		const ok2 = timingSafeEqualBytes(derived, expected);
		return { ok: ok2, needsRehash: ok2 && iterations < PBKDF2_ITERATIONS };
	}
	const legacy = await legacySha256Hex(password);
	const ok = timingSafeEqualStr(legacy, stored);
	return { ok, needsRehash: ok };
}
function base64url(input) {
	return btoa(String.fromCharCode(...new Uint8Array(input)))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');
}
async function signJWT(payload, secret) {
	const enc = new TextEncoder();
	const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const header = { alg: 'HS256', typ: 'JWT' };
	const exp = Math.floor(Date.now() / 1e3) + 60 * 60;
	const tokenPayload = { ...payload, exp };
	const headerBase = base64url(enc.encode(JSON.stringify(header)));
	const payloadBase = base64url(enc.encode(JSON.stringify(tokenPayload)));
	const data = `${headerBase}.${payloadBase}`;
	const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
	return `${data}.${base64url(sig)}`;
}
async function verifyJWT(token, secret) {
	try {
		const [headerB64, payloadB64, sigB64] = token.split('.');
		if (!headerB64 || !payloadB64 || !sigB64) return null;
		const enc = new TextEncoder();
		const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
		const data = `${headerB64}.${payloadB64}`;
		const sigBytes = Uint8Array.from(atob(sigB64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
		const valid = await crypto.subtle.verify('HMAC', key, sigBytes, enc.encode(data));
		if (!valid) return null;
		const payload = JSON.parse(atob(payloadB64.replace(/-/g, '+').replace(/_/g, '/')));
		if (payload.exp && payload.exp < Math.floor(Date.now() / 1e3)) return null;
		return payload;
	} catch {
		return null;
	}
}

export { hashPassword, signJWT, verifyJWT, verifyPassword };
