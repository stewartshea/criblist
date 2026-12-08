<script lang="ts">
	/**
	 * A single-row segmented toggle — the ONLY single-value selector in CribList
	 * besides a native `<select>`. Never a wrapped multi-row pill list.
	 */
	export let value: string;
	export let options: { value: string; label: string; icon?: any }[] = [];
	export let onChange: (value: string) => void = () => {};
	export let ariaLabel = 'View';
	export let full = false;
</script>

<div
	class="inline-flex items-center rounded-xl bg-surface2 p-0.5 border border-line-soft {full
		? 'flex w-full'
		: ''}"
	role="tablist"
	aria-label={ariaLabel}
>
	{#each options as opt (opt.value)}
		<button
			type="button"
			role="tab"
			aria-selected={value === opt.value}
			class="flex-1 inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-[10px] text-sm font-semibold transition-colors {value ===
			opt.value
				? 'bg-surface text-ink shadow-sm'
				: 'text-ink-soft hover:text-ink'}"
			on:click={() => onChange(opt.value)}
		>
			{#if opt.icon}
				<svelte:component this={opt.icon} size={15} strokeWidth={value === opt.value ? 2.3 : 1.9} />
			{/if}
			{opt.label}
		</button>
	{/each}
</div>
