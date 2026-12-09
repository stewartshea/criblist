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
