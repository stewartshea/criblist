<script lang="ts">
	// Wunderlist mode: a fast quick-add bar over tactile task rows, with a
	// collapsible Completed section. When `groupByColumn` is set (a project shown
	// as a list) the active rows are grouped under their board column.
	import { Plus, Star, ChevronDown } from 'lucide-svelte';
	import { appStore, columnsFor, splitCompleted, taskActions } from '$lib/stores/app';
	import { PRIORITY_LABEL, PRIORITY_ORDER } from '$lib/format';
	import { todayIso, type Container, type Priority, type SmartView, type Task } from '$lib/types';
	import type { TaskCreate } from '$lib/api';
	import TaskRow from './TaskRow.svelte';

	export let tasks: Task[] = [];
	export let container: Container | null = null;
	export let smartView: SmartView | null = null;
	export let showContext = false;
	export let groupByColumn = false;
	export let emptyText = 'Nothing here yet — add your first task above.';

	let title = '';
	let due = '';
	let priority: Priority = 'normal';
	let starred = false;
	let showCompleted = false;
	let columnId: number | null = null;

	$: columns = container ? columnsFor(container) : [];
	$: if (columns.length > 0 && (columnId === null || !columns.some((c) => c.id === columnId))) {
		columnId = columns[0].id;
	}
	$: split = splitCompleted(tasks);

	function bucketFor(t: Task): number | null {
		if (columns.length === 0) return null;
		if (t.columnId !== null && columns.some((c) => c.id === t.columnId)) return t.columnId;
		return columns[0].id;
	}
	$: groups =
		groupByColumn && container
			? columns.map((column) => ({
					column,
					tasks: split.active.filter((t) => bucketFor(t) === column.id)
				}))
			: null;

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
			<input type="date" class={field} bind:value={due} aria-label="Due date" />
			<select class={field} bind:value={priority} aria-label="Priority">
				{#each PRIORITY_ORDER as p}
					<option value={p}>{PRIORITY_LABEL[p]} priority</option>
				{/each}
			</select>
			{#if groupByColumn && columns.length > 1}
				<select class={field} bind:value={columnId} aria-label="Column">
					{#each columns as col (col.id)}
						<option value={col.id}>{col.title}</option>
					{/each}
				</select>
			{/if}
		</div>
	</form>

	{#if split.active.length === 0 && split.completed.length === 0}
		<p class="rounded-xl border border-dashed border-line-soft px-4 py-8 text-center text-sm text-ink-soft">
			{emptyText}
		</p>
	{/if}

	{#if groups}
		{#each groups as group (group.column.id)}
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
			{#each split.active as task (task.id)}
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
