import type { Handle } from '@sveltejs/kit';

const API_TARGET = (process.env.API_PROXY_TARGET || 'http://localhost:3010').replace(/\/+$/, '');

const HOP_BY_HOP = new Set([
	'host',
	'connection',
	'keep-alive',
	'proxy-authenticate',
	'proxy-authorization',
	'te',
	'trailer',
	'transfer-encoding',
	'upgrade'
]);

const STRIP_FROM_RESPONSE = new Set([
	'content-encoding',
	'content-length',
	'transfer-encoding',
	'connection'
]);

/**
 * Same-origin proxy for the app's `/api/*` REST surface and the `/mcp` agent
 * tool server. The web server forwards to the api service so the browser (and
 * a locally-run agent) only ever talks to the host the app is reached on (no
 * CORS, no second origin).
 */
export const handle: Handle = async ({ event, resolve }) => {
	const { pathname, search } = event.url;
	const isMcp = pathname === '/mcp';
	if (!pathname.startsWith('/api/') && !isMcp) return resolve(event);

	const headers = new Headers();
	for (const [key, value] of event.request.headers) {
		if (!HOP_BY_HOP.has(key.toLowerCase())) headers.set(key, value);
	}

	const method = event.request.method;
	const hasBody = method !== 'GET' && method !== 'HEAD';

	const init: RequestInit & { duplex?: 'half' } = { method, headers };
	if (hasBody) {
		init.body = event.request.body;
		init.duplex = 'half';
	}

	let upstream: Response;
	try {
		upstream = await fetch(`${API_TARGET}${pathname}${search}`, init);
	} catch {
		return new Response(JSON.stringify({ error: 'API unreachable' }), {
			status: 502,
			headers: { 'content-type': 'application/json' }
		});
	}

	const responseHeaders = new Headers();
	for (const [key, value] of upstream.headers) {
		if (!STRIP_FROM_RESPONSE.has(key.toLowerCase())) responseHeaders.set(key, value);
	}

	return new Response(upstream.body, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: responseHeaders
	});
};
