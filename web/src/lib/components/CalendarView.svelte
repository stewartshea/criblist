<script lang="ts">
	// The shared family calendar: Month / Week / Agenda over the unified range
	// (`GET /api/v1/calendars/events`), privacy-filtered and redacted by the API.
	// Events are colored by their feed's semantic token; CribList due tasks are
	// interactive (1-tap checkoff + open in the Task sheet). Mobile gets a
	// compact date grid with busy dots; desktop gets event pills.
	import {
		CalendarDays,
		ChevronLeft,
		ChevronRight,
		Eye,
		Loader2,
		Plus,
		RefreshCw,
		Settings2,
		Sparkles,
		Lock
	} from 'lucide-svelte';
	import { goto } from '$app/navigation';
	import { appStore, taskActions } from '$lib/stores/app';
	import { calendarStore, calendarActions } from '$lib/stores/calendar';
	import { uiActions } from '$lib/stores/ui';
	import { parseDate } from '$lib/format';
	import type { CalendarEventItem, CalendarTaskItem } from '$lib/types';
	import SegmentedControl from './SegmentedControl.svelte';
	import CalendarDayItems from './CalendarDayItems.svelte';

	type CalView = 'month' | 'week' | 'agenda';

	const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
	const DOT: Record<string, string> = {
		primary: 'bg-primary',
		accent: 'bg-accent',
		ok: 'bg-ok-line',
		danger: 'bg-danger-line',
		ink: 'bg-ink'
	};
	function dotClass(color: string | null): string {
		return (color && DOT[color]) || 'bg-primary';
	}

	function pad(n: number): string {
		return n < 10 ? `0${n}` : String(n);
	}
	function toIso(d: Date): string {
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	}
	function startOfDay(d: Date): Date {
		const c = new Date(d);
		c.setHours(0, 0, 0, 0);
		return c;
	}
	function addDays(d: Date, n: number): Date {
		const c = startOfDay(d);
		c.setDate(c.getDate() + n);
		return c;
	}
	function startOfWeek(d: Date): Date {
		const c = startOfDay(d);
		return addDays(c, -c.getDay());
	}
	function monthGridRange(d: Date): { start: Date; end: Date } {
		const first = new Date(d.getFullYear(), d.getMonth(), 1);
		const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
		const start = startOfWeek(first);
		return { start, end: addDays(startOfWeek(last), 6) };
	}
	function weekRange(d: Date): { start: Date; end: Date } {
		const start = startOfWeek(d);
		return { start, end: addDays(start, 6) };
	}
	function agendaRange(d: Date): { start: Date; end: Date } {
		const start = startOfDay(d);
		return { start, end: addDays(start, 29) };
	}
	function enumerateDays(start: Date, end: Date): Date[] {
		const out: Date[] = [];
		let c = new Date(start);
		while (c <= end) {
			out.push(new Date(c));
			c = addDays(c, 1);
		}
		return out;
	}

	function filterEvents(
		list: CalendarEventItem[],
		filter: string,
		me: string
	): CalendarEventItem[] {
		if (filter === 'all') return list;
		if (filter === 'mine') return list.filter((e) => e.ownerUserId === me);
		if (filter.startsWith('feed:')) {
			const id = Number(filter.slice(5));
			return list.filter((e) => e.feedId === id);
		}
		return list;
	}
	function filterTasks(list: CalendarTaskItem[], filter: string, me: string): CalendarTaskItem[] {
		if (filter === 'mine') return list.filter((t) => t.ownerUserId === me);
		return list;
	}
	function compareEvents(a: CalendarEventItem, b: CalendarEventItem): number {
		if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
		if (a.startsAt !== b.startsAt) return a.startsAt < b.startsAt ? -1 : 1;
		return a.id - b.id;
	}
	/** Place each event on every day it overlaps within the visible range. */
	function indexEvents(
		list: CalendarEventItem[],
		from: string,
		to: string
	): Record<string, CalendarEventItem[]> {
		const out: Record<string, CalendarEventItem[]> = {};
		for (const event of list) {
			const start = event.startDate > from ? event.startDate : from;
			const end = event.endDate < to ? event.endDate : to;
			let cursor = start;
			while (cursor <= end) {
				if (!out[cursor]) out[cursor] = [];
				out[cursor].push(event);
				const [y, m, d] = cursor.split('-').map(Number);
				cursor = toIso(new Date(y, m - 1, d + 1));
			}
		}
		for (const key of Object.keys(out)) out[key].sort(compareEvents);
		return out;
	}
	function indexTasks(list: CalendarTaskItem[]): Record<string, CalendarTaskItem[]> {
		const out: Record<string, CalendarTaskItem[]> = {};
		for (const task of list) {
			if (!out[task.dueDate]) out[task.dueDate] = [];
			out[task.dueDate].push(task);
		}
		return out;
	}

	let view: CalView = 'month';
	let cursor: Date = startOfDay(new Date());
	let filter = 'all';
	let openOnly = false;
	let selectedDate: string | null = null;
	let quickTitle = '';

	// ── Reactive range + data ───────────────────────────────────────────────
	$: range = view === 'month' ? monthGridRange(cursor) : view === 'week' ? weekRange(cursor) : agendaRange(cursor);
	$: rangeFrom = toIso(range.start);
	$: rangeTo = toIso(range.end);
	$: days = enumerateDays(range.start, range.end);
	$: requestRange(rangeFrom, rangeTo);

	$: todayKey = toIso(startOfDay(new Date()));

	$: me = $appStore.user?.id ?? '';
	$: filteredEvents = filterEvents($calendarStore.events, filter, me);
	$: filteredTasks = filterTasks($calendarStore.tasks, filter, me);
	$: eventsByDate = indexEvents(filteredEvents, rangeFrom, rangeTo);
	$: tasksByDate = indexTasks(filteredTasks);

	$: syncSelected(days);
	$: cardDays =
		view === 'week'
			? days
			: days.filter((d) => {
					const k = toIso(d);
					return (eventsByDate[k]?.length ?? 0) > 0 || (tasksByDate[k]?.length ?? 0) > 0;
				});

	$: selectedEvents = selectedDate ? eventsByDate[selectedDate] ?? [] : [];
	$: selectedTasks = selectedDate ? tasksByDate[selectedDate] ?? [] : [];
	$: selectedOpen = selectedEvents.every((e) => !e.busy);
	$: selectedLabel = selectedDate
		? parseDate(selectedDate).toLocaleDateString(undefined, {
				weekday: 'long',
				month: 'long',
				day: 'numeric'
			})
		: '';
	$: selectedShort = selectedDate
		? parseDate(selectedDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
		: '';

	$: heading =
		view === 'month'
			? cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
			: `${range.start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${range.end.toLocaleDateString(
					undefined,
					{ month: 'short', day: 'numeric', year: 'numeric' }
				)}`;

	$: showEmptyState =
		$calendarStore.loaded && $calendarStore.feeds.length === 0 && $calendarStore.events.length === 0;

	function requestRange(from: string, to: string) {
		void calendarActions.loadRange(from, to);
	}
	function syncSelected(list: Date[]) {
		if (list.length === 0) return;
		const keys = new Set(list.map((d) => toIso(d)));
		const today = toIso(startOfDay(new Date()));
		if (!selectedDate || !keys.has(selectedDate)) {
			selectedDate = keys.has(today) ? today : toIso(list[0]);
		}
	}

	function shiftCursor(d: Date, v: CalView, dir: number): Date {
		if (v === 'month') return new Date(d.getFullYear(), d.getMonth() + dir, 1);
		if (v === 'week') return addDays(d, dir * 7);
		return addDays(d, dir * 30);
	}
	function goPrev() {
		cursor = shiftCursor(cursor, view, -1);
	}
	function goNext() {
		cursor = shiftCursor(cursor, view, 1);
	}
	function goToday() {
		cursor = startOfDay(new Date());
	}
	function setView(v: string) {
		view = v as CalView;
	}
	function setFilter(event: Event) {
		filter = (event.currentTarget as HTMLSelectElement).value;
	}
	function toggleOpenOnly() {
		openOnly = !openOnly;
	}
	function selectDay(key: string) {
		selectedDate = key;
	}
	function openTask(id: number) {
		uiActions.openSheet(id);
	}
	async function toggleCalTask(id: number, done: boolean) {
		await taskActions.setDone(id, done);
		void calendarActions.refresh();
	}
	async function syncNow() {
		await calendarActions.syncAll();
	}
	function openSettings() {
		void goto('/settings#calendars');
	}
	async function addQuick(event: SubmitEvent) {
		event.preventDefault();
		const title = quickTitle.trim();
		if (!title || !selectedDate) return;
		quickTitle = '';
		await taskActions.create({ title, dueDate: selectedDate });
		await calendarActions.refresh();
	}
	function labelFor(day: Date): string {
		return day.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
	}

	const primaryBtn =
		'inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-sm font-semibold text-ink hover:bg-surface2';
	const iconBtn =
		'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-ink hover:bg-surface2';
	const selectCls =
		'h-9 max-w-full rounded-lg border border-line bg-surface px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';
</script>

<section>
	<header class="mb-4 flex flex-col gap-3">
		<div class="flex items-center gap-2">
			<div class="flex items-center gap-1">
				<button type="button" class={iconBtn} aria-label="Previous" on:click={goPrev}>
					<ChevronLeft size={18} strokeWidth={2.2} />
				</button>
				<button type="button" class={primaryBtn} on:click={goToday}>Today</button>
				<button type="button" class={iconBtn} aria-label="Next" on:click={goNext}>
					<ChevronRight size={18} strokeWidth={2.2} />
				</button>
			</div>
			<h1 class="flex min-w-0 flex-1 items-center gap-2 font-display text-lg font-bold text-ink sm:text-xl">
				<span class="truncate">{heading}</span>
				{#if $calendarStore.loading}
					<Loader2 size={16} class="shrink-0 animate-spin text-ink-soft" />
				{/if}
			</h1>
		</div>

		<div class="flex flex-wrap items-center gap-2">
			<SegmentedControl
				ariaLabel="Calendar view"
				value={view}
				options={[
					{ value: 'month', label: 'Month' },
					{ value: 'week', label: 'Week' },
					{ value: 'agenda', label: 'Agenda' }
				]}
				onChange={setView}
			/>
			<label class="sr-only" for="calendar-filter">Filter calendars</label>
			<select id="calendar-filter" class={selectCls} value={filter} on:change={setFilter}>
				<option value="all">All household</option>
				<option value="mine">Only mine</option>
				{#each $calendarStore.feeds as feed (feed.id)}
					<option value="feed:{feed.id}">{feed.name}</option>
				{/each}
			</select>
			<button
				type="button"
				class="inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-semibold transition-colors {openOnly
					? 'border-accent bg-accent text-on-accent'
					: 'border-line bg-surface text-ink-soft hover:text-ink'}"
				aria-pressed={openOnly}
				on:click={toggleOpenOnly}
			>
				<Eye size={15} strokeWidth={2.2} /> Open days
			</button>
			<button
				type="button"
				class={primaryBtn}
				on:click={syncNow}
				disabled={$calendarStore.syncing}
			>
				<RefreshCw size={15} strokeWidth={2.2} class={$calendarStore.syncing ? 'animate-spin' : ''} />
				Sync
			</button>
			<button type="button" class={primaryBtn} on:click={openSettings}>
				<Settings2 size={15} strokeWidth={2.2} /> Settings
			</button>
		</div>
	</header>

	{#if showEmptyState}
		<div
			class="mb-4 flex flex-col gap-3 rounded-xl border border-line-soft bg-surface p-4 shadow-sm sm:flex-row sm:items-center"
		>
			<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-ink">
				<Sparkles size={20} strokeWidth={2.1} />
			</span>
			<div class="min-w-0 flex-1">
				<h2 class="font-display text-base font-bold text-ink">Connect your family calendars</h2>
				<p class="mt-0.5 text-sm text-ink-soft">
					Add a Google, Hotmail / Outlook.com, or Apple iCloud calendar in Settings to see everyone’s
					events here. Tasks with a due date already show below.
				</p>
			</div>
			<button
				type="button"
				class="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary"
				on:click={openSettings}
			>
				<CalendarDays size={16} strokeWidth={2.2} /> Connect a calendar
			</button>
		</div>
	{/if}

	{#if $calendarStore.error}
		<p class="mb-4 rounded-xl border border-danger-line bg-danger px-4 py-3 text-sm text-danger-text">
			{$calendarStore.error}
		</p>
	{/if}

	{#if view === 'month'}
		<div class="rounded-xl border border-line-soft bg-surface p-2 sm:p-3">
			<div class="mb-1 grid grid-cols-7 gap-1">
				{#each WEEKDAYS as day}
					<span class="px-1 py-1 text-center text-[11px] font-bold uppercase tracking-wide text-ink-soft"
						>{day}</span
					>
				{/each}
			</div>
			<div class="grid grid-cols-7 gap-1">
				{#each days as day (toIso(day))}
					{@const key = toIso(day)}
					{@const dayEvents = eventsByDate[key] ?? []}
					{@const dayTasks = tasksByDate[key] ?? []}
					{@const dayOpen = dayEvents.every((e) => !e.busy)}
					{@const isToday = key === todayKey}
					{@const inMonth = day.getMonth() === cursor.getMonth()}
					{@const moreCount =
						Math.max(0, dayEvents.length - 3) + Math.max(0, dayTasks.length - 2)}
					<div
						class="relative flex min-h-[3.5rem] min-w-0 flex-col gap-1 overflow-hidden rounded-lg border p-1 text-left transition-colors md:min-h-[6.5rem] md:p-1.5 {selectedDate ===
						key
							? 'border-accent bg-accent-soft'
							: 'border-line-soft hover:border-line'} {inMonth ? '' : 'opacity-50'} {openOnly && dayOpen
							? 'ring-1 ring-inset ring-ok-line'
							: ''}"
						role="button"
						tabindex="0"
						on:click={() => selectDay(key)}
						on:keydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								selectDay(key);
							}
						}}
					>
						<div class="flex items-center justify-between gap-1">
							<span
								class="flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold {isToday
									? 'bg-primary text-on-primary'
									: 'text-ink'}"
								>{day.getDate()}</span
							>
							{#if openOnly && dayOpen}
								<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-ok-line" aria-hidden="true"></span>
							{/if}
						</div>

						<!-- Mobile: busy dots + task count -->
						<div class="md:hidden">
							<div class="flex flex-wrap items-center gap-0.5">
								{#each dayEvents.slice(0, 4) as event (event.id)}
									<span
										class="h-1.5 w-1.5 shrink-0 rounded-full {dotClass(event.feedColor)}"
										aria-hidden="true"
									></span>
								{/each}
								{#if dayEvents.length > 4}
									<span class="text-[10px] text-ink-soft">+{dayEvents.length - 4}</span>
								{/if}
							</div>
							{#if dayTasks.length > 0}
								<span
									class="mt-0.5 inline-flex items-center rounded-full bg-surface2 px-1 text-[10px] font-semibold text-ink-soft"
									>{dayTasks.length} task{dayTasks.length === 1 ? '' : 's'}</span
								>
							{/if}
						</div>

						<!-- Desktop: event pills + task chips -->
						<div class="hidden flex-col gap-1 md:flex">
							{#each dayEvents.slice(0, 3) as event (event.id)}
								<span
									class="flex min-w-0 items-center gap-1 rounded border border-line-soft bg-surface2 px-1 py-0.5 text-[11px] text-ink"
								>
									<span
										class="h-1.5 w-1.5 shrink-0 rounded-full {dotClass(event.feedColor)}"
										aria-hidden="true"
									></span>
									{#if event.redacted}
										<Lock size={9} strokeWidth={2.6} class="shrink-0 text-ink-soft" />
									{/if}
									<span class="min-w-0 truncate"
										>{event.redacted ? `Busy · ${event.ownerName}` : event.title}</span
									>
								</span>
							{/each}
							{#each dayTasks.slice(0, 2) as task (task.id)}
								<button
									type="button"
									class="flex w-full min-w-0 items-center gap-1 rounded border border-line-soft bg-surface px-1 py-0.5 text-left text-[11px] text-ink hover:bg-surface2"
									on:click|stopPropagation={() => openTask(task.id)}
								>
									<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true"></span>
									<span class="min-w-0 truncate {task.completed ? 'text-ink-soft line-through' : ''}"
										>{task.title}</span
									>
								</button>
							{/each}
							{#if moreCount > 0}
								<span class="block px-1 text-[11px] text-ink-soft">+{moreCount} more</span>
							{/if}
						</div>
					</div>
				{/each}
			</div>
		</div>

		<div class="mt-4 rounded-xl border border-line-soft bg-surface p-4">
			<div class="mb-3 flex flex-wrap items-center gap-2">
				<h2 class="font-display text-base font-bold text-ink">{selectedLabel}</h2>
				{#if selectedOpen}
					<span
						class="rounded-full border border-ok-line bg-ok px-2 py-0.5 text-[11px] font-semibold text-ok-text"
						>Open day</span
					>
				{/if}
			</div>
			<CalendarDayItems
				events={selectedEvents}
				tasks={selectedTasks}
				onOpenTask={openTask}
				onToggleTask={toggleCalTask}
			/>
			<form class="mt-3 flex gap-2" on:submit={addQuick}>
				<input
					class="h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
					bind:value={quickTitle}
					placeholder="Add task due {selectedShort}…"
					aria-label="Add a task due {selectedShort}"
				/>
				<button
					type="submit"
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-on-primary disabled:opacity-50"
					disabled={!quickTitle.trim()}
					aria-label="Add task"
				>
					<Plus size={18} strokeWidth={2.6} />
				</button>
			</form>
		</div>
	{:else}
		<div class="space-y-3">
			{#each cardDays as day (toIso(day))}
				{@const key = toIso(day)}
				{@const dayEvents = eventsByDate[key] ?? []}
				{@const dayTasks = tasksByDate[key] ?? []}
				{@const dayOpen = dayEvents.every((e) => !e.busy)}
				<div class="rounded-xl border border-line-soft bg-surface p-4 shadow-sm">
					<div class="mb-2 flex flex-wrap items-center gap-2">
						<h2 class="font-display text-base font-bold text-ink">{labelFor(day)}</h2>
						{#if key === todayKey}
							<span
								class="rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-on-primary"
								>Today</span
							>
						{/if}
						{#if openOnly && dayOpen}
							<span
								class="rounded-full border border-ok-line bg-ok px-2 py-0.5 text-[11px] font-semibold text-ok-text"
								>Open day</span
							>
						{/if}
					</div>
					<CalendarDayItems
						events={dayEvents}
						tasks={dayTasks}
						onOpenTask={openTask}
						onToggleTask={toggleCalTask}
					/>
				</div>
			{/each}
			{#if cardDays.length === 0}
				<div class="rounded-xl border border-dashed border-line-soft px-6 py-10 text-center">
					<CalendarDays size={24} class="mx-auto text-ink-soft" strokeWidth={1.8} />
					<h2 class="mt-3 font-display text-base font-bold text-ink">Nothing scheduled</h2>
					<p class="mt-1 text-sm text-ink-soft">No events or due tasks in this range.</p>
				</div>
			{/if}
		</div>
	{/if}
</section>
