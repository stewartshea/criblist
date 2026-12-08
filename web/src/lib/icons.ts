// The single source of truth for the app's icons.
//
// Every icon in CribList is a clean `lucide-svelte` stroke glyph (the same
// family CribTracker and the mobile `BottomNav.svelte` use), never an OS emoji.
// A List or Project stores a stable *slug* in its `icon` column — `'shopping-cart'`,
// not `'🛒'` — and the UI resolves that slug to a component here. The legacy
// emoji → slug map below keeps rows seeded by an older build rendering as crisp
// icons instead of raw text.
import type { ComponentType } from 'svelte';
import {
	ListChecks,
	KanbanSquare,
	ShoppingCart,
	Home,
	Hammer,
	Wrench,
	Sprout,
	Gift,
	Rocket,
	Target,
	Briefcase,
	BookOpen,
	Utensils,
	Sparkles,
	PawPrint,
	HeartPulse,
	Plane,
	Lightbulb,
	Car,
	Wallet,
	CalendarDays,
	Lock,
	FolderKanban,
	Sun,
	Star,
	Inbox,
	User
} from 'lucide-svelte';
import type { SmartView } from './types';

/** A renderable Svelte component (what `<svelte:component this={…} />` wants). */
export type IconComponent = ComponentType;

/**
 * The curated registry of container icons, keyed by clean string slug. The slug
 * (not a glyph) is what gets persisted on a List or Project.
 */
export const CONTAINER_ICONS: Record<string, IconComponent> = {
	'list-checks': ListChecks,
	kanban: KanbanSquare,
	'shopping-cart': ShoppingCart,
	home: Home,
	hammer: Hammer,
	wrench: Wrench,
	sprout: Sprout,
	gift: Gift,
	rocket: Rocket,
	target: Target,
	briefcase: Briefcase,
	'book-open': BookOpen,
	utensils: Utensils,
	sparkles: Sparkles,
	'paw-print': PawPrint,
	'heart-pulse': HeartPulse,
	plane: Plane,
	lightbulb: Lightbulb,
	car: Car,
	wallet: Wallet,
	calendar: CalendarDays,
	lock: Lock,
	folder: FolderKanban
};

/** The picker order + human labels for the container icon grid. */
export const CONTAINER_ICON_OPTIONS: { id: string; label: string }[] = [
	{ id: 'list-checks', label: 'List' },
	{ id: 'kanban', label: 'Board' },
	{ id: 'shopping-cart', label: 'Shopping' },
	{ id: 'home', label: 'Home' },
	{ id: 'hammer', label: 'Remodel' },
	{ id: 'wrench', label: 'Repairs' },
	{ id: 'sprout', label: 'Garden' },
	{ id: 'gift', label: 'Gifts' },
	{ id: 'rocket', label: 'Projects' },
	{ id: 'target', label: 'Goals' },
	{ id: 'briefcase', label: 'Work' },
	{ id: 'book-open', label: 'Reading' },
	{ id: 'utensils', label: 'Meals' },
	{ id: 'sparkles', label: 'Chores' },
	{ id: 'paw-print', label: 'Pets' },
	{ id: 'heart-pulse', label: 'Health' },
	{ id: 'plane', label: 'Travel' },
	{ id: 'lightbulb', label: 'Ideas' },
	{ id: 'car', label: 'Vehicles' },
	{ id: 'wallet', label: 'Budget' },
	{ id: 'calendar', label: 'Events' },
	{ id: 'lock', label: 'Private' },
	{ id: 'folder', label: 'Folder' }
];

/**
 * Legacy emoji → registry slug. Rows seeded by an earlier CribList build stored
 * an emoji in `icon`; map it to the closest Lucide glyph so it never renders as
 * raw text. Keys are stripped of the U+FE0F variation selector on lookup.
 */
const LEGACY_EMOJI_TO_SLUG: Record<string, string> = {
	'📝': 'list-checks',
	'📋': 'kanban',
	'🛒': 'shopping-cart',
	'🏠': 'home',
	'🏡': 'sprout',
	'🌱': 'sprout',
	'🚀': 'rocket',
	'🎯': 'target',
	'💼': 'briefcase',
	'🎨': 'sparkles',
	'🧹': 'sparkles',
	'📚': 'book-open',
	'🧾': 'wallet',
	'🍳': 'utensils',
	'🐾': 'paw-print',
	'💊': 'heart-pulse',
	'🏋': 'heart-pulse',
	'✈': 'plane',
	'🎁': 'gift',
	'💡': 'lightbulb',
	'🎵': 'lightbulb',
	'🔧': 'wrench',
	'🛠': 'hammer',
	'🚗': 'car',
	'💰': 'wallet',
	'📅': 'calendar',
	'🔒': 'lock'
};

/**
 * Resolve a stored container icon (a slug, a legacy emoji, or null) to a Lucide
 * component. Always returns a real glyph — an unknown value falls back to the
 * kind's default (a list gets `ListChecks`, a project gets `KanbanSquare`).
 */
export function resolveContainerIcon(
	iconName: string | null | undefined,
	kind: 'list' | 'project' = 'list'
): IconComponent {
	const fallback = kind === 'project' ? CONTAINER_ICONS.kanban : CONTAINER_ICONS['list-checks'];
	if (!iconName) return fallback;
	const normalized = iconName.replace(/\uFE0F/g, '');
	const slug = LEGACY_EMOJI_TO_SLUG[iconName] ?? LEGACY_EMOJI_TO_SLUG[normalized] ?? normalized;
	return CONTAINER_ICONS[slug] ?? fallback;
}

/** The Lucide glyph for each of the five smart views (mirrors BottomNav). */
export const SMART_VIEW_ICONS: Record<SmartView, IconComponent> = {
	my_day: Sun,
	starred: Star,
	inbox: Inbox,
	assigned: User,
	upcoming: CalendarDays
};
