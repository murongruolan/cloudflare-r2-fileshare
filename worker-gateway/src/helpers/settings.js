async function getSetting(env, key, defaultValue = null) {
	try {
		const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
		if (!row) return defaultValue;
		return row.value;
	} catch (error) {
		console.error(`Failed to read setting "${key}":`, error);
		throw error;
	}
}
async function setSetting(env, key, value) {
	const now = Date.now();
	await env.DB.prepare(
		`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
	)
		.bind(key, String(value), now)
		.run();
	return value;
}

export { getSetting, setSetting };
