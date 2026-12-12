<script lang="ts">
	// The standalone, unauthenticated guest wishlist view at `/w/:token`.
	// A Babylist-style registry page: browse items, follow product links, and
	// claim ("I got this") so nobody buys a duplicate. No account, no app chrome.
	import { onMount } from 'svelte';
	import { page } from '$app/stores';
	import { browser } from '$app/environment';
	import { wishlistPublicAPI } from '$lib/api';
	import type { WishlistPublic, WishlistPublicTask } from '$lib/types';
	import {
		WISHLIST_NAME_KEY,
		claimStorageKey,
		filterWishlistTasks,
		productLinksForTask,
		wishlistCounts,
		type WishlistFilter
	} from '$lib/wishlist';
	import { dueTone, formatCustomFieldValue, formatDue, formatRelative } from '$lib/format';
	import CribListMark from '$lib/components/CribListMark.svelte';
	import ThemePicker from '$lib/components/ThemePicker.svelte';
	import ContainerIcon from '$lib/components/ContainerIcon.svelte';
	import SegmentedControl from '$lib/components/SegmentedControl.svelte';
	import {
		Globe,
		Gift,
		Check,
		Undo2,
		ExternalLink,
		Loader2,
		AlertCircle,
		Sparkles
	} from 'lucide-svelte';

	$: token = $page.params.token ?? '';

	let loading = true;
	let error = '';
	let wishlist: WishlistPublic | null = null;
	let filter: WishlistFilter = 'all';

	/** task id -> the claim secret this browser holds (so it can undo its own claim). */
	let secrets: Record<string, string> = {};
	let guestName = '';

	// The claim form currently open for one item.
	let claimingId: number | null = null;
	let claimName = '';
	let claimNote = '';
	let busyId: number | null = null;
	let actionError = '';

	$: tasks = wishlist?.tasks ?? [];
	$: counts = wishlistCounts(tasks);
	$: visibleTasks = filterWishlistTasks(tasks, filter);
	$: fields = wishlist?.customFields ?? [];

	// Group by board column when the list uses more than one; otherwise one flat
	// list. Empty columns are dropped.
	$: groups = (() => {
		if (!wishlist) return [] as Array<{ title: string | null; tasks: WishlistPublicTask[] }>;
		const cols = wishlist.columns;
		if (cols.length <= 1) return [{ title: null, tasks: visibleTasks }];
		const byCol = new Map<number, WishlistPublicTask[]>();
		const unassigned: WishlistPublicTask[] = [];
		for (const t of visibleTasks) {
			if (t.columnId !== null && cols.some((c) => c.id === t.columnId)) {
				const arr = byCol.get(t.columnId) ?? [];
				arr.push(t);
				byCol.set(t.columnId, arr);
			} else {
				unassigned.push(t);
			}
		}
		const out: Array<{ title: string | null; tasks: WishlistPublicTask[] }> = cols
			.map((c) => ({ title: c.title as string | null, tasks: byCol.get(c.id) ?? [] }))
			.filter((g) => g.tasks.length > 0);
		if (unassigned.length > 0) out.push({ title: null, tasks: unassigned });
		return out;
	})();

	onMount(() => {
		guestName = readName();
		void load();
	});

	function readName(): string {
		try {
			return localStorage.getItem(WISHLIST_NAME_KEY) ?? '';
		} catch {
			return '';
		}
	}
	function saveName(name: string): void {
		try {
			if (name) localStorage.setItem(WISHLIST_NAME_KEY, name);
		} catch {
			/* storage unavailable */
		}
	}
	function readSecrets(t: string): Record<string, string> {
		try {
			const raw = localStorage.getItem(claimStorageKey(t));
			return raw ? (JSON.parse(raw) as Record<string, string>) : {};
		} catch {
			return {};
		}
	}
	function saveSecrets(): void {
		try {
			localStorage.setItem(claimStorageKey(token), JSON.stringify(secrets));
		} catch {
			/* storage unavailable */
		}
	}

	function errMessage(err: unknown, fallback: string): string {
		if (typeof err === 'object' && err !== null) {
			const data = (err as { response?: { data?: { error?: string } } }).response?.data;
			if (data?.error) return data.error;
		}
		return fallback;
	}

	async function load(): Promise<void> {
		loading = true;
		error = '';
		try {
			secrets = readSecrets(token);
			wishlist = await wishlistPublicAPI.get(token, Object.values(secrets));
		} catch (err) {
			error = errMessage(err, 'This wishlist link is not available.');
		} finally {
			loading = false;
		}
	}

	function applyTask(updated: WishlistPublicTask): void {
		if (!wishlist) return;
		wishlist = { ...wishlist, tasks: wishlist.tasks.map((t) => (t.id === updated.id ? updated : t)) };
	}

	function openClaim(task: WishlistPublicTask): void {
		claimingId = task.id;
		claimName = guestName;
		claimNote = '';
		actionError = '';
	}
	function cancelClaim(): void {
		claimingId = null;
		actionError = '';
	}
	async function confirmClaim(task: WishlistPublicTask): Promise<void> {
		busyId = task.id;
		actionError = '';
		try {
			const res = await wishlistPublicAPI.claim(token, task.id, {
				name: claimName.trim() || null,
				note: claimNote.trim() || null
			});
			secrets = { ...secrets, [String(task.id)]: res.claimSecret };
			saveSecrets();
			guestName = claimName.trim();
			saveName(guestName);
			applyTask(res.task);
			claimingId = null;
		} catch (err) {
			actionError = errMessage(err, 'Could not claim this item.');
		} finally {
			busyId = null;
		}
	}
	async function undoClaim(task: WishlistPublicTask): Promise<void> {
		const secret = secrets[String(task.id)];
		if (!secret) return;
		busyId = task.id;
		actionError = '';
		try {
			const updated = await wishlistPublicAPI.unclaim(token, task.id, secret);
			const next = { ...secrets };
			delete next[String(task.id)];
			secrets = next;
			saveSecrets();
			applyTask(updated);
		} catch (err) {
			actionError = errMessage(err, 'Could not undo the claim.');
		} finally {
			busyId = null;
		}
	}

	function linksFor(task: WishlistPublicTask) {
		return productLinksForTask(task, fields);
	}
	function fieldBadges(task: WishlistPublicTask) {
		return fields
			.filter((f) => f.fieldType !== 'url')
			.map((f) => ({
				id: f.id,
				name: f.name,
				fieldType: f.fieldType,
				text: formatCustomFieldValue(f.fieldType, task.customFields?.[String(f.id)], f.name)
			}))
			.filter((b) => b.text);
	}
	function mySecret(task: WishlistPublicTask): string | undefined {
		return secrets[String(task.id)];
	}
	function setFilter(value: string): void {
		filter = value as WishlistFilter;
	}
</script>

<svelte:head>
	<title>{wishlist ? `${wishlist.title} · CribList` : 'Shared Wishlist · CribList'}</title>
</svelte:head>

<div class="min-h-dvh bg-page text-ink">
	<header class="border-b border-line-soft bg-surface">
		<div class="mx-auto flex max-w-2xl items-center gap-3 px-4 py-3">
			<span class="flex h-9 w-9 items-center justify-center rounded-full border border-accent/60 bg-accent/15 text-accent">
				<CribListMark size={20} />
			</span>
			<span class="font-display text-lg font-bold tracking-tight text-ink">CribList</span>
			<span class="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-ink">
				<Globe size={12} strokeWidth={2.6} /> Shared Wishlist
			</span>
			<div class="ml-auto">
				<ThemePicker variant="surface" />
			</div>
		</div>
	</header>

	<main class="mx-auto max-w-2xl px-4 py-6">
		{#if loading}
			<div class="flex min-h-[50vh] items-center justify-center">
				<Loader2 size={28} class="animate-spin text-accent" />
			</div>
		{:else if error}
			<div class="mt-8 rounded-2xl border border-line-soft bg-surface p-8 text-center shadow-soft">
				<AlertCircle size={32} strokeWidth={1.8} class="mx-auto text-ink-soft" />
				<h1 class="mt-3 font-display text-xl font-bold text-ink">This wishlist isn’t available</h1>
				<p class="mt-1 text-sm text-ink-soft">{error}</p>
				<p class="mt-4 text-xs text-ink-soft">Ask the person who shared it for a fresh link.</p>
			</div>
		{:else if wishlist}
			<!-- Hero -->
			<section class="rounded-2xl border border-line-soft bg-surface p-5 shadow-soft">
				<div class="flex items-start gap-3">
					<span class="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-line-soft bg-surface2 text-primary">
						<ContainerIcon icon={wishlist.icon} kind="list" size={24} strokeWidth={2.1} />
					</span>
					<div class="min-w-0">
						<h1 class="font-display text-2xl font-bold leading-tight text-ink">{wishlist.title}</h1>
						{#if wishlist.ownerFirstName}
							<p class="mt-0.5 text-sm text-ink-soft">Shared by {wishlist.ownerFirstName}</p>
						{/if}
					</div>
				</div>
				{#if wishlist.description}
					<p class="mt-3 whitespace-pre-wrap text-sm text-ink">{wishlist.description}</p>
				{/if}

				<div class="mt-4 flex flex-wrap items-center gap-3 border-t border-line-soft pt-4">
					<div class="text-sm text-ink-soft">
						<span class="font-bold text-ink">{counts.available}</span> available ·
						<span class="font-bold text-ink">{counts.claimed}</span> claimed
					</div>
					<div class="ml-auto">
						<SegmentedControl
							ariaLabel="Filter items"
							value={filter}
							options={[
								{ value: 'all', label: 'All' },
								{ value: 'available', label: 'Available' },
								{ value: 'claimed', label: 'Claimed' }
							]}
							onChange={setFilter}
						/>
					</div>
				</div>
			</section>

			{#if actionError}
				<div class="mt-4 flex items-center gap-2 rounded-xl border border-danger-line bg-danger px-3.5 py-2.5 text-sm text-danger-text">
					<AlertCircle size={16} strokeWidth={2.4} class="shrink-0" /> {actionError}
				</div>
			{/if}

			{#if tasks.length === 0}
				<p class="mt-8 rounded-2xl border border-dashed border-line-soft px-6 py-12 text-center text-sm text-ink-soft">
					This wishlist doesn’t have any items yet.
				</p>
			{:else if visibleTasks.length === 0}
				<p class="mt-8 rounded-2xl border border-dashed border-line-soft px-6 py-12 text-center text-sm text-ink-soft">
					Nothing here under this filter.
				</p>
			{/if}

			{#each groups as group (group.title ?? 'all')}
				{#if group.title}
					<h2 class="mt-6 mb-2 px-1 text-xs font-bold uppercase tracking-wide text-ink-soft">
						{group.title}
					</h2>
				{/if}
				<div class="space-y-3 {group.title ? '' : 'mt-4'}">
					{#each group.tasks as task (task.id)}
						{@const claimed = task.claimed}
						{@const mine = mySecret(task)}
						{@const links = linksFor(task)}
						{@const badges = fieldBadges(task)}
						<article
							class="rounded-2xl border border-line-soft bg-surface p-4 shadow-card transition-opacity {claimed
								? 'opacity-70'
								: ''}"
						>
							<div class="flex items-start gap-2">
								<div class="min-w-0 flex-1">
									<h3 class="text-base font-semibold leading-snug text-ink {claimed ? 'line-through' : ''}">
										{task.title}
									</h3>
									<div class="mt-1.5 flex flex-wrap items-center gap-1.5">
										{#if task.priority === 'high' || task.priority === 'urgent'}
											<span class="inline-flex h-6 items-center gap-1 rounded-full bg-accent-soft px-2 text-[11px] font-bold text-ink">
												<Sparkles size={11} strokeWidth={2.6} />
												{task.priority === 'urgent' ? 'Most wanted' : 'High priority'}
											</span>
										{/if}
										{#if task.dueDate}
											<span class="inline-flex h-6 items-center rounded-full px-2 text-[11px] font-semibold {dueTone(task.dueDate) === 'danger' ? 'bg-danger text-danger-text' : 'bg-surface2 text-ink-soft'}">
												{formatDue(task.dueDate)}
											</span>
										{/if}
										{#each task.labels as label (label)}
											<span class="inline-flex h-6 items-center rounded-full bg-surface2 px-2 text-[11px] font-semibold text-ink-soft">{label}</span>
										{/each}
									</div>
								</div>
								{#if claimed}
									<span class="inline-flex shrink-0 items-center gap-1 rounded-full border border-ok-line bg-ok px-2.5 py-1 text-[11px] font-bold text-ok-text">
										<Check size={12} strokeWidth={3} />
										{task.claimedByName ? `Claimed by ${task.claimedByName}` : 'Claimed'}
									</span>
								{/if}
							</div>

							{#if task.notes}
								<p class="mt-2 whitespace-pre-wrap text-sm text-ink-soft">{task.notes}</p>
							{/if}

							{#if badges.length > 0}
								<div class="mt-2 flex flex-wrap items-center gap-1.5">
									{#each badges as badge (badge.id)}
										<span class="inline-flex h-6 items-center rounded-full bg-surface2 px-2 text-[11px] font-semibold text-ink" title={badge.name}>
											{badge.name}: {badge.text}
										</span>
									{/each}
								</div>
							{/if}

							{#if links.length > 0}
								<div class="mt-2.5 flex flex-wrap gap-1.5">
									{#each links as link (link.url)}
										<a
											href={link.url}
											target="_blank"
											rel="noopener noreferrer"
											class="inline-flex h-8 items-center gap-1.5 rounded-full border border-line-soft bg-surface px-3 text-xs font-semibold text-link hover:underline"
										>
											<ExternalLink size={12} strokeWidth={2.4} /> {link.label}
										</a>
									{/each}
								</div>
							{/if}

							{#if task.subtasks.length > 0}
								<ul class="mt-2.5 space-y-1">
									{#each task.subtasks as step (step.id)}
										<li class="flex items-center gap-2 text-xs {step.completed ? 'text-ink-soft line-through' : 'text-ink-soft'}">
											<span class="h-1.5 w-1.5 rounded-full {step.completed ? 'bg-ok-text' : 'bg-line'}"></span>
											{step.title}
										</li>
									{/each}
								</ul>
							{/if}

							<!-- Primary action -->
							{#if wishlist.allowClaims}
								<div class="mt-3">
									{#if claimed}
										{#if mine}
											<div class="flex flex-wrap items-center gap-2">
												{#if task.claimedNote}
													<p class="min-w-0 flex-1 text-xs text-ink-soft">Your note: {task.claimedNote}</p>
												{/if}
												<button
													type="button"
													class="inline-flex h-11 items-center gap-2 rounded-xl border border-line-soft bg-surface px-4 text-sm font-semibold text-ink hover:bg-surface2 disabled:opacity-50"
													on:click={() => undoClaim(task)}
													disabled={busyId === task.id}
												>
													{#if busyId === task.id}<Loader2 size={15} class="animate-spin" />{:else}<Undo2 size={15} strokeWidth={2.4} />{/if}
													Undo
												</button>
											</div>
										{:else if task.claimedNote}
											<p class="text-xs text-ink-soft">Someone already got this one.</p>
										{/if}
									{:else if claimingId === task.id}
										<div class="rounded-xl border border-line-soft bg-surface2/50 p-3">
											<label class="mb-1 block text-xs font-bold uppercase tracking-wide text-ink-soft" for="claim-name-{task.id}">Your name (optional)</label>
											<input
												id="claim-name-{task.id}"
												class="h-11 w-full rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
												placeholder="Aunt Sarah"
												bind:value={claimName}
											/>
											<label class="mb-1 mt-3 block text-xs font-bold uppercase tracking-wide text-ink-soft" for="claim-note-{task.id}">Note for the family (optional)</label>
											<textarea
												id="claim-note-{task.id}"
												class="w-full rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
												rows="2"
												placeholder="Order #1234, arriving Tuesday"
												bind:value={claimNote}
											></textarea>
											<div class="mt-3 flex flex-wrap items-center gap-2">
												<button
													type="button"
													class="inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-50"
													on:click={() => confirmClaim(task)}
													disabled={busyId === task.id}
												>
													{#if busyId === task.id}<Loader2 size={16} class="animate-spin" />{:else}<Check size={16} strokeWidth={2.6} />{/if}
													Confirm claim
												</button>
												<button
													type="button"
													class="h-11 rounded-xl px-3 text-sm font-semibold text-ink-soft hover:text-ink"
													on:click={cancelClaim}
												>
													Cancel
												</button>
											</div>
										</div>
									{:else}
										<button
											type="button"
											class="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary sm:w-auto"
											on:click={() => openClaim(task)}
										>
											<Gift size={17} strokeWidth={2.4} /> I got this
										</button>
									{/if}
								</div>
							{/if}
						</article>
					{/each}
				</div>
			{/each}

			<p class="mt-8 text-center text-xs text-ink-soft">
				Shared with CribList · No account needed to view or claim.
			</p>
		{/if}
	</main>
</div>
