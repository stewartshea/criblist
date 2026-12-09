<script lang="ts">
	// Two related "from a container" flows, sharing one modal:
	//
	//  1. save    — snapshot this list/project into a new custom template.
	//  2. update  — refresh a linked template from this container, previewing the
	//               exact diff (`dryRun`) before the write.
	import { Loader2, Lock, Users } from 'lucide-svelte';
	import Modal from './Modal.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import { templatesActions, templatesStore } from '$lib/stores/templates';
	import type {
		Container,
		TemplateDiff,
		TemplateRecord,
		Visibility
	} from '$lib/types';

	export let open = false;
	export let container: Container | null = null;
	export let mode: 'save' | 'update' = 'save';
	/** The linked custom template for `mode === 'update'`. */
	export let template: TemplateRecord | null = null;
	export let onClose: () => void = () => {};

	let title = '';
	let description = '';
	let category = '';
	let visibility: Visibility = 'family';
	let includeCompleted = true;
	let linkContainer = true;
	let busy = false;
	let loadingDiff = false;
	let diff: TemplateDiff | null = null;
	let diffError = '';
	let lastOpen = false;
	let lastContainerId: number | null = null;
	let lastMode: 'save' | 'update' | null = null;
	let lastDiffKey = '';

	$: categories = $templatesStore.categories;
	$: isUpdate = mode === 'update';

	function stripTrailingYear(value: string): string {
		return value.replace(/\s+\d{4}$/, '').trim() || value.trim();
	}

	function reset() {
		if (!container) return;
		title = mode === 'update' ? (template?.title ?? container.title) : stripTrailingYear(container.title);
		description = container.description ?? '';
		category = template?.category ?? '';
		visibility = container.visibility;
		includeCompleted = true;
		linkContainer = true;
		diff = null;
		diffError = '';
		lastDiffKey = '';
	}

	// Re-initialise on open / whenever the container or mode changes, and ensure
	// template categories are loaded even if the user hasn't opened TemplatesView yet.
	$: if (open && (!lastOpen || container?.id !== lastContainerId || mode !== lastMode)) {
		reset();
		lastContainerId = container?.id ?? null;
		lastMode = mode;
		if (!$templatesStore.loaded && !$templatesStore.loading) {
			void templatesActions.load().catch(() => {
				/* categories remain optional if offline */
			});
		}
	}
	$: lastOpen = open;

	// In update mode, preview the diff (re-running when includeCompleted flips).
	$: if (open && isUpdate && container) {
		const key = `${container.kind}-${container.id}-${includeCompleted}`;
		if (key !== lastDiffKey) {
			lastDiffKey = key;
			void runDiff();
		}
	}

	async function runDiff() {
		if (!container || !template) return;
		loadingDiff = true;
		diffError = '';
		try {
			const res = await templatesActions.syncFromContainer(template.id, {
				containerKind: container.kind,
				containerId: container.id,
				includeCompleted,
				dryRun: true
			});
			if (!res) {
				diff = null;
				diffError = 'Could not compute the changes.';
			} else {
				diff = res.diff;
			}
		} catch {
			diffError = 'Could not compute the changes.';
		} finally {
			loadingDiff = false;
		}
	}

	function setVisibility(v: string) {
		visibility = v as Visibility;
	}

	async function saveTemplate() {
		if (!container || busy) return;
		busy = true;
		try {
			const saved = await templatesActions.saveFromContainer({
				containerKind: container.kind,
				containerId: container.id,
				title: title.trim() || container.title,
				description: description.trim() || null,
				category: category.trim() || null,
				visibility,
				includeCompleted,
				linkContainer
			});
			if (saved) onClose();
		} finally {
			busy = false;
		}
	}

	async function updateTemplate() {
		if (!container || !template || busy) return;
		busy = true;
		try {
			const res = await templatesActions.syncFromContainer(template.id, {
				containerKind: container.kind,
				containerId: container.id,
				includeCompleted,
				dryRun: false
			});
			if (res) onClose();
		} finally {
			busy = false;
		}
	}

	const field =
		'w-full h-11 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';
	const label = 'block text-xs font-bold uppercase tracking-wide text-ink-soft mb-1.5';
</script>

<Modal
	{open}
	title={isUpdate ? 'Update template' : 'Save as template'}
	onClose={onClose}
	size="lg"
>
	{#if container}
		<div class="space-y-5">
			{#if isUpdate}
				<p class="rounded-xl border border-line-soft bg-surface2 p-3 text-sm text-ink-soft">
					This will refresh
					<span class="font-semibold text-ink">“{template?.title ?? 'the template'}”</span>
					from the current {container.kind === 'project' ? 'project' : 'list'}.
				</p>

				<div>
					<label class="flex items-start gap-2.5 rounded-xl border border-line-soft bg-surface2 p-3">
						<input type="checkbox" class="mt-0.5" bind:checked={includeCompleted} />
						<span class="text-sm text-ink">
							Include completed tasks
							<span class="mt-0.5 block text-xs text-ink-soft">
								Tasks are always saved unchecked, so a reused template starts fresh.
							</span>
						</span>
					</label>
				</div>

				<div>
					<p class={label}>Changes preview</p>
					{#if loadingDiff}
						<div class="flex items-center justify-center rounded-xl border border-line-soft py-8 text-ink-soft">
							<Loader2 size={18} class="mr-2 animate-spin" /> Comparing…
						</div>
					{:else if diffError}
						<p class="rounded-xl border border-danger-line bg-danger px-3 py-3 text-sm text-danger-text">{diffError}</p>
					{:else if diff}
						<div class="rounded-xl border border-line-soft bg-surface p-3">
							<div class="grid grid-cols-3 gap-2 text-center">
								<div class="rounded-lg bg-surface2 px-2 py-2">
									<p class="text-lg font-bold text-ok-text">+{diff.added}</p>
									<p class="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">Added</p>
								</div>
								<div class="rounded-lg bg-surface2 px-2 py-2">
									<p class="text-lg font-bold text-accent">~{diff.updated}</p>
									<p class="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">Updated</p>
								</div>
								<div class="rounded-lg bg-surface2 px-2 py-2">
									<p class="text-lg font-bold text-danger-text">-{diff.removed}</p>
									<p class="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">Removed</p>
								</div>
							</div>
							<p class="mt-2 text-center text-xs text-ink-soft">
								{diff.totalTasks} {diff.totalTasks === 1 ? 'task' : 'tasks'} will be in the template.
							</p>
							{#if diff.addedTitles.length > 0}
								<p class="mt-2 text-xs text-ink-soft">
									<span class="font-semibold text-ok-text">Added:</span> {diff.addedTitles.join(', ')}
								</p>
							{/if}
							{#if diff.removedTitles.length > 0}
								<p class="mt-1 text-xs text-ink-soft">
									<span class="font-semibold text-danger-text">Removed:</span> {diff.removedTitles.join(', ')}
								</p>
							{/if}
						</div>
					{:else}
						<p class="rounded-xl border border-dashed border-line-soft px-3 py-6 text-center text-xs text-ink-soft">
							No changes to preview.
						</p>
					{/if}
				</div>

				<div class="flex justify-end gap-2 pt-1">
					<button type="button" class="h-11 rounded-xl px-4 text-sm font-semibold text-ink-soft hover:text-ink" on:click={onClose}>
						Cancel
					</button>
					<button
						type="button"
						class="inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50"
						disabled={busy}
						on:click={updateTemplate}
					>
						{#if busy}<Loader2 size={16} class="animate-spin" />{/if}
						Update template
					</button>
				</div>
			{:else}
				<div>
					<label class={label} for="st-title">Template name</label>
					<input id="st-title" class={field} bind:value={title} autocomplete="off" />
				</div>

				<div>
					<label class={label} for="st-desc">Description <span class="font-normal normal-case text-ink-soft">(optional)</span></label>
					<textarea
						id="st-desc"
						class="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
						rows="2"
						bind:value={description}
					></textarea>
				</div>

				<div>
					<label class={label} for="st-category">Category</label>
					<select id="st-category" class={field} bind:value={category}>
						<option value="">No category</option>
						{#each categories as cat (cat)}
							<option value={cat}>{cat}</option>
						{/each}
					</select>
				</div>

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

				<label class="flex items-start gap-2.5 rounded-xl border border-line-soft bg-surface2 p-3">
					<input type="checkbox" class="mt-0.5" bind:checked={includeCompleted} />
					<span class="text-sm text-ink">
						Include completed tasks
						<span class="mt-0.5 block text-xs text-ink-soft">
							Tasks are saved unchecked, so a reused template starts fresh.
						</span>
					</span>
				</label>

				<label class="flex items-start gap-2.5 rounded-xl border border-line-soft bg-surface2 p-3">
					<input type="checkbox" class="mt-0.5" bind:checked={linkContainer} />
					<span class="text-sm text-ink">
						Link this {container.kind === 'project' ? 'project' : 'list'} for future updates
						<span class="mt-0.5 block text-xs text-ink-soft">
							Adds an “Update template” action to its ••• menu.
						</span>
					</span>
				</label>

				<div class="flex justify-end gap-2 pt-1">
					<button type="button" class="h-11 rounded-xl px-4 text-sm font-semibold text-ink-soft hover:text-ink" on:click={onClose}>
						Cancel
					</button>
					<button
						type="button"
						class="inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50"
						disabled={busy || !title.trim()}
						on:click={saveTemplate}
					>
						{#if busy}<Loader2 size={16} class="animate-spin" />{/if}
						Save template
					</button>
				</div>
			{/if}
		</div>
	{/if}
</Modal>
