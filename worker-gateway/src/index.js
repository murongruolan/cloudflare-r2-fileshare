import { handleCorsPrelight, jsonResponse, requireAuth, setRequestEnv } from './helpers/auth.js';
import { handleLogin, handleProfile, handleRegister } from './routes/auth.js';
import {
	handleBulkDelete,
	handleDownload,
	handleFileStatus,
	handleGeneratePreview,
	handleGetUploadLimits,
	handleMyFiles,
	handlePickup,
	handlePreview,
	handlePrivateUpload,
	handlePublicFileStatus,
	handleUpload,
} from './routes/files.js';
import {
	handleAuditTrail,
	handleDeleteFile,
	handleFileStats,
	handleGetPrivateToken,
	handleGetSettings,
	handleRestoreFile,
	handleSetPrivateToken,
	handleUpdateSettings,
	handleUserStats,
} from './routes/admin.js';
import { cleanupExpiredFiles } from './helpers/cleanup.js';
import { getSetting } from './helpers/settings.js';
import { handlePrivateDownload } from './routes/agent.js';
import { handleCaptchaConfig } from './helpers/captcha.js';

function createRouter() {
	return {
		async handleRequest(req, env) {
			const url = new URL(req.url);
			const path = url.pathname;
			setRequestEnv(req, env);
			if (req.method === 'OPTIONS') {
				return handleCorsPrelight(req, env);
			}
			if (!env.JWT_SECRET || typeof env.JWT_SECRET !== 'string' || env.JWT_SECRET.length < 32) {
				console.error('FATAL: JWT_SECRET is missing or too weak (need >= 32 chars). Set it via `wrangler secret put JWT_SECRET`.');
				return jsonResponse({ error: 'Server authentication is not configured' }, 500, req);
			}
			try {
				if (path === '/captcha/config') return await handleCaptchaConfig(req, env);
				if (path === '/auth/register') {
					return await handleRegister(req, env);
				}
				if (path === '/auth/login') {
					return await handleLogin(req, env);
				}
				if (path === '/me') {
					return await handleProfile(req, env);
				}
				if (path === '/upload') {
					return await handleUpload(req, env);
				}
				if (path === '/upload/private') {
					return await handlePrivateUpload(req, env);
				}
				if (path === '/download/private') {
					return await handlePrivateDownload(req, env);
				}
				if (path === '/myfiles') {
					return await handleMyFiles(req, env);
				}
				if (path === '/upload-limits') {
					return await handleGetUploadLimits(req, env);
				}
				if (path === '/pickup') {
					return await handlePickup(req, env);
				}
				if (path === '/files/bulk-delete') {
					return await handleBulkDelete(req, env);
				}
				if (path === '/user/stats') {
					return await handleUserStats(req, env);
				}
				if (path === '/admin/audit') {
					return await handleAuditTrail(req, env);
				}
				if (path.startsWith('/admin/restore/')) {
					const token = path.split('/').pop();
					return await handleRestoreFile(req, env, token);
				}
				if (path.startsWith('/delete/')) {
					const token = path.split('/').pop();
					return await handleDeleteFile(req, env, token);
				}
				if (path.startsWith('/stats/')) {
					const token = path.split('/').pop();
					return await handleFileStats(req, env, token);
				}
				if (path.startsWith('/r/')) {
					const token = path.split('/').pop();
					return await handleDownload(req, env, token);
				}
				if (path.startsWith('/public-status/')) {
					const token = path.split('/').pop();
					return await handlePublicFileStatus(req, env, token);
				}
				if (path.startsWith('/status/')) {
					const token = path.split('/').pop();
					return await handleFileStatus(req, env, token);
				}
				if (path.startsWith('/generate-preview/')) {
					const token = path.split('/').pop();
					return await handleGeneratePreview(req, env, token);
				}
				if (path.startsWith('/preview/')) {
					const pathParts = path.split('/');
					if (pathParts.length >= 4) {
						const token = pathParts[2];
						const previewToken = pathParts[3];
						return await handlePreview(req, env, token, previewToken);
					}
					return jsonResponse({ error: 'Invalid preview URL format' }, 400, req);
				}
				if (path === '/debug/cleanup') {
					const debugUser = await requireAuth(req, env);
					if (!debugUser || debugUser.role !== 'admin') {
						return jsonResponse({ error: 'Forbidden - admin access required' }, 403, req);
					}
					if (req.method === 'POST') {
						const result = await cleanupExpiredFiles(env);
						return jsonResponse({ message: 'Cleanup triggered manually', result }, 200, req);
					} else {
						const { results } = await env.DB.prepare(
							`SELECT id, filename, expires_at, created_at 
							 FROM files 
							 WHERE expires_at IS NOT NULL AND expires_at < ? AND is_deleted = 0
							 LIMIT 10`,
						)
							.bind(Date.now())
							.all();
						return jsonResponse(
							{
								message: 'Cleanup debug info',
								currentTime: Date.now(),
								expiredFiles: results,
								cronSchedule: '0 * * * * (every hour at minute 0)',
							},
							200,
							req,
						);
					}
				}
				if (path === '/admin/settings') {
					if (req.method === 'GET') return await handleGetSettings(req, env);
					if (req.method === 'POST') return await handleUpdateSettings(req, env);
					return jsonResponse({ error: 'Method not allowed' }, 405, req);
				}
				if (path === '/admin/private-token') {
					if (req.method === 'GET') return await handleGetPrivateToken(req, env);
					if (req.method === 'POST') return await handleSetPrivateToken(req, env);
					return jsonResponse({ error: 'Method not allowed' }, 405, req);
				}
				if (path === '/public-config') {
					if (req.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405, req);
					const registrationEnabled = (await getSetting(env, 'registration_enabled', 'true')) !== 'false';
					return jsonResponse({ registrationEnabled }, 200, req);
				}
				return jsonResponse({ message: 'File Gateway API is running' }, 200, req);
			} catch (error) {
				console.error('Request error:', error);
				return jsonResponse({ error: 'Internal server error' }, 500, req);
			}
		},
	};
}
var index_default = {
	async scheduled(event, env, ctx) {
		console.log('Running scheduled cleanup job...', {
			scheduledTime: event.scheduledTime,
			currentTime: Date.now(),
			cron: event.cron,
		});
		ctx.waitUntil(
			(async () => {
				const result = await cleanupExpiredFiles(env);
				console.log('Cleanup result:', result);
			})(),
		);
	},
	async fetch(req, env) {
		const router = createRouter();
		return await router.handleRequest(req, env);
	},
};

export { createRouter };
export default index_default;
