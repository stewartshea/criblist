<script lang="ts">
	// A responsive dialog: a bottom sheet on mobile, a centered card on `md`+.
	// Backdrop and Escape both close; content scrolls inside a capped height.
	import { fade, fly } from 'svelte/transition';
	import { X } from 'lucide-svelte';
	export let open = false;
	export let title = '';
	export let onClose: () => void = () => {};
	export let size: 'md' | 'lg' = 'md';
	export let labelledBy = '';

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && open) onClose();
	}
</script>

<svelte:window on:keydown={handleKeydown} />

{#if open}
	<div
		class="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-6"
		role="dialog"
		aria-modal="true"
		aria-label={labelledBy ? undefined : title}
		aria-labelledby={labelledBy || undefined}
	>
		<!-- svelte-ignore a11y-click-events-have-key-events -->
		<!-- svelte-ignore a11y-no-static-element-interactions -->
		<div
			class="absolute inset-0 bg-ink/45 backdrop-blur-sm"
			transition:fade={{ duration: 150 }}
			on:click={onClose}
			aria-hidden="true"
		></div>

		<div
			class="relative w-full {size === 'lg' ? 'md:max-w-2xl' : 'md:max-w-lg'} bg-surface rounded-t-3xl md:rounded-2xl shadow-soft border border-line-soft max-h-[92dvh] flex flex-col"
			in:fly={{ y: 24, duration: 220 }}
			out:fly={{ y: 24, duration: 150 }}
		>
			<div class="pt-3 flex justify-center md:hidden" aria-hidden="true">
				<div class="h-1.5 w-12 rounded-full bg-line"></div>
			</div>

			<div class="flex items-center justify-between gap-3 px-5 pt-3 pb-3 md:pt-5 border-b border-line-soft">
				<h2 class="text-xl font-display font-semibold text-ink truncate">{title}</h2>
				<button
					type="button"
					class="h-9 w-9 -mr-1.5 shrink-0 flex items-center justify-center rounded-full text-ink-soft hover:text-ink hover:bg-surface2"
					on:click={onClose}
					aria-label="Close"
				>
					<X size={20} strokeWidth={2} />
				</button>
			</div>

			<div class="px-5 py-4 overflow-y-auto">
				<slot />
			</div>
		</div>
	</div>
{/if}
