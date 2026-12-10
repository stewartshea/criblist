// App-wide help destinations. The docs host and community Discord are fixed
// project URLs (the same ones in `site/src/site.config.ts`); keeping them in one
// place means no help affordance hardcodes its own copy.
export const DOCS_URL = 'https://www.criblist.ca';
export const REPO_URL = 'https://github.com/stewartshea/criblist';
export const ISSUES_URL = `${REPO_URL}/issues`;
/**
 * Where "Report an issue" goes. Discord is deliberate: it is the one support
 * channel that does not require a GitHub account. Developers who prefer the
 * tracker still find it through `ISSUES_URL`.
 */
export const SUPPORT_URL = 'https://discord.gg/3jHqNgrxWF';
export const DISCUSSIONS_URL = `${REPO_URL}/discussions`;
export const SECURITY_URL = `${REPO_URL}/security/advisories/new`;
