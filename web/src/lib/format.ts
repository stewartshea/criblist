// Small pure formatters shared by the list rows, board cards, and sheet.
import type { Priority } from './types';

/** Parse a YYYY-MM-DD date at local noon (avoids UTC off-by-one). */
export function parseDate(iso: string): Date {
	return new Date(`${iso}T12:00:00`);
}

function startOfDay(d: Date): number {
	const c = new Date(d);
	c.setHours(0, 0, 0, 0);
	return c.getTime();
}

export function formatDue(iso: string | null | undefined): string {
	if (!iso) return '';
	const d = parseDate(iso);
	const diff = Math.round((startOfDay(d) - startOfDay(new Date())) / 86_400_000);
	if (diff === 0) return 'Today';
	if (diff === 1) return 'Tomorrow';
	if (diff === -1) return 'Yesterday';
	if (diff < -1) return `${Math.abs(diff)}d ago`;
	if (diff < 7) return d.toLocaleDateString(undefined, { weekday: 'short' });
	return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function isOverdue(iso: string | null | undefined): boolean {
	if (!iso) return false;
	return startOfDay(parseDate(iso)) < startOfDay(new Date());
}

/** A short relative time for the activity stream: "3m ago", "2d ago". */
export function formatRelative(iso: string): string {
	const then = new Date(iso).getTime();
	if (Number.isNaN(then)) return '';
	const minutes = Math.round((Date.now() - then) / 60_000);
	if (minutes < 1) return 'just now';
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.round(hours / 24);
	if (days < 7) return `${days}d ago`;
	return new Date(iso).toLocaleDateString(undefined, {
		month: 'short',
		day: 'numeric',
		year: 'numeric'
	});
}

export type DueTone = 'danger' | 'soon' | 'normal';

export function dueTone(iso: string | null | undefined): DueTone {
	if (!iso) return 'normal';
	const diff = Math.round((startOfDay(parseDate(iso)) - startOfDay(new Date())) / 86_400_000);
	if (diff < 0) return 'danger';
	if (diff <= 1) return 'soon';
	return 'normal';
}

export const PRIORITY_LABEL: Record<Priority, string> = {
	low: 'Low',
	normal: 'Normal',
	high: 'High',
	urgent: 'Urgent'
};

export const PRIORITY_ORDER: Priority[] = ['low', 'normal', 'high', 'urgent'];

/** The semantic color a priority maps to (used for the card's strip). */
export const PRIORITY_STRIP: Record<Priority, string> = {
	low: 'bg-ok-line',
	normal: 'bg-primary',
	high: 'bg-accent',
	urgent: 'bg-danger-line'
};

/**
 * A container's display title with a leading copy of its legacy icon removed,
 * so a row seeded by an older build — where a title like "🛒 Groceries" carried
 * the same emoji in its `icon` column — does not render the glyph twice next to
 * the resolved Lucide icon slot. Titles seeded by this build are already clean,
 * so this is a no-op for them.
 */
export function containerTitle(c: { icon?: string | null; title: string }): string {
	if (c.icon) {
		const trimmed = c.title.trim();
		if (trimmed.startsWith(c.icon)) return trimmed.slice(c.icon.length).trim();
	}
	return c.title;
}

export const LABEL_STRIP = ['bg-primary', 'bg-accent', 'bg-ok-line', 'bg-danger-line'] as const;

/**
 * A label's identity for matching and coloring: trimmed, internal whitespace
 * collapsed, and lowercased, so `Costco` and `costco` are the same label.
 */
export function normalizeLabel(label: string): string {
	return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** A label's display form: trimmed and whitespace-collapsed, casing preserved. */
export function canonicalLabel(label: string): string {
	return label.trim().replace(/\s+/g, ' ');
}

/**
 * The semantic color strip for a label, chosen by a deterministic hash of the
 * normalized name (djb2). The same label renders the same color in every row,
 * card, chip, and section header, and only theme tokens from `LABEL_STRIP` are
 * used — never a hardcoded hex — so it stays legible in all 16 presets.
 */
export function labelColorClass(label: string): string {
	const key = normalizeLabel(label);
	let hash = 5381;
	for (let i = 0; i < key.length; i++) {
		hash = ((hash << 5) + hash + key.charCodeAt(i)) >>> 0;
	}
	return LABEL_STRIP[hash % LABEL_STRIP.length];
}

/**
 * Distinct labels in stable first-seen display casing, deduped
 * case-insensitively and sorted A–Z. Used for suggestions, filter chips, and
 * group headings so a label written `Costco` and `costco` merges under one
 * canonical heading.
 */
export function distinctLabels(labels: Iterable<string>): string[] {
	const seen = new Map<string, string>();
	for (const raw of labels) {
		const clean = canonicalLabel(raw);
		if (!clean) continue;
		const key = normalizeLabel(clean);
		if (!seen.has(key)) seen.set(key, clean);
	}
	return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** A parsed `key:value` label facet. */
export interface LabelFacet {
	/** The facet key, lowercased (e.g. `for`). */
	key: string;
	/** The facet value as written after the colon (e.g. `Mom`). */
	value: string;
}

/**
 * Split a `key:value` label into its facet, or null for a plain label. The key
 * is trimmed and lowercased; a leading colon (`:foo`) is not a facet.
 */
export function parseLabelFacet(label: string): LabelFacet | null {
	const idx = label.indexOf(':');
	if (idx <= 0) return null;
	const key = label.slice(0, idx).trim();
	const value = label.slice(idx + 1).trim();
	if (!key) return null;
	return { key: key.toLowerCase(), value };
}

/**
 * Format a custom field value for compact display on cards and rows.
 * Returns an empty string when unset (or false for a checkbox).
 */
export function formatCustomFieldValue(
	fieldType: 'text' | 'number' | 'currency' | 'url' | 'date' | 'checkbox',
	value: string | number | boolean | null | undefined,
	fieldName?: string
): string {
	if (value === null || value === undefined || value === '') return '';
	switch (fieldType) {
		case 'currency':
			return typeof value === 'number' ? formatCost(value) : formatCost(Number(value));
		case 'number':
			return typeof value === 'number' ? String(value) : String(value).trim();
		case 'checkbox':
			return value === true ? (fieldName ? `✓ ${fieldName}` : 'Yes') : '';
		case 'date':
			return typeof value === 'string' ? formatDue(value) || value : '';
		case 'url': {
			const s = String(value).trim();
			try {
				const u = new URL(s);
				if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
				return u.hostname.replace(/^www\./, '');
			} catch {
				return '';
			}
		}
		default:
			return String(value).trim();
	}
}

/** Validate that a string is a safe http(s) URL, returning its normalized href or null. */
export function safeHttpUrl(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	try {
		const url = new URL(trimmed);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
		return url.href;
	} catch {
		return null;
	}
}

/**
 * Format a task's optional `cost` as currency: `$65` for a whole amount,
 * `$49.99` otherwise. Empty string when unset, so callers can skip rendering.
 */
export function formatCost(cost: number | null | undefined): string {
	if (cost === null || cost === undefined || Number.isNaN(cost)) return '';
	const rounded = Math.round(cost * 100) / 100;
	return `$${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2)}`;
}

/**
 * The safe `http(s)://` URLs embedded in a block of text, deduped in order.
 * Only `http:` and `https:` are accepted (never `javascript:`, `data:`, …), and
 * the caller renders them as text — never `{@html}` — so this is XSS-safe.
 */
export function extractSafeUrls(text: string | null | undefined): string[] {
	if (!text) return [];
	const matches = text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of matches) {
		const trimmed = raw.replace(/[.,;:!?]+$/, '');
		try {
			const url = new URL(trimmed);
			if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
			if (seen.has(url.href)) continue;
			seen.add(url.href);
			out.push(url.href);
		} catch {
			/* not a URL — skip */
		}
	}
	return out;
}

const RECIPIENT_FACETS = new Set(['for', 'to', 'recipient', 'gift', 'person', 'who']);
const STORE_FACETS = new Set(['store', 'shop', 'vendor', 'retailer', 'from']);

/** The display rank of a label for a compact card: recipient, store, other facet, plain. */
function cardLabelRank(label: string): number {
	const facet = parseLabelFacet(label);
	if (!facet) return 3;
	if (RECIPIENT_FACETS.has(facet.key)) return 0;
	if (STORE_FACETS.has(facet.key)) return 1;
	return 2;
}

/**
 * Order labels for a compact card badge row: recipient facets (`for:`), then
 * store, then other facets, then plain labels — each group A–Z.
 */
export function prioritizeCardLabels(labels: Iterable<string>): string[] {
	return distinctLabels(labels).sort((a, b) => {
		const ra = cardLabelRank(a);
		const rb = cardLabelRank(b);
		if (ra !== rb) return ra - rb;
		return a.localeCompare(b);
	});
}

/** Titles that imply a completion lane when no explicit role is set. */
export const COMPLETION_COLUMN_TITLES = ['done', 'completed', 'complete', 'purchased'] as const;
/** Titles that imply a rejected/archived lane when no explicit role is set. */
export const REJECTED_COLUMN_TITLES = ['rejected', 'declined'] as const;

/** True when a column completes a card: role `done`, or a matching title. */
export function isCompletionColumn(column: {
	role?: string | null;
	title?: string | null;
}): boolean {
	if (column.role === 'done') return true;
	if (column.role === 'rejected') return false;
	const title = (column.title ?? '').trim().toLowerCase();
	return (COMPLETION_COLUMN_TITLES as readonly string[]).includes(title);
}

/** True when a column is a rejected/archived lane: role `rejected`, or a title. */
export function isRejectedColumn(column: {
	role?: string | null;
	title?: string | null;
}): boolean {
	if (column.role === 'rejected') return true;
	if (column.role === 'done') return false;
	const title = (column.title ?? '').trim().toLowerCase();
	return (REJECTED_COLUMN_TITLES as readonly string[]).includes(title);
}

/** A short, readable badge text for a label (drops the `key:` prefix for facets). */
export function labelBadgeText(label: string): string {
	const facet = parseLabelFacet(label);
	if (!facet) return label;
	return facet.value || label;
}
