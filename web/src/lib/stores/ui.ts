// src/lib/stores/ui.ts — the shell's cross-cutting UI state: which view is
// selected, the effective List/Board mode, the open Task sheet, the create
// modal, and the sidebar's responsive state.
import { writable, readable } from 'svelte/store';
import { browser } from '$app/environment';
import type { ContainerKind, SmartView, SortMode, ViewMode, Visibility } from '$lib/types';

export type Selection =
	| { kind: 'smart'; id: SmartView }
	| { kind: 'container'; containerKind: ContainerKind; id: number }
	| { kind: 'search' }
	| { kind: 'trash' }
	| { kind: 'activity' }
	| { kind: 'templates' }
	| { kind: 'calendar' };

export interface CreateDefaults {
	kind: ContainerKind;
	visibility: Visibility;
}

interface UiState {
	selection: Selection;
	/** Effective view for the current container; ignored for smart views. */
	viewMode: ViewMode;
	/** Per-smart-view sort preference (containers persist theirs on the server). */
	smartSortModes: Partial<Record<SmartView, SortMode>>;
	sheetTaskId: number | null;
	createOpen: boolean;
	createDefaults: CreateDefaults;
	mobileNavOpen: boolean;
	sidebarCollapsed: boolean;
	/** When true, the content column drops its max-width cap (a wide Kanban board). */
	wideView: boolean;
	/** Session-only: the live query in SearchView, never persisted. */
	searchQuery: string;
	/** Where `closeSearch()` returns to; null falls back to DEFAULT_SELECTION. */
	previousSelection: Selection | null;
	/** Bumped to ask SearchView to focus its input (e.g. Cmd/Ctrl+K). */
	searchFocusAt: number;
	/**
	 * Session-only: when a list is in "Surprise mode" (`publicHideClaims`), the
	 * owner's claim badges are hidden until they reveal them. Never persisted.
	 */
	revealClaims: boolean;
}

/** The default sort for a smart view: due date first, matching the server's order. */
export const DEFAULT_SMART_SORT: SortMode = 'due';

const STORAGE_KEY = 'criblist.ui';
export const DEFAULT_SELECTION: Selection = { kind: 'smart', id: 'my_day' };

interface Persisted {
	selection: Selection;
	viewMode: ViewMode;
	smartSortModes: Partial<Record<SmartView, SortMode>>;
	sidebarCollapsed: boolean;
}

function readPersisted(): Persisted {
	const out: Persisted = {
		selection: DEFAULT_SELECTION,
		viewMode: 'list',
		smartSortModes: {},
		sidebarCollapsed: false
	};
	if (!browser) return out;
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw) Object.assign(out, JSON.parse(raw));
	} catch {
		/* corrupted storage — fall back to defaults */
	}
	// Search is a transient view: never restore into it, even if an older
	// build persisted it, so a reload never traps the user on a blank search.
	if (out.selection?.kind === 'search') out.selection = DEFAULT_SELECTION;
	return out;
}

const persisted = readPersisted();

export const uiStore = writable<UiState>({
	selection: persisted.selection,
	viewMode: persisted.viewMode,
	smartSortModes: persisted.smartSortModes,
	sheetTaskId: null,
	createOpen: false,
	createDefaults: { kind: 'list', visibility: 'private' },
	mobileNavOpen: false,
	sidebarCollapsed: persisted.sidebarCollapsed,
	// Session-only (not persisted): a fresh load always starts capped.
	wideView: false,
	// Search state is session-only: a fresh load always starts empty.
	searchQuery: '',
	previousSelection: null,
	searchFocusAt: 0,
	revealClaims: false
});

function persist(state: UiState): void {
	if (!browser) return;
	try {
		const data: Persisted = {
			// Search is transient; persist the view it would return to instead.
			selection:
				state.selection.kind === 'search'
					? (state.previousSelection ?? DEFAULT_SELECTION)
					: state.selection,
			viewMode: state.viewMode,
			smartSortModes: state.smartSortModes,
			sidebarCollapsed: state.sidebarCollapsed
		};
		localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
	} catch {
		/* storage unavailable */
	}
}

/** The effective sort for a smart view, defaulting to due-date order. */
export function smartSortMode(state: UiState, id: SmartView): SortMode {
	return state.smartSortModes[id] ?? DEFAULT_SMART_SORT;
}

export const uiActions = {
	selectSmart(id: SmartView) {
		uiStore.update((s) => {
			// Smart views are always lists, so drop out of the wide board layout.
			const next = {
				...s,
				selection: { kind: 'smart' as const, id },
				mobileNavOpen: false,
				wideView: false
			};
			persist(next);
			return next;
		});
	},
	selectContainer(containerKind: ContainerKind, id: number, view?: ViewMode) {
		uiStore.update((s) => {
			const next = {
				...s,
				selection: { kind: 'container' as const, containerKind, id },
				viewMode: view ?? s.viewMode,
				mobileNavOpen: false
			};
			persist(next);
			return next;
		});
	},
	selectTrash() {
		uiStore.update((s) => {
			const next = {
				...s,
				selection: { kind: 'trash' as const },
				mobileNavOpen: false,
				wideView: false
			};
			persist(next);
			return next;
		});
	},
	selectActivity() {
		uiStore.update((s) => {
			const next = {
				...s,
				selection: { kind: 'activity' as const },
				mobileNavOpen: false,
				wideView: false
			};
			persist(next);
			return next;
		});
	},
	selectTemplates() {
		uiStore.update((s) => {
			const next = {
				...s,
				selection: { kind: 'templates' as const },
				mobileNavOpen: false,
				wideView: false
			};
			persist(next);
			return next;
		});
	},
	/**
	 * Open the global search view, remembering the current view so `closeSearch`
	 * can return to it. `initialQuery` (optional) seeds the input; when omitted
	 * an existing query is kept (so Cmd/Ctrl+K refocuses rather than resets).
	 */
	openSearch(initialQuery?: string) {
		uiStore.update((s) => {
			const next = {
				...s,
				previousSelection: s.selection.kind === 'search' ? s.previousSelection : s.selection,
				selection: { kind: 'search' as const },
				searchQuery: initialQuery !== undefined ? initialQuery : s.searchQuery,
				searchFocusAt: s.searchFocusAt + 1,
				mobileNavOpen: false,
				wideView: false
			};
			persist(next);
			return next;
		});
	},
	selectCalendar() {
		uiStore.update((s) => {
			const next = {
				...s,
				selection: { kind: 'calendar' as const },
				mobileNavOpen: false,
				wideView: false
			};
			persist(next);
			return next;
		});
	},
	/** Update the live query (session-only, never persisted). */
	setSearchQuery(searchQuery: string) {
		uiStore.update((s) => ({ ...s, searchQuery }));
	},
	/** Bump the focus token so SearchView focuses its input. */
	focusSearch() {
		uiStore.update((s) => ({ ...s, searchFocusAt: s.searchFocusAt + 1 }));
	},
	/** Close search and return to the view that opened it. */
	closeSearch() {
		uiStore.update((s) => {
			const next = {
				...s,
				selection: s.previousSelection ?? DEFAULT_SELECTION,
				previousSelection: null,
				searchQuery: ''
			};
			persist(next);
			return next;
		});
	},
	setViewMode(viewMode: ViewMode) {
		uiStore.update((s) => {
			const next = { ...s, viewMode };
			persist(next);
			return next;
		});
	},
	setSmartSort(id: SmartView, mode: SortMode) {
		uiStore.update((s) => {
			const next = { ...s, smartSortModes: { ...s.smartSortModes, [id]: mode } };
			persist(next);
			return next;
		});
	},
	toggleSidebar() {
		uiStore.update((s) => {
			const next = { ...s, sidebarCollapsed: !s.sidebarCollapsed };
			persist(next);
			return next;
		});
	},
	toggleWide() {
		uiStore.update((s) => ({ ...s, wideView: !s.wideView }));
	},
	/** Reveal (or re-hide) surprise-mode claims for the current session. */
	setRevealClaims(revealClaims: boolean) {
		uiStore.update((s) => ({ ...s, revealClaims }));
	},
	openMobileNav() {
		uiStore.update((s) => ({ ...s, mobileNavOpen: true }));
	},
	closeMobileNav() {
		uiStore.update((s) => ({ ...s, mobileNavOpen: false }));
	},
	openSheet(taskId: number) {
		uiStore.update((s) => ({ ...s, sheetTaskId: taskId }));
	},
	closeSheet() {
		uiStore.update((s) => ({ ...s, sheetTaskId: null }));
	},
	openCreate(defaults?: Partial<CreateDefaults>) {
		uiStore.update((s) => ({
			...s,
			createOpen: true,
			createDefaults: { ...s.createDefaults, ...defaults }
		}));
	},
	closeCreate() {
		uiStore.update((s) => ({ ...s, createOpen: false }));
	}
};

/** Reactive media query — used to switch the sheet/panel presentations. */
export function mediaQuery(query: string) {
	return readable(false, (set) => {
		if (typeof window === 'undefined' || !window.matchMedia) return;
		const mql = window.matchMedia(query);
		const handler = () => set(mql.matches);
		handler();
		mql.addEventListener('change', handler);
		return () => mql.removeEventListener('change', handler);
	});
}

/** True on `md` and up (Tailwind's `md` breakpoint). */
export const isDesktop = mediaQuery('(min-width: 768px)');
