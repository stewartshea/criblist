<script lang="ts">
	// The main workspace: a smart view, or a selected List / Project shown as a
	// Wunderlist checklist OR a Trello Kanban board via the header switcher.
	import {
		Archive,
		MoreHorizontal,
		Pencil,
		Trash2,
		Plus,
		Lock,
		Users,
		ListChecks,
		KanbanSquare,
		Maximize2,
		Minimize2
	} from 'lucide-svelte';
	import { uiStore, uiActions, isDesktop } from '$lib/stores/ui';
	import {
		appStore,
		containerActions,
		containerById,
		smartTasks,
		tasksForContainer
	} from '$lib/stores/app';
	import ListView from '$lib/components/ListView.svelte';
	import KanbanBoard from '$lib/components/KanbanBoard.svelte';
	import SegmentedControl from '$lib/components/SegmentedControl.svelte';
	import Modal from '$lib/components/Modal.svelte';
	import ContainerIcon from '$lib/components/ContainerIcon.svelte';
	import TrashView from '$lib/components/TrashView.svelte';
	import ActivityView from '$lib/components/ActivityView.svelte';
	import { SMART_VIEW_ICONS, type IconComponent } from '$lib/icons';
	import { containerTitle } from '$lib/format';
	import type { SmartView, ViewMode, Visibility } from '$lib/types';

	const SMART_META: Record<SmartView, { title: string; icon: IconComponent; empty: string }> = {
		my_day: { title: 'My Day', icon: SMART_VIEW_ICONS.my_day, empty: 'Tasks you add to My Day show up here.' },
		starred: { title: 'Starred', icon: SMART_VIEW_ICONS.starred, empty: 'Star a task to keep it close.' },
		inbox: { title: 'Inbox', icon: SMART_VIEW_ICONS.inbox, empty: 'Everything you quick-add lands here first.' },
		assigned: { title: 'Assigned to Me', icon: SMART_VIEW_ICONS.assigned, empty: 'Tasks assigned to you show up here.' },
		upcoming: { title: 'Upcoming', icon: SMART_VIEW_ICONS.upcoming, empty: 'Tasks with a due date show up here.' }
	};

	$: selection = $uiStore.selection;
	$: smart = selection.kind === 'smart' ? selection.id : null;
	$: container = selection.kind === 'container' ? containerById($appStore, selection.id, selection.containerKind) : null;
	$: viewMode = $uiStore.viewMode;
	// Mobile always shows the list: a Kanban board needs a pointer and width to
	// be usable, so a phone defaults to the Wunderlist checklist instead.
	$: effectiveView = $isDesktop ? viewMode : 'list';
	$: smartList = smart ? $smartTasks[smart] : [];
	$: containerTasks = container ? tasksForContainer($appStore, container) : [];
	$: openCount = containerTasks.filter((t) => !t.completed).length;

	let menuOpen = false;
	let editOpen = false;
	let editTitle = '';
	let editVisibility: Visibility = 'private';

	function setView(v: string) {
		uiActions.setViewMode(v as ViewMode);
	}
	function setEditVisibility(v: string) {
		editVisibility = v as Visibility;
	}

	function openEdit() {
		if (!container) return;
		editTitle = container.title;
		editVisibility = container.visibility;
		menuOpen = false;
		editOpen = true;
	}
	async function saveEdit() {
		if (!container) return;
		await containerActions.update(container.kind, container.id, {
			title: editTitle.trim() || container.title,
			visibility: editVisibility
		});
		editOpen = false;
	}
	async function removeContainer() {
		if (!container) return;
		menuOpen = false;
		editOpen = false;
		await containerActions.remove(container.kind, container.id);
	}
	async function archiveContainer() {
		if (!container) return;
		menuOpen = false;
		editOpen = false;
		await containerActions.archive(container.kind, container.id);
	}
</script>

{#if smart}
	<header class="mb-4 flex items-center gap-3">
		<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface2 text-primary border border-line-soft">
			<svelte:component this={SMART_META[smart].icon} size={20} strokeWidth={2.1} />
		</span>
		<div>
			<h1 class="font-display text-xl font-bold text-ink">{SMART_META[smart].title}</h1>
			<p class="text-sm text-ink-soft">{smartList.length} {smartList.length === 1 ? 'task' : 'tasks'}</p>
		</div>
	</header>
	<ListView tasks={smartList} smartView={smart} showContext emptyText={SMART_META[smart].empty} />
{:else if container}
	<header class="mb-4 flex flex-wrap items-center gap-3">
		<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface2 text-primary border border-line-soft">
			<ContainerIcon icon={container.icon} kind={container.kind} size={20} strokeWidth={2.1} />
		</span>
		<div class="min-w-0">
			<h1 class="truncate font-display text-xl font-bold text-ink">{containerTitle(container)}</h1>
			<p class="flex items-center gap-1 text-sm text-ink-soft">
				{openCount} open ·
				{#if container.visibility === 'private'}
					<span class="inline-flex items-center gap-1"><Lock size={13} strokeWidth={2.2} /> Private</span>
				{:else}
					<span class="inline-flex items-center gap-1"><Users size={13} strokeWidth={2.2} /> Family</span>
				{/if}
			</p>
		</div>
		<div class="ml-auto flex items-center gap-2">
			<!-- List/Board is a desktop-only choice; on a phone the list is the only view. -->
			<div class="hidden md:block">
				<SegmentedControl
					ariaLabel="View"
					value={viewMode}
					options={[
						{ value: 'list', label: 'List', icon: ListChecks },
						{ value: 'board', label: 'Board', icon: KanbanSquare }
					]}
					onChange={setView}
				/>
			</div>
			{#if effectiveView === 'board'}
				<button
					type="button"
					class="hidden h-9 w-9 items-center justify-center rounded-full text-ink-soft hover:bg-surface2 hover:text-ink md:flex"
					aria-label={$uiStore.wideView ? 'Collapse board width' : 'Expand board width'}
					aria-pressed={$uiStore.wideView}
					title={$uiStore.wideView ? 'Collapse board' : 'Expand board'}
					on:click={() => uiActions.toggleWide()}
				>
					{#if $uiStore.wideView}
						<Minimize2 size={18} strokeWidth={2.2} />
					{:else}
						<Maximize2 size={18} strokeWidth={2.2} />
					{/if}
				</button>
			{/if}
			<div class="relative">
				<button
					type="button"
					class="flex h-9 w-9 items-center justify-center rounded-full text-ink-soft hover:bg-surface2 hover:text-ink"
					aria-label="List actions"
					on:click={() => (menuOpen = !menuOpen)}
				>
					<MoreHorizontal size={19} strokeWidth={2.2} />
				</button>
				{#if menuOpen}
					<!-- svelte-ignore a11y-click-events-have-key-events -->
					<!-- svelte-ignore a11y-no-static-element-interactions -->
					<div class="fixed inset-0 z-30" on:click={() => (menuOpen = false)} aria-hidden="true"></div>
					<div class="absolute right-0 z-40 mt-1 w-44 overflow-hidden rounded-xl border border-line-soft bg-surface py-1 shadow-soft">
						<button type="button" class="flex w-full min-h-[44px] items-center gap-2 px-4 text-sm text-ink hover:bg-surface2" on:click={openEdit}>
							<Pencil size={15} strokeWidth={2.2} /> Edit
						</button>
						<button type="button" class="flex w-full min-h-[44px] items-center gap-2 px-4 text-sm text-ink hover:bg-surface2" on:click={archiveContainer}>
							<Archive size={15} strokeWidth={2.2} /> Archive
						</button>
						<button type="button" class="flex w-full min-h-[44px] items-center gap-2 px-4 text-left text-sm text-danger-text hover:bg-surface2" on:click={removeContainer}>
							<Trash2 size={15} strokeWidth={2.2} /> Delete
						</button>
					</div>
				{/if}
			</div>
		</div>
	</header>

	{#if effectiveView === 'board'}
		<KanbanBoard {container} tasks={containerTasks} />
	{:else}
		<ListView tasks={containerTasks} {container} groupByColumn={container.kind === 'project'} emptyText="No tasks yet — add one above." />
	{/if}
{:else if selection.kind === 'trash'}
	<TrashView />
{:else if selection.kind === 'activity'}
	<ActivityView />
{:else}
	<div class="rounded-2xl border border-dashed border-line-soft px-6 py-16 text-center">
		<h1 class="font-display text-xl font-bold text-ink">Nothing selected</h1>
		<p class="mt-1 text-sm text-ink-soft">Pick a view on the left, or start something new.</p>
		<button
			type="button"
			class="mt-5 inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary"
			on:click={() => uiActions.openCreate()}
		>
			<Plus size={17} strokeWidth={2.6} /> New list or project
		</button>
	</div>
{/if}

<Modal open={editOpen} title="Edit" onClose={() => (editOpen = false)}>
	<form
		class="space-y-5"
		on:submit|preventDefault={saveEdit}
	>
		<div>
			<label class="mb-1.5 block text-xs font-bold uppercase tracking-wide text-ink-soft" for="edit-title">Name</label>
			<input
				id="edit-title"
				class="h-11 w-full rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
				bind:value={editTitle}
			/>
		</div>
		<div>
			<p class="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-soft">Shared with</p>
			<SegmentedControl
				full
				ariaLabel="Visibility"
				value={editVisibility}
				options={[
					{ value: 'private', label: 'Private', icon: Lock },
					{ value: 'family', label: 'Family', icon: Users }
				]}
				onChange={setEditVisibility}
			/>
		</div>
		<div class="flex justify-end gap-2">
			<button type="button" class="h-11 rounded-xl px-4 text-sm font-semibold text-ink-soft hover:text-ink" on:click={() => (editOpen = false)}>
				Cancel
			</button>
			<button type="submit" class="h-11 rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary">Save</button>
		</div>
	</form>
</Modal>
