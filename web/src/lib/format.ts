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

export function stripClass(index: number): string {
	const i = ((index % LABEL_STRIP.length) + LABEL_STRIP.length) % LABEL_STRIP.length;
	return LABEL_STRIP[i];
}
