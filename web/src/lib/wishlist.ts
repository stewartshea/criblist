// Pure helpers for the public guest wishlist view (`/w/:token`). Kept free of
// DOM/localStorage so they are easy to unit test; the page owns persistence.
import type { WishlistPublicCustomField, WishlistPublicTask } from './types';
import { extractSafeUrls, safeHttpUrl } from './format';

export type WishlistFilter = 'all' | 'available' | 'claimed';

/** The `[ All | Available | Claimed ]` counts for a wishlist's tasks. */
export function wishlistCounts(tasks: WishlistPublicTask[]): {
	all: number;
	available: number;
	claimed: number;
} {
	const claimed = tasks.filter((t) => t.claimed).length;
	return { all: tasks.length, available: tasks.length - claimed, claimed };
}

/** Apply the guest filter to a list of items. */
export function filterWishlistTasks(
	tasks: WishlistPublicTask[],
	filter: WishlistFilter
): WishlistPublicTask[] {
	if (filter === 'available') return tasks.filter((t) => !t.claimed);
	if (filter === 'claimed') return tasks.filter((t) => t.claimed);
	return tasks;
}

export interface WishlistProductLink {
	url: string;
	hostname: string;
	label: string;
}

/**
 * The outbound product/retailer links for a guest item: every `url` custom field
 * attached to the list, then any safe links found in the item's notes, deduped.
 * Only `http(s)` is accepted (never `javascript:`/`data:`).
 */
export function productLinksForTask(
	task: WishlistPublicTask,
	fields: WishlistPublicCustomField[]
): WishlistProductLink[] {
	const out: WishlistProductLink[] = [];
	const seen = new Set<string>();
	const add = (raw: unknown) => {
		const url = safeHttpUrl(raw);
		if (!url || seen.has(url)) return;
		seen.add(url);
		let hostname = url;
		try {
			hostname = new URL(url).hostname.replace(/^www\./, '');
		} catch {
			/* keep the raw url as the label */
		}
		out.push({ url, hostname, label: `Buy on ${hostname}` });
	};
	for (const field of fields) {
		if (field.fieldType === 'url') add(task.customFields?.[String(field.id)]);
	}
	for (const url of extractSafeUrls(task.notes)) add(url);
	return out;
}

/** The localStorage key under which one wishlist's claim secrets are kept. */
export function claimStorageKey(token: string): string {
	return `criblist.wishlist.claims.${token}`;
}

/** The localStorage key for the guest's remembered display name. */
export const WISHLIST_NAME_KEY = 'criblist.wishlist.name';
