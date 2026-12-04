import { env, fetchMock } from 'cloudflare:test';
import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import worker from '../src/index.js';
import { signJWT } from '../src/helpers/crypto.js';
import { setPrivateUploadToken } from '../src/helpers/privatetoken.js';

const agentKey = 'local-transfer-test-key-not-a-production-secret';
const content = 'hello world';
let admin;
let user;

beforeAll(async () => {
	for (const sql of env.TEST_SCHEMA.split(';')) {
		if (sql.trim()) await env.DB.prepare(sql).run();
	}
	fetchMock.activate();
	fetchMock.disableNetConnect();
});

beforeEach(async () => {
	for (const [username, role] of [
		['admin', 'admin'],
		['alice', 'user'],
	]) {
		await env.DB.prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
			.bind(username, 'not-used-by-these-tests', role)
			.run();
	}
	admin = await signJWT({ sub: 'admin', username: 'admin', role: 'admin' }, env.JWT_SECRET);
	user = await signJWT({ sub: 'alice', username: 'alice', role: 'user' }, env.JWT_SECRET);
	await setPrivateUploadToken(env, agentKey);
	await env.TOKENS.put('TURNSTILE_SECRET_KEY', 'local-mocked-turnstile-secret');
});

afterEach(() => fetchMock.assertNoPendingInterceptors());

function request(path, { method = 'GET', key = agentKey, headers = {}, body, bindings = env } = {}) {
	return worker.fetch(
		new Request(`https://local.test${path}`, {
			method,
			body,
			headers: {
				Origin: 'http://localhost:5173',
				'CF-Connecting-IP': '192.0.2.21',
				...(key ? { Authorization: `Bearer ${key}` } : {}),
				...headers,
			},
		}),
		bindings,
	);
}

async function upload({ privateUpload = false, unlimited = false, name = 'hello.txt' } = {}) {
	const body = new FormData();
	body.append('file', new File([content], name, { type: 'text/plain' }));
	const response = await request(`/upload${privateUpload ? '/private' : ''}?expiry=1h&unlimited=${unlimited}`, {
		method: 'POST',
		key: privateUpload ? agentKey : user,
		body,
	});
	expect(response.status).toBe(200);
	const result = await response.json();
	return { ...result, token: new URL(result.link).pathname.split('/').pop() };
}

const byCode = (file) => `/download/private?code=${file.pickupCode}`;
const byLink = (link) => `/download/private?link=${encodeURIComponent(link)}`;
const row = (file) => env.DB.prepare('SELECT * FROM files WHERE pickup_code = ?').bind(file.pickupCode).first();

describe('shared agent key and file resolution', () => {
	it('downloads a browser upload using only its lowercase pickup code and the existing key', async () => {
		const file = await upload();
		const response = await request(byCode(file).toLowerCase());
		expect(response.status).toBe(200);
		expect(await response.text()).toBe(content);
		expect(response.headers.get('X-Remaining-Downloads')).toBe('4');
		expect(response.headers.get('Cache-Control')).toContain('no-store');
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
		expect((await row(file)).downloads).toBe(1);
		const history = await env.DB.prepare('SELECT * FROM download_history WHERE file_id = ?').bind(file.token).all();
		expect(history.results).toHaveLength(1);
		expect(history.results[0].bytes_downloaded).toBe(content.length);
		const stats = await env.DB.prepare('SELECT * FROM file_stats WHERE file_id = ?').bind(file.token).first();
		expect(stats.download_count).toBe(1);
		expect(stats.bytes_transferred).toBe(content.length);
		const audit = await env.DB.prepare("SELECT details FROM audit_trail WHERE action = 'private_download'").first();
		expect(JSON.parse(audit.details)).toEqual({ bytes: content.length, partial: false });
		expect(JSON.stringify(audit)).not.toContain(agentKey);
		const publicStatus = await request(`/public-status/${file.token}`, { key: null });
		expect((await publicStatus.json()).remainingDownloads).toBe(4);
	});

	it('uses the same key for private upload, frontend links, API links, and the legacy header', async () => {
		const file = await upload({ privateUpload: true });
		for (const link of [file.link, `https://local.test/r/${file.token}`]) {
			const response = await request(byLink(link), { key: null, headers: { 'X-Upload-Token': agentKey } });
			expect(response.status).toBe(200);
			expect(await response.text()).toBe(content);
		}
	});

	it('does not grant access with a code, query key, ordinary JWT, or arbitrary bearer token alone', async () => {
		const file = await upload();
		for (const key of [null, 'wrong-key', user, admin]) {
			const response = await request(byCode(file), { key });
			expect(response.status).toBe(key ? 403 : 401);
		}
		expect((await request(`${byCode(file)}&token=${agentKey}`, { key: null })).status).toBe(401);
		expect((await request('/download/private?code=bad', { key: null })).status).toBe(401);
		expect((await row(file)).downloads).toBe(0);
	});

	it('keeps public pickup and download behind their separate human verification gates', async () => {
		const file = await upload();
		expect(
			(
				await request('/pickup', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ code: file.pickupCode }),
				})
			).status,
		).toBe(400);
		expect((await request(`/r/${file.token}`)).status).toBe(400);
		expect((await row(file)).downloads).toBe(0);
	});

	it('rotates and revokes upload and download together without migrating the existing setting', async () => {
		const file = await upload();
		const replacement = 'replacement-local-transfer-key';
		const change = (token) =>
			request('/admin/private-token', {
				method: 'POST',
				key: admin,
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ token }),
			});
		expect((await change(replacement)).status).toBe(200);
		expect((await request(byCode(file))).status).toBe(403);
		expect((await request('/upload/private', { method: 'POST' })).status).toBe(403);
		const downloaded = await request(byCode(file), { key: replacement });
		expect(await downloaded.text()).toBe(content);
		expect((await change('')).status).toBe(200);
		expect((await request(byCode(file), { key: replacement })).status).toBe(403);
		expect((await request('/upload/private', { method: 'POST', key: replacement })).status).toBe(403);
	});

	it('preserves the existing environment-configured key fallback', async () => {
		const file = await upload();
		await setPrivateUploadToken(env, '');
		const response = await request(byCode(file), { bindings: { ...env, PRIVATE_UPLOAD_TOKEN: agentKey } });
		expect(response.status).toBe(200);
		expect(await response.text()).toBe(content);
	});

	it.each([
		'',
		'?code=bad',
		'?code=IIIIIIII',
		'?code=ABCD2345&code=ZZZZ2345',
		'?code=ABCD2345&link=https://local.test/r/file',
		'?link=not-a-url',
		'?link=https://untrusted.test/r/file',
		'?link=http://localhost:5173.untrusted.test/r/file',
		'?link=http://localhost:5174/r/file',
		'?link=https://user:password@local.test/r/file',
		'?link=https://local.test/public-status/file',
		'?link=https://local.test/r/file/extra',
		'?link=https://local.test/r/%2e%2e%2fsecret',
		'?link=file:///r/file',
		'?link=https://local.test/r/file&link=https://local.test/r/file',
	])('rejects malformed or untrusted selectors without outbound fetching: %s', async (query) => {
		expect((await request(`/download/private${query}`)).status).toBe(400);
	});

	it('bounds link length and returns a non-enumerating error for missing files', async () => {
		expect((await request(byLink(`https://local.test/r/${'a'.repeat(2050)}`))).status).toBe(400);
		expect((await request('/download/private?code=ZZZZ2345')).status).toBe(404);
		expect((await request(byLink('https://local.test/r/nonexistent'))).status).toBe(404);
	});
});

describe('agent download file policies and streaming', () => {
	it('does not charge HEAD requests, including probes carrying a Range header', async () => {
		const file = await upload();
		for (const headers of [{}, { Range: 'bytes=0-4' }]) {
			const response = await request(byCode(file), { method: 'HEAD', headers });
			expect(response.status).toBe(200);
			expect(await response.text()).toBe('');
			expect(response.headers.get('Content-Length')).toBe(String(content.length));
		}
		expect((await row(file)).downloads).toBe(0);
		expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM download_history').first()).n).toBe(0);
	});

	it.each([
		['bytes=0-4', 'hello', 'bytes 0-4/11'],
		['bytes=6-', 'world', 'bytes 6-10/11'],
		['bytes=-5', 'world', 'bytes 6-10/11'],
		['bytes=6-999', 'world', 'bytes 6-10/11'],
	])('streams a valid single range: %s', async (Range, expected, contentRange) => {
		const file = await upload();
		const response = await request(byCode(file), { headers: { Range } });
		expect(response.status).toBe(206);
		expect(response.headers.get('Content-Range')).toBe(contentRange);
		expect(response.headers.get('Content-Length')).toBe(String(expected.length));
		expect(await response.text()).toBe(expected);
		expect((await row(file)).downloads).toBe(1);
	});

	it.each(['bytes=99-', 'bytes=7-4', 'bytes=-0', 'bytes=-', 'bytes=0-1,4-5', 'bytes=x-y', 'bytes=999999999999999999999-'])(
		'rejects invalid ranges without consuming quota: %s',
		async (Range) => {
			const file = await upload();
			const response = await request(byCode(file), { headers: { Range } });
			expect(response.status).toBe(416);
			expect(response.headers.get('Content-Range')).toBe(`bytes */${content.length}`);
			expect((await row(file)).downloads).toBe(0);
		},
	);

	it('honors matching If-Range ETags and returns the full file for stale ones', async () => {
		const file = await upload();
		const head = await request(byCode(file), { method: 'HEAD' });
		const partial = await request(byCode(file), { headers: { Range: 'bytes=0-4', 'If-Range': head.headers.get('ETag') } });
		expect(partial.status).toBe(206);
		expect(await partial.text()).toBe('hello');
		const full = await request(byCode(file), { headers: { Range: 'bytes=0-4', 'If-Range': '"stale-etag"' } });
		expect(full.status).toBe(200);
		expect(await full.text()).toBe(content);
	});

	it.each([
		['expires_at = 1', 410],
		['is_deleted = 1', 404],
		['downloads = max_downloads', 410],
	])('enforces authoritative D1 state even when KV still says the file is active: %s', async (update, status) => {
		const file = await upload();
		await env.DB.prepare(`UPDATE files SET ${update} WHERE id = ?`).bind(file.token).run();
		for (const path of [byCode(file), byLink(file.link)]) {
			expect((await request(path)).status).toBe(status);
			expect((await request(path, { method: 'HEAD' })).status).toBe(status);
		}
	});

	it('does not charge missing R2 objects', async () => {
		const file = await upload();
		await env.MY_BUCKET.delete((await row(file)).key);
		expect((await request(byCode(file))).status).toBe(404);
		expect((await row(file)).downloads).toBe(0);
	});

	it('claims the last download atomically across simultaneous requests', async () => {
		const file = await upload();
		await env.DB.prepare('UPDATE files SET max_downloads = 1 WHERE id = ?').bind(file.token).run();
		const responses = await Promise.all([request(byCode(file)), request(byLink(file.link)), request(byCode(file))]);
		expect(responses.map((response) => response.status).sort()).toEqual([200, 410, 410]);
		const bodies = await Promise.all(responses.map((response) => response.text()));
		expect(bodies.filter((body) => body === content)).toHaveLength(1);
		expect((await row(file)).downloads).toBe(1);
	});

	it('shares the quota with browser downloads instead of creating a separate allowance', async () => {
		const file = await upload();
		await env.DB.prepare('UPDATE files SET max_downloads = 1 WHERE id = ?').bind(file.token).run();
		const response = await request(byCode(file));
		expect(await response.text()).toBe(content);
		fetchMock
			.get('https://challenges.cloudflare.com')
			.intercept({ path: '/turnstile/v0/siteverify', method: 'POST' })
			.reply(200, JSON.stringify({ success: true, action: 'download', hostname: 'localhost', challenge_ts: new Date().toISOString() }), { headers: { 'Content-Type': 'application/json' } });
		expect((await request(`/r/${file.token}`, { headers: { 'X-Turnstile-Token': 'fresh-browser-token' } })).status).toBe(410);
		expect((await row(file)).downloads).toBe(1);
	});

	it('supports unlimited downloads and standards-compatible Unicode filename headers', async () => {
		const name = 'report-\u4e2d\u6587.txt';
		const file = await upload({ unlimited: true, name });
		const response = await request(byCode(file));
		expect(response.headers.get('X-Remaining-Downloads')).toBe('unlimited');
		expect(decodeURIComponent(response.headers.get('X-File-Name'))).toBe(name);
		expect(response.headers.get('Content-Disposition')).toContain("filename*=UTF-8''report-%E4%B8%AD%E6%96%87.txt");
		expect(await response.text()).toBe(content);
		expect((await row(file)).downloads).toBe(1);
	});

	it('limits guessing before credential checks and fails closed on unavailable protection', async () => {
		await env.DB.prepare('INSERT INTO rate_limits (key, count, window_start) VALUES (?, ?, ?)')
			.bind('rl:private-download:ip:192.0.2.21', 60, Date.now())
			.run();
		const response = await request('/download/private?code=ABCD2345', { key: null });
		expect(response.status).toBe(429);
		expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
		const unavailable = await request('/download/private?code=ABCD2345', {
			bindings: {
				...env,
				DB: {
					prepare() {
						throw new Error('simulated D1 outage');
					},
				},
			},
		});
		expect(unavailable.status).toBe(503);
	});

	it('supports authenticated cross-origin HEAD and Range preflights without weakening origins', async () => {
		const response = await request('/download/private', { method: 'OPTIONS', key: null });
		expect(response.status).toBe(204);
		expect(response.headers.get('Access-Control-Allow-Methods')).toContain('HEAD');
		expect(response.headers.get('Access-Control-Allow-Headers')).toContain('If-Range');
		expect(response.headers.get('Access-Control-Allow-Headers')).toContain('X-Upload-Token');
		const file = await upload();
		const untrusted = await request(byCode(file), { method: 'HEAD', headers: { Origin: 'https://untrusted.test' } });
		expect(untrusted.headers.get('Access-Control-Allow-Origin')).toBeNull();
	});

	it.each(['is_deleted = 1', 'expires_at = 1'])('rechecks file policy atomically after the object read: %s', async (update) => {
		const file = await upload();
		const response = await request(byCode(file), {
			bindings: {
				...env,
				MY_BUCKET: {
					async head(key) {
						const object = await env.MY_BUCKET.head(key);
						await env.DB.prepare(`UPDATE files SET ${update} WHERE id = ?`).bind(file.token).run();
						return object;
					},
					get: (...args) => env.MY_BUCKET.get(...args),
				},
			},
		});
		expect(response.status).toBe(410);
		expect((await row(file)).downloads).toBe(0);
	});

	it('does not serve a replaced object using stale size or range metadata', async () => {
		const file = await upload();
		const response = await request(byCode(file), {
			bindings: {
				...env,
				MY_BUCKET: {
					async head(key) {
						const object = await env.MY_BUCKET.head(key);
						await env.MY_BUCKET.put(key, 'replacement');
						return object;
					},
					get: (...args) => env.MY_BUCKET.get(...args),
				},
			},
		});
		expect(response.status).toBe(409);
		expect((await row(file)).downloads).toBe(0);
	});

	it('fails closed when the atomic quota write fails and releases the object stream', async () => {
		const file = await upload();
		const response = await request(byCode(file), {
			bindings: {
				...env,
				DB: {
					prepare(sql) {
						if (/^UPDATE files SET downloads/.test(sql.trim())) throw new Error('simulated quota write outage');
						return env.DB.prepare(sql);
					},
				},
			},
		});
		expect(response.status).toBe(500);
		expect(await response.text()).not.toContain(content);
		expect((await row(file)).downloads).toBe(0);
	});

	it('uses D1 authorization even when the legacy metadata cache cannot be refreshed', async () => {
		const file = await upload();
		const response = await request(byCode(file), {
			bindings: {
				...env,
				TOKENS: {
					get() {
						throw new Error('simulated metadata cache outage');
					},
				},
			},
		});
		expect(response.status).toBe(200);
		expect(await response.text()).toBe(content);
		expect((await row(file)).downloads).toBe(1);
	});

	it('accumulates repeat download statistics rather than losing the first insertion or later updates', async () => {
		const file = await upload();
		for (let i = 0; i < 2; i++) expect(await (await request(byCode(file))).text()).toBe(content);
		const stats = await env.DB.prepare('SELECT * FROM file_stats WHERE file_id = ?').bind(file.token).first();
		expect(stats.download_count).toBe(2);
		expect(stats.bytes_transferred).toBe(content.length * 2);
	});

	it.each(['POST', 'PUT', 'DELETE'])('rejects unsupported methods: %s', async (method) => {
		const response = await request('/download/private?code=ABCD2345', { method });
		expect(response.status).toBe(405);
		expect(response.headers.get('Allow')).toBe('GET, HEAD, OPTIONS');
	});
});
