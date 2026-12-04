import { addCorsHeaders, errorResponse } from '../helpers/auth.js';
import { getClientIP, logAuditEvent, recordDownloadHistory, updateFileStats } from '../helpers/audit.js';
import { getPrivateUploadToken, verifyPrivateUploadToken } from '../helpers/privatetoken.js';
import { enforceRateLimit } from '../helpers/ratelimit.js';

function parseFileSelector(url, env) {
	const codes = url.searchParams.getAll('code');
	const links = url.searchParams.getAll('link');
	if (codes.length + links.length !== 1) return null;
	if (codes.length) {
		const code = codes[0].trim().toUpperCase();
		return /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/.test(code) ? { code } : null;
	}
	if (links[0].length > 2048) return null;
	try {
		const link = new URL(links[0]);
		const origins = new Set([url.origin]);
		if (env.FRONTEND_URL) origins.add(new URL(env.FRONTEND_URL).origin);
		if (!['http:', 'https:'].includes(link.protocol) || !origins.has(link.origin) || link.username || link.password) return null;
		const match = /^\/r\/([a-zA-Z0-9_-]{1,128})\/?$/.exec(link.pathname);
		return match ? { id: match[1] } : null;
	} catch {
		return null;
	}
}

function parseRange(value, size) {
	const match = /^bytes=(\d*)-(\d*)$/.exec(value);
	if (!match || (!match[1] && !match[2]) || size <= 0) return null;
	if (!match[1]) {
		const suffix = Number(match[2]);
		if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
		const length = Math.min(suffix, size);
		return { offset: size - length, length };
	}
	const start = Number(match[1]);
	const end = match[2] ? Number(match[2]) : size - 1;
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
	return { offset: start, length: Math.min(end, size - 1) - start + 1 };
}

function downloadHeaders(file, object, remaining, range) {
	const fallback = file.filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
	const encoded = encodeURIComponent(file.filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
	const headers = new Headers({
		'Content-Type': file.mime || 'application/octet-stream',
		'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
		'Content-Length': String(range ? range.length : object.size),
		'Accept-Ranges': 'bytes',
		ETag: object.httpEtag,
		'Cache-Control': 'private, no-store',
		'X-Content-Type-Options': 'nosniff',
		'X-Robots-Tag': 'noindex, nofollow, noarchive',
		'Referrer-Policy': 'no-referrer',
		'X-File-Name': encodeURIComponent(file.filename),
		'X-File-Size': String(object.size),
		'X-Remaining-Downloads': remaining,
	});
	if (range) headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
	return headers;
}

async function handlePrivateDownload(req, env) {
	if (!['GET', 'HEAD'].includes(req.method)) {
		const response = errorResponse('Method not allowed', 405, req);
		response.headers.set('Allow', 'GET, HEAD, OPTIONS');
		return response;
	}
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	const limit = await enforceRateLimit(env, `rl:private-download:ip:${ipAddress}`, 60, 60 * 1000, req);
	if (limit) return limit;
	// Reuse the existing managed hash/environment key and both supported key headers.
	const key = getPrivateUploadToken(req);
	if (!key || !(await verifyPrivateUploadToken(env, key))) {
		await logAuditEvent(env, {
			action: 'private_download_auth',
			resourceType: 'system',
			ipAddress,
			userAgent,
			success: false,
			errorMessage: key ? 'Invalid agent key' : 'Missing agent key',
		});
		return errorResponse(key ? 'Invalid agent key' : 'Missing agent key', key ? 403 : 401, req);
	}
	const selector = parseFileSelector(new URL(req.url), env);
	if (!selector) return errorResponse('Provide exactly one valid pickup code or site share link', 400, req);
	const file = await env.DB.prepare(`SELECT * FROM files WHERE ${selector.code ? 'pickup_code' : 'id'} = ?`)
		.bind(selector.code || selector.id)
		.first();
	if (!file || file.is_deleted) return errorResponse('File not found', 404, req);
	if (file.expires_at && file.expires_at <= Date.now()) return errorResponse('File expired', 410, req);
	if (!file.unlimited && (file.max_downloads === null || file.downloads >= file.max_downloads)) {
		return errorResponse('Download limit reached', 410, req);
	}
	const object = await env.MY_BUCKET.head(file.key);
	if (!object) return errorResponse('File not found in storage', 404, req);
	let range;
	const rangeHeader = req.method === 'GET' && req.headers.get('Range');
	const ifRange = req.headers.get('If-Range');
	if (rangeHeader && (!ifRange || ifRange === object.httpEtag)) {
		range = parseRange(rangeHeader, object.size);
		if (!range) {
			const response = errorResponse('Range not satisfiable', 416, req);
			response.headers.set('Content-Range', `bytes */${object.size}`);
			return response;
		}
	}
	const remaining = () => (file.unlimited ? 'unlimited' : String(Math.max(0, file.max_downloads - file.downloads)));
	if (req.method === 'HEAD') {
		return addCorsHeaders(new Response(null, { headers: downloadHeaders(file, object, remaining()) }), req, env);
	}
	// Use the checked object's ETag so a replaced object cannot produce mismatched ranges.
	const body = await env.MY_BUCKET.get(file.key, {
		onlyIf: { etagMatches: object.etag },
		...(range ? { range } : {}),
	});
	if (!body) return errorResponse('File not found in storage', 404, req);
	if (!('body' in body)) return errorResponse('File changed. Please retry.', 409, req);
	let claimed;
	try {
		// D1 is authoritative. Public downloads consume this same counter.
		claimed = await env.DB.prepare(
			`UPDATE files SET downloads = downloads + 1
			 WHERE id = ? AND is_deleted = 0 AND (expires_at IS NULL OR expires_at > ?)
			 AND (unlimited = 1 OR downloads < max_downloads) RETURNING downloads`,
		)
			.bind(file.id, Date.now())
			.first();
	} catch (error) {
		await body.body.cancel();
		throw error;
	}
	if (!claimed) {
		await body.body.cancel();
		return errorResponse('File expired, deleted, or download limit reached', 410, req);
	}
	file.downloads = claimed.downloads;
	// Keep legacy browser status metadata in sync; authorization never depends on this cache.
	try {
		const meta = await env.TOKENS.get(`tokens:${file.id}`, 'json');
		if (meta) await env.TOKENS.put(`tokens:${file.id}`, JSON.stringify({ ...meta, downloads: file.downloads }));
	} catch {
		console.error('Unable to refresh download metadata cache');
	}
	const bytes = range ? range.length : object.size;
	await recordDownloadHistory(env, { fileId: file.id, ipAddress, userAgent, bytesDownloaded: bytes });
	await updateFileStats(env, file.id, bytes);
	await logAuditEvent(env, {
		action: 'private_download',
		resourceType: 'file',
		resourceId: file.id,
		ipAddress,
		userAgent,
		details: { bytes, partial: !!range },
	});
	return addCorsHeaders(
		new Response(body.body, {
			status: range ? 206 : 200,
			headers: downloadHeaders(file, object, remaining(), range),
		}),
		req,
		env,
	);
}

export { handlePrivateDownload };
