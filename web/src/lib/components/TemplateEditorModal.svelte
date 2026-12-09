<script lang="ts">
	// Create or edit a custom List/Project template: metadata (kind, icon,
	// colour, visibility, default view, sort) plus the full blueprint — columns
	// and tasks with notes, priority, labels, column, relative due offset, and
	// inline subtasks. Built-in gallery templates are read-only and are copied
	// (via the gallery's "Customize copy") before this editor opens.
	import {
		ChevronDown,
		ChevronUp,
		KanbanSquare,
		ListChecks,
		Loader2,
		Lock,
		Plus,
		Users,
		X
	} from 'lucide-svelte';
	import Modal from './Modal.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import ContainerIcon from './ContainerIcon.svelte';
	import { templatesActions, templatesStore } from '$lib/stores/templates';
	import { CONTAINER_ICON_OPTIONS } from '$lib/icons';
	import { PRIORITY_LABEL, PRIORITY_ORDER } from '$lib/format';
	import { SORT_MODE_OPTIONS } from '$lib/sort';
	import {
		DEFAULT_LIST_COLUMNS,
		DEFAULT_PROJECT_COLUMNS,
		type ContainerKind,
		type Priority,
		type SortMode,
		type TemplateRecord,
		type ViewMode,
		type Visibility
	} from '$lib/types';

	export let open = false;
	export let template: TemplateRecord | null = null;
	export let onClose: () => void = () => {};

	const COLOR_OPTIONS: { value: string; label: string; swatch: string }[] = [
		{ value: 'primary', label: 'Primary', swatch: 'bg-primary' },
		{ value: 'accent', label: 'Accent', swatch: 'bg-accent' },
		{ value: 'ok', label: 'Green', swatch: 'bg-ok-line' },
		{ value: 'danger', label: 'Red', swatch: 'bg-danger-line' },
		{ value: 'ink', label: 'Ink', swatch: 'bg-ink' }
	];

	interface EditTask {
		title: string;
		notes: string;
		priority: Priority;
		labels: string;
		columnIndex: number | null;
		dueOffsetDays: string;
		subtasks: string[];
	}

	let kind: ContainerKind = 'list';
	let title = '';
	let description = '';
	let category = '';
	let customCategory = false;
	let icon = 'list-checks';
	let color: string | null = null;
	let visibility: Visibility = 'family';
	let defaultView: ViewMode = 'list';
	let sortMode: SortMode = 'manual';
	let columns: string[] = [];
	let tasks: EditTask[] = [];
	let saving = false;
	let lastOpen = false;
	let lastTemplateId = 'new';

	$: categories = $templatesStore.categories;
	$: isEdit = template !== null && !template.isBuiltIn;

	function blankTask(): EditTask {
		return {
			title: '',
			notes: '',
			priority: 'normal',
			labels: '',
			columnIndex: columns.length > 0 ? 0 : null,
			dueOffsetDays: '',
			subtasks: []
		};
	}

	function reset() {
		if (template) {
			kind = template.kind;
			title = template.title;
			description = template.description ?? '';
			category = template.category ?? '';
			customCategory = !!category && !categories.includes(category);
			icon = template.icon ?? (template.kind === 'project' ? 'kanban' : 'list-checks');
			color = template.color;
			visibility = template.visibility;
			defaultView = template.defaultView;
			sortMode = template.sortMode;
			columns = template.blueprint.columns.map((c) => c.title);
			tasks = template.blueprint.tasks.map((t) => ({
				title: t.title,
				notes: t.notes ?? '',
				priority: t.priority ?? 'normal',
				labels: (t.labels ?? []).join(', '),
				columnIndex: t.columnIndex ?? null,
				dueOffsetDays:
					t.dueOffsetDays === null || t.dueOffsetDays === undefined ? '' : String(t.dueOffsetDays),
				subtasks: t.subtasks.map((s) => s.title)
			}));
		} else {
			kind = 'list';
			title = '';
			description = '';
			category = '';
			customCategory = false;
			icon = 'list-checks';
			color = null;
			visibility = 'family';
			defaultView = 'list';
			sortMode = 'manual';
			columns = [...DEFAULT_LIST_COLUMNS];
			tasks = [];
		}
	}

	// Re-initialise each time the modal opens or a different template is edited.
	$: if (open && (!lastOpen || (template?.id ?? 'new') !== lastTemplateId)) {
		reset();
		lastTemplateId = template?.id ?? 'new';
	}
	$: lastOpen = open;

	function setKind(v: string) {
		const next = v as ContainerKind;
		if (next === kind) return;
		kind = next;
		defaultView = next === 'project' ? 'board' : 'list';
		icon = next === 'project' ? 'kanban' : 'list-checks';
		columns = [...(next === 'project' ? DEFAULT_PROJECT_COLUMNS : DEFAULT_LIST_COLUMNS)];
	}
	function setVisibility(v: string) {
		visibility = v as Visibility;
	}
	function setDefaultView(v: string) {
		defaultView = v as ViewMode;
	}
	function onCategoryChange(value: string) {
		if (value === '__custom__') {
			customCategory = true;
			if (category === '' || categories.includes(category)) category = '';
		} else {
			customCategory = false;
			category = value;
		}
	}

	function addColumnRow() {
		columns = [...columns, ''];
	}
	function removeColumnRow(i: number) {
		columns = columns.filter((_, idx) => idx !== i);
		tasks = tasks.map((t) => {
			if (t.columnIndex === null) return t;
			if (t.columnIndex === i) return { ...t, columnIndex: columns.length > 0 ? 0 : null };
			if (t.columnIndex > i) return { ...t, columnIndex: t.columnIndex - 1 };
			return t;
		});
	}

	function addTask() {
		tasks = [...tasks, blankTask()];
	}
	function removeTask(i: number) {
		tasks = tasks.filter((_, idx) => idx !== i);
	}
	function moveTask(i: number, dir: -1 | 1) {
		const target = i + dir;
		if (target < 0 || target >= tasks.length) return;
		const next = [...tasks];
		[next[i], next[target]] = [next[target], next[i]];
		tasks = next;
	}
	function addSubtask(i: number) {
		tasks = tasks.map((t, idx) => (idx === i ? { ...t, subtasks: [...t.subtasks, ''] } : t));
	}
	function removeSubtask(i: number, si: number) {
		tasks = tasks.map((t, idx) =>
			idx === i ? { ...t, subtasks: t.subtasks.filter((_, j) => j !== si) } : t
		);
	}

	function setTaskColumn(i: number, value: string) {
		tasks = tasks.map((t, idx) =>
			idx === i ? { ...t, columnIndex: value === '' ? null : Number(value) } : t
		);
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!title.trim() || saving) return;
		saving = true;
		const blueprint = {
			columns: columns.map((c, i) => ({ title: c.trim() || `Column ${i + 1}`, position: i })),
			tasks: tasks
				.filter((t) => t.title.trim())
				.map((t) => {
					const rawDue = t.dueOffsetDays.trim();
					const dueNum = rawDue === '' ? null : Math.trunc(Number(rawDue));
					const dueOffsetDays = dueNum !== null && Number.isFinite(dueNum) ? dueNum : null;
					return {
						title: t.title.trim(),
						notes: t.notes.trim() || null,
						priority: t.priority,
						labels: t.labels
							.split(',')
							.map((s) => s.trim())
							.filter(Boolean),
						columnIndex: columns.length > 0 ? (t.columnIndex ?? 0) : null,
						dueOffsetDays,
						subtasks: t.subtasks
							.map((s) => s.trim())
							.filter(Boolean)
							.map((subTitle, pos) => ({ title: subTitle, position: pos }))
					};
				})
		};
		const meta = {
			title: title.trim(),
			description: description.trim() || null,
			category: category.trim() || null,
			kind,
			icon: icon || null,
			color,
			visibility,
			defaultView,
			sortMode,
			blueprint
		};
		try {
			const saved = isEdit && template
				? await templatesActions.update(template.id, meta)
				: await templatesActions.create(meta);
			if (saved) onClose();
		} finally {
			saving = false;
		}
	}

	const field =
		'w-full h-11 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';
	const label = 'block text-xs font-bold uppercase tracking-wide text-ink-soft mb-1.5';
	const iconBtn =
		'flex h-10 w-10 items-center justify-center rounded-lg border text-ink-soft';
	const smallBtn =
		'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-soft hover:bg-surface2 hover:text-ink disabled:opacity-30';
</script>

<Modal
	{open}
	title={isEdit ? 'Edit template' : 'New template'}
	onClose={onClose}
	size="lg"
>
	<form class="space-y-5" on:submit={submit}>
		<div>
			<p class={label}>Type</p>
			<SegmentedControl
				full
				ariaLabel="Type"
				value={kind}
				options={[
					{ value: 'list', label: 'List', icon: ListChecks },
					{ value: 'project', label: 'Project', icon: KanbanSquare }
				]}
				onChange={setKind}
			/>
		</div>

		<div>
			<label class={label} for="te-title">Title</label>
			<input id="te-title" class={field} bind:value={title} placeholder="e.g. Fall Home Maintenance" autocomplete="off" />
		</div>

		<div>
			<label class={label} for="te-desc">Description <span class="font-normal normal-case text-ink-soft">(optional)</span></label>
			<textarea
				id="te-desc"
				class="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
				rows="2"
				bind:value={description}
				placeholder="What is this template for?"
			></textarea>
		</div>

		<div>
			<label class={label} for="te-category">Category</label>
			<select
				id="te-category"
				class={field}
				value={customCategory ? '__custom__' : category}
				on:change={(e) => onCategoryChange(e.currentTarget.value)}
			>
				<option value="">No category</option>
				{#each categories as cat (cat)}
					<option value={cat}>{cat}</option>
				{/each}
				<option value="__custom__">Custom…</option>
			</select>
			{#if customCategory}
				<input
					class="{field} mt-1.5"
					bind:value={category}
					placeholder="Custom category name"
					aria-label="Custom category"
				/>
			{/if}
		</div>

		<div>
			<p class={label}>Icon</p>
			<div class="flex flex-wrap gap-1.5">
				{#each CONTAINER_ICON_OPTIONS as opt (opt.id)}
					<button
						type="button"
						class="flex h-10 w-10 items-center justify-center rounded-lg border {icon === opt.id
							? 'border-accent bg-accent-soft text-ink'
							: 'border-line-soft text-ink-soft hover:border-line hover:text-ink'}"
						aria-pressed={icon === opt.id}
						title={opt.label}
						aria-label={opt.label}
						on:click={() => (icon = opt.id)}
					>
						<ContainerIcon icon={opt.id} {kind} size={18} strokeWidth={2} />
					</button>
				{/each}
			</div>
		</div>

		<div>
			<p class={label}>Colour <span class="font-normal normal-case text-ink-soft">(optional)</span></p>
			<div class="flex flex-wrap gap-1.5">
				<button
					type="button"
					class="flex h-9 items-center rounded-full border px-3 text-xs font-semibold {color === null
						? 'border-accent bg-accent-soft text-ink'
						: 'border-line-soft text-ink-soft'}"
					on:click={() => (color = null)}
				>
					None
				</button>
				{#each COLOR_OPTIONS as opt (opt.value)}
					<button
						type="button"
						class="h-9 w-9 rounded-full border-2 {color === opt.value ? 'border-ink' : 'border-transparent'} {opt.swatch}"
						aria-label={opt.label}
						aria-pressed={color === opt.value}
						on:click={() => (color = opt.value)}
					></button>
				{/each}
			</div>
		</div>

		<div class="grid gap-4 sm:grid-cols-2">
			<div>
				<p class={label}>Shared with</p>
				<SegmentedControl
					full
					ariaLabel="Visibility"
					value={visibility}
					options={[
						{ value: 'private', label: 'Private', icon: Lock },
						{ value: 'family', label: 'Family', icon: Users }
					]}
					onChange={setVisibility}
				/>
			</div>
			<div>
				<p class={label}>Default view</p>
				<SegmentedControl
					full
					ariaLabel="Default view"
					value={defaultView}
					options={[
						{ value: 'list', label: 'List', icon: ListChecks },
						{ value: 'board', label: 'Board', icon: KanbanSquare }
					]}
					onChange={setDefaultView}
				/>
			</div>
		</div>

		<div>
			<label class={label} for="te-sort">Sort mode</label>
			<select id="te-sort" class={field} bind:value={sortMode}>
				{#each SORT_MODE_OPTIONS as opt (opt.value)}
					<option value={opt.value}>{opt.label}</option>
				{/each}
			</select>
		</div>

		<div>
			<p class={label}>Columns</p>
			<div class="space-y-1.5">
				{#each columns as col, i}
					<div class="flex items-center gap-2">
						<input class={field} bind:value={columns[i]} placeholder="Column {i + 1}" aria-label="Column {i + 1} name" />
						<button
							type="button"
							class="{smallBtn} !h-11 !w-11"
							disabled={columns.length <= 1}
							aria-label="Remove column"
							on:click={() => removeColumnRow(i)}
						>
							<X size={17} strokeWidth={2.4} />
						</button>
					</div>
				{/each}
			</div>
			<button
				type="button"
				class="mt-1.5 flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-ink-soft hover:text-ink"
				on:click={addColumnRow}
			>
				<Plus size={15} strokeWidth={2.4} /> Add column
			</button>
		</div>

		<div>
			<p class={label}>
				Tasks <span class="font-normal normal-case text-ink-soft">({tasks.length})</span>
			</p>
			<div class="space-y-2.5">
				{#each tasks as task, i (i)}
					<div class="rounded-xl border border-line-soft bg-surface2 p-3">
						<div class="flex items-start gap-2">
							<input class={field} bind:value={task.title} placeholder="Task title" aria-label="Task title" />
							<div class="flex shrink-0 items-center">
								<button type="button" class={smallBtn} disabled={i === 0} aria-label="Move up" on:click={() => moveTask(i, -1)}>
									<ChevronUp size={16} strokeWidth={2.4} />
								</button>
								<button
									type="button"
									class={smallBtn}
									disabled={i === tasks.length - 1}
									aria-label="Move down"
									on:click={() => moveTask(i, 1)}
								>
									<ChevronDown size={16} strokeWidth={2.4} />
								</button>
								<button
									type="button"
									class="{smallBtn} hover:text-danger-text"
									aria-label="Remove task"
									on:click={() => removeTask(i)}
								>
									<X size={16} strokeWidth={2.4} />
								</button>
							</div>
						</div>

						<textarea
							class="mt-2 w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
							rows="2"
							bind:value={task.notes}
							placeholder="Notes (optional)"
							aria-label="Task notes"
						></textarea>

						<div class="mt-2 grid gap-2 sm:grid-cols-2">
							<label class="block text-xs font-semibold text-ink-soft">
								Priority
								<select class="mt-1 w-full h-9 rounded-lg border border-line bg-surface px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent" bind:value={task.priority}>
									{#each PRIORITY_ORDER as p (p)}
										<option value={p}>{PRIORITY_LABEL[p]}</option>
									{/each}
								</select>
							</label>
							{#if columns.length > 0}
								<label class="block text-xs font-semibold text-ink-soft">
									Column
									<select
										class="mt-1 w-full h-9 rounded-lg border border-line bg-surface px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
										value={task.columnIndex === null ? '' : String(task.columnIndex)}
										on:change={(e) => setTaskColumn(i, e.currentTarget.value)}
									>
										{#each columns as col, ci}
											<option value={String(ci)}>{col.trim() || `Column ${ci + 1}`}</option>
										{/each}
									</select>
								</label>
							{/if}
							<label class="block text-xs font-semibold text-ink-soft">
								Labels <span class="font-normal">(comma-separated)</span>
								<input class="mt-1 w-full h-9 rounded-lg border border-line bg-surface px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent" bind:value={task.labels} placeholder="exterior, safety" />
							</label>
							<label class="block text-xs font-semibold text-ink-soft">
								Due offset (days)
								<input
									type="text"
									inputmode="numeric"
									class="mt-1 w-full h-9 rounded-lg border border-line bg-surface px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
									bind:value={task.dueOffsetDays}
									placeholder="e.g. 7"
								/>
							</label>
						</div>

						<div class="mt-2.5">
							<div class="flex items-center justify-between">
								<p class="text-xs font-bold uppercase tracking-wide text-ink-soft">Steps</p>
								<button
									type="button"
									class="flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-ink-soft hover:text-ink"
									on:click={() => addSubtask(i)}
								>
									<Plus size={13} strokeWidth={2.6} /> Add step
								</button>
							</div>
							{#if task.subtasks.length > 0}
								<div class="mt-1.5 space-y-1.5">
									{#each task.subtasks as _sub, si}
										<div class="flex items-center gap-2">
											<input class="w-full h-9 rounded-lg border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent" bind:value={task.subtasks[si]} placeholder="Step" aria-label="Step title" />
											<button type="button" class={smallBtn} aria-label="Remove step" on:click={() => removeSubtask(i, si)}>
												<X size={15} strokeWidth={2.4} />
											</button>
										</div>
									{/each}
								</div>
							{/if}
						</div>
					</div>
				{/each}
			</div>
			<button
				type="button"
				class="mt-2 flex h-10 items-center gap-1.5 rounded-xl border border-dashed border-line px-3 text-sm font-semibold text-ink-soft hover:text-ink"
				on:click={addTask}
			>
				<Plus size={15} strokeWidth={2.4} /> Add task
			</button>
		</div>

		<div class="flex justify-end gap-2 pt-1">
			<button type="button" class="h-11 rounded-xl px-4 text-sm font-semibold text-ink-soft hover:text-ink" on:click={onClose}>
				Cancel
			</button>
			<button
				type="submit"
				class="inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50"
				disabled={!title.trim() || saving}
			>
				{#if saving}<Loader2 size={16} class="animate-spin" />{/if}
				{isEdit ? 'Save' : 'Create'}
			</button>
		</div>
	</form>
</Modal>
