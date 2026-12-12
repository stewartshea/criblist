<script lang="ts">
	// The global search view: a client-side filter across every active project,
	// list, and task loaded into `$appStore`. Results are grouped — Projects &
	// Lists, open Tasks, then a collapsible Completed drawer at the bottom — and
	// reuse `TaskRow` so 1-tap check-off, star, and tap-to-open `TaskSheet` all
	// work in place. Completed matches are never interleaved with open ones.
	import { onMount } from 'svelte';
	import { Search, X, ChevronDown, Lock, Users, Globe } from 'lucide-svelte';
	import { appStore } from '$lib/stores/app';
	import { uiStore, uiActions } from '$lib/stores/ui';
	import { containerTitle } from '$lib/format';
	import { searchWorkspace } from '$lib/search';
	import type { Container } from '$lib/types';
	import ContainerIcon from './ContainerIcon.svelte';
	import TaskRow from './TaskRow.svelte';

	let inputEl: HTMLInputElement;
	let showCompleted = false;

	$: query = $uiStore.searchQuery;
	$: results = searchWorkspace($appStore, query);

	// Totals shown in the empty-query prompt (active containers only).
	$: projects = $appStore.containers.filter(
		(c) => c.kind === 'project' && !c.archivedAt && !c.deletedAt
	);
	$: lists = $appStore.containers.filter((c) => c.kind === 'list' && !c.archivedAt && !c.deletedAt);

	// Open-task counts per container key, for the container rows' badges.
	$: openByContainer = $appStore.tasks.reduce<Record<string, number>>((acc, t) => {
		if (t.completed) return acc;
		if (t.listId !== null) acc[`list-${t.listId}`] = (acc[`list-${t.listId}`] ?? 0) + 1;
		if (t.projectId !== null) acc[`project-${t.projectId}`] = (acc[`project-${t.projectId}`] ?? 0) + 1;
		return acc;
	}, {});

	$: matchedProjects = results.containers.filter((c) => c.kind === 'project').length;
	$: matchedLists = results.containers.filter((c) => c.kind === 'list').length;
	$: hasContainers = results.containers.length > 0;
	$: hasOpen = results.openTasks.length > 0;
	$: hasCompleted = results.completedTasks.length > 0;
	$: hasAny = hasContainers || hasOpen || hasCompleted;

	$: summary = [
		matchedLists > 0 ? `${matchedLists} ${matchedLists === 1 ? 'list' : 'lists'}` : null,
		matchedProjects > 0 ? `${matchedProjects} ${matchedProjects === 1 ? 'project' : 'projects'}` : null,
		results.openTasks.length > 0
			? `${results.openTasks.length} ${results.openTasks.length === 1 ? 'task' : 'tasks'}`
			: null,
		hasCompleted ? `${results.completedTasks.length} completed` : null
	]
		.filter(Boolean)
		.join(' · ');

	// Refocus on every focus-token bump (Cmd/Ctrl+K, `/`), and autofocus on mount.
	let lastFocusAt = -1;
	$: if ($uiStore.searchFocusAt !== lastFocusAt) {
		lastFocusAt = $uiStore.searchFocusAt;
		if (typeof inputEl !== 'undefined') inputEl.focus();
	}
	onMount(() => inputEl?.focus());

	function clearQuery() {
		uiActions.setSearchQuery('');
		inputEl?.focus();
	}
	function selectContainer(c: Container) {
		uiActions.selectContainer(c.kind, c.id, c.defaultView);
	}
	function openCount(c: Container): number {
		return openByContainer[`${c.kind}-${c.id}`] ?? 0;
	}
</script>

<div class="space-y-4">
	<div class="relative">
		<Search
			size={18}
			strokeWidth={2.2}
			class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft"
		/>
		<input
			bind:this={inputEl}
			type="search"
			class="h-11 w-full rounded-xl border border-line bg-surface pl-10 pr-12 text-[15px] text-ink focus:outline-none focus:ring-2 focus:ring-accent"
			placeholder="Search lists, projects, and tasks…"
			aria-label="Search lists, projects, and tasks"
			enterkeyhint="search"
			value={query}
			on:input={(e) => uiActions.setSearchQuery(e.currentTarget.value)}
		/>
		{#if query}
			<button
				type="button"
				class="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-ink-soft hover:bg-surface2 hover:text-ink"
				aria-label="Clear search"
				on:click={clearQuery}
			>
				<X size={17} strokeWidth={2.4} />
			</button>
		{/if}
	</div>

	{#if results.tokens.length === 0}
		<div class="rounded-2xl border border-dashed border-line-soft px-6 py-14 text-center">
			<span class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-surface2 text-ink-soft">
				<Search size={22} strokeWidth={2} />
			</span>
			<p class="mt-4 text-sm font-medium text-ink">
				Search across {projects.length}
				{projects.length === 1 ? 'project' : 'projects'}, {lists.length}
				{lists.length === 1 ? 'list' : 'lists'}, and {$appStore.tasks.length}
				{$appStore.tasks.length === 1 ? 'task' : 'tasks'}
			</p>
			<p class="mt-1 text-xs text-ink-soft">Matches titles, notes, labels, and subtasks</p>
		</div>
	{:else if !hasAny}
		<div class="rounded-2xl border border-dashed border-line-soft px-6 py-12 text-center">
			<p class="text-sm font-medium text-ink">No matches for “{results.query}”</p>
			<p class="mt-1 text-xs text-ink-soft">Try fewer or different words.</p>
			<button
				type="button"
				class="mt-5 inline-flex h-11 items-center gap-2 rounded-xl border border-line bg-surface px-5 text-sm font-semibold text-ink hover:bg-surface2"
				on:click={clearQuery}
			>
				Clear search
			</button>
		</div>
	{:else}
		<p class="px-1 text-sm text-ink-soft">{summary}</p>

		<div class="space-y-5">
			{#if hasContainers}
				<section class="space-y-2">
					<h2 class="px-1 text-xs font-bold uppercase tracking-wide text-ink-soft">
						Projects &amp; Lists
					</h2>
					<div class="space-y-2">
						{#each results.containers as c (`${c.kind}-${c.id}`)}
							<button
								type="button"
								class="flex w-full items-center gap-3 rounded-xl border border-line-soft bg-surface px-3 min-h-[48px] text-left shadow-sm transition-colors hover:border-line"
								on:click={() => selectContainer(c)}
							>
								<span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface2 text-primary border border-line-soft">
									<ContainerIcon icon={c.icon} kind={c.kind} size={18} strokeWidth={2.1} />
								</span>
								<span class="min-w-0 flex-1">
									<span class="block truncate font-medium text-ink">{containerTitle(c)}</span>
									<span class="mt-0.5 flex items-center gap-1.5 text-xs text-ink-soft">
										<span>{c.kind === 'project' ? 'Project' : 'List'}</span>
										<span aria-hidden="true">·</span>
										<span>{openCount(c)} open</span>
									</span>
								</span>
								{#if c.isPublic}
									<span
										class="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full bg-accent px-2 text-[10px] font-bold uppercase tracking-wide text-on-accent"
										title="This list has a live public link"
									>
										<Globe size={11} strokeWidth={2.6} /> Public
									</span>
								{/if}
								<span
									class="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[11px] font-semibold {c.visibility ===
									'private'
										? 'bg-surface2 text-ink-soft'
										: 'bg-accent-soft text-ink'}"
								>
									{#if c.visibility === 'private'}
										<Lock size={11} strokeWidth={2.4} /> Private
									{:else}
										<Users size={11} strokeWidth={2.4} /> Family
									{/if}
								</span>
							</button>
						{/each}
					</div>
				</section>
			{/if}

			{#if hasOpen}
				<section class="space-y-2">
					<h2 class="px-1 text-xs font-bold uppercase tracking-wide text-ink-soft">Tasks</h2>
					<div class="space-y-2">
						{#each results.openTasks as match (match.task.id)}
							<div>
								<TaskRow task={match.task} showContext members={$appStore.members} />
								{#if match.matchHint}
									<p class="mt-1.5 truncate px-4 text-xs text-ink-soft">{match.matchHint}</p>
								{/if}
							</div>
						{/each}
					</div>
				</section>
			{/if}

			{#if hasCompleted}
				<div class="pt-1">
					<button
						type="button"
						class="flex h-11 w-full items-center gap-2 rounded-lg px-1 text-sm font-semibold text-ink-soft hover:text-ink"
						aria-expanded={showCompleted}
						on:click={() => (showCompleted = !showCompleted)}
					>
						<ChevronDown
							size={16}
							strokeWidth={2.4}
							class="transition-transform {showCompleted ? '' : '-rotate-90'}"
						/>
						Completed
						<span class="rounded-full bg-surface2 px-1.5 text-[11px] text-ink-soft">
							{results.completedTasks.length}
						</span>
					</button>
					{#if showCompleted}
						<div class="mt-1 space-y-2">
							{#each results.completedTasks as match (match.task.id)}
								<div>
									<TaskRow task={match.task} showContext members={$appStore.members} />
									{#if match.matchHint}
										<p class="mt-1.5 truncate px-4 text-xs text-ink-soft">{match.matchHint}</p>
									{/if}
								</div>
							{/each}
						</div>
					{/if}
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	/* We ship our own themed clear button; suppress the UA's search cancel glyph. */
	input[type='search']::-webkit-search-cancel-button {
		-webkit-appearance: none;
		appearance: none;
	}
</style>
