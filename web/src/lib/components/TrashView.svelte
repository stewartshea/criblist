<script lang="ts">
	// Recently deleted projects and lists, plus the household's retention window.
	//
	// A delete no longer destroys anything: the container lands here, stays
	// restorable for N days (7 by default), and is purged automatically after
	// that. The setting is shared by the whole family.
	import { onMount } from 'svelte';
	import { Archive, Clock, Loader2, RotateCcw, Trash2 } from 'lucide-svelte';
	import { trashAPI } from '$lib/api';
	import { appStore, loadApp } from '$lib/stores/app';
	import { notify, fail } from '$lib/stores/feedback';
	import { uiActions } from '$lib/stores/ui';
	import { containerTitle } from '$lib/format';
	import ContainerIcon from './ContainerIcon.svelte';
	import type { ArchivedItem, TrashItem } from '$lib/types';

	let items: TrashItem[] = [];
	let archived: ArchivedItem[] = [];
	let retentionDays = $appStore.family?.trashRetentionDays ?? 7;
	let retentionInput = retentionDays;
	let canManage = false;
	let loading = true;
	let busy = '';
	let saving = false;

	function formatDate(iso: string): string {
		return new Date(iso).toLocaleDateString(undefined, {
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		});
	}

	function purgeLabel(item: TrashItem): string {
		if (item.daysRemaining <= 0) return 'purging today';
		return `purges in ${item.daysRemaining} ${item.daysRemaining === 1 ? 'day' : 'days'}`;
	}

	async function load() {
		loading = true;
		try {
			const data = await trashAPI.list();
			items = data.items;
			archived = data.archivedItems ?? [];
			retentionDays = data.retentionDays;
			retentionInput = data.retentionDays;
			canManage = data.canManage;
		} catch {
			fail('Could not load recently deleted items.');
		} finally {
			loading = false;
		}
	}

	async function restore(item: TrashItem) {
		busy = `${item.kind}-${item.id}`;
		try {
			await trashAPI.restore(item.kind, item.id);
			await loadApp();
			await load();
			uiActions.selectContainer(item.kind, item.id, item.kind === 'project' ? 'board' : 'list');
			notify(`Restored “${item.title}”.`);
		} catch (err) {
			const message =
				typeof err === 'object' && err !== null && 'response' in err
					? (err as { response?: { data?: { error?: string } } }).response?.data?.error
					: '';
			fail(message || 'Could not restore it.');
		} finally {
			busy = '';
		}
	}

	async function unarchive(item: ArchivedItem) {
		busy = `${item.kind}-${item.id}`;
		try {
			await trashAPI.unarchive(item.kind, item.id);
			await loadApp();
			await load();
			uiActions.selectContainer(item.kind, item.id, item.kind === 'project' ? 'board' : 'list');
			notify(`Unarchived “${item.title}”.`);
		} catch (err) {
			const message =
				typeof err === 'object' && err !== null && 'response' in err
					? (err as { response?: { data?: { error?: string } } }).response?.data?.error
					: '';
			fail(message || 'Could not unarchive it.');
		} finally {
			busy = '';
		}
	}

	async function purge(item: TrashItem) {
		if (
			!window.confirm(
				`Delete “${item.title}” permanently? Its tasks go too, and this cannot be undone.`
			)
		) {
			return;
		}
		busy = `${item.kind}-${item.id}`;
		try {
			await trashAPI.purge(item.kind, item.id);
			items = items.filter((i) => !(i.kind === item.kind && i.id === item.id));
			await loadApp();
			notify('Deleted permanently.');
		} catch {
			fail('Could not delete it permanently.');
		} finally {
			busy = '';
		}
	}

	async function saveRetention() {
		const days = Math.trunc(Number(retentionInput));
		if (!Number.isFinite(days) || days < 1 || days > 365) {
			fail('Choose between 1 and 365 days.');
			return;
		}
		saving = true;
		try {
			retentionDays = await trashAPI.setRetention(days);
			retentionInput = retentionDays;
			await loadApp();
			await load();
			notify(`Deleted items are now kept for ${retentionDays} days.`);
		} catch {
			fail('Could not save the retention setting.');
		} finally {
			saving = false;
		}
	}

	onMount(load);
</script>

<section class="mx-auto max-w-3xl">
	<header class="mb-5 flex items-center gap-3">
		<span
			class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-soft bg-surface2 text-primary"
		>
			<Trash2 size={20} strokeWidth={2.1} />
		</span>
		<div>
			<h1 class="font-display text-xl font-bold text-ink">Recently deleted</h1>
			<p class="text-sm text-ink-soft">
				Deleted projects and lists stay here for {retentionDays}
				{retentionDays === 1 ? 'day' : 'days'} before they are purged. Archived items are kept
				out of the way indefinitely.
			</p>
		</div>
	</header>

	<div class="mb-5 rounded-2xl border border-line-soft bg-surface p-4 shadow-soft">
		<div class="flex flex-wrap items-center gap-3">
			<div class="min-w-0 flex-1">
				<p class="flex items-center gap-1.5 text-sm font-semibold text-ink">
					<Clock size={15} strokeWidth={2.2} /> Keep deleted items for
				</p>
				<p class="mt-0.5 text-xs text-ink-soft">
					{canManage
						? 'Applies to the whole family. Shortening it purges older items the next time the trash loads.'
						: 'Only an owner or admin can change this for the family.'}
				</p>
			</div>
			{#if canManage}
				<div class="flex items-center gap-2">
					<label class="sr-only" for="trash-retention">Days before purging</label>
					<input
						id="trash-retention"
						type="number"
						min="1"
						max="365"
						step="1"
						bind:value={retentionInput}
						class="h-10 w-20 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
					/>
					<span class="text-sm text-ink-soft">days</span>
					<button
						type="button"
						class="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-60"
						disabled={saving || retentionInput === retentionDays}
						on:click={saveRetention}
					>
						{#if saving}<Loader2 size={15} class="animate-spin" />{/if} Save
					</button>
				</div>
			{:else}
				<span class="rounded-full bg-surface2 px-3 py-1 text-sm font-semibold text-ink">
					{retentionDays} {retentionDays === 1 ? 'day' : 'days'}
				</span>
			{/if}
		</div>
	</div>

	{#if loading}
		<div class="flex items-center justify-center rounded-2xl border border-line-soft py-14 text-ink-soft">
			<Loader2 size={20} class="mr-2 animate-spin" /> Loading…
		</div>
	{:else}
		{#if items.length === 0 && archived.length === 0}
			<div class="rounded-2xl border border-dashed border-line-soft px-6 py-14 text-center">
				<Trash2 size={24} class="mx-auto text-ink-soft" strokeWidth={1.8} />
				<h2 class="mt-3 font-display text-lg font-bold text-ink">Nothing deleted</h2>
				<p class="mt-1 text-sm text-ink-soft">
					Deleted projects and lists show up here, with a countdown before they are gone for good.
				</p>
			</div>
		{/if}

		{#if items.length > 0}
			<ul class="space-y-2">
				{#each items as item (item.kind + '-' + item.id)}
					<li
						class="flex flex-wrap items-center gap-3 rounded-2xl border border-line-soft bg-surface p-3 shadow-soft sm:flex-nowrap"
					>
						<span
							class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-soft bg-surface2 text-primary"
						>
							<ContainerIcon icon={item.icon} kind={item.kind} size={18} strokeWidth={2.1} />
						</span>
						<div class="min-w-0 flex-1">
							<p class="truncate text-sm font-semibold text-ink">{containerTitle(item)}</p>
							<p class="truncate text-xs text-ink-soft">
								{item.kind === 'project' ? 'Project' : 'List'} · deleted {formatDate(item.deletedAt)}
								{#if item.deletedByName}by {item.deletedByName}{/if}
								{#if item.taskCount > 0}
									· {item.taskCount} {item.taskCount === 1 ? 'task' : 'tasks'}
								{/if}
							</p>
						</div>
						<span
							class="shrink-0 rounded-full bg-surface2 px-2.5 py-1 text-[11px] font-semibold text-ink-soft"
						>
							{purgeLabel(item)}
						</span>
						<div class="flex w-full shrink-0 items-center justify-end gap-1.5 sm:w-auto">
							<button
								type="button"
								class="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-ink-soft hover:bg-surface2 hover:text-ink disabled:opacity-50"
								disabled={busy === `${item.kind}-${item.id}`}
								on:click={() => restore(item)}
							>
								<RotateCcw size={14} strokeWidth={2.2} /> Restore
							</button>
							<button
								type="button"
								class="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-danger-text hover:bg-danger-bg disabled:opacity-50"
								disabled={busy === `${item.kind}-${item.id}`}
								on:click={() => purge(item)}
							>
								<Trash2 size={14} strokeWidth={2.2} /> Delete forever
							</button>
						</div>
					</li>
				{/each}
			</ul>
		{/if}

		{#if archived.length > 0}
			<div class="mb-2 mt-7 flex items-center gap-2">
				<Archive size={16} class="text-ink-soft" strokeWidth={2.2} />
				<h2 class="font-display text-sm font-bold uppercase tracking-wide text-ink-soft">
					Archived
				</h2>
			</div>
			<ul class="space-y-2">
				{#each archived as item (item.kind + '-' + item.id)}
					<li
						class="flex flex-wrap items-center gap-3 rounded-2xl border border-line-soft bg-surface p-3 shadow-soft sm:flex-nowrap"
					>
						<span
							class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line-soft bg-surface2 text-primary"
						>
							<ContainerIcon icon={item.icon} kind={item.kind} size={18} strokeWidth={2.1} />
						</span>
						<div class="min-w-0 flex-1">
							<p class="truncate text-sm font-semibold text-ink">{containerTitle(item)}</p>
							<p class="truncate text-xs text-ink-soft">
								{item.kind === 'project' ? 'Project' : 'List'} · archived {formatDate(item.archivedAt)}
								{#if item.taskCount > 0}
									· {item.taskCount} {item.taskCount === 1 ? 'task' : 'tasks'}
								{/if}
							</p>
						</div>
						<button
							type="button"
							class="inline-flex h-9 w-full shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-ink-soft hover:bg-surface2 hover:text-ink disabled:opacity-50 sm:w-auto"
							disabled={busy === `${item.kind}-${item.id}`}
							on:click={() => unarchive(item)}
						>
							<Archive size={14} strokeWidth={2.2} /> Unarchive
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
</section>
