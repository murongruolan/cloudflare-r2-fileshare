async function readLimitedJson(message, maxBytes = 8192) {
	const declared = message.headers.get('Content-Length');
	if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
		throw Object.assign(new Error('Request body is too large'), { status: 413 });
	}
	if (message.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
		throw Object.assign(new Error('Expected application/json'), { status: 415 });
	}
	const reader = message.body?.getReader();
	if (!reader) throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
	const chunks = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) {
				await reader.cancel();
				throw Object.assign(new Error('Request body is too large'), { status: 413 });
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
		if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
		return data;
	} catch {
		throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
	}
}

export { readLimitedJson };
