<script lang="ts">
	import { feedback, dismissFeedback } from '$lib/stores/feedback';
	import { fly } from 'svelte/transition';
	import { Check, AlertCircle, X } from 'lucide-svelte';
</script>

{#if $feedback.notice || $feedback.warn || $feedback.error}
	<div class="fixed top-20 left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-2rem)] max-w-md">
		<div
			in:fly={{ y: -12, duration: 200 }}
			out:fly={{ y: -12, duration: 150 }}
			class="flex items-start gap-3 rounded-xl border px-4 py-3 shadow-soft text-sm {$feedback.error
				? 'bg-danger border-danger-line text-danger-text'
				: $feedback.warn
					? 'bg-accent-soft border-line text-ink'
					: 'bg-ok border-ok-line text-ok-text'}"
			role="status"
			aria-live="polite"
		>
			{#if $feedback.error || $feedback.warn}
				<AlertCircle size={18} strokeWidth={2.2} class="mt-0.5 shrink-0" />
			{:else}
				<Check size={18} strokeWidth={2.4} class="mt-0.5 shrink-0" />
			{/if}
			<span class="flex-1 font-medium">{$feedback.error || $feedback.warn || $feedback.notice}</span>
			<button
				type="button"
				class="shrink-0 h-6 w-6 -mr-1 flex items-center justify-center rounded-full hover:bg-black/10"
				on:click={dismissFeedback}
				aria-label="Dismiss"
			>
				<X size={16} strokeWidth={2.2} />
			</button>
		</div>
	</div>
{/if}
