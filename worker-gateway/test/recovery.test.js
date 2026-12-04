import { env, fetchMock } from 'cloudflare:test';
import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import worker from '../src/index.js';
import { signJWT } from '../src/helpers/crypto.js';

let admin;
let user;
const uploadKey = 'local-agent-test-key-not-a-production-secret';

beforeAll(async () => {
	for (const sql of env.TEST_SCHEMA.split(';')) {
		if (sql.trim()) await env.DB.prepare(sql).run();
	}
	fetchMock.activate();
	fetchMock.disableNetConnect();
});

beforeEach(async () => {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('password123'));
	const legacy = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
	for (const [username, role] of [
		['admin', 'admin'],
		['alice', 'user'],
	]) {
		await env.DB.prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)').bind(username, legacy, role).run();
	}
	admin = await signJWT({ sub: 'admin', username: 'admin', role: 'admin' }, env.JWT_SECRET);
	user = await signJWT({ sub: 'alice', username: 'alice', role: 'user' }, env.JWT_SECRET);
	await env.TOKENS.put('TURNSTILE_SECRET_KEY', 'local-mocked-turnstile-secret');
});

afterEach(() => fetchMock.assertNoPendingInterceptors());

function challenge(success = true, action = 'download') {
	fetchMock
		.get('https://challenges.cloudflare.com')
		.intercept({ path: '/turnstile/v0/siteverify', method: 'POST' })
		.reply(200, JSON.stringify({ success, action, hostname: 'localhost', challenge_ts: new Date().toISOString(), 'error-codes': success ? [] : ['timeout-or-duplicate'] }), { headers: { 'Content-Type': 'application/json' } });
}

function request(path, { method = 'GET', token, data, body, headers = {}, bindings = env } = {}) {
	const requestHeaders = { Origin: 'http://localhost:5173', 'CF-Connecting-IP': '192.0.2.10', ...headers };
	if (token) requestHeaders.Authorization = `Bearer ${token}`;
	if (data !== undefined) {
		requestHeaders['Content-Type'] = 'application/json';
		body = JSON.stringify(data);
	}
	return worker.fetch(new Request(`https://local.test${path}`, { method, headers: requestHeaders, body }), bindings);
}

function uploadForm(name = 'hello.txt', content = 'hello world') {
	const form = new FormData();
	form.append('file', new File([content], name, { type: 'text/plain' }));
	return form;
}

async function setKey() {
	const response = await request('/admin/private-token', { method: 'POST', token: admin, data: { token: uploadKey } });
	expect(response.status).toBe(200);
}

async function upload() {
	const response = await request('/upload?expiry=1h', { method: 'POST', token: user, body: uploadForm() });
	expect(response.status).toBe(200);
	return response.json();
}

describe('registration and administrative controls', () => {
	it('publishes only the public switch and prevents response caching', async () => {
		const response = await request('/public-config');
		expect(response.status).toBe(200);
		expect(response.headers.get('Cache-Control')).toBe('no-store');
		expect(await response.json()).toEqual({ registrationEnabled: true });
		expect((await request('/public-config', { method: 'POST' })).status).toBe(405);
	});

	it('restricts settings and key management to administrators', async () => {
		for (const path of ['/admin/settings', '/admin/private-token', '/debug/cleanup']) {
			expect((await request(path)).status).toBe(403);
			expect((await request(path, { token: user })).status).toBe(403);
		}
	});

	it('closes registration on the server and reopens it', async () => {
		const save = await request('/admin/settings', { method: 'POST', token: admin, data: { registration_enabled: 'false' } });
		expect(await save.json()).toEqual({ registration_enabled: 'false' });
		expect(await (await request('/public-config')).json()).toEqual({ registrationEnabled: false });
		expect((await request('/auth/register', { method: 'POST', data: { username: 'newuser', password: 'password123' } })).status).toBe(403);
		expect(await env.DB.prepare('SELECT username FROM users WHERE username = ?').bind('newuser').first()).toBeNull();
		expect((await request('/admin/settings', { method: 'POST', token: admin, data: { registration_enabled: 'true' } })).status).toBe(200);
		expect((await request('/admin/settings', { method: 'POST', token: admin, data: { registration_enabled: true } })).status).toBe(400);
	});

	it('requires a real verification result and upgrades legacy password hashes', async () => {
		const data = { username: 'alice', password: 'password123' };
		expect((await request('/auth/login', { method: 'POST', data })).status).toBe(400);
		challenge(false, 'login');
		expect((await request('/auth/login', { method: 'POST', data: { ...data, turnstileToken: 'not-valid' } })).status).toBe(403);
		challenge(true, 'login');
		const response = await request('/auth/login', { method: 'POST', data: { ...data, turnstileToken: 'new-challenge' } });
		expect(response.status).toBe(200);
		expect((await response.json()).user.role).toBe('user');
		expect((await env.DB.prepare('SELECT password_hash FROM users WHERE username = ?').bind('alice').first()).password_hash).toMatch(
			/^pbkdf2\$/,
		);
	});

	it('registers only after verification with the restored password policy', async () => {
		expect((await request('/auth/register', { method: 'POST', data: { username: 'newuser', password: 'short' } })).status).toBe(400);
		challenge(true, 'register');
		const response = await request('/auth/register', {
			method: 'POST',
			data: { username: 'newuser', password: 'password123', turnstileToken: 'new-challenge' },
		});
		expect(response.status).toBe(200);
		expect((await response.json()).user.role).toBe('user');
	});

	it('fails closed when Turnstile or settings storage is unavailable', async () => {
		await env.TOKENS.delete('TURNSTILE_SECRET_KEY');
		expect(
			(await request('/auth/login', { method: 'POST', data: { username: 'alice', password: 'password123', turnstileToken: 'dummy' } }))
				.status,
		).toBe(503);
		const broken = {
			...env,
			DB: {
				prepare() {
					throw new Error('simulated database outage');
				},
			},
		};
		const response = await request('/public-config', { bindings: broken });
		expect(response.status).toBe(500);
		expect((await response.json()).registrationEnabled).toBeUndefined();
		expect((await request('/pickup', { method: 'POST', data: { code: 'ABCD2345' }, bindings: broken })).status).toBe(503);
	});
});

describe('agent uploads and pickup', () => {
	it('requires an upload key and stores only its hash', async () => {
		expect((await request('/upload/private', { method: 'POST', body: uploadForm() })).status).toBe(401);
		expect((await request('/upload/private', { method: 'POST', token: 'incorrect', body: uploadForm() })).status).toBe(403);
		expect((await request('/upload', { method: 'POST', body: uploadForm() })).status).toBe(401);
		await setKey();
		const settings = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind('private_upload_token_hash').first();
		expect(settings.value).toMatch(/^[a-f0-9]{64}$/);
		const response = await request('/admin/private-token', { token: admin });
		expect(await response.json()).toEqual({ configured: true });
	});

	it('accepts a valid agent key without weakening public human verification', async () => {
		await setKey();
		const response = await request('/upload/private?expiry=1h', { method: 'POST', token: uploadKey, body: uploadForm() });
		expect(response.status).toBe(200);
		const result = await response.json();
		expect(result.pickupCode).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
		const file = await env.DB.prepare('SELECT * FROM files WHERE pickup_code = ?').bind(result.pickupCode).first();
		expect(file.owner).toBe('private-api');
		expect(await (await env.MY_BUCKET.get(file.key)).text()).toBe('hello world');
		expect((await request('/pickup', { method: 'POST', data: { code: result.pickupCode } })).status).toBe(400);
		challenge(true, 'pickup');
		const pickup = await request('/pickup', {
			method: 'POST',
			data: { code: result.pickupCode.toLowerCase(), turnstileToken: 'pickup-challenge' },
		});
		expect(pickup.status).toBe(200);
		expect((await pickup.json()).downloadToken).toBe(file.id);
		expect((await request(`/r/${file.id}`)).status).toBe(400);
		challenge();
		const download = await request(`/r/${file.id}`, { headers: { 'X-Turnstile-Token': 'separate-download-challenge' } });
		expect(download.status).toBe(200);
		expect(await download.text()).toBe('hello world');
		expect(download.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
	});

	it('supports the alternate key header, rotation, and revocation', async () => {
		await setKey();
		expect(
			(await request('/upload/private', { method: 'POST', headers: { 'X-Upload-Token': uploadKey }, body: uploadForm() })).status,
		).toBe(200);
		await request('/admin/private-token', { method: 'POST', token: admin, data: { token: 'replacement-agent-test-key' } });
		expect((await request('/upload/private', { method: 'POST', token: uploadKey, body: uploadForm() })).status).toBe(403);
		const clear = await request('/admin/private-token', { method: 'POST', token: admin, data: { token: '' } });
		expect(await clear.json()).toEqual({ ok: true, configured: false });
		expect((await request('/upload/private', { method: 'POST', token: 'replacement-agent-test-key', body: uploadForm() })).status).toBe(
			403,
		);
	});

	it('reports environment fallback accurately when removing a managed key', async () => {
		const response = await request('/admin/private-token', {
			method: 'POST',
			token: admin,
			data: { token: '' },
			bindings: { ...env, PRIVATE_UPLOAD_TOKEN: uploadKey },
		});
		expect(await response.json()).toEqual({ ok: true, configured: true });
	});

	it('returns pickup codes to owners, not to unrelated users', async () => {
		const result = await upload();
		const own = await request('/myfiles', { token: user });
		expect((await own.json()).files[0].pickupCode).toBe(result.pickupCode);
		const unrelated = await request('/myfiles', { token: admin });
		expect((await unrelated.json()).files).toHaveLength(0);
	});

	it('rejects malformed, invalid, expired, exhausted, and deleted pickup codes', async () => {
		expect((await request('/pickup', { method: 'POST', data: { code: 'bad' } })).status).toBe(400);
		challenge(true, 'pickup');
		expect((await request('/pickup', { method: 'POST', data: { code: 'ZZZZ2345', turnstileToken: 'checked' } })).status).toBe(404);
		const result = await upload();
		await env.DB.prepare('UPDATE files SET expires_at = ? WHERE pickup_code = ?')
			.bind(Date.now() - 1000, result.pickupCode)
			.run();
		challenge(true, 'pickup');
		expect((await request('/pickup', { method: 'POST', data: { code: result.pickupCode, turnstileToken: 'checked-expired' } })).status).toBe(410);
		await env.DB.prepare('UPDATE files SET expires_at = NULL, downloads = 5 WHERE pickup_code = ?').bind(result.pickupCode).run();
		challenge(true, 'pickup');
		expect((await request('/pickup', { method: 'POST', data: { code: result.pickupCode, turnstileToken: 'checked-exhausted' } })).status).toBe(410);
		await env.DB.prepare('UPDATE files SET is_deleted = 1 WHERE pickup_code = ?').bind(result.pickupCode).run();
		challenge(true, 'pickup');
		expect((await request('/pickup', { method: 'POST', data: { code: result.pickupCode, turnstileToken: 'checked-deleted' } })).status).toBe(404);
	});

	it('blocks brute-force requests before checking credentials', async () => {
		await env.DB.prepare('INSERT INTO rate_limits (key, count, window_start) VALUES (?, ?, ?)')
			.bind('rl:private-upload:ip:192.0.2.10', 30, Date.now())
			.run();
		const response = await request('/upload/private', { method: 'POST', body: uploadForm() });
		expect(response.status).toBe(429);
		expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
	});

	it('blocks masked executable names and returns useful single-file errors', async () => {
		const form = uploadForm('renamed.tmp');
		form.append('originalName', 'blocked.exe');
		const response = await request('/upload', { method: 'POST', token: user, body: form });
		expect(response.status).toBe(400);
		expect((await response.json()).error).toContain('not allowed');
		expect((await env.MY_BUCKET.list()).objects).toHaveLength(0);
	});

	it('enforces upload count and configured size limits', async () => {
		const files = new FormData();
		for (let i = 0; i < 11; i++) files.append(`file${i}`, new File(['hello'], `file${i}.txt`));
		expect((await request('/upload?bulk=true', { method: 'POST', token: user, body: files })).status).toBe(400);
		expect(
			(await request('/upload', { method: 'POST', token: user, body: uploadForm(), bindings: { ...env, MAX_FILE_SIZE: '2' } })).status,
		).toBe(400);
	});

	it('advertises required CORS headers without allowing unknown origins', async () => {
		const response = await request('/upload/private', { method: 'OPTIONS' });
		expect(response.status).toBe(204);
		expect(response.headers.get('Access-Control-Allow-Headers')).toContain('X-Upload-Token');
		const rejected = await request('/public-config', { headers: { Origin: 'https://untrusted.test' } });
		expect(rejected.headers.get('Access-Control-Allow-Origin')).toBeNull();
	});

	it('preserves unlimited downloads and non-ASCII filenames in workerd', async () => {
		const filename = 'report-\u4e2d\u6587.txt';
		const uploaded = await request('/upload?unlimited=true', { method: 'POST', token: user, body: uploadForm(filename) });
		expect(uploaded.status).toBe(200);
		const { link } = await uploaded.json();
		challenge();
		const downloaded = await request(new URL(link).pathname, { headers: { 'X-Turnstile-Token': 'download-unlimited' } });
		expect(downloaded.status).toBe(200);
		expect(await downloaded.text()).toBe('hello world');
		expect(decodeURIComponent(downloaded.headers.get('X-File-Name'))).toBe(filename);
		expect(downloaded.headers.get('X-Remaining-Downloads')).toBe('\u221e');
		expect(downloaded.headers.get('Content-Disposition')).toContain(filename);
	});
});
