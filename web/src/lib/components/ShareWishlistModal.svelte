<script lang="ts">
	// The public-link manager for a wishlist. Opens from the list header, the
	// persistent banner, or the list "…" menu. Enables / regenerates / revokes
	// the `/w/:token` link and edits the guest welcome note and claim settings.
	import { Globe, Share2, Copy, Check, RefreshCw, Link2, EyeOff } from 'lucide-svelte';
	import Modal from './Modal.svelte';
	import { browser } from '$app/environment';
	import { notify } from '$lib/stores/feedback';
	import { wishlistActions } from '$lib/stores/app';
	import type { Container } from '$lib/types';

	export let open = false;
	export let container: Container | null = null;
	export let onClose: () => void = () => {};

	let description = '';
	let allowClaims = true;
	let hideClaims = false;
	let busy = false;
	let copied = false;
	let syncedFor = '';

	// Keep the drafts in step with the list whenever the modal opens or the
	// selected list changes.
	$: {
		const key = `${container?.id ?? 'none'}:${open ? 1 : 0}`;
		if (container && key !== syncedFor) {
			syncedFor = key;
			description = container.description ?? '';
			allowClaims = container.publicAllowClaims ?? true;
			hideClaims = container.publicHideClaims ?? false;
			copied = false;
		}
	}

	$: isPublic = Boolean(container?.isPublic && container?.publicShareToken);
	$: shareUrl =
		browser && container?.publicShareToken
			? `${window.location.origin}/w/${container.publicShareToken}`
			: '';

	async function enable() {
		if (!container) return;
		busy = true;
		await wishlistActions.enable(container.id, { description, allowClaims, hideClaims });
		busy = false;
	}

	async function regenerate() {
		if (!container) return;
		busy = true;
		await wishlistActions.enable(container.id, {
			regenerate: true,
			description,
			allowClaims,
			hideClaims
		});
		busy = false;
	}

	async function revoke() {
		if (!container) return;
		busy = true;
		const ok = await wishlistActions.revoke(container.id);
		busy = false;
		if (ok) onClose();
	}

	async function saveDescription() {
		if (!container || !isPublic) return;
		if ((container.description ?? '') === description) return;
		await wishlistActions.update(container.id, { description });
	}

	async function setAllowClaims(value: boolean) {
		allowClaims = value;
		if (container && isPublic) await wishlistActions.update(container.id, { allowClaims: value });
	}

	async function setHideClaims(value: boolean) {
		hideClaims = value;
		if (container && isPublic) await wishlistActions.update(container.id, { hideClaims: value });
	}

	async function copyLink() {
		if (!shareUrl) return;
		try {
			await navigator.clipboard.writeText(shareUrl);
			copied = true;
			notify('Public link copied.');
			setTimeout(() => (copied = false), 2000);
		} catch {
			notify('Copy failed — select the link and copy it manually.');
		}
	}

	const fieldLabel = 'block text-xs font-bold uppercase tracking-wide text-ink-soft mb-1.5';
</script>

<Modal {open} title="Share wishlist" size="md" onClose={onClose}>
	{#if container}
		<div class="space-y-5">
			<div class="flex items-start gap-3 rounded-xl border border-line-soft bg-surface2/60 p-3.5">
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full {isPublic
						? 'bg-accent text-on-accent'
						: 'bg-surface text-ink-soft'}"
				>
					{#if isPublic}<Globe size={20} strokeWidth={2.2} />{:else}<Share2 size={20} strokeWidth={2.2} />{/if}
				</span>
				<div class="min-w-0 text-sm">
					<p class="font-semibold text-ink">
						{isPublic ? 'This list has a public link' : 'Share this list as a public wishlist'}
					</p>
					<p class="mt-0.5 text-xs text-ink-soft">
						{isPublic
							? 'Anyone with the link can view it and, if allowed, claim items. No account needed.'
							: 'Create an unlisted link friends and family can open without an account.'}
					</p>
				</div>
			</div>

			{#if isPublic}
				<div>
					<label class={fieldLabel} for="wish-url">Public link</label>
					<div class="flex flex-col gap-2 sm:flex-row">
						<input
							id="wish-url"
							class="h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface2 px-3 font-mono text-xs text-ink"
							readonly
							value={shareUrl}
							on:focus={(e) => e.currentTarget.select()}
						/>
						<button
							type="button"
							class="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary"
							on:click={copyLink}
						>
							{#if copied}<Check size={16} strokeWidth={2.6} /> Copied{:else}<Copy size={16} strokeWidth={2.4} /> Copy link{/if}
						</button>
					</div>
					<button
						type="button"
						class="mt-2 inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-soft bg-surface px-3 text-xs font-semibold text-ink-soft hover:text-ink disabled:opacity-50"
						on:click={regenerate}
						disabled={busy}
					>
						<RefreshCw size={13} strokeWidth={2.4} /> Regenerate link
					</button>
					<p class="mt-1.5 text-[11px] text-ink-soft">
						Regenerating revokes the old link immediately.
					</p>
				</div>
			{/if}

			<div>
				<label class={fieldLabel} for="wish-description">Public welcome note</label>
				<textarea
					id="wish-description"
					class="w-full rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
					rows="3"
					placeholder="Sizes, shipping info, or registry notes for friends & family…"
					bind:value={description}
					on:blur={saveDescription}
				></textarea>
			</div>

			<div class="space-y-2">
				<label class="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border border-line-soft bg-surface px-3 py-2.5">
					<input
						type="checkbox"
						class="mt-0.5 h-4 w-4 shrink-0 rounded border-line text-primary focus:ring-accent"
						checked={allowClaims}
						on:change={(e) => setAllowClaims(e.currentTarget.checked)}
					/>
					<span class="min-w-0 text-sm">
						<span class="font-semibold text-ink">Allow guests to claim items</span>
						<span class="mt-0.5 block text-xs text-ink-soft">
							Visitors can mark “I got this” so nobody buys a duplicate.
						</span>
					</span>
				</label>
				<label class="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border border-line-soft bg-surface px-3 py-2.5">
					<input
						type="checkbox"
						class="mt-0.5 h-4 w-4 shrink-0 rounded border-line text-primary focus:ring-accent"
						checked={hideClaims}
						on:change={(e) => setHideClaims(e.currentTarget.checked)}
					/>
					<span class="min-w-0 text-sm">
						<span class="inline-flex items-center gap-1.5 font-semibold text-ink">
							<EyeOff size={14} strokeWidth={2.3} /> Surprise mode — hide claims from me
						</span>
						<span class="mt-0.5 block text-xs text-ink-soft">
							Guests still see what is taken, but you won’t see claim badges until you turn this off.
						</span>
					</span>
				</label>
			</div>

			<div class="flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-4">
				{#if isPublic}
					<button
						type="button"
						class="mr-auto inline-flex h-11 items-center gap-2 rounded-xl border border-danger-line bg-danger px-4 text-sm font-semibold text-danger-text disabled:opacity-50"
						on:click={revoke}
						disabled={busy}
					>
						Turn off public link
					</button>
				{/if}
				<button
					type="button"
					class="h-11 rounded-xl px-4 text-sm font-semibold text-ink-soft hover:text-ink"
					on:click={onClose}
				>
					Close
				</button>
				{#if !isPublic}
					<button
						type="button"
						class="inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50"
						on:click={enable}
						disabled={busy}
					>
						<Link2 size={16} strokeWidth={2.4} /> Turn on public link
					</button>
				{/if}
			</div>
		</div>
	{/if}
</Modal>
