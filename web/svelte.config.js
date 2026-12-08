import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	// Consult https://kit.svelte.dev/docs/integrations#preprocessors
	// for more information about preprocessors
	preprocess: vitePreprocess(),

	kit: {
		// @sveltejs/adapter-node builds a standalone Node server (`node build`),
		// which is what web/Dockerfile runs.
		adapter: adapter(),

		// Bump the build version so an already-open client can notice a new
		// deploy and reload (see the `updated` subscription in +layout.svelte).
		version: {
			pollInterval: 60_000
		},

		// This app has no cookies: the session is a bearer token read from
		// localStorage and sent in an Authorization header, which a cross-site
		// page cannot attach. The origin check protects nothing here, so every
		// origin is trusted (`['*']` is Kit's replacement for the removed
		// `checkOrigin: false`).
		csrf: { trustedOrigins: ['*'] }
	}
};

export default config;
