<script lang="ts">
	// A compact, type-ahead label filter — NOT a wrapped pill wall. A single
	// combobox input opens a facet-grouped popover of suggestions; only the
	// active filters render as compact removable chips beside it, plus a one-tap
	// Clear. Filtering is client-side and non-destructive (see `$lib/sort`).
	import { X } from 'lucide-svelte';
	import { labelColorClass } from '$lib/format';
	import { labelFilterModel, UNLABELED } from '$lib/sort';
	import type { LabelOption, Task } from '$lib/types';
	import LabelCombobox from './LabelCombobox.svelte';

	export let tasks: Task[] = [];
	export let activeLabels: string[] = [];
	export let onToggle: (key: string) => void = () => {};
	export let onClear: () => void = () => {};

	$: model = labelFilterModel(tasks);
	$: show = model.hasLabeled || model.hasUnlabeled;

	$: options = [
		...model.options.map((o) => ({ label: o.label, value: o.key, count: o.count })),
		...(model.hasUnlabeled
			? [{ label: 'Unlabeled', value: UNLABELED, count: model.unlabeledCount, dot: 'bg-line' }]
			: [])
	] as LabelOption[];

	function chipLabel(key: string): string {
		if (key === UNLABELED) return 'Unlabeled';
		return model.options.find((o) => o.key === key)?.label ?? key;
	}
	function chipDot(key: string): string {
		return key === UNLABELED ? 'bg-line' : labelColorClass(chipLabel(key));
	}
	$: selectedDisplay = activeLabels.map(chipLabel);

	function removeLast() {
		const last = activeLabels[activeLabels.length - 1];
		if (last !== undefined) onToggle(last);
	}
</script>

{#if show}
	<div class="space-y-2">
		<LabelCombobox
			{options}
			selected={selectedDisplay}
			onSelect={(value) => onToggle(value)}
			placeholder="Filter by label…"
			ariaLabel="Filter by label"
			icon="filter"
			inputId="label-filter"
			onBackspaceRemove={removeLast}
		/>

		{#if activeLabels.length > 0}
			<div class="flex flex-wrap items-center gap-1.5">
				{#each activeLabels as key (key)}
					<span
						class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-accent bg-accent-soft pl-3 pr-1.5 text-xs font-semibold text-ink"
					>
						<span class="h-1.5 w-1.5 rounded-full {chipDot(key)}" aria-hidden="true"></span>
						{chipLabel(key)}
						<button
							type="button"
							class="flex h-7 w-7 items-center justify-center rounded-full hover:bg-surface"
							aria-label="Remove {chipLabel(key)} filter"
							on:click={() => onToggle(key)}
						>
							<X size={13} strokeWidth={2.6} />
						</button>
					</span>
				{/each}
				<button
					type="button"
					class="inline-flex h-9 shrink-0 items-center rounded-full px-3 text-xs font-semibold text-ink-soft hover:text-ink"
					on:click={onClear}
				>
					Clear
				</button>
			</div>
		{/if}
	</div>
{/if}
