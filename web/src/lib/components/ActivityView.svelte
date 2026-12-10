<script lang="ts">
	// The family activity stream: who changed what, newest first.
	//
	// Every entry is a snapshot the API wrote when the change happened, so the
	// feed still reads correctly after an item is renamed, archived, or purged.
	// The same privacy predicate as the rest of the workspace filters it: a
	// member never sees another member's private items.
	import { onMount, onDestroy } from 'svelte';
	import {
		CheckSquare,
		CalendarDays,
		Database,
		FolderKanban,
		History,
		LayoutTemplate,
		ListChecks,
		ListTree,
		Loader2,
		Lock,
		Mail,
		Settings2,
		UserPlus
	} from 'lucide-svelte';
	import { activityAPI, DATA_CHANGED } from '$lib/api';
	import { appStore } from '$lib/stores/app';
	import { fail } from '$lib/stores/feedback';
	import { formatRelative } from '$lib/format';
	import type { IconComponent } from '$lib/icons';
	import type { ActivityEntityType, ActivityEvent } from '$lib/types';
	import Avatar from './Avatar.svelte';

	const PAGE_SIZE = 50;

	const TYPE_ICON: Record<string, IconComponent> = {
		project: FolderKanban,
		list: ListChecks,
		task: CheckSquare,
		subtask: ListTree,
		member: UserPlus,
		invitation: Mail,
		household: Settings2,
		family: Database,
		column: ListChecks,
		template: LayoutTemplate,
		calendar: CalendarDays
	};

	const FILTERS: { value: '' | ActivityEntityType; label: string }[] = [
		{ value: '', label: 'All' },
		{ value: 'task', label: 'Tasks' },
		{ value: 'subtask', label: 'Steps' },
		{ value: 'project', label: 'Projects' },
		{ value: 'list', label: 'Lists' },
		{ value: 'template', label: 'Templates' },
		{ value: 'calendar', label: 'Calendars' },
		{ value: 'member', label: 'Members' },
		{ value: 'household', label: 'Settings' }
	];

	let events: ActivityEvent[] = [];
	let loading = true;
	let loadingMore = false;
	let nextCursor: number | null = null;
	let typeFilter: '' | ActivityEntityType = '';
	let actorFilter = '';
	let reloadTimer: ReturnType<typeof setTimeout> | null = null;

	$: actors = $appStore.members.filter((m) => m.userId);
	$: groups = groupByDay(events);

	function iconFor(event: ActivityEvent): IconComponent {
		return TYPE_ICON[event.entityType] ?? History;
	}

	/** A private event gets a lock; deletions and purges read in the danger tone. */
	function tone(event: ActivityEvent): string {
		if (event.action.endsWith('.deleted') || event.action.endsWith('.purged')) {
			return 'bg-danger-bg text-danger-text';
		}
		if (event.action.endsWith('.completed') || event.action === 'member.joined') {
			return 'bg-ok-line/40 text-ok-text';
		}
		return 'bg-surface2 text-primary';
	}

	function actorMember(event: ActivityEvent) {
		return $appStore.members.find((m) => m.userId === event.actorUserId) ?? null;
	}

	function dayLabel(iso: string): string {
		const d = new Date(iso);
		const now = new Date();
		const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
		const startThen = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
		const diffDays = Math.round((startToday - startThen) / 86_400_000);
		if (diffDays <= 0) return 'Today';
		if (diffDays === 1) return 'Yesterday';
		return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
	}

	function groupByDay(list: ActivityEvent[]): { label: string; events: ActivityEvent[] }[] {
		const out: { label: string; events: ActivityEvent[] }[] = [];
		for (const event of list) {
			const label = dayLabel(event.createdAt);
			const last = out[out.length - 1];
			if (last && last.label === label) last.events.push(event);
			else out.push({ label, events: [event] });
		}
		return out;
	}

	async function load() {
		loading = true;
		try {
			const page = await activityAPI.list({
				limit: PAGE_SIZE,
				entityType: typeFilter || null,
				actor: actorFilter || null
			});
			events = page.events;
			nextCursor = page.nextCursor;
		} catch {
			fail('Could not load the activity stream.');
		} finally {
			loading = false;
		}
	}

	async function loadMore() {
		if (nextCursor === null) return;
		loadingMore = true;
		try {
			const page = await activityAPI.list({
				limit: PAGE_SIZE,
				before: nextCursor,
				entityType: typeFilter || null,
				actor: actorFilter || null
			});
			events = [...events, ...page.events];
			nextCursor = page.nextCursor;
		} catch {
			fail('Could not load more activity.');
		} finally {
			loadingMore = false;
		}
	}

	function onDataChanged() {
		// A burst of writes (a reorder, a sync) should reload once, not per write.
		if (reloadTimer) clearTimeout(reloadTimer);
		reloadTimer = setTimeout(() => void load(), 400);
	}

	onMount(() => {
		void load();
		window.addEventListener(DATA_CHANGED, onDataChanged);
	});

	onDestroy(() => {
		window.removeEventListener(DATA_CHANGED, onDataChanged);
		if (reloadTimer) clearTimeout(reloadTimer);
	});
</script>

<section class="mx-auto max-w-3xl">
	<header class="mb-5 flex items-center gap-3">
		<span
			class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-soft bg-surface2 text-primary"
		>
			<History size={20} strokeWidth={2.1} />
		</span>
		<div>
			<h1 class="font-display text-xl font-bold text-ink">Activity</h1>
			<p class="text-sm text-ink-soft">Who changed what in this family, newest first.</p>
		</div>
	</header>

	<div class="mb-5 flex flex-wrap items-center gap-2">
		<div class="flex flex-wrap gap-1.5" role="group" aria-label="Filter by type">
			{#each FILTERS as filter (filter.value)}
				<button
					type="button"
					class="h-9 rounded-full border px-3 text-xs font-semibold transition-colors {typeFilter ===
					filter.value
						? 'border-primary bg-primary text-on-primary'
						: 'border-line-soft bg-surface text-ink-soft hover:text-ink'}"
					aria-pressed={typeFilter === filter.value}
					on:click={() => {
						typeFilter = filter.value;
						void load();
					}}
				>
					{filter.label}
				</button>
			{/each}
		</div>
		<div class="ml-auto">
			<label class="sr-only" for="activity-actor">Filter by person</label>
			<select
				id="activity-actor"
				bind:value={actorFilter}
				on:change={() => void load()}
				class="h-9 rounded-xl border border-line bg-surface px-3 text-xs font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-accent"
			>
				<option value="">Everyone</option>
				{#each actors as member (member.userId)}
					<option value={member.userId}>{member.name}</option>
				{/each}
			</select>
		</div>
	</div>

	{#if loading}
		<div class="flex items-center justify-center rounded-2xl border border-line-soft py-14 text-ink-soft">
			<Loader2 size={20} class="mr-2 animate-spin" /> Loading…
		</div>
	{:else if events.length === 0}
		<div class="rounded-2xl border border-dashed border-line-soft px-6 py-14 text-center">
			<History size={24} class="mx-auto text-ink-soft" strokeWidth={1.8} />
			<h2 class="mt-3 font-display text-lg font-bold text-ink">No activity yet</h2>
			<p class="mt-1 text-sm text-ink-soft">
				Changes to projects, lists, tasks, and the family show up here.
			</p>
		</div>
	{:else}
		<div class="space-y-6">
			{#each groups as group (group.label)}
				<div>
					<h2
						class="mb-2 px-1 text-[11px] font-bold uppercase tracking-wide text-ink-soft"
					>
						{group.label}
					</h2>
					<ul class="space-y-1.5">
						{#each group.events as event (event.id)}
							<li
								class="flex items-start gap-3 rounded-2xl border border-line-soft bg-surface p-3 shadow-soft"
							>
								<span
									class="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl {tone(
										event
									)}"
								>
									<svelte:component this={iconFor(event)} size={17} strokeWidth={2.1} />
								</span>
								<div class="min-w-0 flex-1">
									<p class="text-sm text-ink">
										<span class="font-semibold">{event.actorName}</span>
										{event.summary}
										{#if event.visibility === 'private'}
											<Lock
												size={12}
												strokeWidth={2.4}
												class="ml-1 inline text-ink-soft"
											/>
										{/if}
									</p>
									<p class="mt-0.5 text-xs text-ink-soft">{formatRelative(event.createdAt)}</p>
								</div>
								<Avatar member={actorMember(event)} size={26} />
							</li>
						{/each}
					</ul>
				</div>
			{/each}
		</div>

		{#if nextCursor !== null}
			<div class="mt-5 flex justify-center">
				<button
					type="button"
					class="inline-flex h-10 items-center gap-2 rounded-xl border border-line-soft bg-surface px-4 text-sm font-semibold text-ink-soft hover:text-ink disabled:opacity-60"
					disabled={loadingMore}
					on:click={loadMore}
				>
					{#if loadingMore}<Loader2 size={15} class="animate-spin" />{/if} Load more
				</button>
			</div>
		{/if}
	{/if}
</section>
