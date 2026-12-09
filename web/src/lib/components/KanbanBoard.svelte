<script lang="ts">
	// Trello mode: a horizontal board of lanes with HTML5 drag-and-drop between
	// them. On mobile the board becomes a single snap-scrolling column at a time
	// with a column switcher and a 1-tap "Move" control, so a phone never has to
	// fight two axes of scrolling.
	import { Plus, X } from 'lucide-svelte';
	import { appStore, columnsFor, containerActions, taskActions } from '$lib/stores/app';
	import { sortTasks, taskMatchesLabels } from '$lib/sort';
	import type { TaskCreate } from '$lib/api';
	import type { Column, Container, SortMode, Task } from '$lib/types';
	import TaskCard from './TaskCard.svelte';
	import LabelFilterBar from './LabelFilterBar.svelte';
	import Modal from './Modal.svelte';

	export let container: Container;
	export let tasks: Task[] = [];
	export let sortMode: SortMode = 'manual';
	export let activeLabels: string[] = [];
	export let onToggleLabel: (key: string) => void = () => {};
	export let onClearLabels: () => void = () => {};

	let dragTaskId: number | null = null;
	let dragOverColumn: number | null = null;
	let composer: number | null = null;
	let composerText = '';
	let addColumnOpen = false;
	let addColumnText = '';
	let moveTask: Task | null = null;
	let mobileColumn: number | null = null;

	$: columns = columnsFor(container);
	$: if (columns.length > 0 && !columns.some((c) => c.id === mobileColumn)) {
		mobileColumn = columns[0].id;
	}

	function bucketFor(t: Task): number | null {
		if (columns.length === 0) return null;
		if (t.columnId !== null && columns.some((c) => c.id === t.columnId)) return t.columnId;
		return columns[0].id;
	}
	$: visibleTasks = tasks.filter((t) => taskMatchesLabels(t, activeLabels));
	$: grouped = columns.map((column) => ({
		column,
		items: sortTasks(
			visibleTasks.filter((t) => bucketFor(t) === column.id),
			sortMode
		)
	}));

	function onDragStart(event: DragEvent, task: Task) {
		dragTaskId = task.id;
		event.dataTransfer?.setData('text/plain', String(task.id));
		if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
	}
	function onDragEnd() {
		dragTaskId = null;
		dragOverColumn = null;
	}
	function onDragOver(event: DragEvent, columnId: number) {
		event.preventDefault();
		dragOverColumn = columnId;
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
	}
	async function onDrop(event: DragEvent, columnId: number) {
		event.preventDefault();
		const id = dragTaskId ?? Number(event.dataTransfer?.getData('text/plain'));
		dragOverColumn = null;
		dragTaskId = null;
		if (!id) return;
		const position = tasks.filter((t) => bucketFor(t) === columnId).length;
		await taskActions.move(id, columnId, position);
	}

	async function addCard(event: SubmitEvent, columnId: number) {
		event.preventDefault();
		const text = composerText.trim();
		if (!text) return;
		const input: TaskCreate = { title: text, columnId };
		if (container.kind === 'list') input.listId = container.id;
		else input.projectId = container.id;
		await taskActions.create(input);
		composerText = '';
	}
	function cardKeydown(event: KeyboardEvent, columnId: number) {
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault();
			void addCard(event as unknown as SubmitEvent, columnId);
		}
	}

	async function addColumn(event: SubmitEvent) {
		event.preventDefault();
		const text = addColumnText.trim();
		if (!text) return;
		await containerActions.addColumn(container, text);
		addColumnText = '';
		addColumnOpen = false;
	}

	async function doMove(column: Column) {
		if (!moveTask) return;
		const position = tasks.filter((t) => bucketFor(t) === column.id).length;
		const id = moveTask.id;
		moveTask = null;
		await taskActions.move(id, column.id, position);
	}

	function scrollToColumn(id: number) {
		mobileColumn = id;
		if (typeof document === 'undefined') return;
		document.getElementById(`lane-${id}`)?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
	}
</script>

<div class="mb-3">
	<LabelFilterBar tasks={tasks} {activeLabels} onToggle={onToggleLabel} onClear={onClearLabels} />
</div>

<!-- Mobile column switcher -->
{#if columns.length > 1}
	<div class="mb-3 md:hidden">
		<label class="sr-only" for="kanban-column">Column</label>
		<select
			id="kanban-column"
			class="h-11 w-full rounded-xl border border-line bg-surface px-3 text-sm font-semibold text-ink"
			value={mobileColumn ?? ''}
			on:change={(e) => scrollToColumn(Number(e.currentTarget.value))}
		>
			{#each grouped as group (group.column.id)}
				<option value={group.column.id}>{group.column.title} ({group.items.length})</option>
			{/each}
		</select>
	</div>
{/if}

<div class="board-scroll flex snap-x snap-mandatory items-start gap-4 overflow-x-auto pb-4 md:snap-none">
	{#each grouped as group (group.column.id)}
		{@const over = dragOverColumn === group.column.id}
		{@const overLimit = group.column.wipLimit !== null && group.column.wipLimit !== undefined && group.items.length > group.column.wipLimit}
		<div
			id="lane-{group.column.id}"
			class="w-[88vw] shrink-0 snap-center rounded-xl border bg-surface2/70 p-3 transition-colors md:w-80 md:snap-align-none {over
				? 'border-accent'
				: 'border-line-soft'}"
			role="group"
			aria-label={group.column.title}
			on:dragover={(e) => onDragOver(e, group.column.id)}
			on:drop={(e) => onDrop(e, group.column.id)}
			on:dragleave={() => {
				if (dragOverColumn === group.column.id) dragOverColumn = null;
			}}
		>
			<header class="flex items-center gap-2 px-1 pb-2">
				<h3 class="truncate text-sm font-bold text-ink">{group.column.title}</h3>
				<span
					class="rounded-full px-1.5 text-[11px] font-bold {overLimit
						? 'bg-danger text-danger-text'
						: 'bg-surface text-ink-soft'}">{group.items.length}{group.column.wipLimit
						? `/${group.column.wipLimit}`
						: ''}</span
				>
				<button
					type="button"
					class="ml-auto flex h-9 w-9 items-center justify-center rounded-full text-ink-soft hover:bg-surface hover:text-ink"
					aria-label="Add a card to {group.column.title}"
					on:click={() => {
						composer = group.column.id;
						composerText = '';
					}}
				>
					<Plus size={17} strokeWidth={2.4} />
				</button>
			</header>

			<div class="flex flex-col gap-2">
				{#each group.items as task (task.id)}
					<div class={dragTaskId === task.id ? 'opacity-50' : ''}>
						<TaskCard
							{task}
							members={$appStore.members}
							onDragStart={(e) => onDragStart(e, task)}
							onDragEnd={onDragEnd}
							onMove={() => (moveTask = task)}
						/>
					</div>
				{/each}
			</div>

			{#if composer === group.column.id}
				<form class="mt-2" on:submit={(e) => addCard(e, group.column.id)}>
					<textarea
						class="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
						rows="2"
						placeholder="Enter a title…"
						bind:value={composerText}
						on:keydown={(e) => cardKeydown(e, group.column.id)}
						aria-label="Card title"
					></textarea>
					<div class="mt-1.5 flex items-center gap-2">
						<button
							type="submit"
							class="h-9 rounded-lg bg-primary px-3 text-sm font-semibold text-on-primary disabled:opacity-50"
							disabled={!composerText.trim()}
						>
							Add card
						</button>
						<button
							type="button"
							class="flex h-9 w-9 items-center justify-center rounded-lg text-ink-soft hover:text-ink"
							aria-label="Cancel"
							on:click={() => {
								composer = null;
								composerText = '';
							}}
						>
							<X size={17} strokeWidth={2.4} />
						</button>
					</div>
				</form>
			{:else}
				<button
					type="button"
					class="mt-2 flex h-10 w-full items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-ink-soft hover:bg-surface hover:text-ink"
					on:click={() => {
						composer = group.column.id;
						composerText = '';
					}}
				>
					<Plus size={16} strokeWidth={2.4} /> Add another card
				</button>
			{/if}
		</div>
	{/each}

	<!-- Add column -->
	<div class="w-[88vw] shrink-0 snap-center md:w-72 md:snap-align-none">
		{#if addColumnOpen}
			<form class="rounded-xl border border-line-soft bg-surface2/70 p-3" on:submit={addColumn}>
				<input
					class="h-11 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
					placeholder="Column title…"
					bind:value={addColumnText}
					aria-label="New column title"
				/>
				<div class="mt-1.5 flex items-center gap-2">
					<button type="submit" class="h-9 rounded-lg bg-primary px-3 text-sm font-semibold text-on-primary disabled:opacity-50" disabled={!addColumnText.trim()}>
						Add column
					</button>
					<button type="button" class="flex h-9 w-9 items-center justify-center rounded-lg text-ink-soft hover:text-ink" aria-label="Cancel" on:click={() => (addColumnOpen = false)}>
						<X size={17} strokeWidth={2.4} />
					</button>
				</div>
			</form>
		{:else}
			<button
				type="button"
				class="flex h-12 w-full items-center gap-1.5 rounded-xl border border-dashed border-line-soft px-3 text-sm font-semibold text-ink-soft hover:text-ink"
				on:click={() => (addColumnOpen = true)}
			>
				<Plus size={16} strokeWidth={2.4} /> Add column
			</button>
		{/if}
	</div>
</div>

<Modal open={moveTask !== null} title="Move card to…" onClose={() => (moveTask = null)}>
	<div class="flex flex-col gap-1.5">
		{#each columns as column (column.id)}
			<button
				type="button"
				class="flex min-h-[48px] items-center gap-3 rounded-xl border border-line-soft bg-surface px-3 text-left hover:border-line"
				on:click={() => doMove(column)}
			>
				<span class="flex-1 font-medium text-ink">{column.title}</span>
				<span class="rounded-full bg-surface2 px-2 py-0.5 text-xs font-bold text-ink-soft">
					{tasks.filter((t) => bucketFor(t) === column.id).length}
				</span>
			</button>
		{/each}
	</div>
</Modal>
