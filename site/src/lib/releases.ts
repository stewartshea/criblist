// releases.ts
// Where "What's new" gets its content.
//
// The site is a static build, so releases are read **at build time** — the
// visitor's browser never contacts GitHub, and the docs' "no third-party
// requests" promise holds. `deploy-site.yml` is dispatched by the release
// workflow (and also listens for a published release), so cutting a release
// refreshes this without anyone touching the site.
//
// The GitHub API is best-effort: if it is unreachable or rate-limited (a build
// with no token, or an API blip), the loader falls back to the committed
// snapshot in `releases-fallback.json` so the build never fails and the page
// never renders empty.
import fallback from './releases-fallback.json';
import { REPO } from '../site.config';

export interface ReleaseItem {
	tag: string;
	name: string;
	/** ISO-8601 publish time. */
	publishedAt: string;
	/** The human release page on GitHub. */
	url: string;
	/** The generated release notes (Markdown, as produced by `gh release create`). */
	body: string;
	prerelease: boolean;
}

export interface ReleaseFeed {
	releases: ReleaseItem[];
	source: 'github' | 'fallback';
	/** When the data was read (live) or last refreshed (snapshot). */
	asOf: string;
}

const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=30`;
/** Keep bodies bounded so one long changelog cannot bloat the page. */
const MAX_BODY = 6000;
const FETCH_TIMEOUT_MS = 10_000;

interface ApiRelease {
	tag_name?: unknown;
	name?: unknown;
	published_at?: unknown;
	created_at?: unknown;
	html_url?: unknown;
	body?: unknown;
	prerelease?: unknown;
	draft?: unknown;
}

function fromApi(raw: ApiRelease): ReleaseItem | null {
	if (!raw || raw.draft) return null;
	const tag = typeof raw.tag_name === 'string' ? raw.tag_name : '';
	if (!tag) return null;
	return {
		tag,
		name: typeof raw.name === 'string' && raw.name ? raw.name : tag,
		publishedAt: String(raw.published_at ?? raw.created_at ?? ''),
		url: typeof raw.html_url === 'string' ? raw.html_url : `https://github.com/${REPO}/releases/tag/${tag}`,
		body: typeof raw.body === 'string' ? raw.body.slice(0, MAX_BODY) : '',
		prerelease: Boolean(raw.prerelease),
	};
}

function fallbackFeed(limit: number): ReleaseFeed {
	const releases = (fallback.releases as ReleaseItem[]).slice(0, limit);
	return { releases, source: 'fallback', asOf: fallback.generatedAt };
}

/**
 * The newest `limit` releases, newest first. Never throws: on any failure it
 * returns the committed snapshot instead.
 */
export async function loadReleases(limit = 10): Promise<ReleaseFeed> {
	const token = process.env.GITHUB_TOKEN;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
	try {
		const res = await fetch(RELEASES_API, {
			headers: {
				Accept: 'application/vnd.github+json',
				'User-Agent': 'criblist-site',
				...(token ? { Authorization: `Bearer ${token}` } : {}),
			},
			signal: controller.signal,
		});
		if (!res.ok) throw new Error(`GitHub responded ${res.status}`);
		const payload = (await res.json()) as ApiRelease[];
		if (!Array.isArray(payload)) throw new Error('unexpected GitHub payload');
		const releases = payload
			.map(fromApi)
			.filter((release): release is ReleaseItem => release !== null);
		if (releases.length === 0) throw new Error('no releases returned');
		return { releases: releases.slice(0, limit), source: 'github', asOf: new Date().toISOString() };
	} catch {
		return fallbackFeed(limit);
	} finally {
		clearTimeout(timer);
	}
}
