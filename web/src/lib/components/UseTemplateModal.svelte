<script lang="ts">
	// Stamp a template into a live List or Project. Pre-fills a sensible title
	// (seasonal templates get the current year), lets the user pick visibility
	// and, when the blueprint carries relative due dates, an anchor date to
	// resolve `dueOffsetDays` against. Instantiation opens the new container.
	import { Loader2 } from 'lucide-svelte';
	import Modal from './Modal.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import ContainerIcon from './ContainerIcon.svelte';
	import { templatesActions } from '$lib/stores/templates';
	import { PRIORITY_LABEL } from '$lib/format';
	import { todayIso, type TemplateRecord, type Visibility } from '$lib/types';

	export let open = false;
	export let template: TemplateRecord | null = null;
	export let onClose: () => void = () => {};

	const SEASONAL = /(fall|winter|spring|summer|holiday|christmas|thanksgiving|easter|halloween|garden)/i;

	let title = '';
	let visibility: Visibility = 'family';
	let anchorDate = todayIso();
	let busy = false;
	let lastOpen = false;
	let lastTemplateId: string | null = null;

	$: hasRelativeDue = (template?.blueprint.tasks ?? []).some(
		(t) => t.dueOffsetDays !== null && t.dueOffsetDays !== undefined
	);

	function suggestedTitle(t: TemplateRecord): string {
		const base = t.title.trim();
		if (SEASONAL.test(base)) {
			const year = String(new Date().getFullYear());
			// Don't double up if the gallery title already carries a year.
			if (!new RegExp(`\\b${year}\\b`).test(base)) return `${base} ${year}`;
		}
		return base;
	}

	function reset() {
		if (!template) return;
		title = suggestedTitle(template);
		visibility = template.visibility;
		anchorDate = todayIso();
	}

	// Re-initialise each time the modal opens (and whenever a new template arrives).
	$: if (open && (!lastOpen || template?.id !== lastTemplateId)) {
		reset();
		lastTemplateId = template?.id ?? null;
	}
	$: lastOpen = open;

	function setVisibility(v: string) {
		visibility = v as Visibility;
	}

	function dueBadge(days: number): string {
		if (days === 0) return 'Today';
		return days > 0 ? `+${days}d` : `${days}d`;
	}

	function priorityTone(priority: TemplateRecord['blueprint']['tasks'][number]['priority']): string {
		if (priority === 'urgent') return 'bg-danger-line/40 text-danger-text';
		if (priority === 'high') return 'bg-accent-soft text-ink';
		if (priority === 'low') return 'bg-surface2 text-ink-soft';
		return 'bg-surface2 text-ink-soft';
	}

	async function submit() {
		if (!template || busy) return;
		busy = true;
		try {
			const res = await templatesActions.instantiate(template.id, {
				title: title.trim() || template.title,
				visibility,
				anchorDate: hasRelativeDue ? anchorDate : null
			});
			if (res) onClose();
		} finally {
			busy = false;
		}
	}

	const label = 'block text-xs font-bold uppercase tracking-wide text-ink-soft mb-1.5';
	const field =
		'w-full h-11 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';
</script>

<Modal {open} title={template ? `Use “${template.title}”` : 'Use template'} onClose={onClose} size="lg">
	{#if template}
		<div class="space-y-5">
			<div class="flex items-start gap-3 rounded-xl border border-line-soft bg-surface2 p-3">
				<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-soft bg-surface text-primary">
					<ContainerIcon icon={template.icon} kind={template.kind} size={20} strokeWidth={2.1} />
				</span>
				<div class="min-w-0">
					<p class="text-sm font-semibold text-ink">{template.title}</p>
					{#if template.description}
						<p class="mt-0.5 text-xs text-ink-soft">{template.description}</p>
					{/if}
					<p class="mt-1 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">
						{template.kind === 'project' ? 'Project' : 'List'} · {template.taskCount}
						{template.taskCount === 1 ? 'task' : 'tasks'}
						{#if template.subtaskCount > 0}
							· {template.subtaskCount} {template.subtaskCount === 1 ? 'step' : 'steps'}
						{/if}
					</p>
				</div>
			</div>

			<div>
				<label class={label} for="ut-title">Name</label>
				<input id="ut-title" class={field} bind:value={title} autocomplete="off" />
			</div>

			<div>
				<p class={label}>Shared with</p>
				<SegmentedControl
					full
					ariaLabel="Visibility"
					value={visibility}
					options={[
						{ value: 'private', label: 'Private' },
						{ value: 'family', label: 'Family' }
					]}
					onChange={setVisibility}
				/>
			</div>

			{#if hasRelativeDue}
				<div>
					<label class={label} for="ut-anchor">Start / anchor date</label>
					<input id="ut-anchor" type="date" class={field} bind:value={anchorDate} />
					<p class="mt-1.5 text-xs text-ink-soft">
						Relative due dates in this template are calculated from this date.
					</p>
				</div>
			{/if}

			{#if template.blueprint.columns.length > 0}
				<div>
					<p class={label}>Columns</p>
					<div class="flex flex-wrap gap-1.5">
						{#each template.blueprint.columns as column (column.title)}
							<span class="rounded-lg border border-line-soft bg-surface2 px-2.5 py-1 text-xs font-semibold text-ink">
								{column.title}
							</span>
						{/each}
					</div>
				</div>
			{/if}

			<div>
				<p class={label}>
					Tasks <span class="font-normal normal-case text-ink-soft">({template.blueprint.tasks.length})</span>
				</p>
				{#if template.blueprint.tasks.length === 0}
					<p class="rounded-xl border border-dashed border-line-soft px-3 py-4 text-center text-xs text-ink-soft">
						This template starts empty.
					</p>
				{:else}
					<ul class="max-h-64 space-y-1.5 overflow-y-auto pr-1">
						{#each template.blueprint.tasks as task, i (i + '-' + task.title)}
							<li class="rounded-xl border border-line-soft bg-surface p-2.5">
								<p class="text-sm text-ink">{task.title}</p>
								{#if task.notes}
									<p class="mt-0.5 line-clamp-2 text-xs text-ink-soft">{task.notes}</p>
								{/if}
								<div class="mt-1.5 flex flex-wrap items-center gap-1.5">
									{#if task.priority && task.priority !== 'normal'}
										<span class="rounded-full px-2 py-0.5 text-[11px] font-bold {priorityTone(task.priority)}">
											{PRIORITY_LABEL[task.priority]}
										</span>
									{/if}
									{#each task.labels as tag (tag)}
										<span class="rounded-full bg-surface2 px-2 py-0.5 text-[11px] font-semibold text-ink-soft">
											{tag}
										</span>
									{/each}
									{#if task.dueOffsetDays !== null && task.dueOffsetDays !== undefined}
										<span class="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-bold text-ink">
											{dueBadge(task.dueOffsetDays)}
										</span>
									{/if}
									{#if task.subtasks.length > 0}
										<span class="text-[11px] font-semibold text-ink-soft">
											{task.subtasks.length} {task.subtasks.length === 1 ? 'step' : 'steps'}
										</span>
									{/if}
								</div>
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			<div class="flex justify-end gap-2 pt-1">
				<button
					type="button"
					class="h-11 rounded-xl px-4 text-sm font-semibold text-ink-soft hover:text-ink"
					on:click={onClose}
				>
					Cancel
				</button>
				<button
					type="button"
					class="inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50"
					disabled={busy || !title.trim()}
					on:click={submit}
				>
					{#if busy}<Loader2 size={16} class="animate-spin" />{/if}
					{template.kind === 'project' ? 'Create project' : 'Create list'}
				</button>
			</div>
		</div>
	{/if}
</Modal>
