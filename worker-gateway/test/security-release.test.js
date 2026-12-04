import { env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/index.js';
import { signJWT } from '../src/helpers/crypto.js';
import { enforceCaptcha } from '../src/helpers/captcha.js';
import { setPrivateUploadToken, verifyPrivateUploadToken } from '../src/helpers/privatetoken.js';

const ip = '192.0.2.90';
const fixture = { CAPTCHALA_APP_KEY: 'app_fixture', CAPTCHALA_APP_SECRET: 'fixture-secret' };
let owner;
let other;
let admin;

beforeAll(async () => {
	for (const sql of env.TEST_SCHEMA.split(';')) if (sql.trim()) await env.DB.prepare(sql).run();
	fetchMock.activate();
	fetchMock.disableNetConnect();
});
beforeEach(async () => {
	owner = await signJWT({ sub: 'alice', role: 'user' }, env.JWT_SECRET);
	other = await signJWT({ sub: 'bob', role: 'user' }, env.JWT_SECRET);
	admin = await signJWT({ sub: 'admin', role: 'admin' }, env.JWT_SECRET);
	await env.TOKENS.put('TURNSTILE_SECRET_KEY', 'fixture-turnstile-secret');
});
afterEach(() => fetchMock.assertNoPendingInterceptors());

function incoming(path, { token, method = 'GET', country = 'US', address = ip, headers = {} } = {}) {
	return new Request(`https://local.test${path}`, {
		method,
		cf: { country },
		headers: {
			Origin: 'http://localhost:5173',
			'CF-Connecting-IP': address,
			...(token ? { Authorization: `Bearer ${token}` } : {}),
			...headers,
		},
	});
}
function request(path, options = {}, bindings = {}) {
	return worker.fetch(incoming(path, options), { ...env, ...fixture, ...bindings });
}
async function mode(value) {
	await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
		.bind('captcha_mode', value)
		.run();
}
async function fullBucket(key, count) {
	await env.DB.prepare('INSERT INTO rate_limits (key, count, window_start) VALUES (?, ?, ?)').bind(key, count, Date.now()).run();
}
function vendor(action = 'download', token = 'valid-proof') {
	fetchMock
		.get('https://challenges.cloudflare.com')
		.intercept({ path: '/turnstile/v0/siteverify', method: 'POST' })
		.reply(200, JSON.stringify({ success: true, action, hostname: 'localhost', challenge_ts: new Date().toISOString() }), {
			headers: { 'Content-Type': 'application/json' },
		});
	return { 'X-Turnstile-Token': token };
}
async function file(fields = {}) {
	const row = {
		id: 'security-file',
		owner: 'alice',
		key: 'security-object',
		filename: 'photo.png',
		mime: 'image/png',
		file_size: 5,
		expires_at: Date.now() + 3600000,
		downloads: 0,
		max_downloads: 5,
		unlimited: 0,
		is_deleted: 0,
		...fields,
	};
	await env.DB.prepare(
		`INSERT INTO files (${Object.keys(row).join(',')}) VALUES (${Object.keys(row)
			.map(() => '?')
			.join(',')})`,
	)
		.bind(...Object.values(row))
		.run();
	await env.MY_BUCKET.put(row.key, 'hello');
	// Deliberately stale cache: authorization must come from D1, not these permissive values.
	await env.TOKENS.put(
		`tokens:${row.id}`,
		JSON.stringify({
			key: row.key,
			owner: row.owner,
			name: row.filename,
			originalName: row.filename,
			mime: row.mime,
			size: row.file_size,
			expires: Date.now() + 3600000,
			unlimitedDownloads: true,
			downloads: 0,
			maxDownloads: 5,
		}),
	);
	return row;
}
async function preview(token = owner) {
	const response = await request('/generate-preview/security-file', { method: 'POST', token });
	expect(response.status).toBe(200);
	return response.json();
}
async function status(path, options = {}, bindings = {}) {
	const response = await request(path, options, bindings);
	await response.arrayBuffer();
	return response.status;
}

describe('bounded provider expenditure across IPs, actions and modes', () => {
	it.each([
		['hour', 300],
		['day', 1000],
	])('caps Captcha.la issuance per %s before upstream calls', async (period, cap) => {
		await mode('captchala');
		await fullBucket(`rl:captcha-issue:${period}`, cap);
		for (const action of ['login', 'pickup', 'download']) {
			const response = await request(`/captcha/config?action=${action}`, { address: `192.0.2.${action.length}` });
			expect(response.status).toBe(429);
			expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
		}
		await mode('auto');
		expect((await request('/captcha/config?action=login', { country: 'CN', address: '192.0.2.99' })).status).toBe(429);
		expect((await request('/captcha/config?action=login', { country: 'US' })).status).toBe(200);
	});
	it.each([
		['minute', 120],
		['day', 3000],
	])('shares the global %s validation ceiling between both providers', async (period, cap) => {
		await fullBucket(`rl:captcha-validate:${period}`, cap);
		for (const provider of ['turnstile', 'captchala']) {
			await mode(provider);
			const req = incoming('/', { address: provider === 'turnstile' ? '192.0.2.50' : '192.0.2.51' });
			const response = await enforceCaptcha({ ...env, ...fixture }, { provider, token: 'pt_unique' }, ip, req, 'download');
			expect(response.status).toBe(429);
		}
		expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE 'used:captcha:%'").first()).n).toBe(0);
	});
	it('does not spend the global vendor budget on missing or malformed proofs', async () => {
		await mode('captchala');
		for (const proof of [null, { provider: 'captchala', token: 'sct_not_a_pass' }]) {
			const response = await enforceCaptcha({ ...env, ...fixture }, proof, ip, incoming('/'), 'login');
			expect([400, 403]).toContain(response.status);
		}
		expect(await env.DB.prepare("SELECT key FROM rate_limits WHERE key LIKE 'rl:captcha-validate:%'").first()).toBeNull();
	});
});

describe('preview cannot become a public verification or authorization bypass', () => {
	it('requires the owner or an administrator to issue a preview capability', async () => {
		await file();
		expect((await request('/generate-preview/security-file', { method: 'POST' })).status).toBe(401);
		expect((await request('/generate-preview/security-file', { method: 'POST', token: other })).status).toBe(403);
		expect((await env.TOKENS.list({ prefix: 'preview:' })).keys).toHaveLength(0);
		await preview(owner);
		await preview(admin);
	});
	it('issues cryptographically random capabilities for each preview', async () => {
		await file();
		const first = await preview();
		const second = await preview();
		expect(first.previewToken).toMatch(/^[a-f0-9-]{36}$/);
		expect(second.previewToken).not.toBe(first.previewToken);
	});
	it.each([{ is_deleted: 1 }, { expires_at: Date.now() - 10000 }])(
		'rejects preview issuance using authoritative file state %j',
		async (fields) => {
			await file(fields);
			expect([404, 410]).toContain((await request('/generate-preview/security-file', { method: 'POST', token: owner })).status);
		},
	);
	it.each(['is_deleted = 1', 'expires_at = 1'])('rejects a previously issued capability after %s', async (change) => {
		await file();
		const result = await preview();
		await env.DB.prepare(`UPDATE files SET ${change} WHERE id = ?`).bind('security-file').run();
		expect([404, 410]).toContain(await status(`/preview/security-file/${result.previewToken}`));
	});
	it('permits only one concurrent preview use even when KV is stale', async () => {
		await file();
		const result = await preview();
		const path = `/preview/security-file/${result.previewToken}`;
		const original = await env.TOKENS.get(`preview:security-file:${result.previewToken}`);
		const staleKV = {
			get: async (key, format) =>
				key.startsWith('preview:') ? (format === 'json' ? JSON.parse(original) : original) : env.TOKENS.get(key, format),
			delete: async () => {},
		};
		const responses = await Promise.all(Array.from({ length: 5 }, () => request(path, {}, { TOKENS: staleKV })));
		expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
		for (const response of responses) await response.arrayBuffer();
		expect(await status(path, {}, { TOKENS: staleKV })).toBe(410);
	});
	it('fails closed when the preview claim cannot be stored', async () => {
		await file();
		const result = await preview();
		const DB = {
			prepare(sql) {
				if (sql.includes('DO NOTHING RETURNING key')) throw new Error('preview claim unavailable');
				return env.DB.prepare(sql);
			},
		};
		expect((await request(`/preview/security-file/${result.previewToken}`, {}, { DB })).status).toBe(500);
	});
	it('bounds issuance by authenticated account independently of the requested file', async () => {
		await file();
		await fullBucket('rl:preview-issue:user:alice', 30);
		expect((await request('/generate-preview/security-file', { method: 'POST', token: owner })).status).toBe(429);
	});
	it('bounds preview retrieval and restricts its HTTP method', async () => {
		await file();
		const result = await preview();
		const path = `/preview/security-file/${result.previewToken}`;
		expect((await request(path, { method: 'POST' })).status).toBe(405);
		await fullBucket(`rl:preview:ip:${ip}`, 60);
		expect((await request(path)).status).toBe(429);
	});
	it('uses exact CORS origins and isolates inline SVG/document script execution', async () => {
		await file({ mime: 'image/svg+xml', filename: 'photo.svg' });
		const result = await preview();
		const response = await request(`/preview/security-file/${result.previewToken}`, { headers: { Origin: 'https://evil.test' } });
		expect(response.status).toBe(200);
		expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
		expect(response.headers.get('Content-Security-Policy')).toContain('sandbox');
		expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
		await response.arrayBuffer();
	});
});

describe('authoritative public download and pre-verification metadata protection', () => {
	it.each([{ is_deleted: 1 }, { expires_at: 1 }, { downloads: 5 }])(
		'does not let permissive cached metadata override D1 %j',
		async (fields) => {
			await file(fields);
			const response = await request('/r/security-file', { headers: vendor() });
			await response.arrayBuffer();
			expect([404, 410]).toContain(response.status);
		},
	);
	it('enforces the last allowance when a cache still claims unlimited downloads', async () => {
		await file({ downloads: 4 });
		const a = await request('/r/security-file', { headers: vendor('download', 'proof-a') });
		expect(a.status).toBe(200);
		expect(await a.text()).toBe('hello');
		expect((await env.DB.prepare('SELECT downloads FROM files WHERE id = ?').bind('security-file').first()).downloads).toBe(5);
		const b = await request('/r/security-file', { headers: vendor('download', 'proof-b') });
		expect(b.status).toBe(410);
	});
	it('throttles anonymous public status before accessing object storage', async () => {
		await file();
		await fullBucket(`rl:public-status:ip:${ip}`, 120);
		expect((await request('/public-status/security-file')).status).toBe(429);
	});
	it.each([
		['bytes=1-3', 206, 'ell'],
		['bytes=-2', 206, 'lo'],
		['bytes=3-99', 206, 'lo'],
		['bytes=bad', 416, null],
		['bytes=-0', 416, null],
		['bytes=8-9', 416, null],
		['bytes=3-1', 416, null],
	])('handles a bounded public Range without leaking the unused full-object stream: %s', async (range, expected, text) => {
		await file({ unlimited: 1 });
		const response = await request('/r/security-file', { headers: { ...vendor(), Range: range } });
		const body = await response.text();
		expect(response.status).toBe(expected);
		if (text !== null) expect(body).toBe(text);
	});
});

describe('managed agent-key rotation', () => {
	it('does not leave the old environment key usable after a managed replacement', async () => {
		const bindings = { ...env, PRIVATE_UPLOAD_TOKEN: 'old-local-environment-transfer-key' };
		await setPrivateUploadToken(env, 'new-local-managed-transfer-key');
		expect(await verifyPrivateUploadToken(bindings, bindings.PRIVATE_UPLOAD_TOKEN)).toBe(false);
		expect(await verifyPrivateUploadToken(bindings, 'new-local-managed-transfer-key')).toBe(true);
		await setPrivateUploadToken(env, '');
		expect(await verifyPrivateUploadToken(bindings, bindings.PRIVATE_UPLOAD_TOKEN)).toBe(true);
	});
});
