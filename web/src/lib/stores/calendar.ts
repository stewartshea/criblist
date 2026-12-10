// src/lib/stores/calendar.ts — the shared family calendar.
//
// The unified range (`GET /api/v1/calendars/events`) is the one read that
// powers the Calendar view *and* the due-date availability picker in
// TaskForm. A small per-range cache means switching Month/Week/Agenda, or
// opening the picker for a month already on screen, never refetches; toasts
// for sync outcomes go through the one feedback mechanism.
import { writable, get } from 'svelte/store';
import { calendarsAPI, type CalendarSyncAllResult, type CalendarSyncResult } from '$lib/api';
import type {
	CalendarEventItem,
	CalendarFeedView,
	CalendarRangeResponse,
	CalendarTaskItem,
	DayAvailability
} from '$lib/types';
import { fail, notify } from './feedback';

export interface CalendarState {
	/** The active range, or null before the first load. */
	from: string | null;
	to: string | null;
	timezone: string;
	feeds: CalendarFeedView[];
	events: CalendarEventItem[];
	tasks: CalendarTaskItem[];
	/** Merged across every fetched range, so a hint for any loaded day is ready. */
	availability: Record<string, DayAvailability>;
	feedsLoaded: boolean;
	loaded: boolean;
	loading: boolean;
	syncing: boolean;
	error: string;
}

const initialState: CalendarState = {
	from: null,
	to: null,
	timezone: 'UTC',
	feeds: [],
	events: [],
	tasks: [],
	availability: {},
	feedsLoaded: false,
	loaded: false,
	loading: false,
	syncing: false,
	error: ''
};

export const calendarStore = writable<CalendarState>(initialState);

function errorMessage(err: unknown, fallback: string): string {
	if (typeof err === 'object' && err !== null) {
		const data = (err as { response?: { data?: { error?: string } } }).response?.data;
		if (data?.error) return data.error;
	}
	return fallback;
}

// ---------------------------------------------------------------------------
// Per-range cache
// ---------------------------------------------------------------------------

const MAX_CACHED_RANGES = 12;
const rangeCache = new Map<string, CalendarRangeResponse>();
/** De-dupes concurrent requests for the same range (view + picker). */
const inflight = new Map<string, Promise<CalendarRangeResponse>>();

function rangeKey(from: string, to: string): string {
	return `${from}|${to}`;
}

function trimCache(): void {
	while (rangeCache.size > MAX_CACHED_RANGES) {
		const oldest = rangeCache.keys().next().value;
		if (oldest === undefined) break;
		rangeCache.delete(oldest);
	}
}

async function fetchRange(from: string, to: string, force = false): Promise<CalendarRangeResponse> {
	const key = rangeKey(from, to);
	if (force) rangeCache.delete(key);
	else {
		const cached = rangeCache.get(key);
		if (cached) return cached;
	}
	const pending = inflight.get(key);
	if (pending) return pending;

	const request = calendarsAPI
		.events(from, to)
		.then((data) => {
			// Re-insert so the freshest ranges survive trimming.
			rangeCache.delete(key);
			rangeCache.set(key, data);
			trimCache();
			return data;
		})
		.finally(() => {
			inflight.delete(key);
		});
	inflight.set(key, request);
	return request;
}

function mergeAvailability(
	existing: Record<string, DayAvailability>,
	incoming: Record<string, DayAvailability>
): Record<string, DayAvailability> {
	return { ...existing, ...incoming };
}

export const calendarActions = {
	/** Load (or reuse from cache) the unified range, making it the active view. */
	async loadRange(from: string, to: string, force = false): Promise<void> {
		calendarStore.update((s) => ({ ...s, loading: true, error: '', from, to }));
		try {
			const data = await fetchRange(from, to, force);
			calendarStore.update((s) => ({
				...s,
				loading: false,
				loaded: true,
				from: data.from,
				to: data.to,
				timezone: data.timezone,
				feeds: data.feeds,
				feedsLoaded: true,
				events: data.events,
				tasks: data.tasks,
				availability: mergeAvailability(s.availability, data.availability)
			}));
		} catch (err) {
			calendarStore.update((s) => ({
				...s,
				loading: false,
				error: errorMessage(err, 'Could not load the calendar.')
			}));
		}
	},

	/** Fetch a range purely for its availability, without touching the active view. */
	async loadAvailability(from: string, to: string, force = false): Promise<void> {
		try {
			const data = await fetchRange(from, to, force);
			calendarStore.update((s) => ({
				...s,
				availability: mergeAvailability(s.availability, data.availability)
			}));
		} catch {
			/* availability is a hint; a failure never blocks editing */
		}
	},

	/** Load the visible feeds + household timezone (idempotent unless forced). */
	async loadFeeds(force = false): Promise<void> {
		if (get(calendarStore).feedsLoaded && !force) return;
		try {
			const { feeds, timezone } = await calendarsAPI.feeds();
			calendarStore.update((s) => ({ ...s, feeds, timezone, feedsLoaded: true }));
		} catch {
			/* keep whatever we already have */
		}
	},

	/** Reload the active range, bypassing the cache (used after a write or sync). */
	async refresh(): Promise<void> {
		const { from, to } = get(calendarStore);
		if (from && to) await calendarActions.loadRange(from, to, true);
	},

	/** Sync every enabled feed the caller can see. */
	async syncAll(): Promise<CalendarSyncAllResult | null> {
		calendarActions.invalidate();
		calendarStore.update((s) => ({ ...s, syncing: true }));
		try {
			const res = await calendarsAPI.syncAll();
			await calendarActions.refresh();
			void calendarActions.loadFeeds(true);
			const failed = res.results.filter((r) => !r.ok && !r.pending).length;
			const pending = res.results.filter((r) => r.pending).length;
			if (failed > 0) {
				fail(
					`Synced ${res.synced} calendar${res.synced === 1 ? '' : 's'}; ${failed} reported an error.`
				);
			} else if (pending > 0) {
				notify(
					`Synced ${res.synced} calendar${res.synced === 1 ? '' : 's'} — ${pending} still running.`
				);
			} else {
				notify(
					res.synced > 0
						? `Synced ${res.synced} calendar${res.synced === 1 ? '' : 's'}.`
						: 'No calendars to sync.'
				);
			}
			return res;
		} catch (err) {
			fail(errorMessage(err, 'Could not sync calendars.'));
			return null;
		} finally {
			calendarStore.update((s) => ({ ...s, syncing: false }));
		}
	},

	/** Sync a single feed, then refresh the active range. */
	async syncFeed(id: number): Promise<CalendarSyncResult | null> {
		calendarActions.invalidate();
		calendarStore.update((s) => ({ ...s, syncing: true }));
		try {
			const res = await calendarsAPI.syncFeed(id);
			await calendarActions.refresh();
			void calendarActions.loadFeeds(true);
			if (res.sync.pending) notify('Syncing…');
			else if (res.sync.error) fail(res.sync.error);
			else notify(`Synced — ${res.sync.eventCount} event${res.sync.eventCount === 1 ? '' : 's'}.`);
			return res.sync;
		} catch (err) {
			fail(errorMessage(err, 'Could not sync that calendar.'));
			return null;
		} finally {
			calendarStore.update((s) => ({ ...s, syncing: false }));
		}
	},

	/** Drop the in-memory range cache (after a write that can change events). */
	invalidate(): void {
		rangeCache.clear();
	}
};

/** The stored availability for a day, if that day has been loaded. */
export function availabilityFor(state: CalendarState, date: string | null): DayAvailability | null {
	if (!date) return null;
	return state.availability[date] ?? null;
}

/** Forget everything on sign-out so the next session reloads cleanly. */
export function resetCalendar(): void {
	rangeCache.clear();
	inflight.clear();
	calendarStore.set({ ...initialState });
}
