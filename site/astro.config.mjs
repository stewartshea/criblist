// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import sitemap from '@astrojs/sitemap';
import mdx from '@astrojs/mdx';
import { satteri } from '@astrojs/markdown-satteri';

import { REPO, SITE_BASE, SIBLING_SITE_URL } from './src/site.config.ts';
import { baseRelativeLinks } from './src/satteri-base-links.mjs';

/**
 * The repository is `stewartshea/criblist`, so GitHub Pages serves it as a
 * **project** site at `stewartshea.github.io/criblist` and every asset needs
 * the `/criblist` prefix. Override `SITE_BASE` (and `SITE_URL`) to publish the
 * same build as a user site at `stewartshea.github.io` or from a custom domain
 * without touching this file. `SITE_BASE` itself is defined in
 * `src/site.config.ts` so page content can build base-prefixed URLs from the
 * same single source.
 */
const ORIGIN =
	process.env.SITE_URL ??
	`https://${REPO.split('/')[0]}.github.io${SITE_BASE === '/' ? '' : SITE_BASE}`;

/**
 * Site-wide structured data (JSON-LD). Answer engines and agents read this to
 * place the project without parsing prose: what it is, that it is free and open
 * source, and where the source lives. Injected on every page by Starlight's
 * `head` option below.
 */
const STRUCTURED_DATA = JSON.stringify({
	'@context': 'https://schema.org',
	'@type': 'SoftwareApplication',
	name: 'CribList',
	applicationCategory: 'ProductivityApplication',
	operatingSystem: 'Docker, Linux, macOS',
	description:
		'Simple daily lists and visual project boards for home and family — private when you want it, shared when you need it. Use My CribList, hosted in Canada, or run it yourself.',
	url: 'https://www.criblist.ca',
	license: 'https://www.apache.org/licenses/LICENSE-2.0',
	isAccessibleForFree: true,
	offers: { '@type': 'Offer', price: '0', priceCurrency: 'CAD' },
	codeRepository: `https://github.com/${REPO}`,
	sameAs: [`https://github.com/${REPO}`],
});

export default defineConfig({
	site: ORIGIN,
	base: SITE_BASE,
	trailingSlash: 'ignore',
	markdown: {
		processor: satteri({ hastPlugins: [baseRelativeLinks(SITE_BASE)] }),
	},
	integrations: [
		starlight({
			title: 'CribList',
			description:
				'Simple daily lists and visual project boards for home and family — private when you want it, shared when you need it. Free on My CribList (hosted in Canada) or run it yourself.',
			logo: {
				light: './src/assets/crest.svg',
				dark: './src/assets/crest-dark.svg',
				alt: 'CribList',
			},
			customCss: ['./src/styles/global.css'],
			head: [
				// Structured data for answer engines and agents — see STRUCTURED_DATA above.
				{ tag: 'script', attrs: { type: 'application/ld+json' }, content: STRUCTURED_DATA },
			],
			components: {
				// Starlight's icon set has no Ko-fi mark, so the social row is
				// overridden to draw one for any link pointing at ko-fi.com.
				SocialIcons: './src/components/SocialIcons.astro',
				// The landing page is deliberately bare above the fold — no
				// title, no buttons. That means overriding Starlight's hero for
				// just the tagline (see Hero.astro).
				Hero: './src/components/Hero.astro',
			},
			social: [
				{ icon: 'github', label: 'GitHub', href: `https://github.com/${REPO}` },
				{ icon: 'discord', label: 'Discord', href: 'https://discord.gg/3jHqNgrxWF' },
				{
					icon: 'heart',
					label: 'Sponsor on Ko-fi',
					href: 'https://ko-fi.com/sheastewart0494',
				},
			],
			// Starlight appends the entry path relative to the *project root*
			// (`src/content/docs/<slug>`), not relative to the docs collection, so
			// `baseUrl` has to stop at `site/`. Ending it at `src/content/docs/`
			// duplicates that segment in every page's "Edit page" link.
			editLink: {
				baseUrl: `https://github.com/${REPO}/edit/main/site/`,
			},
			sidebar: [
				{
					label: 'Start here',
					items: [
						{ label: 'Overview', slug: 'index' },
						{ label: 'Features', slug: 'features' },
						{ label: 'Self-hosting', slug: 'self-host' },
						{ label: 'My CribList (hosted)', slug: 'my-criblist' },
						{ label: 'Privacy policy', slug: 'privacy' },
						{ label: 'Installation', slug: 'getting-started/installation' },
						{ label: 'First run', slug: 'getting-started/first-run' },
					],
				},
				{
					label: 'Guides',
					items: [
						{ label: 'User guide', slug: 'guides/user-guide' },
						{ label: 'Calendars', slug: 'guides/calendars' },
						{ label: 'Backup & restore', slug: 'guides/backup-and-restore' },
						{ label: 'Reverse proxy & TLS', slug: 'guides/reverse-proxy-and-tls' },
						{ label: 'Kubernetes', slug: 'guides/kubernetes' },
					],
				},
				{
					label: 'Reference',
					items: [
						{ label: 'Configuration', slug: 'reference/configuration' },
						{ label: 'Architecture', slug: 'reference/architecture' },
						{ label: 'Security model', slug: 'reference/security' },
						{ label: 'Agent access (MCP)', slug: 'reference/agent-access' },
						{ label: 'Containers & volumes', slug: 'reference/containers' },
					],
				},
				{
					label: 'Project',
					items: [
						{ label: 'Roadmap', slug: 'project/roadmap' },
						{ label: "What's new", slug: 'whats-new' },
						{ label: 'Contributing', slug: 'project/contributing' },
					],
				},
				{
					label: 'Related apps',
					items: [
						{
							label: 'CribTracker (Family & home care)',
							link: SIBLING_SITE_URL,
							attrs: { target: '_blank', rel: 'noopener' },
						},
					],
				},
			],
		}),
		mdx(),
		sitemap(),
	],
});
