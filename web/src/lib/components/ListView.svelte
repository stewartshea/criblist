<script lang="ts">
	// Wunderlist mode: a fast quick-add bar over tactile task rows, with a
	// collapsible Completed section. When `groupByColumn` is set (a project shown
	// as a list) the active rows are grouped under their board column — unless
	// the active `sortMode` is `label`, which takes precedence and groups by
	// label instead. A multi-select label filter bar narrows the open rows.
	import { Plus, Star, ChevronDown, X } from 'lucide-svelte';
	import { appStore, columnsFor, splitCompleted, taskActions } from '$lib/stores/app';
	import { labelColorClass, PRIORITY_LABEL, PRIORITY_ORDER } from '$lib/format';
	import { groupTasksByLabel, labelFilterModel, sortTasks, taskMatchesLabels, UNLABELED } from '$lib/sort';
	import { todayIso, type Container, type Priority, type SmartView, type SortMode, type Task } from '$lib/types';
	import type { TaskCreate } from '$lib/api';
	import TaskRow from './TaskRow.svelte';
	import LabelFilterBar from './LabelFilterBar.svelte';

	export let tasks: Task[] = [];
	export let container: Container | null = null;
	export let smartView: SmartView | null = null;
	export let showContext = false;
	export let groupByColumn = false;
	export let emptyText = 'Nothing here yet — add your first task above.';
	export let sortMode: SortMode = 'manual';
	export let activeLabels: string[] = [];
	export let onToggleLabel: (key: string) => void = () => {};
	export let onClearLabels: () => void = () => {};

	let title = '';
	let due = '';
	let priority: Priority = 'normal';
	let starred = false;
	let showCompleted = false;
	let columnId: number | null = null;
	let collapsedLabels = new Set<string>();

	$: columns = container ? columnsFor(container) : [];
	$: if (columns.length > 0 && (columnId === null || !columns.some((c) => c.id === columnId))) {
		columnId = columns[0].id;
	}
	$: split = splitCompleted(tasks);
	$: openTasks = split.active;
	$: filterModel = labelFilterModel(openTasks);
	$: filteredOpen = openTasks.filter((t) => taskMatchesLabels(t, activeLabels));
	// When exactly one real label filter is active, quick-add pre-applies it so a
	// mid-shop capture lands tagged and stays visible.
	$: preLabel =
		activeLabels.length === 1 ? filterModel.options.find((o) => o.key === activeLabels[0]) ?? null : null;

	function bucketFor(t: Task): number | null {
		if (columns.length === 0) return null;
		if (t.columnId !== null && columns.some((c) => c.id === t.columnId)) return t.columnId;
		return columns[0].id;
	}

	$: labelGroups = sortMode === 'label' ? groupTasksByLabel(filteredOpen) : null;
	$: columnGroups =
		!labelGroups && groupByColumn && container
			? columns.map((column) => ({
					column,
					tasks: sortTasks(
						filteredOpen.filter((t) => bucketFor(t) === column.id),
						sortMode
					)
				}))
			: null;
	$: flatTasks = !labelGroups && !columnGroups ? sortTasks(filteredOpen, sortMode) : [];

	function toggleLabelGroup(key: string) {
		const next = new Set(collapsedLabels);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		collapsedLabels = next;
	}

	async function add() {
		const text = title.trim();
		if (!text) return;
		const input: TaskCreate = { title: text };
		if (container) {
			if (container.kind === 'list') input.listId = container.id;
			else input.projectId = container.id;
			if (columnId !== null) input.columnId = columnId;
		} else if (smartView === 'my_day') {
			input.myDayDate = todayIso();
		} else if (smartView === 'assigned') {
			input.assignedToUserId = $appStore.user?.id ?? null;
		}
		if (preLabel) input.labels = [preLabel.label];
		if (starred) input.starred = true;
		if (due) input.dueDate = due;
		if (priority !== 'normal') input.priority = priority;
		await taskActions.create(input);
		title = '';
		due = '';
		priority = 'normal';
		starred = false;
	}

	async function clearCompleted() {
		for (const task of split.completed) await taskActions.remove(task.id);
	}

	const field =
		'h-9 rounded-lg border border-line-soft bg-surface px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';
</script>

<div class="space-y-3">
	<form class="rounded-xl border border-line bg-surface shadow-sm" on:submit|preventDefault={add}>
		<div class="flex items-center gap-1.5 p-1.5">
			<button
				type="button"
				class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors {starred
					? 'text-accent'
					: 'text-ink-soft hover:text-ink'}"
				aria-pressed={starred}
				aria-label="Star this task"
				on:click={() => (starred = !starred)}
			>
				<Star size={18} strokeWidth={2.2} fill={starred ? 'currentColor' : 'none'} />
			</button>
			<input
				class="h-11 min-w-0 flex-1 rounded-lg border-0 bg-transparent px-1 text-[15px] text-ink focus:outline-none focus:ring-0"
				placeholder="Add a task…"
				bind:value={title}
				aria-label="New task title"
			/>
			<button
				type="submit"
				class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary disabled:opacity-40"
				disabled={!title.trim()}
				aria-label="Add task"
			>
				<Plus size={20} strokeWidth={2.6} />
			</button>
		</div>
		<div class="flex flex-wrap items-center gap-2 border-t border-line-soft px-2 py-1.5">
			{#if preLabel}
				<span class="inline-flex h-9 items-center gap-1.5 rounded-full border border-accent bg-accent-soft pl-3 pr-1.5 text-xs font-semibold text-ink">
					<span class="h-1.5 w-1.5 rounded-full {labelColorClass(preLabel.label)}" aria-hidden="true"></span>
					{preLabel.label}
					<button
						type="button"
						class="flex h-7 w-7 items-center justify-center rounded-full hover:bg-surface"
						aria-label="Remove {preLabel.label} filter"
						on:click={() => onToggleLabel(preLabel.key)}
					>
						<X size={13} strokeWidth={2.6} />
					</button>
				</span>
			{/if}
			<input type="date" class={field} bind:value={due} aria-label="Due date" />
			<select class={field} bind:value={priority} aria-label="Priority">
				{#each PRIORITY_ORDER as p}
					<option value={p}>{PRIORITY_LABEL[p]} priority</option>
				{/each}
			</select>
			{#if groupByColumn && columns.length > 1 && sortMode !== 'label'}
				<select class={field} bind:value={columnId} aria-label="Column">
					{#each columns as col (col.id)}
						<option value={col.id}>{col.title}</option>
					{/each}
				</select>
			{/if}
		</div>
	</form>

	<!-- Optional page-level content pinned between the quick-add bar and the
	     task list (e.g. the My Day briefing), so the quick-add stays the first
	     thing on the page on mobile. -->
	{#if $$slots.afterQuickAdd}
		<slot name="afterQuickAdd" />
	{/if}

	<LabelFilterBar tasks={openTasks} {activeLabels} onToggle={onToggleLabel} onClear={onClearLabels} />

	{#if split.active.length === 0 && split.completed.length === 0}
		<p class="rounded-xl border border-dashed border-line-soft px-4 py-8 text-center text-sm text-ink-soft">
			{emptyText}
		</p>
	{:else if activeLabels.length > 0 && filteredOpen.length === 0}
		<p class="rounded-xl border border-dashed border-line-soft px-4 py-6 text-center text-sm text-ink-soft">
			No open tasks match this filter.
		</p>
	{/if}

	{#if labelGroups}
		{#if labelGroups.groups.length > 0}
			<div class="space-y-2">
				{#each labelGroups.groups as group (group.key)}
					{@const collapsed = collapsedLabels.has(group.key)}
					<section class="space-y-2">
						<button
							type="button"
							class="flex h-11 w-full items-center gap-2 rounded-lg px-1 text-sm font-bold text-ink hover:bg-surface2"
							aria-expanded={!collapsed}
							on:click={() => toggleLabelGroup(group.key)}
						>
							<ChevronDown
								size={16}
								strokeWidth={2.4}
								class="shrink-0 transition-transform {collapsed ? '-rotate-90' : ''}"
							/>
							<span class="h-2.5 w-2.5 shrink-0 rounded-full {labelColorClass(group.label)}" aria-hidden="true"></span>
							<span class="min-w-0 flex-1 truncate text-left">{group.label}</span>
							<span class="rounded-full bg-surface2 px-1.5 text-[11px] font-bold text-ink-soft">{group.tasks.length}</span>
						</button>
						{#if !collapsed}
							<div class="space-y-2">
								{#each group.tasks as task (task.id)}
									<TaskRow {task} {showContext} members={$appStore.members} />
								{/each}
							</div>
						{/if}
					</section>
				{/each}
			</div>
		{/if}

		{#if labelGroups.unlabeled.length > 0}
			<section class="space-y-2 pt-1">
				<button
					type="button"
					class="flex h-11 w-full items-center gap-2 rounded-lg px-1 text-sm font-bold text-ink-soft hover:bg-surface2 hover:text-ink"
					aria-expanded={!collapsedLabels.has(UNLABELED)}
					on:click={() => toggleLabelGroup(UNLABELED)}
				>
					<ChevronDown
						size={16}
						strokeWidth={2.4}
						class="shrink-0 transition-transform {collapsedLabels.has(UNLABELED) ? '-rotate-90' : ''}"
					/>
					<span class="h-2.5 w-2.5 shrink-0 rounded-full bg-line" aria-hidden="true"></span>
					<span class="min-w-0 flex-1 truncate text-left">Unlabeled</span>
					<span class="rounded-full bg-surface2 px-1.5 text-[11px] font-bold text-ink-soft">{labelGroups.unlabeled.length}</span>
				</button>
				{#if !collapsedLabels.has(UNLABELED)}
					<div class="space-y-2">
						{#each labelGroups.unlabeled as task (task.id)}
							<TaskRow {task} {showContext} members={$appStore.members} />
						{/each}
					</div>
				{/if}
			</section>
		{/if}
	{:else if columnGroups}
		{#each columnGroups as group (group.column.id)}
			{#if group.tasks.length > 0}
				<section class="space-y-2">
					<h3 class="flex items-center gap-2 px-1 pt-1 text-xs font-bold uppercase tracking-wide text-ink-soft">
						{group.column.title}
						<span class="rounded-full bg-surface2 px-1.5 text-[11px] text-ink-soft">{group.tasks.length}</span>
					</h3>
					{#each group.tasks as task (task.id)}
						<TaskRow {task} {showContext} members={$appStore.members} />
					{/each}
				</section>
			{/if}
		{/each}
	{:else}
		<div class="space-y-2">
			{#each flatTasks as task (task.id)}
				<TaskRow {task} {showContext} members={$appStore.members} />
			{/each}
		</div>
	{/if}

	{#if split.completed.length > 0}
		<div class="pt-1">
			<div class="flex items-center gap-2">
				<button
					type="button"
					class="flex h-11 flex-1 items-center gap-2 rounded-lg px-1 text-sm font-semibold text-ink-soft hover:text-ink"
					aria-expanded={showCompleted}
					on:click={() => (showCompleted = !showCompleted)}
				>
					<ChevronDown size={16} strokeWidth={2.4} class="transition-transform {showCompleted ? '' : '-rotate-90'}" />
					Completed
					<span class="rounded-full bg-surface2 px-1.5 text-[11px] text-ink-soft">{split.completed.length}</span>
				</button>
				<button
					type="button"
					class="h-9 shrink-0 rounded-lg px-3 text-xs font-semibold text-ink-soft hover:text-danger-text"
					on:click={clearCompleted}
				>
					Clear completed
				</button>
			</div>
			{#if showCompleted}
				<div class="mt-1 space-y-2">
					{#each split.completed as task (task.id)}
						<TaskRow {task} {showContext} members={$appStore.members} />
					{/each}
				</div>
			{/if}
		</div>
	{/if}
</div>
