/**
 * Single source of truth for the URLs the site chrome and the funding panels
 * read, so those are edited in one place rather than in `astro.config.mjs` and
 * the MDX that renders them. A channel left without a URL renders as a visibly
 * inactive control rather than a dead link, so a half-configured deploy never
 * ships a 404 to a supporter.
 *
 * Docs *prose* still spells out `github.com/stewartshea/...` literally; those
 * are copy, not chrome, and are not wired through here.
 */

export const REPO = 'stewartshea/criblist';
export const REPO_URL = `https://github.com/${REPO}`;
export const ISSUES_URL = `${REPO_URL}/issues`;
export const NEW_ISSUE_URL = `${REPO_URL}/issues/new`;
export const DISCUSSIONS_URL = `${REPO_URL}/discussions`;
export const SECURITY_ADVISORY_URL = `${REPO_URL}/security/advisories/new`;
export const IMAGES_URL = 'https://github.com/stewartshea/criblist/pkgs/container/criblist';

/**
 * CribList's sibling app. CribTracker is the care log (feeds, diapers, sleep,
 * growth, inventory, home maintenance); CribList is the list and board app.
 * They share a design language and an encryption model and are built to run
 * side by side, so the site links across to it wherever that helps.
 */
export const SIBLING_REPO = 'stewartshea/cribtracker';
export const SIBLING_REPO_URL = `https://github.com/${SIBLING_REPO}`;
export const SIBLING_SITE_URL = 'https://www.cribtracker.ca';

/**
 * The hosted option, for people who would rather not run Docker. It is the
 * same Apache-2.0 codebase as a self-hosted install — no feature is withheld
 * from either side — run for you in Canada, and it is free to use.
 */
export const HOSTED_URL = 'https://my.criblist.ca';

/**
 * The path the site is served under — `/criblist` for the GitHub Pages project
 * site, `/` for a user site or custom domain. Owned here so `astro.config.mjs`
 * and page content resolve the prefix from one place.
 */
export const SITE_BASE = process.env.SITE_BASE ?? '/criblist';

/**
 * Build a base-prefixed URL for a docs route.
 *
 * Prefer markdown links (`[text](../self-host/)`) — those are always safe, and
 * the mechanism differs by extension:
 *
 * - In `.md`, `satteri-base-links.mjs` rewrites them at build time.
 * - In `.mdx` the hast plugin never runs, but Astro's own MDX pipeline resolves
 *   relative markdown links and `base` is applied to the result.
 *
 * An `href` written as an attribute in a raw HTML block is rewritten by neither
 * path, in either extension: in `.md` a raw HTML block is not parsed as
 * markdown, and in `.mdx` the plugin is absent. Those need `withBase` by hand
 * and silently rot to a 404 if the file moves, so prefer markdown links.
 *
 * @param route Route relative to the docs root, with or without a leading slash.
 */
export const withBase = (route: string): string => {
	const prefix = SITE_BASE.replace(/\/$/, '');
	const path = route.replace(/^\//, '');
	return path === '' ? `${prefix}/` : `${prefix}/${path}`;
};

/**
 * Funding channels, in priority order. CribList shares CribTracker's funding:
 * GitHub Sponsors first (recurring, no extra account, no platform fee on
 * sponsorship from a personal account), then Ko-fi for a one-time tip.
 */
export const funding = {
	githubSponsors: 'https://github.com/sponsors/stewartshea',
	kofi: 'https://ko-fi.com/sheastewart0494',
} as const;

export type FundingKey = keyof typeof funding;

export const isLive = (channel: FundingKey): boolean =>
	typeof funding[channel] === 'string' && funding[channel]!.length > 0;

export const SITE = {
	repo: REPO,
	repoUrl: REPO_URL,
	issuesUrl: ISSUES_URL,
	newIssueUrl: NEW_ISSUE_URL,
	discussionsUrl: DISCUSSIONS_URL,
	securityAdvisoryUrl: SECURITY_ADVISORY_URL,
	imagesUrl: IMAGES_URL,
	siblingRepoUrl: SIBLING_REPO_URL,
	siblingSiteUrl: SIBLING_SITE_URL,
	hostedUrl: HOSTED_URL,
	funding,
	isLive,
} as const;

export default SITE;
