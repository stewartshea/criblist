<script lang="ts">
	// The main workspace: a smart view, or a selected List / Project shown as a
	// Wunderlist checklist OR a Trello Kanban board via the header switcher.
	import {
		Archive,
		CalendarDays,
		LayoutTemplate,
		MoreHorizontal,
		Pencil,
		RefreshCw,
		Trash2,
		Plus,
		Lock,
		Users,
		ListChecks,
		KanbanSquare,
		Maximize2,
		Minimize2,
		Globe,
		Share2,
		Copy,
		ExternalLink,
		Eye,
		EyeOff
	} from 'lucide-svelte';
	import { browser } from '$app/environment';
	import { uiStore, uiActions, smartSortMode } from '$lib/stores/ui';
	import {
		appStore,
		columnsFor,
		containerActions,
		containerById,
		customFieldsForContainer,
		smartTasks,
		tasksForContainer
	} from '$lib/stores/app';
	import { templatesActions, templatesStore, templateById } from '$lib/stores/templates';
	import ListView from '$lib/components/ListView.svelte';
	import KanbanBoard from '$lib/components/KanbanBoard.svelte';
	import SegmentedControl from '$lib/components/SegmentedControl.svelte';
	import Modal from '$lib/components/Modal.svelte';
	import ContainerIcon from '$lib/components/ContainerIcon.svelte';
	import TrashView from '$lib/components/TrashView.svelte';
	import ActivityView from '$lib/components/ActivityView.svelte';
	import TemplatesView from '$lib/components/TemplatesView.svelte';
	import SearchView from '$lib/components/SearchView.svelte';
	import CalendarView from '$lib/components/CalendarView.svelte';
	import MyDayBriefing from '$lib/components/MyDayBriefing.svelte';
	import SaveTemplateModal from '$lib/components/SaveTemplateModal.svelte';
	import ShareWishlistModal from '$lib/components/ShareWishlistModal.svelte';
	import { notify } from '$lib/stores/feedback';
	import { SMART_VIEW_ICONS, type IconComponent } from '$lib/icons';
	import { containerTitle, formatCost } from '$lib/format';
	import { SORT_MODE_OPTIONS } from '$lib/sort';
	import {
		CUSTOM_FIELD_TYPE_LABEL,
		type SmartView,
		type SortMode,
		type TemplateRecord,
		type ViewMode,
		type Visibility
	} from '$lib/types';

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
	// The custom template this container was saved from, once the catalog loads.
	$: linkedTemplate =
		container?.sourceTemplateId != null
			? templateById($templatesStore, String(container.sourceTemplateId))
			: null;
	// Mobile can switch between List and Board too (a list still defaults to
	// List). KanbanBoard carries its own mobile column switcher + snap track.
	$: effectiveView = viewMode;
	$: smartList = smart ? $smartTasks[smart] : [];
	$: containerTasks = container ? tasksForContainer($appStore, container) : [];
	$: openCount = containerTasks.filter((t) => !t.completed).length;

	// Inline currency rollup for the header, shown when the container attaches a currency custom field.
	$: attachedCustomFields = customFieldsForContainer($appStore, container);
	$: primaryCurrencyField = attachedCustomFields.find((f) => f.fieldType === 'currency') ?? null;
	$: boardRollup =
		container && primaryCurrencyField
			? columnRollup(containerTasks, columnsFor(container), String(primaryCurrencyField.id))
			: '';

	function columnRollup(
		items: typeof containerTasks,
		columns: ReturnType<typeof columnsFor>,
		fieldIdKey: string
	): string {
		const fallback = columns[0]?.id ?? null;
		const validIds = new Set(columns.map((c) => c.id));
		const bucketFor = (t: (typeof containerTasks)[number]) =>
			t.columnId !== null && validIds.has(t.columnId) ? t.columnId : fallback;
		const parts: string[] = [];
		for (const col of columns) {
			const priced = items.filter(
				(t) => bucketFor(t) === col.id && typeof t.customFields?.[fieldIdKey] === 'number'
			);
			if (priced.length === 0) continue;
			const totalCents = priced.reduce(
				(sum, t) => sum + Math.round((t.customFields?.[fieldIdKey] as number) * 100),
				0
			);
			parts.push(`${col.title} ${formatCost(totalCents / 100)}`);
		}
		return parts.join(' · ');
	}

	// The active sort: a container persists its own; a smart view keeps a local
	// preference (defaulting to due-date order).
	let activeSortMode: SortMode = 'manual';
	$: activeSortMode =
		selection.kind === 'smart'
			? smartSortMode($uiStore, selection.id)
			: (container?.sortMode ?? 'manual');

	// The client-side label filter, reset whenever the selected view changes.
	let labelFilter: string[] = [];
	let filterScope = '';
	$: {
		const scope =
			selection.kind === 'smart'
				? `smart:${selection.id}`
				: selection.kind === 'container'
					? `${selection.containerKind}:${selection.id}`
					: selection.kind;
		if (scope !== filterScope) {
			filterScope = scope;
			labelFilter = [];
		}
	}

	function toggleLabelFilter(key: string) {
		labelFilter = labelFilter.includes(key)
			? labelFilter.filter((k) => k !== key)
			: [...labelFilter, key];
	}
	function clearLabelFilter() {
		labelFilter = [];
	}
	function setSort(value: string) {
		const mode = value as SortMode;
		if (container) void containerActions.update(container.kind, container.id, { sortMode: mode });
		else if (smart) uiActions.setSmartSort(smart, mode);
	}

	let menuOpen = false;
	let editOpen = false;
	let editTitle = '';
	let editVisibility: Visibility = 'private';
	let editCustomFieldIds: number[] = [];
	let saveOpen = false;
	let saveMode: 'save' | 'update' = 'save';
	let saveTemplate: TemplateRecord | null = null;
	let shareOpen = false;

	// Public wishlist link (lists only).
	$: isPublicList = container?.kind === 'list' && Boolean(container.isPublic);
	$: shareUrl =
		browser && container?.publicShareToken
			? `${window.location.origin}/w/${container.publicShareToken}`
			: '';

	function openShare() {
		menuOpen = false;
		shareOpen = true;
	}
	async function copyShareLink() {
		if (!shareUrl) return;
		try {
			await navigator.clipboard.writeText(shareUrl);
			notify('Public link copied.');
		} catch {
			notify('Copy failed — open Manage to copy the link.');
		}
	}
	function toggleRevealClaims() {
		uiActions.setRevealClaims(!$uiStore.revealClaims);
	}

	// A family container can only attach family-shared custom fields.
	$: editCompatibleFields = $appStore.customFields.filter(
		(f) => editVisibility === 'private' || f.visibility === 'family'
	);
	$: {
		const valid = new Set(editCompatibleFields.map((f) => f.id));
		if (editCustomFieldIds.some((id) => !valid.has(id))) {
			editCustomFieldIds = editCustomFieldIds.filter((id) => valid.has(id));
		}
	}

	// Lazily warm the template catalog so a linked container can resolve its
	// template for the "Update … template" menu item (idempotent once loaded).
	$: if (container?.sourceTemplateId != null) void templatesActions.load();

	function setView(v: string) {
		uiActions.setViewMode(v as ViewMode);
	}
	function setEditVisibility(v: string) {
		editVisibility = v as Visibility;
	}
	function toggleEditField(fieldId: number) {
		editCustomFieldIds = editCustomFieldIds.includes(fieldId)
			? editCustomFieldIds.filter((id) => id !== fieldId)
			: [...editCustomFieldIds, fieldId];
	}

	function openEdit() {
		if (!container) return;
		editTitle = container.title;
		editVisibility = container.visibility;
		editCustomFieldIds = [...(container.customFieldIds ?? [])];
		menuOpen = false;
		editOpen = true;
	}
	function openSaveTemplate() {
		if (!container) return;
		menuOpen = false;
		saveMode = 'save';
		saveTemplate = null;
		saveOpen = true;
	}
	function openUpdateTemplate() {
		if (!container || !linkedTemplate) return;
		menuOpen = false;
		saveMode = 'update';
		saveTemplate = linkedTemplate;
		saveOpen = true;
	}
	async function saveEdit() {
		if (!container) return;
		await containerActions.update(container.kind, container.id, {
			title: editTitle.trim() || container.title,
			visibility: editVisibility,
			customFieldIds: editCustomFieldIds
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
		<div class="min-w-0">
			<h1 class="truncate font-display text-xl font-bold text-ink">{SMART_META[smart].title}</h1>
			<p class="text-sm text-ink-soft">{smartList.length} {smartList.length === 1 ? 'task' : 'tasks'}</p>
		</div>
		<div class="ml-auto flex shrink-0 items-center gap-2">
			{#if smart === 'upcoming'}
				<button
					type="button"
					class="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-soft bg-surface px-3 text-sm font-semibold text-ink hover:bg-surface2"
					on:click={() => uiActions.selectCalendar()}
					aria-label="Open the shared family calendar"
				>
					<CalendarDays size={15} strokeWidth={2.2} /> Calendar
				</button>
			{/if}
			<label class="sr-only" for="sort-mode">Sort tasks</label>
			<select
				id="sort-mode"
				class="h-9 rounded-lg border border-line-soft bg-surface px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
				value={activeSortMode}
				on:change={(e) => setSort(e.currentTarget.value)}
				aria-label="Sort tasks"
			>
				{#each SORT_MODE_OPTIONS as opt (opt.value)}
					<option value={opt.value}>{opt.label}</option>
				{/each}
			</select>
		</div>
	</header>
	<ListView
		tasks={smartList}
		smartView={smart}
		showContext
		emptyText={SMART_META[smart].empty}
		sortMode={activeSortMode}
		activeLabels={labelFilter}
		onToggleLabel={toggleLabelFilter}
		onClearLabels={clearLabelFilter}
	>
		<!-- On My Day the quick-add sits above the briefing, so the add bar is the
		     first thing on the page (and on screen) on mobile. The wrapper stays a
		     direct child of ListView (a Svelte requirement) and is hidden off My
		     Day so it contributes no spacing there. -->
		<div slot="afterQuickAdd" class="mb-1" class:hidden={smart !== 'my_day'}>
			{#if smart === 'my_day'}
				<MyDayBriefing />
			{/if}
		</div>
	</ListView>
{:else if container}
	<header class="mb-4 flex flex-wrap items-center gap-3">
		<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface2 text-primary border border-line-soft">
			<ContainerIcon icon={container.icon} kind={container.kind} size={20} strokeWidth={2.1} />
		</span>
		<div class="min-w-0">
			<h1 class="truncate font-display text-xl font-bold text-ink">{containerTitle(container)}</h1>
			<p class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-ink-soft">
				<span>{openCount} open</span> ·
				{#if boardRollup}
					<span class="tabular-nums">{boardRollup}</span> ·
				{/if}
				{#if container.visibility === 'private'}
					<span class="inline-flex items-center gap-1"><Lock size={13} strokeWidth={2.2} /> Private</span>
				{:else}
					<span class="inline-flex items-center gap-1"><Users size={13} strokeWidth={2.2} /> Family</span>
				{/if}
				{#if isPublicList}
					· <span class="inline-flex items-center gap-1 font-semibold text-ink"><Globe size={13} strokeWidth={2.4} class="text-accent" /> Public link active</span>
				{/if}
			</p>
		</div>
		<div class="ml-auto flex items-center gap-2">
			{#if container.kind === 'list'}
				{#if isPublicList}
					<button
						type="button"
						class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-accent px-3.5 text-sm font-bold text-on-accent shadow-sm"
						on:click={openShare}
						title="This list has a live public link"
						aria-label="Public wishlist link active — manage"
					>
						<Globe size={15} strokeWidth={2.4} /> Public
					</button>
				{:else}
					<button
						type="button"
						class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line-soft bg-surface px-3 text-sm font-semibold text-ink hover:bg-surface2"
						on:click={openShare}
						title="Share this list as a public wishlist"
					>
						<Share2 size={15} strokeWidth={2.2} /> Share
					</button>
				{/if}
			{/if}
			<label class="sr-only" for="sort-mode">Sort tasks</label>
			<select
				id="sort-mode"
				class="h-9 rounded-lg border border-line-soft bg-surface px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
				value={activeSortMode}
				on:change={(e) => setSort(e.currentTarget.value)}
				aria-label="Sort tasks"
			>
				{#each SORT_MODE_OPTIONS as opt (opt.value)}
					<option value={opt.value}>{opt.label}</option>
				{/each}
			</select>
			<!-- A compact List/Board switch, on mobile too; a list still defaults to List. -->
			<div class="block">
				<SegmentedControl
					ariaLabel="View"
					value={effectiveView}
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
					<div class="absolute right-0 z-40 mt-1 w-60 overflow-hidden rounded-xl border border-line-soft bg-surface py-1 shadow-soft">
						{#if container.kind === 'list'}
							<button type="button" class="flex w-full min-h-[44px] items-center gap-2 px-4 text-left text-sm text-ink hover:bg-surface2" on:click={openShare}>
								{#if isPublicList}<Globe size={15} strokeWidth={2.2} /> Public link…{:else}<Share2 size={15} strokeWidth={2.2} /> Share as wishlist…{/if}
							</button>
						{/if}
						<button type="button" class="flex w-full min-h-[44px] items-center gap-2 px-4 text-left text-sm text-ink hover:bg-surface2" on:click={openSaveTemplate}>
							<LayoutTemplate size={15} strokeWidth={2.2} /> Save as template
						</button>
						{#if linkedTemplate}
							<button type="button" class="flex w-full min-h-[44px] items-center gap-2 px-4 text-left text-sm text-ink hover:bg-surface2" on:click={openUpdateTemplate}>
								<RefreshCw size={15} strokeWidth={2.2} />
								<span class="min-w-0 flex-1 truncate">Update “{linkedTemplate.title}” template</span>
							</button>
						{/if}
						<div class="my-1 border-t border-line-soft"></div>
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

	{#if isPublicList}
		<div class="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-accent bg-accent-soft/70 px-3.5 py-2.5 text-sm text-ink">
			<Globe size={16} strokeWidth={2.4} class="shrink-0 text-accent" />
			<div class="min-w-0">
				<p class="font-semibold">Public Wishlist Link Active</p>
				<p class="text-xs text-ink-soft">Anyone with the link can view this list and claim items.</p>
			</div>
			{#if container.publicHideClaims}
				<span class="inline-flex items-center gap-1 rounded-full border border-accent bg-surface px-2 py-0.5 text-[11px] font-bold text-ink">
					<EyeOff size={11} strokeWidth={2.6} /> Surprise mode on: claims are hidden
				</span>
				<button
					type="button"
					class="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-soft bg-surface px-2.5 text-xs font-semibold text-ink-soft hover:text-ink"
					on:click={toggleRevealClaims}
					aria-pressed={$uiStore.revealClaims}
				>
					{#if $uiStore.revealClaims}<EyeOff size={13} strokeWidth={2.4} /> Hide claims{:else}<Eye size={13} strokeWidth={2.4} /> Reveal claims{/if}
				</button>
			{/if}
			<div class="ml-auto flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-soft bg-surface px-3 text-xs font-semibold text-ink hover:bg-surface2"
					on:click={copyShareLink}
				>
					<Copy size={13} strokeWidth={2.4} /> Copy link
				</button>
				{#if shareUrl}
					<a
						href={shareUrl}
						target="_blank"
						rel="noopener noreferrer"
						class="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-soft bg-surface px-3 text-xs font-semibold text-ink hover:bg-surface2"
					>
						<ExternalLink size={13} strokeWidth={2.4} /> Preview
					</a>
				{/if}
				<button
					type="button"
					class="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-on-primary"
					on:click={openShare}
				>
					Manage
				</button>
			</div>
		</div>
	{/if}

	{#if effectiveView === 'board'}
		<KanbanBoard
			{container}
			tasks={containerTasks}
			sortMode={activeSortMode}
			activeLabels={labelFilter}
			onToggleLabel={toggleLabelFilter}
			onClearLabels={clearLabelFilter}
		/>
	{:else}
		<ListView
			tasks={containerTasks}
			{container}
			groupByColumn={container.kind === 'project'}
			emptyText="No tasks yet — add one above."
			sortMode={activeSortMode}
			activeLabels={labelFilter}
			onToggleLabel={toggleLabelFilter}
			onClearLabels={clearLabelFilter}
		/>
	{/if}
{:else if selection.kind === 'search'}
	<SearchView />
{:else if selection.kind === 'trash'}
	<TrashView />
{:else if selection.kind === 'activity'}
	<ActivityView />
{:else if selection.kind === 'templates'}
	<TemplatesView />
{:else if selection.kind === 'calendar'}
	<CalendarView />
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
		<div>
			<div class="mb-1.5 flex items-center justify-between gap-2">
				<p class="text-xs font-bold uppercase tracking-wide text-ink-soft">Custom fields</p>
				<a
					href="/settings#custom-fields"
					class="text-xs font-semibold text-link hover:underline"
					on:click={() => (editOpen = false)}
				>
					Create in Settings
				</a>
			</div>
			{#if editCompatibleFields.length > 0}
				<div class="space-y-1.5">
					{#each editCompatibleFields as cf (cf.id)}
						<label
							class="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-line-soft bg-surface px-3 py-2 hover:border-line"
						>
							<input
								type="checkbox"
								class="h-4 w-4 shrink-0 rounded border-line text-primary focus:ring-accent"
								checked={editCustomFieldIds.includes(cf.id)}
								on:change={() => toggleEditField(cf.id)}
							/>
							<span class="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{cf.name}</span>
							<span class="rounded-full bg-surface2 px-2 py-0.5 text-[11px] font-semibold text-ink-soft">
								{CUSTOM_FIELD_TYPE_LABEL[cf.fieldType]}
							</span>
						</label>
					{/each}
				</div>
			{:else}
				<p class="rounded-xl border border-dashed border-line-soft px-3 py-2.5 text-xs text-ink-soft">
					No custom fields yet. Create fields like Cost, Store, or Size in
					<a href="/settings#custom-fields" class="font-semibold text-link hover:underline" on:click={() => (editOpen = false)}>
						Settings
					</a>
					and add them here.
				</p>
			{/if}
		</div>
		<div class="flex justify-end gap-2">
			<button type="button" class="h-11 rounded-xl px-4 text-sm font-semibold text-ink-soft hover:text-ink" on:click={() => (editOpen = false)}>
				Cancel
			</button>
			<button type="submit" class="h-11 rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary">Save</button>
		</div>
	</form>
</Modal>

<SaveTemplateModal
	open={saveOpen}
	container={container}
	mode={saveMode}
	template={saveTemplate}
	onClose={() => (saveOpen = false)}
/>

<ShareWishlistModal open={shareOpen} {container} onClose={() => (shareOpen = false)} />
