<script lang="ts">
	// The Task Detail body, shared by the mobile bottom sheet and the desktop
	// right-hand panel. Edits are optimistic and persisted by the store; the
	// title / notes / new-label fields keep local state so typing is never
	// clobbered by a store round-trip.
	import { X, Trash2, Sun, Star, Check, Plus, Lock, Users, Flag, User as UserIcon, Tag } from 'lucide-svelte';
	import {
		allLabels,
		appStore,
		columnsFor,
		containerOf,
		labelsForContainer,
		subtaskActions,
		taskActions
	} from '$lib/stores/app';
	import {
		canonicalLabel,
		containerTitle,
		labelColorClass,
		normalizeLabel,
		PRIORITY_LABEL,
		PRIORITY_ORDER
	} from '$lib/format';
	import { todayIso, type Priority } from '$lib/types';

	export let taskId: number | null = null;
	export let onClose: () => void = () => {};

	$: task = $appStore.tasks.find((t) => t.id === taskId) ?? null;
	$: container = task ? containerOf($appStore, task) : null;
	$: columns = columnsFor(container);
	$: memberOptions = $appStore.members.filter((m) => m.userId);
	// Suggest labels already used here first, then workspace-wide, minus the
	// ones already attached (case-insensitively).
	$: containerLabels = container ? labelsForContainer($appStore, container) : [];
	$: attachedLabelKeys = new Set((task?.labels ?? []).map(normalizeLabel));
	$: labelSuggestions = [...new Set([...containerLabels, ...$allLabels])].filter(
		(l) => !attachedLabelKeys.has(normalizeLabel(l))
	);

	let lastId = 0;
	let title = '';
	let notes = '';
	let newStep = '';
	let newLabel = '';

	$: if (task && task.id !== lastId) {
		lastId = task.id;
		title = task.title;
		notes = task.notes ?? '';
		newStep = '';
		newLabel = '';
	}

	function saveTitle() {
		if (!task) return;
		const clean = title.trim();
		if (!clean) {
			title = task.title;
			return;
		}
		if (clean !== task.title) void taskActions.update(task.id, { title: clean });
	}
	function saveNotes() {
		if (!task) return;
		if (notes !== (task.notes ?? '')) void taskActions.update(task.id, { notes: notes || null });
	}
	function onTitleKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			(event.currentTarget as HTMLInputElement).blur();
		}
	}
	function setPriority(event: Event) {
		if (!task) return;
		const value = (event.currentTarget as HTMLSelectElement).value as Priority;
		void taskActions.update(task.id, { priority: value });
	}
	function containerValue(): string {
		if (!task) return '';
		if (task.listId !== null) return `list-${task.listId}`;
		if (task.projectId !== null) return `project-${task.projectId}`;
		return '';
	}
	function changeContainer(value: string) {
		if (!task) return;
		if (value === '') {
			void taskActions.update(task.id, { listId: null, projectId: null });
			return;
		}
		const [kind, idStr] = value.split('-');
		const id = Number(idStr);
		const target = $appStore.containers.find((c) => c.id === id && c.kind === kind);
		const firstColumn = target ? columnsFor(target)[0]?.id ?? null : null;
		if (kind === 'list') {
			void taskActions.update(task.id, { listId: id, projectId: null, columnId: firstColumn });
		} else {
			void taskActions.update(task.id, { projectId: id, listId: null, columnId: firstColumn });
		}
	}
	function addStep(event: SubmitEvent) {
		event.preventDefault();
		if (!task || !newStep.trim()) return;
		void subtaskActions.create(task.id, newStep);
		newStep = '';
	}
	function addLabel(event: SubmitEvent) {
		event.preventDefault();
		if (!task) return;
		const clean = canonicalLabel(newLabel);
		if (!clean) return;
		if (!task.labels.some((l) => normalizeLabel(l) === normalizeLabel(clean))) {
			void taskActions.update(task.id, { labels: [...task.labels, clean] });
		}
		newLabel = '';
	}
	function addSuggested(name: string) {
		if (!task) return;
		if (task.labels.some((l) => normalizeLabel(l) === normalizeLabel(name))) return;
		void taskActions.update(task.id, { labels: [...task.labels, canonicalLabel(name)] });
	}
	function removeLabel(name: string) {
		if (!task) return;
		void taskActions.update(task.id, {
			labels: task.labels.filter((l) => normalizeLabel(l) !== normalizeLabel(name))
		});
	}

	const fieldLabel = 'block text-xs font-bold uppercase tracking-wide text-ink-soft mb-1.5';
	const control =
		'w-full h-11 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';
</script>

{#if task}
	<div class="flex items-center gap-1.5 pb-3">
		<button
			type="button"
			class="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-semibold transition-colors {task.myDayDate ===
			todayIso()
				? 'bg-accent text-on-accent'
				: 'bg-surface2 text-ink-soft hover:text-ink'}"
			aria-pressed={task.myDayDate === todayIso()}
			on:click={() => taskActions.toggleMyDay(task.id)}
		>
			<Sun size={15} strokeWidth={2.4} /> My Day
		</button>
		<button
			type="button"
			class="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-semibold transition-colors {task.starred
				? 'bg-accent text-on-accent'
				: 'bg-surface2 text-ink-soft hover:text-ink'}"
			aria-pressed={task.starred}
			on:click={() => taskActions.toggleStar(task.id)}
		>
			<Star size={15} strokeWidth={2.4} fill={task.starred ? 'currentColor' : 'none'} /> Star
		</button>
		<span class="ml-auto flex items-center gap-1">
			<button
				type="button"
				class="flex h-9 w-9 items-center justify-center rounded-full text-ink-soft hover:bg-danger hover:text-danger-text"
				aria-label="Delete task"
				on:click={() => taskActions.remove(task.id)}
			>
				<Trash2 size={17} strokeWidth={2.2} />
			</button>
			<button
				type="button"
				class="flex h-9 w-9 items-center justify-center rounded-full text-ink-soft hover:bg-surface2 hover:text-ink"
				aria-label="Close"
				on:click={onClose}
			>
				<X size={18} strokeWidth={2.2} />
			</button>
		</span>
	</div>

	<button
		type="button"
		class="mb-3 flex w-full items-center gap-2.5 text-left"
		on:click={() => taskActions.toggleDone(task.id)}
	>
		<span
			class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 {task.completed
				? 'border-primary bg-primary text-on-primary'
				: 'border-line text-transparent'}"
		>
			<Check size={15} strokeWidth={3.2} />
		</span>
		<span class="text-sm font-medium text-ink-soft">
			{task.completed ? 'Completed' : 'Mark complete'}
		</span>
	</button>

	<input
		class="mb-3 w-full rounded-xl border border-line bg-surface px-3 py-3 text-lg font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-accent"
		bind:value={title}
		on:blur={saveTitle}
		on:keydown={onTitleKeydown}
		aria-label="Task title"
		placeholder="Task title"
	/>

	<div class="space-y-5">
		<div>
			<label class={fieldLabel} for="task-notes">Notes</label>
			<textarea
				id="task-notes"
				class="w-full rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
				rows="4"
				bind:value={notes}
				on:blur={saveNotes}
				placeholder="Add details, links, or context…"
			></textarea>
		</div>

		<div>
			<p class={fieldLabel}>Shared with</p>
			<div class="grid grid-cols-2 gap-2">
				<button
					type="button"
					class="flex h-11 items-center justify-center gap-2 rounded-xl border text-sm font-semibold {task.visibility ===
					'private'
						? 'border-accent bg-accent-soft text-ink'
						: 'border-line-soft text-ink-soft hover:text-ink'}"
					on:click={() => taskActions.update(task.id, { visibility: 'private' })}
				>
					<Lock size={15} strokeWidth={2.4} /> Private to me
				</button>
				<button
					type="button"
					class="flex h-11 items-center justify-center gap-2 rounded-xl border text-sm font-semibold {task.visibility ===
					'family'
						? 'border-accent bg-accent-soft text-ink'
						: 'border-line-soft text-ink-soft hover:text-ink'}"
					on:click={() => taskActions.update(task.id, { visibility: 'family' })}
				>
					<Users size={15} strokeWidth={2.4} /> Shared with family
				</button>
			</div>
		</div>

		<div class="grid grid-cols-2 gap-3">
			<div>
				<label class={fieldLabel} for="task-due">Due date</label>
				<input
					id="task-due"
					type="date"
					class={control}
					value={task.dueDate ?? ''}
					on:change={(e) => taskActions.update(task.id, { dueDate: e.currentTarget.value || null })}
				/>
			</div>
			<div>
				<label class={fieldLabel} for="task-priority">
					<Flag size={12} class="mr-1 inline align-[-1px]" /> Priority
				</label>
				<select
					id="task-priority"
					class={control}
					value={task.priority}
					on:change={setPriority}
				>
					{#each PRIORITY_ORDER as p}
						<option value={p}>{PRIORITY_LABEL[p]}</option>
					{/each}
				</select>
			</div>
		</div>

		<div class="grid grid-cols-2 gap-3">
			<div>
				<label class={fieldLabel} for="task-list">List / Project</label>
				<select id="task-list" class={control} value={containerValue()} on:change={(e) => changeContainer(e.currentTarget.value)}>
					<option value="">Inbox</option>
					<optgroup label="Private">
						{#each $appStore.containers.filter((c) => c.visibility === 'private') as c (`${c.kind}-${c.id}`)}
							<option value="{c.kind}-{c.id}">{containerTitle(c)}</option>
						{/each}
					</optgroup>
					<optgroup label="Family">
						{#each $appStore.containers.filter((c) => c.visibility === 'family') as c (`${c.kind}-${c.id}`)}
							<option value="{c.kind}-{c.id}">{containerTitle(c)}</option>
						{/each}
					</optgroup>
				</select>
			</div>
			<div>
				<label class={fieldLabel} for="task-column">Column</label>
				<select
					id="task-column"
					class={control}
					disabled={columns.length === 0}
					value={task.columnId ?? ''}
					on:change={(e) => taskActions.update(task.id, { columnId: e.currentTarget.value ? Number(e.currentTarget.value) : null })}
				>
					{#if columns.length === 0}
						<option value="">—</option>
					{:else}
						{#each columns as col (col.id)}
							<option value={col.id}>{col.title}</option>
						{/each}
					{/if}
				</select>
			</div>
		</div>

		<div>
			<label class={fieldLabel} for="task-assignee">
				<UserIcon size={12} class="mr-1 inline align-[-1px]" /> Assignee
			</label>
			<select
				id="task-assignee"
				class={control}
				value={task.assignedToUserId ?? ''}
				on:change={(e) => taskActions.update(task.id, { assignedToUserId: e.currentTarget.value || null })}
			>
				<option value="">Unassigned</option>
				{#each memberOptions as m (m.id)}
					<option value={m.userId ?? ''}>{m.name}</option>
				{/each}
			</select>
		</div>

		<div>
			<p class={fieldLabel}><Tag size={12} class="mr-1 inline align-[-1px]" /> Labels</p>
			{#if task.labels.length > 0}
				<div class="mb-2 flex flex-wrap gap-1.5">
					{#each task.labels as label (label)}
						<span class="inline-flex h-8 items-center gap-1.5 rounded-full bg-surface2 pl-3 pr-1.5 text-sm font-semibold text-ink">
							{label}
							<button
								type="button"
								class="flex h-6 w-6 items-center justify-center rounded-full hover:bg-surface"
								aria-label="Remove label {label}"
								on:click={() => removeLabel(label)}
							>
								<X size={13} strokeWidth={2.6} />
							</button>
						</span>
					{/each}
				</div>
			{/if}
			<form class="flex gap-2" on:submit={addLabel}>
				<input
					class="h-11 flex-1 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
					bind:value={newLabel}
					placeholder="Add a label…"
					aria-label="Add a label"
					list="criblist-label-suggestions"
					autocomplete="off"
				/>
				<datalist id="criblist-label-suggestions">
					{#each labelSuggestions as suggestion (suggestion)}
						<option value={suggestion}></option>
					{/each}
				</datalist>
				<button
					type="submit"
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-on-primary disabled:opacity-50"
					disabled={!newLabel.trim()}
					aria-label="Add label"
				>
					<Plus size={18} strokeWidth={2.6} />
				</button>
			</form>
			{#if labelSuggestions.length > 0}
				<div class="mt-2 flex flex-wrap gap-1.5">
					{#each labelSuggestions as suggestion (suggestion)}
						<button
							type="button"
							class="inline-flex h-9 items-center gap-1.5 rounded-full border border-line-soft bg-surface px-3 text-xs font-semibold text-ink-soft hover:text-ink"
							on:click={() => addSuggested(suggestion)}
						>
							<span class="h-1.5 w-1.5 rounded-full {labelColorClass(suggestion)}" aria-hidden="true"></span>
							{suggestion}
							<Plus size={12} strokeWidth={2.6} />
						</button>
					{/each}
				</div>
			{/if}
		</div>

		<div>
			<p class={fieldLabel}>
				<Check size={12} class="mr-1 inline align-[-1px]" /> Subtasks
				{#if task.subtasks.length > 0}
					<span class="ml-1 text-ink-soft">{task.subtasks.filter((s) => s.completed).length}/{task.subtasks.length}</span>
				{/if}
			</p>
			<div class="space-y-1.5">
				{#each task.subtasks as step (step.id)}
					<div class="flex items-center gap-2 rounded-lg border border-line-soft bg-surface px-2.5">
						<button
							type="button"
							class="flex h-9 w-9 shrink-0 items-center justify-center"
							role="checkbox"
							aria-checked={step.completed}
							aria-label={step.completed ? 'Mark step incomplete' : 'Complete step'}
							on:click={() => subtaskActions.toggle(task.id, step.id, !step.completed)}
						>
							<span
								class="flex h-5 w-5 items-center justify-center rounded-full border-2 {step.completed
									? 'border-primary bg-primary text-on-primary'
									: 'border-line text-transparent'}"
							>
								<Check size={12} strokeWidth={3.4} />
							</span>
						</button>
						<span class="flex-1 text-sm {step.completed ? 'text-ink-soft line-through' : 'text-ink'}">{step.title}</span>
						<button
							type="button"
							class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-soft hover:text-danger-text"
							aria-label="Delete step"
							on:click={() => subtaskActions.remove(task.id, step.id)}
						>
							<X size={15} strokeWidth={2.4} />
						</button>
					</div>
				{/each}
			</div>
			<form class="mt-2 flex gap-2" on:submit={addStep}>
				<input
					class="h-11 flex-1 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
					bind:value={newStep}
					placeholder="Add a step…"
					aria-label="Add a subtask"
				/>
				<button
					type="submit"
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-on-primary disabled:opacity-50"
					disabled={!newStep.trim()}
					aria-label="Add step"
				>
					<Plus size={18} strokeWidth={2.6} />
				</button>
			</form>
		</div>
	</div>
{/if}
