import { getSetting, setSetting } from './settings.js';

async function sha256Hex(str) {
	const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
	return Array.from(new Uint8Array(buf))
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}
function timingSafeEqualStr2(a, b) {
	if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}
function getPrivateUploadToken(req) {
	const auth = req.headers.get('Authorization') || '';
	if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
	const x = req.headers.get('X-Upload-Token');
	return x ? x.trim() : null;
}
async function isPrivateUploadConfigured(env) {
	const storedHash = await getSetting(env, 'private_upload_token_hash', null);
	if (storedHash) return true;
	return !!(env.PRIVATE_UPLOAD_TOKEN && typeof env.PRIVATE_UPLOAD_TOKEN === 'string');
}
async function verifyPrivateUploadToken(env, presented) {
	if (!presented || typeof presented !== 'string') return false;
	const storedHash = await getSetting(env, 'private_upload_token_hash', null);
	if (storedHash) {
		const presentedHash = await sha256Hex(presented);
		// A managed rotation overrides the deployment fallback; the old key must not remain valid.
		return timingSafeEqualStr2(presentedHash, storedHash);
	}
	const envToken = env.PRIVATE_UPLOAD_TOKEN;
	if (envToken && typeof envToken === 'string' && timingSafeEqualStr2(presented, envToken)) {
		return true;
	}
	return false;
}
async function setPrivateUploadToken(env, plaintextToken) {
	if (!plaintextToken) {
		await setSetting(env, 'private_upload_token_hash', '');
		return false;
	}
	const hash = await sha256Hex(plaintextToken);
	await setSetting(env, 'private_upload_token_hash', hash);
	return true;
}

export { getPrivateUploadToken, isPrivateUploadConfigured, setPrivateUploadToken, verifyPrivateUploadToken };
