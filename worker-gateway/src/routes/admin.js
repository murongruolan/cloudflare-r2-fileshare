import { errorResponse, jsonResponse, requireAuth } from '../helpers/auth.js';
import { archiveExpiredFile, getClientIP, logAuditEvent } from '../helpers/audit.js';
import { getSetting } from '../helpers/settings.js';
import { MODES, getCaptchaSettings } from '../helpers/captcha.js';
import { readLimitedJson } from '../helpers/request.js';
import { isPrivateUploadConfigured, setPrivateUploadToken } from '../helpers/privatetoken.js';

async function handleDeleteFile(req, env, token) {
	if (req.method !== 'DELETE') {
		return errorResponse('Method not allowed', 405, req);
	}
	const authUser = await requireAuth(req, env);
	if (!authUser) {
		return errorResponse('Unauthorized', 401, req);
	}
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	try {
		const { results } = await env.DB.prepare(
			`
      SELECT * FROM files WHERE id = ? AND is_deleted = 0
    `,
		)
			.bind(token)
			.all();
		if (results.length === 0) {
			await logAuditEvent(env, {
				userId: authUser.sub,
				action: 'delete_file',
				resourceType: 'file',
				resourceId: token,
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'File not found',
			});
			return errorResponse('File not found', 404, req);
		}
		const fileData = results[0];
		if (authUser.sub !== fileData.owner && authUser.role !== 'admin') {
			await logAuditEvent(env, {
				userId: authUser.sub,
				action: 'delete_file',
				resourceType: 'file',
				resourceId: token,
				ipAddress,
				userAgent,
				success: false,
				errorMessage: 'Access denied - not owner or admin',
			});
			return errorResponse('Forbidden - you can only delete your own files', 403, req);
		}
		const url = new URL(req.url);
		const permanent = url.searchParams.get('permanent') === 'true';
		if (permanent && authUser.role !== 'admin') {
			return errorResponse('Forbidden - only admins can permanently delete files', 403, req);
		}
		if (permanent) {
			await archiveExpiredFile(env, fileData, 'manual_deletion');
			await env.MY_BUCKET.delete(fileData.key);
			await env.TOKENS.delete(`tokens:${token}`);
			await env.DB.prepare(`DELETE FROM files WHERE id = ?`).bind(token).run();
			await logAuditEvent(env, {
				userId: authUser.sub,
				action: 'permanent_delete_file',
				resourceType: 'file',
				resourceId: token,
				ipAddress,
				userAgent,
				details: { filename: fileData.filename, owner: fileData.owner },
				success: true,
			});
			return jsonResponse(
				{
					message: 'File permanently deleted',
					filename: fileData.filename,
				},
				200,
				req,
			);
		} else {
			await env.DB.prepare(
				`
        UPDATE files 
        SET is_deleted = 1, deleted_at = ?, deleted_by = ?
        WHERE id = ?
      `,
			)
				.bind(Date.now(), authUser.sub, token)
				.run();
			await logAuditEvent(env, {
				userId: authUser.sub,
				action: 'soft_delete_file',
				resourceType: 'file',
				resourceId: token,
				ipAddress,
				userAgent,
				details: { filename: fileData.filename, owner: fileData.owner },
				success: true,
			});
			return jsonResponse(
				{
					message: 'File deleted (can be restored by admin)',
					filename: fileData.filename,
				},
				200,
				req,
			);
		}
	} catch (error) {
		console.error('Delete file error:', error);
		await logAuditEvent(env, {
			userId: authUser.sub,
			action: 'delete_file',
			resourceType: 'file',
			resourceId: token,
			ipAddress,
			userAgent,
			success: false,
			errorMessage: error.message,
		});
		return errorResponse('Internal server error', 500, req);
	}
}
async function handleFileStats(req, env, token) {
	if (req.method !== 'GET') {
		return errorResponse('Method not allowed', 405, req);
	}
	const authUser = await requireAuth(req, env);
	if (!authUser) {
		return errorResponse('Unauthorized', 401, req);
	}
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	try {
		const { results: fileResults } = await env.DB.prepare(
			`
      SELECT * FROM files WHERE id = ? AND is_deleted = 0
    `,
		)
			.bind(token)
			.all();
		if (fileResults.length === 0) {
			return errorResponse('File not found', 404, req);
		}
		const fileData = fileResults[0];
		if (authUser.sub !== fileData.owner && authUser.role !== 'admin') {
			return errorResponse('Forbidden - you can only view stats for your own files', 403, req);
		}
		const { results: downloadHistory } = await env.DB.prepare(
			`
      SELECT downloaded_at, ip_address, user_agent, browser_info, user_id, success
      FROM download_history 
      WHERE file_id = ?
      ORDER BY downloaded_at DESC
      LIMIT 100
    `,
		)
			.bind(token)
			.all();
		const { results: statsResults } = await env.DB.prepare(
			`
      SELECT 
        stat_date,
        download_count,
        unique_ips,
        bytes_transferred
      FROM file_stats 
      WHERE file_id = ?
      ORDER BY stat_date DESC
      LIMIT 30
    `,
		)
			.bind(token)
			.all();
		const totalDownloads = downloadHistory.length;
		const uniqueIPs = new Set(downloadHistory.map((d) => d.ip_address)).size;
		const successfulDownloads = downloadHistory.filter((d) => d.success).length;
		const totalBytes = statsResults.reduce((sum, stat) => sum + (stat.bytes_transferred || 0), 0);
		const downloadsByDate = {};
		downloadHistory.forEach((download) => {
			const date = new Date(download.downloaded_at).toISOString().split('T')[0];
			downloadsByDate[date] = (downloadsByDate[date] || 0) + 1;
		});
		const browserStats = {};
		const osStats = {};
		downloadHistory.forEach((download) => {
			if (download.browser_info) {
				try {
					const browserInfo = JSON.parse(download.browser_info);
					browserStats[browserInfo.browser] = (browserStats[browserInfo.browser] || 0) + 1;
					osStats[browserInfo.os] = (osStats[browserInfo.os] || 0) + 1;
				} catch (e) {}
			}
		});
		await logAuditEvent(env, {
			userId: authUser.sub,
			action: 'view_file_stats',
			resourceType: 'file',
			resourceId: token,
			ipAddress,
			userAgent,
			success: true,
		});
		return jsonResponse(
			{
				file: {
					id: fileData.id,
					filename: fileData.filename,
					owner: fileData.owner,
					created_at: fileData.created_at,
					file_size: fileData.file_size,
					mime: fileData.mime,
				},
				stats: {
					totalDownloads,
					uniqueIPs,
					successfulDownloads,
					totalBytes,
					downloadsByDate,
					browserStats,
					osStats,
				},
				recentDownloads: downloadHistory.slice(0, 20).map((d) => ({
					timestamp: d.downloaded_at,
					ip: d.ip_address,
					userAgent: d.user_agent,
					browserInfo: d.browser_info ? JSON.parse(d.browser_info) : null,
					userId: d.user_id,
					success: d.success,
				})),
				dailyStats: statsResults,
			},
			200,
			req,
		);
	} catch (error) {
		console.error('Get file stats error:', error);
		return errorResponse('Internal server error', 500, req);
	}
}
async function handleUserStats(req, env) {
	if (req.method !== 'GET') {
		return errorResponse('Method not allowed', 405, req);
	}
	const authUser = await requireAuth(req, env);
	if (!authUser) {
		return errorResponse('Unauthorized', 401, req);
	}
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	try {
		const { results: userFiles } = await env.DB.prepare(
			`
      SELECT 
        COUNT(CASE WHEN is_deleted = 0 THEN 1 END) as total_files,
        SUM(CASE WHEN is_deleted = 0 THEN downloads ELSE 0 END) as total_downloads,
        SUM(CASE WHEN is_deleted = 0 THEN file_size ELSE 0 END) as total_bytes,
        COUNT(CASE WHEN is_deleted = 1 THEN 1 END) as deleted_files,
        COUNT(CASE WHEN is_deleted = 0 AND expires_at IS NOT NULL AND expires_at < ? THEN 1 END) as expired_files
      FROM files 
      WHERE owner = ?
    `,
		)
			.bind(Date.now(), authUser.sub)
			.all();
		const { results: recentActivity } = await env.DB.prepare(
			`
      SELECT action, timestamp, resource_type, resource_id, success
      FROM audit_trail 
      WHERE user_id = ?
      ORDER BY timestamp DESC
      LIMIT 20
    `,
		)
			.bind(authUser.sub)
			.all();
		const { results: expiredHistory } = await env.DB.prepare(
			`
      SELECT filename, expired_at, total_downloads, expiry_reason
      FROM expired_files_history 
      WHERE owner = ?
      ORDER BY expired_at DESC
      LIMIT 10
    `,
		)
			.bind(authUser.sub)
			.all();
		await logAuditEvent(env, {
			userId: authUser.sub,
			action: 'view_user_stats',
			resourceType: 'user',
			resourceId: authUser.sub,
			ipAddress,
			userAgent,
			success: true,
		});
		return jsonResponse(
			{
				user: {
					username: authUser.sub,
					role: authUser.role,
				},
				stats: userFiles[0] || {},
				recentActivity: recentActivity.map((a) => ({
					action: a.action,
					timestamp: a.timestamp,
					resourceType: a.resource_type,
					resourceId: a.resource_id,
					success: a.success,
				})),
				expiredFiles: expiredHistory.map((f) => ({
					filename: f.filename,
					expiredAt: f.expired_at,
					totalDownloads: f.total_downloads,
					reason: f.expiry_reason,
				})),
			},
			200,
			req,
		);
	} catch (error) {
		console.error('Get user stats error:', error);
		return errorResponse('Internal server error', 500, req);
	}
}
async function handleAuditTrail(req, env) {
	if (req.method !== 'GET') {
		return errorResponse('Method not allowed', 405, req);
	}
	const authUser = await requireAuth(req, env);
	if (!authUser || authUser.role !== 'admin') {
		return errorResponse('Forbidden - admin access required', 403, req);
	}
	const url = new URL(req.url);
	const page = parseInt(url.searchParams.get('page') || '1');
	const limit = Math.min(parseInt(url.searchParams.get('limit') || '50'), 200);
	const action = url.searchParams.get('action');
	const userId = url.searchParams.get('user');
	const offset = (page - 1) * limit;
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	try {
		let query = `
      SELECT id, timestamp, user_id, action, resource_type, resource_id,
             ip_address, user_agent, details, success, error_message
      FROM audit_trail
    `;
		const params = [];
		const conditions = [];
		if (action) {
			conditions.push('action = ?');
			params.push(action);
		}
		if (userId) {
			conditions.push('user_id = ?');
			params.push(userId);
		}
		if (conditions.length > 0) {
			query += ' WHERE ' + conditions.join(' AND ');
		}
		query += ' ORDER BY timestamp DESC LIMIT ? OFFSET ?';
		params.push(limit, offset);
		const { results } = await env.DB.prepare(query)
			.bind(...params)
			.all();
		let countQuery = 'SELECT COUNT(*) as total FROM audit_trail';
		const countParams = [];
		if (conditions.length > 0) {
			countQuery += ' WHERE ' + conditions.join(' AND ');
			if (action) countParams.push(action);
			if (userId) countParams.push(userId);
		}
		const { results: countResults } = await env.DB.prepare(countQuery)
			.bind(...countParams)
			.all();
		const total = countResults[0].total;
		await logAuditEvent(env, {
			userId: authUser.sub,
			action: 'view_audit_trail',
			resourceType: 'system',
			resourceId: 'audit_trail',
			ipAddress,
			userAgent,
			details: { page, limit, filters: { action, userId } },
			success: true,
		});
		return jsonResponse({
			auditEvents: results.map((event) => ({
				id: event.id,
				timestamp: event.timestamp,
				userId: event.user_id,
				action: event.action,
				resourceType: event.resource_type,
				resourceId: event.resource_id,
				ipAddress: event.ip_address,
				userAgent: event.user_agent,
				details: event.details ? JSON.parse(event.details) : null,
				success: event.success,
				errorMessage: event.error_message,
			})),
			pagination: {
				page,
				limit,
				total,
				totalPages: Math.ceil(total / limit),
			},
		});
	} catch (error) {
		console.error('Get audit trail error:', error);
		return errorResponse('Internal server error', 500, req);
	}
}
async function handleRestoreFile(req, env, token) {
	if (req.method !== 'POST') {
		return errorResponse('Method not allowed', 405, req);
	}
	const authUser = await requireAuth(req, env);
	if (!authUser || authUser.role !== 'admin') {
		return errorResponse('Forbidden - admin access required', 403, req);
	}
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	try {
		const { results } = await env.DB.prepare(
			`
      SELECT * FROM files WHERE id = ? AND is_deleted = 1
    `,
		)
			.bind(token)
			.all();
		if (results.length === 0) {
			return errorResponse('Deleted file not found', 404, req);
		}
		const fileData = results[0];
		await env.DB.prepare(
			`
      UPDATE files 
      SET is_deleted = 0, deleted_at = NULL, deleted_by = NULL
      WHERE id = ?
    `,
		)
			.bind(token)
			.run();
		await logAuditEvent(env, {
			userId: authUser.sub,
			action: 'restore_file',
			resourceType: 'file',
			resourceId: token,
			ipAddress,
			userAgent,
			details: { filename: fileData.filename, owner: fileData.owner },
			success: true,
		});
		return jsonResponse(
			{
				message: 'File restored successfully',
				filename: fileData.filename,
			},
			200,
			req,
		);
	} catch (error) {
		console.error('Restore file error:', error);
		return errorResponse('Internal server error', 500, req);
	}
}
async function handleGetSettings(req, env) {
	if (req.method !== 'GET') {
		return errorResponse('Method not allowed', 405, req);
	}
	const authUser = await requireAuth(req, env);
	if (!authUser || authUser.role !== 'admin') {
		return errorResponse('Forbidden - admin access required', 403, req);
	}
	const registrationEnabled = (await getSetting(env, 'registration_enabled', 'true')) !== 'false';
	return jsonResponse({ registration_enabled: registrationEnabled ? 'true' : 'false', ...await getCaptchaSettings(env, req) }, 200, req);
}
async function handleUpdateSettings(req, env) {
	if (req.method !== 'POST') {
		return errorResponse('Method not allowed', 405, req);
	}
	const authUser = await requireAuth(req, env);
	if (!authUser || authUser.role !== 'admin') {
		return errorResponse('Forbidden - admin access required', 403, req);
	}
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	try {
		const body = await readLimitedJson(req);
		const keys = Object.keys(body);
		if (!keys.length || keys.some((key) => !['registration_enabled', 'captcha_mode'].includes(key))) {
			return errorResponse('Invalid settings fields', 400, req, env);
		}
		if (Object.hasOwn(body, 'registration_enabled') && !['true', 'false'].includes(body.registration_enabled)) {
			return errorResponse("registration_enabled must be 'true' or 'false'", 400, req, env);
		}
		if (Object.hasOwn(body, 'captcha_mode')) {
			if (!MODES.includes(body.captcha_mode)) return errorResponse('Invalid verification mode', 400, req, env);
			const { captcha_configured: available } = await getCaptchaSettings(env, req);
			const needed = body.captcha_mode === 'auto' ? ['turnstile', 'captchala'] : [body.captcha_mode];
			if (needed.some((provider) => !available[provider])) {
				return errorResponse('Configure the selected verification providers before enabling this mode.', 400, req, env);
			}
		}
		await env.DB.batch(keys.map((key) => env.DB.prepare(
			`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
			 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
		).bind(key, body[key], Date.now())));
		await logAuditEvent(env, {
			userId: authUser.sub,
			action: 'update_settings',
			resourceType: 'system',
			resourceId: keys.join(','),
			ipAddress,
			userAgent,
			details: body,
			success: true,
		});
		return jsonResponse(body, 200, req);
	} catch (error) {
		if (error.status) return errorResponse(error.message, error.status, req, env);
		console.error('Update settings error:', error);
		return errorResponse('Failed to update settings', 500, req);
	}
}
async function handleGetPrivateToken(req, env) {
	if (req.method !== 'GET') {
		return errorResponse('Method not allowed', 405, req);
	}
	const authUser = await requireAuth(req, env);
	if (!authUser || authUser.role !== 'admin') {
		return errorResponse('Forbidden - admin access required', 403, req);
	}
	const configured = await isPrivateUploadConfigured(env);
	return jsonResponse({ configured }, 200, req);
}
async function handleSetPrivateToken(req, env) {
	if (req.method !== 'POST') {
		return errorResponse('Method not allowed', 405, req);
	}
	const authUser = await requireAuth(req, env);
	if (!authUser || authUser.role !== 'admin') {
		return errorResponse('Forbidden - admin access required', 403, req);
	}
	const ipAddress = getClientIP(req);
	const userAgent = req.headers.get('User-Agent') || 'unknown';
	try {
		const body = await req.json();
		const token = body.token;
		if (typeof token === 'string' && token === '') {
			await setPrivateUploadToken(env, '');
			await logAuditEvent(env, {
				userId: authUser.sub,
				action: 'clear_private_upload_token',
				resourceType: 'system',
				resourceId: 'private_upload_token',
				ipAddress,
				userAgent,
				success: true,
			});
			return jsonResponse({ ok: true, configured: await isPrivateUploadConfigured(env) }, 200, req);
		}
		if (typeof token !== 'string' || token.length < 16 || token.length > 256) {
			return errorResponse('token must be a string between 16 and 256 characters', 400, req);
		}
		await setPrivateUploadToken(env, token);
		await logAuditEvent(env, {
			userId: authUser.sub,
			action: 'set_private_upload_token',
			resourceType: 'system',
			resourceId: 'private_upload_token',
			ipAddress,
			userAgent,
			success: true,
		});
		return jsonResponse({ ok: true, configured: true }, 200, req);
	} catch (error) {
		console.error('Set private token error:', error);
		return errorResponse('Failed to set private token', 500, req);
	}
}

export {
	handleAuditTrail,
	handleDeleteFile,
	handleFileStats,
	handleGetPrivateToken,
	handleGetSettings,
	handleRestoreFile,
	handleSetPrivateToken,
	handleUpdateSettings,
	handleUserStats,
};
