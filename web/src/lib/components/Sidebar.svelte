<script lang="ts">
	// The workspace switcher: five smart views, then the private space, then the
	// family space. Rendered two ways — a static desktop column and (inside the
	// layout) the sliding mobile drawer — from this one body.
	import {
		Plus,
		Lock,
		Users,
		Trash2,
		History,
		Settings as SettingsIcon,
		LayoutTemplate,
		Search,
		CalendarDays,
		BookOpen,
		Bug,
		ExternalLink,
		Globe
	} from 'lucide-svelte';
	import { SMART_VIEW_ICONS, type IconComponent } from '$lib/icons';
	import { DOCS_URL, SUPPORT_URL } from '$lib/links';
	import ContainerIcon from './ContainerIcon.svelte';
	import { appStore, privateContainers, familyContainers, smartCounts } from '$lib/stores/app';
	import { uiStore, uiActions } from '$lib/stores/ui';
	import { containerTitle } from '$lib/format';
	import type { Container, SmartView, Visibility } from '$lib/types';

	export let collapsed = false;
	/** Called after any sidebar action — used to close the mobile drawer. */
	export let onNavigate: () => void = () => {};
	/**
	 * Called when a smart view / container is picked (or a new one is started):
	 * the workspace lives at `/`, so the layout uses this to leave `/settings`
	 * (or any other route) so the picked view is actually shown.
	 */
	export let onGoWorkspace: () => void = () => {};

	const smartViews: { id: SmartView; label: string; icon: IconComponent }[] = [
		{ id: 'my_day', label: 'My Day', icon: SMART_VIEW_ICONS.my_day },
		{ id: 'starred', label: 'Starred', icon: SMART_VIEW_ICONS.starred },
		{ id: 'inbox', label: 'Inbox', icon: SMART_VIEW_ICONS.inbox },
		{ id: 'assigned', label: 'Assigned to Me', icon: SMART_VIEW_ICONS.assigned },
		{ id: 'upcoming', label: 'Upcoming', icon: SMART_VIEW_ICONS.upcoming }
	];

	// Open tasks per container key (a task counts toward both its list and board).
	$: openByContainer = $appStore.tasks.reduce<Record<string, number>>((acc, t) => {
		if (t.completed) return acc;
		if (t.listId !== null) acc[`list-${t.listId}`] = (acc[`list-${t.listId}`] ?? 0) + 1;
		if (t.projectId !== null) acc[`project-${t.projectId}`] = (acc[`project-${t.projectId}`] ?? 0) + 1;
		return acc;
	}, {});

	function isSmartActive(id: SmartView): boolean {
		return $uiStore.selection.kind === 'smart' && $uiStore.selection.id === id;
	}
	function isSearchActive(): boolean {
		return $uiStore.selection.kind === 'search';
	}
	function isTrashActive(): boolean {
		return $uiStore.selection.kind === 'trash';
	}
	function isActivityActive(): boolean {
		return $uiStore.selection.kind === 'activity';
	}
	function isTemplatesActive(): boolean {
		return $uiStore.selection.kind === 'templates';
	}
	function isCalendarActive(): boolean {
		return $uiStore.selection.kind === 'calendar';
	}
	function isContainerActive(c: Container): boolean {
		return (
			$uiStore.selection.kind === 'container' &&
			$uiStore.selection.containerKind === c.kind &&
			$uiStore.selection.id === c.id
		);
	}
	function selectSmart(id: SmartView) {
		uiActions.selectSmart(id);
		onGoWorkspace();
		onNavigate();
	}
	function selectSearch() {
		uiActions.openSearch();
		onGoWorkspace();
		onNavigate();
	}
	function selectTrash() {
		uiActions.selectTrash();
		onGoWorkspace();
		onNavigate();
	}
	function selectActivity() {
		uiActions.selectActivity();
		onGoWorkspace();
		onNavigate();
	}
	function selectTemplates() {
		uiActions.selectTemplates();
		onGoWorkspace();
		onNavigate();
	}
	function selectCalendar() {
		uiActions.selectCalendar();
		onGoWorkspace();
		onNavigate();
	}
	function selectContainer(c: Container) {
		uiActions.selectContainer(c.kind, c.id, c.defaultView);
		onGoWorkspace();
		onNavigate();
	}
	function newContainer(kind: 'list' | 'project', visibility: Visibility) {
		uiActions.openCreate({ kind, visibility });
		onGoWorkspace();
		onNavigate();
	}

	const itemBase =
		'group flex items-center gap-2.5 rounded-lg text-sm font-medium transition-colors min-h-[40px]';
	$: sections = [
		{ label: 'My Private Space', visibility: 'private' as const, list: $privateContainers, note: 'Only you' },
		{ label: 'Family Shared Space', visibility: 'family' as const, list: $familyContainers, note: 'Everyone' }
	];
</script>

<nav class="flex h-full flex-col gap-1 overflow-y-auto px-2.5 py-3" aria-label="Workspace">
	<div class="flex flex-col gap-0.5">
		<button
			type="button"
			class="{itemBase} w-full px-2.5 {isSearchActive()
				? 'bg-primary text-on-primary shadow-sm'
				: 'text-ink hover:bg-surface2'}"
			aria-current={isSearchActive() ? 'page' : undefined}
			title={collapsed ? 'Search' : undefined}
			on:click={selectSearch}
		>
			<Search size={18} strokeWidth={isSearchActive() ? 2.3 : 1.9} class="shrink-0" />
			{#if !collapsed}
				<span class="flex-1 truncate text-left">Search</span>
			{/if}
		</button>
		{#each smartViews as view (view.id)}
			{@const active = isSmartActive(view.id)}
			{@const count = $smartCounts[view.id]}
			<button
				type="button"
				class="{itemBase} w-full px-2.5 {active ? 'bg-primary text-on-primary shadow-sm' : 'text-ink hover:bg-surface2'}"
				aria-current={active ? 'page' : undefined}
				title={collapsed ? view.label : undefined}
				on:click={() => selectSmart(view.id)}
			>
				<svelte:component this={view.icon} size={18} strokeWidth={active ? 2.3 : 1.9} class="shrink-0" />
				{#if !collapsed}
					<span class="flex-1 truncate text-left">{view.label}</span>
					{#if count > 0}
						<span
							class="shrink-0 rounded-full px-1.5 text-[11px] font-bold {active
								? 'bg-on-primary/20 text-on-primary'
								: 'bg-surface2 text-ink-soft'}">{count}</span
						>
					{/if}
				{:else if count > 0}
					<span class="ml-auto shrink-0 w-1.5 h-1.5 rounded-full bg-accent"></span>
				{/if}
			</button>
		{/each}
	</div>

	{#each sections as section}
		<div class="mt-4">
			<div class="flex items-center gap-1.5 px-2.5 pb-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-soft">
				{#if section.visibility === 'private'}
					<Lock size={13} strokeWidth={2.4} />
				{:else}
					<Users size={13} strokeWidth={2.4} />
				{/if}
				{#if !collapsed}
					<span class="flex items-center gap-1.5">
						{section.label}
						<span class="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-bold text-ink normal-case">
							{section.note}
						</span>
					</span>
				{/if}
			</div>

			<div class="flex flex-col gap-0.5">
				{#each section.list as c (`${c.kind}-${c.id}`)}
					{@const active = isContainerActive(c)}
					{@const count = openByContainer[`${c.kind}-${c.id}`] ?? 0}
					<button
						type="button"
						class="{itemBase} w-full px-2.5 {active ? 'bg-primary text-on-primary shadow-sm' : 'text-ink hover:bg-surface2'}"
						aria-current={active ? 'page' : undefined}
						title={collapsed ? containerTitle(c) : undefined}
						on:click={() => selectContainer(c)}
					>
						<ContainerIcon icon={c.icon} kind={c.kind} size={18} strokeWidth={active ? 2.3 : 1.9} className="shrink-0" />
						{#if !collapsed}
							<span class="flex-1 truncate text-left">{containerTitle(c)}</span>
							{#if count > 0}
								<span
									class="shrink-0 rounded-full px-1.5 text-[11px] font-bold {active
										? 'bg-on-primary/20 text-on-primary'
										: 'bg-surface2 text-ink-soft'}">{count}</span
								>
							{/if}
							{#if c.isPublic}
								<span
									class="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-on-accent"
									title="This list has a live public link"
								>
									<Globe size={10} strokeWidth={2.8} /> Public
								</span>
							{:else}
								<span class="shrink-0 {active ? 'text-on-primary/70' : 'text-ink-soft'}" aria-hidden="true">
									{#if section.visibility === 'private'}<Lock size={13} strokeWidth={2.2} />{:else}<Users size={13} strokeWidth={2.2} />{/if}
								</span>
							{/if}
						{:else if c.isPublic}
							<Globe size={14} strokeWidth={2.4} class="ml-auto shrink-0 text-accent" aria-hidden="true" />
						{/if}
					</button>
				{/each}

				<button
					type="button"
					class="{itemBase} w-full px-2.5 text-ink-soft hover:text-ink hover:bg-surface2 border border-dashed border-line-soft"
					title={collapsed ? `New ${section.visibility} list or project` : undefined}
					on:click={() => newContainer('list', section.visibility)}
				>
					<Plus size={16} strokeWidth={2.4} class="shrink-0" />
					{#if !collapsed}
						<span class="truncate text-left">New {section.visibility === 'private' ? 'Private' : 'Shared'} List / Project</span>
					{/if}
				</button>
			</div>
		</div>
	{/each}

	<div class="mt-auto pt-4">
		<button
			type="button"
			class="{itemBase} w-full px-2.5 {isCalendarActive()
				? 'bg-primary text-on-primary shadow-sm'
				: 'text-ink hover:bg-surface2'}"
			aria-current={isCalendarActive() ? 'page' : undefined}
			title={collapsed ? 'Calendar' : undefined}
			on:click={selectCalendar}
		>
			<CalendarDays size={16} strokeWidth={2.2} class="shrink-0" />
			{#if !collapsed}<span class="flex-1 truncate text-left">Calendar</span>{/if}
		</button>
		<button
			type="button"
			class="{itemBase} w-full px-2.5 {isTemplatesActive()
				? 'bg-primary text-on-primary shadow-sm'
				: 'text-ink-soft hover:text-ink hover:bg-surface2'}"
			aria-current={isTemplatesActive() ? 'page' : undefined}
			title={collapsed ? 'Templates' : undefined}
			on:click={selectTemplates}
		>
			<LayoutTemplate size={16} strokeWidth={2.2} class="shrink-0" />
			{#if !collapsed}
				<span class="flex-1 truncate text-left">Templates</span>
				{#if ($appStore.family?.templateCount ?? 0) > 0}
					<span class="shrink-0 rounded-full bg-surface2 px-1.5 text-[11px] font-bold text-ink-soft">
						{$appStore.family?.templateCount}
					</span>
				{/if}
			{:else if ($appStore.family?.templateCount ?? 0) > 0}
				<span class="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-accent"></span>
			{/if}
		</button>
		<button
			type="button"
			class="{itemBase} w-full px-2.5 {isActivityActive()
				? 'bg-primary text-on-primary shadow-sm'
				: 'text-ink-soft hover:text-ink hover:bg-surface2'}"
			aria-current={isActivityActive() ? 'page' : undefined}
			title={collapsed ? 'Activity' : undefined}
			on:click={selectActivity}
		>
			<History size={16} strokeWidth={2.2} class="shrink-0" />
			{#if !collapsed}<span class="flex-1 truncate text-left">Activity</span>{/if}
		</button>
		<button
			type="button"
			class="{itemBase} w-full px-2.5 {$appStore.family?.trashCount
				? 'text-ink hover:bg-surface2'
				: 'text-ink-soft hover:text-ink hover:bg-surface2'}"
			aria-current={isTrashActive() ? 'page' : undefined}
			title={collapsed ? 'Recently deleted' : undefined}
			on:click={selectTrash}
		>
			<Trash2 size={16} strokeWidth={2.2} class="shrink-0" />
			{#if !collapsed}
				<span class="flex-1 truncate text-left">Recently deleted</span>
				{#if ($appStore.family?.trashCount ?? 0) > 0}
					<span class="shrink-0 rounded-full bg-surface2 px-1.5 text-[11px] font-bold text-ink-soft">
						{$appStore.family?.trashCount}
					</span>
				{/if}
			{:else if ($appStore.family?.trashCount ?? 0) > 0}
				<span class="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-accent"></span>
			{/if}
		</button>
		<a
			href="/settings"
			class="{itemBase} w-full px-2.5 text-ink-soft hover:text-ink hover:bg-surface2"
			title={collapsed ? 'Settings' : undefined}
			on:click={onNavigate}
		>
			<SettingsIcon size={16} strokeWidth={2.2} class="shrink-0" />
			{#if !collapsed}<span class="truncate text-left">Settings</span>{/if}
		</a>
		<a
			href={DOCS_URL}
			target="_blank"
			rel="noopener noreferrer"
			class="{itemBase} w-full px-2.5 text-ink-soft hover:text-ink hover:bg-surface2"
			title={collapsed ? 'Documentation' : undefined}
			on:click={onNavigate}
		>
			<BookOpen size={16} strokeWidth={2.2} class="shrink-0" />
			{#if !collapsed}
				<span class="flex-1 truncate text-left">Documentation</span>
				<ExternalLink size={13} class="shrink-0" aria-hidden="true" />
			{/if}
		</a>
		<a
			href={SUPPORT_URL}
			target="_blank"
			rel="noopener noreferrer"
			class="{itemBase} w-full px-2.5 text-ink-soft hover:text-ink hover:bg-surface2"
			title={collapsed ? 'Report an issue' : 'Report an issue in the community Discord'}
			on:click={onNavigate}
		>
			<Bug size={16} strokeWidth={2.2} class="shrink-0" />
			{#if !collapsed}
				<span class="flex-1 truncate text-left">Report an issue</span>
				<ExternalLink size={13} class="shrink-0" aria-hidden="true" />
			{/if}
		</a>
	</div>
</nav>
