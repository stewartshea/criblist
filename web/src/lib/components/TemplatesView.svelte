<script lang="ts">
	// The Templates hub: the built-in gallery plus the family's custom List and
	// Project templates, with source/category/type filters and a search box.
	// "Use" stamps a template into a live container; built-ins are copied before
	// editing; customs can be edited or deleted in place.
	import { onMount } from 'svelte';
	import {
		Copy,
		LayoutTemplate,
		Loader2,
		Lock,
		Pencil,
		Plus,
		Search,
		Sparkles,
		Trash2,
		Users
	} from 'lucide-svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import ContainerIcon from './ContainerIcon.svelte';
	import UseTemplateModal from './UseTemplateModal.svelte';
	import TemplateEditorModal from './TemplateEditorModal.svelte';
	import { templatesActions, templatesStore } from '$lib/stores/templates';
	import type { IconComponent } from '$lib/icons';
	import type { ContainerKind, TemplateRecord } from '$lib/types';

	type Source = 'all' | 'gallery' | 'mine';

	let source: Source = 'all';
	let categoryFilter = '';
	let kindFilter: '' | ContainerKind = '';
	let search = '';
	let useOpen = false;
	let activeTemplate: TemplateRecord | null = null;
	let editorOpen = false;
	let editingTemplate: TemplateRecord | null = null;
	let confirmDeleteId: string | null = null;
	let busyId: string | null = null;

	onMount(() => {
		void templatesActions.load().catch(() => {
			/* the store surfaces the error */
		});
	});

	$: categories = $templatesStore.categories;
	$: categoriesInUse = Array.from(
		new Set(
			[...$templatesStore.builtIn, ...$templatesStore.custom]
				.map((t) => t.category)
				.filter((c): c is string => !!c)
		)
	).sort((a, b) => a.localeCompare(b));

	function matches(t: TemplateRecord): boolean {
		if (categoryFilter && (t.category ?? '') !== categoryFilter) return false;
		if (kindFilter && t.kind !== kindFilter) return false;
		if (search) {
			const q = search.trim().toLowerCase();
			if (q) {
				const haystack = [t.title, t.description ?? '', t.category ?? ''].join(' ').toLowerCase();
				if (!haystack.includes(q)) return false;
			}
		}
		return true;
	}

	$: builtIn = source === 'mine' ? [] : $templatesStore.builtIn.filter(matches);
	$: custom = source === 'gallery' ? [] : $templatesStore.custom.filter(matches);
	$: total = builtIn.length + custom.length;
	$: hasAny = $templatesStore.builtIn.length + $templatesStore.custom.length > 0;

	function setSource(v: string) {
		source = v as Source;
	}

	function openUse(t: TemplateRecord) {
		activeTemplate = t;
		useOpen = true;
	}
	function openEditor(t: TemplateRecord | null) {
		editingTemplate = t;
		editorOpen = true;
	}

	async function copyTemplate(t: TemplateRecord) {
		busyId = t.id;
		try {
			await templatesActions.duplicate(t.id);
		} finally {
			busyId = null;
		}
	}
	async function customizeCopy(t: TemplateRecord) {
		busyId = t.id;
		try {
			const copy = await templatesActions.duplicate(t.id, { title: `${t.title} copy` });
			if (copy) openEditor(copy);
		} finally {
			busyId = null;
		}
	}
	async function confirmDelete(t: TemplateRecord) {
		busyId = t.id;
		try {
			const ok = await templatesActions.remove(t.id);
			if (ok) confirmDeleteId = null;
		} finally {
			busyId = null;
		}
	}

	function badge(t: TemplateRecord): { label: string; cls: string; icon: IconComponent } {
		if (t.isBuiltIn) return { label: 'Built-in', cls: 'bg-surface2 text-ink-soft', icon: Sparkles };
		if (t.visibility === 'private')
			return { label: 'Private', cls: 'bg-surface2 text-ink-soft', icon: Lock };
		return { label: 'Family', cls: 'bg-accent-soft text-ink', icon: Users };
	}
</script>

<section class="mx-auto max-w-4xl">
	<header class="mb-5 flex flex-wrap items-center gap-3">
		<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-soft bg-surface2 text-primary">
			<LayoutTemplate size={20} strokeWidth={2.1} />
		</span>
		<div class="min-w-0 flex-1">
			<h1 class="font-display text-xl font-bold text-ink">Templates</h1>
			<p class="text-sm text-ink-soft">
				Start a list or project from a ready-made workflow, or save your own to reuse.
			</p>
		</div>
		<button
			type="button"
			class="inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary"
			on:click={() => openEditor(null)}
		>
			<Plus size={17} strokeWidth={2.6} /> New template
		</button>
	</header>

	<div class="mb-5 flex flex-col gap-3 rounded-2xl border border-line-soft bg-surface p-3 shadow-soft">
		<div class="flex flex-wrap items-center gap-3">
			<SegmentedControl
				ariaLabel="Template source"
				value={source}
				options={[
					{ value: 'all', label: 'All' },
					{ value: 'gallery', label: 'Gallery' },
					{ value: 'mine', label: 'My Templates' }
				]}
				onChange={setSource}
			/>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<label class="sr-only" for="tpl-category">Filter by category</label>
			<select
				id="tpl-category"
				class="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent sm:flex-none sm:max-w-[12rem]"
				bind:value={categoryFilter}
			>
				<option value="">All categories</option>
				{#each (categoriesInUse.length > 0 ? categoriesInUse : categories) as cat (cat)}
					<option value={cat}>{cat}</option>
				{/each}
			</select>

			<label class="sr-only" for="tpl-kind">Filter by type</label>
			<select
				id="tpl-kind"
				class="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent sm:flex-none sm:max-w-[9rem]"
				bind:value={kindFilter}
			>
				<option value="">All types</option>
				<option value="list">Lists</option>
				<option value="project">Projects</option>
			</select>

			<div class="relative min-w-0 flex-1 sm:min-w-[12rem]">
				<Search size={15} strokeWidth={2.2} class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-soft" />
				<input
					type="search"
					class="h-9 w-full rounded-lg border border-line bg-surface pl-8 pr-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
					placeholder="Search templates"
					bind:value={search}
					aria-label="Search templates"
				/>
			</div>
		</div>
	</div>

	{#if $templatesStore.loading && !$templatesStore.loaded}
		<div class="flex items-center justify-center rounded-2xl border border-line-soft py-14 text-ink-soft">
			<Loader2 size={20} class="mr-2 animate-spin" /> Loading templates…
		</div>
	{:else if !hasAny}
		<div class="rounded-2xl border border-dashed border-line-soft px-6 py-14 text-center">
			<LayoutTemplate size={24} class="mx-auto text-ink-soft" strokeWidth={1.8} />
			<h2 class="mt-3 font-display text-lg font-bold text-ink">No templates yet</h2>
			<p class="mt-1 text-sm text-ink-soft">
				Create one from scratch, or save any list or project as a template from its ••• menu.
			</p>
			<button
				type="button"
				class="mt-5 inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary"
				on:click={() => openEditor(null)}
			>
				<Plus size={17} strokeWidth={2.6} /> New template
			</button>
		</div>
	{:else if total === 0}
		<div class="rounded-2xl border border-dashed border-line-soft px-6 py-14 text-center">
			<Search size={24} class="mx-auto text-ink-soft" strokeWidth={1.8} />
			<h2 class="mt-3 font-display text-lg font-bold text-ink">No matching templates</h2>
			<p class="mt-1 text-sm text-ink-soft">Try a different search or filter.</p>
		</div>
	{:else}
		{#if builtIn.length > 0}
			<div class="mb-2 flex items-center gap-2">
				<Sparkles size={15} strokeWidth={2.2} class="text-ink-soft" />
				<h2 class="font-display text-sm font-bold uppercase tracking-wide text-ink-soft">Gallery</h2>
			</div>
			<div class="mb-7 grid grid-cols-1 gap-3 sm:grid-cols-2">
				{#each builtIn as t (t.id)}
					{@const b = badge(t)}
					<article class="flex flex-col bg-surface rounded-xl shadow-sm border border-line-soft p-4">
						<div class="flex items-start gap-3">
							<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-soft bg-surface2 text-primary">
								<ContainerIcon icon={t.icon} kind={t.kind} size={19} strokeWidth={2.1} />
							</span>
							<div class="min-w-0 flex-1">
								<h3 class="truncate font-semibold text-ink">{t.title}</h3>
								<p class="mt-0.5 text-xs text-ink-soft">
									{t.kind === 'project' ? 'Project' : 'List'}
									{#if t.category}· {t.category}{/if}
								</p>
							</div>
							<span class="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold {b.cls}">
								<svelte:component this={b.icon} size={11} strokeWidth={2.6} /> {b.label}
							</span>
						</div>
						{#if t.description}
							<p class="mt-2 line-clamp-2 text-sm text-ink-soft">{t.description}</p>
						{/if}
						<p class="mt-2 text-xs font-semibold text-ink-soft">
							{t.taskCount} {t.taskCount === 1 ? 'task' : 'tasks'}
							{#if t.subtaskCount > 0}
								· {t.subtaskCount} {t.subtaskCount === 1 ? 'step' : 'steps'}
							{/if}
						</p>
						<div class="mt-3 flex flex-wrap items-center gap-2 pt-1">
							<button
								type="button"
								class="h-11 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-50"
								on:click={() => openUse(t)}
							>
								Use
							</button>
							<button
								type="button"
								class="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-ink-soft hover:bg-surface2 hover:text-ink disabled:opacity-50"
								disabled={busyId === t.id}
								on:click={() => customizeCopy(t)}
							>
								<Copy size={14} strokeWidth={2.2} /> Customize copy
							</button>
						</div>
					</article>
				{/each}
			</div>
		{/if}

		{#if custom.length > 0}
			<div class="mb-2 flex items-center gap-2">
				<Users size={15} strokeWidth={2.2} class="text-ink-soft" />
				<h2 class="font-display text-sm font-bold uppercase tracking-wide text-ink-soft">My templates</h2>
			</div>
			<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
				{#each custom as t (t.id)}
					{@const b = badge(t)}
					<article class="flex flex-col bg-surface rounded-xl shadow-sm border border-line-soft p-4">
						<div class="flex items-start gap-3">
							<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-soft bg-surface2 text-primary">
								<ContainerIcon icon={t.icon} kind={t.kind} size={19} strokeWidth={2.1} />
							</span>
							<div class="min-w-0 flex-1">
								<h3 class="truncate font-semibold text-ink">{t.title}</h3>
								<p class="mt-0.5 text-xs text-ink-soft">
									{t.kind === 'project' ? 'Project' : 'List'}
									{#if t.category}· {t.category}{/if}
								</p>
							</div>
							<span class="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold {b.cls}">
								<svelte:component this={b.icon} size={11} strokeWidth={2.6} /> {b.label}
							</span>
						</div>
						{#if t.description}
							<p class="mt-2 line-clamp-2 text-sm text-ink-soft">{t.description}</p>
						{/if}
						<p class="mt-2 text-xs font-semibold text-ink-soft">
							{t.taskCount} {t.taskCount === 1 ? 'task' : 'tasks'}
							{#if t.subtaskCount > 0}
								· {t.subtaskCount} {t.subtaskCount === 1 ? 'step' : 'steps'}
							{/if}
						</p>
						{#if confirmDeleteId === t.id}
							<div class="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-danger-line bg-danger p-2.5">
								<span class="min-w-0 flex-1 text-xs font-semibold text-danger-text">Delete this template?</span>
								<button
									type="button"
									class="h-9 rounded-lg px-3 text-xs font-semibold text-ink-soft hover:text-ink"
									on:click={() => (confirmDeleteId = null)}
								>
									Cancel
								</button>
								<button
									type="button"
									class="h-9 rounded-lg border border-danger-line bg-danger px-3 text-xs font-bold text-danger-text disabled:opacity-50"
									disabled={busyId === t.id}
									on:click={() => confirmDelete(t)}
								>
									Delete
								</button>
							</div>
						{:else}
							<div class="mt-3 flex flex-wrap items-center gap-2 pt-1">
								<button
									type="button"
									class="h-11 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-50"
									on:click={() => openUse(t)}
								>
									Use
								</button>
								<button
									type="button"
									class="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-ink-soft hover:bg-surface2 hover:text-ink disabled:opacity-50"
									disabled={busyId === t.id}
									on:click={() => copyTemplate(t)}
								>
									<Copy size={14} strokeWidth={2.2} /> Copy
								</button>
								<button
									type="button"
									class="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-ink-soft hover:bg-surface2 hover:text-ink"
									on:click={() => openEditor(t)}
								>
									<Pencil size={14} strokeWidth={2.2} /> Edit
								</button>
								<button
									type="button"
									class="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-danger-text hover:bg-surface2"
									on:click={() => (confirmDeleteId = t.id)}
								>
									<Trash2 size={14} strokeWidth={2.2} /> Delete
								</button>
							</div>
						{/if}
					</article>
				{/each}
			</div>
		{/if}
	{/if}
</section>

<UseTemplateModal open={useOpen} template={activeTemplate} onClose={() => (useOpen = false)} />
<TemplateEditorModal
	open={editorOpen}
	template={editingTemplate}
	onClose={() => (editorOpen = false)}
/>
