import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
	// Comma-separated list of hostnames the dev server is allowed to respond
	// to (e.g. a public domain fronting it through a reverse proxy).
	// "localhost" and bare IP addresses are always allowed by Vite, so this
	// only needs the extra Host headers that arrive in production.
	const rawHosts = loadEnv(mode, process.cwd(), '').ALLOWED_HOSTS;
	const allowedHosts = rawHosts
		? rawHosts.split(',').map((h) => h.trim()).filter(Boolean)
		: ['localhost'];

	// Where the dev server forwards /api/* and /mcp. In the single-pod
	// deployment the api container shares the pod loopback, so localhost works
	// there. Docker Compose needs the api service name instead (set via
	// API_PROXY_TARGET).
	const apiProxyTarget = process.env.API_PROXY_TARGET || 'http://localhost:3010';

	return {
		plugins: [sveltekit()],
		// Vitest runs the unit tests that live beside the code they cover.
		test: {
			include: ['src/**/*.test.ts']
		},
		server: {
			// 3011 keeps the web dev server out of the API's way (default 3010).
			port: 3011,
			allowedHosts,
			proxy: {
				'/api': {
					target: apiProxyTarget,
					changeOrigin: true
				},
				'/mcp': {
					target: apiProxyTarget,
					changeOrigin: true
				}
			}
		},
		envPrefix: 'PUBLIC_'
	};
});
