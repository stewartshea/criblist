<script lang="ts">
	// Mobile-only five-pillar bar. Each pillar is a 48px tap target.
	// "Lists" and "Projects" open a quick picker so the user never has to dig
	// through the drawer; "Space" opens the full workspace switcher drawer.
	import { Sun, Star, ListChecks, KanbanSquare, LayoutGrid, Plus, Lock, Users } from 'lucide-svelte';
	import { goto } from '$app/navigation';
	import { appStore, privateContainers, familyContainers } from '$lib/stores/app';
	import { uiStore, uiActions } from '$lib/stores/ui';
	import { containerTitle } from '$lib/format';
	import type { Container, SmartView } from '$lib/types';
	import Modal from './Modal.svelte';
	import ContainerIcon from './ContainerIcon.svelte';

	let picker: 'lists' | 'projects' | null = null;

	$: openByContainer = $appStore.tasks.reduce<Record<string, number>>((acc, t) => {
		if (t.completed) return acc;
		if (t.listId !== null) acc[`list-${t.listId}`] = (acc[`list-${t.listId}`] ?? 0) + 1;
		if (t.projectId !== null) acc[`project-${t.projectId}`] = (acc[`project-${t.projectId}`] ?? 0) + 1;
		return acc;
	}, {});

	function smartActive(id: SmartView): boolean {
		return $uiStore.selection.kind === 'smart' && $uiStore.selection.id === id;
	}
	function kindActive(kind: 'list' | 'project'): boolean {
		if ($uiStore.selection.kind !== 'container') return false;
		return $uiStore.selection.containerKind === kind;
	}

	// The workspace is at `/`; leave `/settings` (or any other route) so the
	// selection is visible rather than applied behind the current page.
	function goWorkspace() {
		if (typeof window !== 'undefined' && window.location.pathname !== '/') goto('/');
	}
	function selectSmartAndGo(id: SmartView) {
		uiActions.selectSmart(id);
		goWorkspace();
	}
	function pick(c: Container) {
		uiActions.selectContainer(c.kind, c.id, c.defaultView);
		picker = null;
		goWorkspace();
	}
	function createIn(visibility: 'private' | 'family') {
		uiActions.openCreate({ visibility, kind: picker === 'projects' ? 'project' : 'list' });
		picker = null;
	}

	$: groups = [
		{ visibility: 'private' as const, items: $privateContainers, label: 'Private', icon: Lock },
		{ visibility: 'family' as const, items: $familyContainers, label: 'Shared', icon: Users }
	];
</script>

<nav
	class="fixed bottom-3 left-3 right-3 z-40 rounded-2xl bg-surface/95 backdrop-blur-md border border-line-soft shadow-soft md:hidden pb-safe"
	aria-label="Primary"
>
	<div class="grid grid-cols-5 h-[4.5rem] px-1.5">
		<button
			type="button"
			class="flex flex-col items-center justify-center gap-1 h-full min-h-[48px]"
			on:click={() => selectSmartAndGo('my_day')}
			aria-current={smartActive('my_day') ? 'page' : undefined}
		>
			<span class="flex items-center justify-center w-11 h-8 rounded-full transition-colors {smartActive('my_day') ? 'bg-primary text-on-primary shadow-sm' : 'text-ink-soft'}">
				<Sun size={20} strokeWidth={smartActive('my_day') ? 2.3 : 1.9} />
			</span>
			<span class="text-[11px] font-semibold leading-none {smartActive('my_day') ? 'text-ink' : 'text-ink-soft'}">My Day</span>
		</button>

		<button
			type="button"
			class="flex flex-col items-center justify-center gap-1 h-full min-h-[48px]"
			on:click={() => (picker = 'lists')}
			aria-current={kindActive('list') ? 'page' : undefined}
		>
			<span class="flex items-center justify-center w-11 h-8 rounded-full transition-colors {kindActive('list') ? 'bg-primary text-on-primary shadow-sm' : 'text-ink-soft'}">
				<ListChecks size={20} strokeWidth={kindActive('list') ? 2.3 : 1.9} />
			</span>
			<span class="text-[11px] font-semibold leading-none {kindActive('list') ? 'text-ink' : 'text-ink-soft'}">Lists</span>
		</button>

		<button
			type="button"
			class="flex flex-col items-center justify-center gap-1 h-full min-h-[48px]"
			on:click={() => (picker = 'projects')}
			aria-current={kindActive('project') ? 'page' : undefined}
		>
			<span class="flex items-center justify-center w-11 h-8 rounded-full transition-colors {kindActive('project') ? 'bg-primary text-on-primary shadow-sm' : 'text-ink-soft'}">
				<KanbanSquare size={20} strokeWidth={kindActive('project') ? 2.3 : 1.9} />
			</span>
			<span class="text-[11px] font-semibold leading-none {kindActive('project') ? 'text-ink' : 'text-ink-soft'}">Projects</span>
		</button>

		<button
			type="button"
			class="flex flex-col items-center justify-center gap-1 h-full min-h-[48px]"
			on:click={() => selectSmartAndGo('starred')}
			aria-current={smartActive('starred') ? 'page' : undefined}
		>
			<span class="flex items-center justify-center w-11 h-8 rounded-full transition-colors {smartActive('starred') ? 'bg-primary text-on-primary shadow-sm' : 'text-ink-soft'}">
				<Star size={20} strokeWidth={smartActive('starred') ? 2.3 : 1.9} />
			</span>
			<span class="text-[11px] font-semibold leading-none {smartActive('starred') ? 'text-ink' : 'text-ink-soft'}">Starred</span>
		</button>

		<button
			type="button"
			class="flex flex-col items-center justify-center gap-1 h-full min-h-[48px]"
			on:click={() => uiActions.openMobileNav()}
		>
			<span class="flex items-center justify-center w-11 h-8 rounded-full text-ink-soft transition-colors {$uiStore.mobileNavOpen ? 'bg-primary text-on-primary' : ''}">
				<LayoutGrid size={20} strokeWidth={1.9} />
			</span>
			<span class="text-[11px] font-semibold leading-none text-ink-soft">Space</span>
		</button>
	</div>
</nav>

<Modal
	open={picker !== null}
	title={picker === 'projects' ? 'Projects' : 'Lists'}
	onClose={() => (picker = null)}
>
	<div class="flex flex-col gap-4">
		{#each groups as group (group.visibility)}
			{@const items = group.items.filter((c) => c.kind === (picker === 'projects' ? 'project' : 'list'))}
			{#if items.length > 0}
				<div>
					<p class="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-soft">
						<svelte:component this={group.icon} size={12} strokeWidth={2.4} /> {group.label}
					</p>
					<div class="flex flex-col gap-1">
						{#each items as c (`${c.kind}-${c.id}`)}
							<button
								type="button"
								class="flex items-center gap-3 rounded-xl border border-line-soft bg-surface px-3 min-h-[48px] text-left hover:border-line"
								on:click={() => pick(c)}
							>
								<ContainerIcon icon={c.icon} kind={c.kind} size={18} strokeWidth={2} className="text-ink-soft" />
								<span class="flex-1 truncate font-medium text-ink">{containerTitle(c)}</span>
								<span class="rounded-full bg-surface2 px-2 py-0.5 text-xs font-bold text-ink-soft">{openByContainer[`${c.kind}-${c.id}`] ?? 0}</span>
								<svelte:component this={group.icon} size={14} class="text-ink-soft" strokeWidth={2.2} />
							</button>
						{/each}
					</div>
				</div>
			{/if}
		{/each}

		<button
			type="button"
			class="flex items-center justify-center gap-2 rounded-xl border border-dashed border-line bg-transparent min-h-[48px] font-semibold text-ink-soft hover:text-ink"
			on:click={() => createIn('private')}
		>
			<Plus size={18} strokeWidth={2.4} /> New {picker === 'projects' ? 'Project' : 'List'}
		</button>
	</div>
</Modal>

<style>
	.pb-safe {
		padding-bottom: env(safe-area-inset-bottom);
	}
</style>
