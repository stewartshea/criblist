<script lang="ts">
	// My Day — "Today at a Glance" plus the smart Day Planner.
	//
	// The briefing summarizes today's calendar events and the current weather,
	// and the planner suggests open tasks (undated ones included) to add to My
	// Day, biased by the weather and how busy the calendar is. It is
	// self-contained: it reads the workspace store, fetches today's calendar
	// range and the household weather directly, and writes My Day changes back
	// through the normal task actions (so the offline outbox is respected).
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import {
		CalendarDays,
		ChevronDown,
		Cloud,
		CloudFog,
		CloudLightning,
		CloudRain,
		CloudSnow,
		CloudSun,
		Droplets,
		MapPin,
		Plus,
		Search,
		Sparkles,
		Sun,
		Thermometer,
		X
	} from 'lucide-svelte';
	import { appStore, taskActions } from '$lib/stores/app';
	import { uiActions } from '$lib/stores/ui';
	import { calendarsAPI, weatherAPI } from '$lib/api';
	import { fail, notify } from '$lib/stores/feedback';
	import {
		todayIso,
		type CalendarEventItem,
		type TemperatureUnit,
		type WeatherCurrent,
		type WeatherLocationOption,
		type WeatherResponse
	} from '$lib/types';
	import {
		planMyDay,
		shouldExpandPlanner,
		summarizeCalendar,
		type PlannerSuggestion
	} from '$lib/my-day-planner';
	import CalendarDayItems from './CalendarDayItems.svelte';
	import SegmentedControl from './SegmentedControl.svelte';

	const DISMISS_KEY = 'criblist.myday.dismissed';

	// ── Data ────────────────────────────────────────────────────────────────
	let weather: WeatherResponse | null = null;
	let weatherLoading = false;
	let calendarEvents: CalendarEventItem[] = [];
	let calendarLoading = false;

	// ── Location editor ─────────────────────────────────────────────────────
	let editingLocation = false;
	let locationQuery = '';
	let locationResults: WeatherLocationOption[] = [];
	let searching = false;
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	let savingLocation = false;
	let draftUnit: TemperatureUnit = 'fahrenheit';

	// ── Planner ─────────────────────────────────────────────────────────────
	let dismissedIds = new Set<number>();
	let plannerOpen = true;
	let plannerInitialised = false;

	$: today = todayIso();
	$: formattedDate = new Date().toLocaleDateString(undefined, {
		weekday: 'long',
		month: 'long',
		day: 'numeric'
	});
	$: myDayTasks = $appStore.tasks.filter((t) => !t.completed && t.myDayDate === today);
	$: calendarSummary = summarizeCalendar(calendarEvents);
	$: suggestions = planMyDay({
		tasks: $appStore.tasks,
		containers: $appStore.containers,
		today,
		currentUserId: $appStore.user?.id ?? null,
		weather: weather?.current
			? {
					category: weather.current.category,
					condition: weather.current.condition,
					temperature: weather.current.temperature
				}
			: null,
		calendar: calendarSummary,
		dismissed: dismissedIds
	});

	// Start expanded on a light day, collapsed once My Day already has a few
	// things in it — decided once, then left to the person.
	$: if (!plannerInitialised && $appStore.loaded) {
		plannerInitialised = true;
		plannerOpen = shouldExpandPlanner(myDayTasks.length);
	}

	onMount(() => {
		dismissedIds = readDismissed();
		void loadWeather();
		void loadCalendar();
		return () => {
			if (searchTimer) clearTimeout(searchTimer);
		};
	});

	async function loadWeather() {
		weatherLoading = true;
		try {
			weather = await weatherAPI.current();
			if (weather) draftUnit = weather.temperatureUnit;
		} catch {
			/* keep any prior reading; the card degrades gracefully */
		} finally {
			weatherLoading = false;
		}
	}

	async function loadCalendar() {
		calendarLoading = true;
		try {
			const res = await calendarsAPI.events(today, today);
			calendarEvents = res.events;
		} catch {
			calendarEvents = [];
		} finally {
			calendarLoading = false;
		}
	}

	// ── Dismiss (per day) ────────────────────────────────────────────────────
	function readDismissed(): Set<number> {
		if (!browser) return new Set();
		try {
			const raw = localStorage.getItem(DISMISS_KEY);
			if (!raw) return new Set();
			const parsed = JSON.parse(raw) as { date?: string; ids?: number[] };
			if (parsed.date !== todayIso()) return new Set();
			return new Set(parsed.ids ?? []);
		} catch {
			return new Set();
		}
	}

	function persistDismissed() {
		if (!browser) return;
		try {
			if (dismissedIds.size === 0) localStorage.removeItem(DISMISS_KEY);
			else
				localStorage.setItem(
					DISMISS_KEY,
					JSON.stringify({ date: todayIso(), ids: [...dismissedIds] })
				);
		} catch {
			/* storage unavailable — the dismiss is session-only */
		}
	}

	function dismissSuggestion(id: number) {
		dismissedIds = new Set(dismissedIds).add(id);
		persistDismissed();
	}

	async function addToMyDay(suggestion: PlannerSuggestion) {
		await taskActions.update(suggestion.task.id, { myDayDate: todayIso() });
		notify('Added to My Day.');
	}

	// ── Location ─────────────────────────────────────────────────────────────
	function onSearchInput() {
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = setTimeout(() => void runSearch(), 350);
	}

	async function runSearch() {
		const q = locationQuery.trim();
		if (q.length < 2) {
			locationResults = [];
			return;
		}
		searching = true;
		try {
			locationResults = await weatherAPI.searchLocations(q);
		} catch {
			locationResults = [];
		} finally {
			searching = false;
		}
	}

	function optionLabel(opt: WeatherLocationOption): string {
		return [opt.name, opt.admin1, opt.country].filter(Boolean).join(', ');
	}

	async function chooseLocation(opt: WeatherLocationOption) {
		savingLocation = true;
		try {
			const res = await weatherAPI.setLocation({
				name: optionLabel(opt),
				latitude: opt.latitude,
				longitude: opt.longitude,
				temperatureUnit: draftUnit
			});
			editingLocation = false;
			locationQuery = '';
			locationResults = [];
			notify(`Weather location set to ${res.location.name}.`);
			await loadWeather();
		} catch (err) {
			fail(weatherError(err, 'Could not save the weather location.'));
		} finally {
			savingLocation = false;
		}
	}

	async function setUnit(unit: string) {
		if (!weather?.location) {
			draftUnit = unit as TemperatureUnit;
			return;
		}
		savingLocation = true;
		try {
			const res = await weatherAPI.setLocation({
				name: weather.location.name,
				latitude: weather.location.latitude,
				longitude: weather.location.longitude,
				temperatureUnit: unit as TemperatureUnit
			});
			weather = { ...weather, temperatureUnit: res.temperatureUnit };
			await loadWeather();
		} catch (err) {
			fail(weatherError(err, 'Could not change the temperature unit.'));
		} finally {
			savingLocation = false;
		}
	}

	function weatherError(err: unknown, fallback: string): string {
		const e = err as { response?: { data?: { error?: string } } };
		return e.response?.data?.error || fallback;
	}

	function handleUnitChange(v: string) {
		draftUnit = v as TemperatureUnit;
		if (weather?.location) void setUnit(v);
	}

	// ── Presentation helpers ─────────────────────────────────────────────────
	const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);

	function weatherIcon(current: WeatherCurrent) {
		const code = current.weatherCode;
		if (code >= 95) return CloudLightning;
		if (SNOW_CODES.has(code)) return CloudSnow;
		if (code >= 51) return CloudRain;
		if (code === 45 || code === 48) return CloudFog;
		if (code <= 1) return Sun;
		if (code === 2) return CloudSun;
		return Cloud;
	}

	function unitSymbol(unit: TemperatureUnit): string {
		return unit === 'celsius' ? '°C' : '°F';
	}

	$: unit = weather?.temperatureUnit ?? 'fahrenheit';
	$: activeUnit = editingLocation ? draftUnit : unit;
</script>

<div class="space-y-3">
	<!-- ── Today at a Glance ─────────────────────────────────────────────── -->
	<div class="bg-surface rounded-xl shadow-sm border border-line-soft p-4">
		<div class="flex flex-wrap items-start justify-between gap-3">
			<div class="min-w-0">
				<p class="text-xs font-bold uppercase tracking-wide text-ink-soft">Today</p>
				<p class="font-display text-lg font-bold text-ink">{formattedDate}</p>
			</div>

			<!-- Weather badge / editor trigger -->
			<div class="flex items-center gap-2">
				{#if weather?.current}
					<div class="flex items-center gap-3 rounded-xl border border-line-soft bg-surface2 px-3 py-2">
						<svelte:component
							this={weatherIcon(weather.current)}
							size={26}
							strokeWidth={1.9}
							class="shrink-0 text-accent"
						/>
						<div class="min-w-0">
							<p class="flex items-baseline gap-1.5">
								<span class="font-display text-xl font-bold tabular-nums text-ink"
									>{Math.round(weather.current.temperature)}{unitSymbol(unit)}</span
								>
								<span class="truncate text-sm text-ink-soft">{weather.current.condition}</span>
							</p>
							<p class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-soft">
								{#if weather.current.high !== null && weather.current.low !== null}
									<span class="inline-flex items-center gap-1 tabular-nums">
										<Thermometer size={11} strokeWidth={2.2} />
										H {Math.round(weather.current.high)}° · L {Math.round(weather.current.low)}°
									</span>
								{/if}
								{#if weather.current.precipitationProbability !== null}
									<span class="inline-flex items-center gap-1 tabular-nums">
										<Droplets size={11} strokeWidth={2.2} />
										{Math.round(weather.current.precipitationProbability)}%
									</span>
								{/if}
							</p>
						</div>
					</div>
				{/if}
				<button
					type="button"
					class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line-soft bg-surface px-3 text-xs font-semibold text-ink-soft hover:text-ink"
					aria-expanded={editingLocation}
					on:click={() => {
						editingLocation = !editingLocation;
						draftUnit = weather?.temperatureUnit ?? 'fahrenheit';
					}}
				>
					<MapPin size={14} strokeWidth={2.2} />
					{weather?.location ? 'Change' : 'Set location'}
				</button>
			</div>
		</div>

		<!-- Location editor -->
		{#if editingLocation}
			<div class="mt-3 rounded-xl border border-line-soft bg-surface2 p-3">
				<div class="flex flex-col gap-2 sm:flex-row sm:items-center">
					<div class="relative min-w-0 flex-1">
						<Search
							size={15}
							strokeWidth={2.2}
							class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft"
						/>
						<input
							class="h-11 w-full rounded-lg border border-line bg-surface pl-9 pr-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
							placeholder="Search for your town or city…"
							bind:value={locationQuery}
							on:input={onSearchInput}
							aria-label="Search for a weather location"
						/>
					</div>
					<div class="shrink-0">
						<span class="sr-only">Temperature unit</span>
						<SegmentedControl
							ariaLabel="Temperature unit"
							value={activeUnit}
							options={[
								{ value: 'fahrenheit', label: '°F' },
								{ value: 'celsius', label: '°C' }
							]}
							onChange={handleUnitChange}
						/>
					</div>
				</div>
				{#if searching}
					<p class="mt-2 text-xs text-ink-soft">Searching…</p>
				{:else if locationResults.length > 0}
					<ul class="mt-2 max-h-56 space-y-1 overflow-y-auto">
						{#each locationResults as opt (optionLabel(opt))}
							<li>
								<button
									type="button"
									class="flex min-h-[44px] w-full items-center gap-2 rounded-lg border border-line-soft bg-surface px-3 text-left text-sm text-ink hover:border-line disabled:opacity-50"
									disabled={savingLocation}
									on:click={() => chooseLocation(opt)}
								>
									<MapPin size={14} strokeWidth={2.2} class="shrink-0 text-ink-soft" />
									<span class="min-w-0 flex-1 truncate">{optionLabel(opt)}</span>
								</button>
							</li>
						{/each}
					</ul>
				{:else if locationQuery.trim().length >= 2}
					<p class="mt-2 text-xs text-ink-soft">No matching places — try another spelling.</p>
				{/if}
			</div>
		{/if}

		<!-- Calendar summary -->
		<div class="mt-4 border-t border-line-soft pt-3">
			<div class="mb-2 flex items-center gap-2">
				<CalendarDays size={16} strokeWidth={2.2} class="shrink-0 text-primary" />
				<p class="min-w-0 flex-1 text-sm font-semibold text-ink">
					{#if calendarLoading}
						Loading your calendar…
					{:else if calendarSummary.total === 0}
						No events today
					{:else}
						{calendarSummary.total} event{calendarSummary.total === 1 ? '' : 's'} today
						{#if calendarSummary.allDayCount > 0 && calendarSummary.timedCount > 0}
							<span class="font-normal text-ink-soft"
								>· {calendarSummary.allDayCount} all-day, {calendarSummary.timedCount} timed</span
							>
						{/if}
					{/if}
				</p>
				<button
					type="button"
					class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line-soft bg-surface px-3 text-xs font-semibold text-ink hover:bg-surface2"
					on:click={() => uiActions.selectCalendar()}
				>
					<CalendarDays size={14} strokeWidth={2.2} /> Calendar
				</button>
			</div>
			{#if calendarSummary.nextEvent}
				<p class="mb-2 text-xs text-ink-soft">
					Next up:
					<span class="font-semibold text-ink">{calendarSummary.nextEvent.title}</span>
					at
					{new Date(calendarSummary.nextEvent.startsAt).toLocaleTimeString(undefined, {
						hour: 'numeric',
						minute: '2-digit'
					})}
				</p>
			{/if}
			{#if !calendarLoading && calendarEvents.length > 0}
				<CalendarDayItems events={calendarEvents} tasks={[]} />
			{/if}
		</div>
	</div>

	<!-- ── Day Planner ───────────────────────────────────────────────────── -->
	<div class="bg-surface rounded-xl shadow-sm border border-line-soft">
		<button
			type="button"
			class="flex min-h-[44px] w-full items-center gap-2 px-4 py-2 text-left"
			aria-expanded={plannerOpen}
			on:click={() => (plannerOpen = !plannerOpen)}
		>
			<Sparkles size={16} strokeWidth={2.2} class="shrink-0 text-accent" />
			<span class="min-w-0 flex-1 font-display text-base font-semibold text-ink">Day Planner</span>
			{#if suggestions.length > 0}
				<span class="rounded-full bg-surface2 px-2 py-0.5 text-[11px] font-bold text-ink-soft"
					>{suggestions.length}</span
				>
			{/if}
			<ChevronDown
				size={16}
				strokeWidth={2.4}
				class="shrink-0 text-ink-soft transition-transform {plannerOpen ? '' : '-rotate-90'}"
			/>
		</button>

		{#if plannerOpen}
			<div class="space-y-1.5 border-t border-line-soft px-3 py-3">
				{#if suggestions.length === 0}
					<p class="rounded-lg border border-dashed border-line-soft px-3 py-4 text-center text-xs text-ink-soft">
						Nothing to plan right now — your day looks clear.
					</p>
				{:else}
					{#each suggestions as suggestion (suggestion.task.id)}
						<div class="flex items-center gap-2 rounded-lg border border-line-soft bg-surface px-2 py-1.5">
							<button
								type="button"
								class="min-w-0 flex-1 text-left"
								on:click={() => uiActions.openSheet(suggestion.task.id)}
							>
								<span class="block truncate text-sm text-ink">{suggestion.task.title}</span>
								<span class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
									<span
										class="inline-flex items-center rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-semibold text-ink"
										>{suggestion.reason}</span
									>
									{#if suggestion.containerTitle}
										<span class="truncate text-[11px] text-ink-soft">{suggestion.containerTitle}</span>
									{/if}
								</span>
							</button>
							<button
								type="button"
								class="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-primary px-3 text-xs font-semibold text-on-primary"
								on:click={() => addToMyDay(suggestion)}
							>
								<Plus size={14} strokeWidth={2.6} /> Add
							</button>
							<button
								type="button"
								class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-soft hover:bg-surface2 hover:text-ink"
								aria-label="Dismiss suggestion for today"
								on:click={() => dismissSuggestion(suggestion.task.id)}
							>
								<X size={15} strokeWidth={2.4} />
							</button>
						</div>
					{/each}
				{/if}
			</div>
		{/if}
	</div>
</div>

{#if weather && !weather.configured && !editingLocation}
	<p class="text-xs text-ink-soft">
		Set your household weather location to get weather-aware suggestions.
	</p>
{/if}
