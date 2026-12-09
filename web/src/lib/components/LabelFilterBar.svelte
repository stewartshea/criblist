<script lang="ts">
	// A compact multi-select label filter chip row. Unlike a *single-value*
	// selector (which AGENTS.md bans as a wrapped pill row), multi-select
	// tag/filter chips are the sanctioned pattern and may wrap. Every chip is a
	// `h-9` tap target. Filtering is client-side and non-destructive.
	import { labelColorClass } from '$lib/format';
	import { labelFilterModel, UNLABELED } from '$lib/sort';
	import type { Task } from '$lib/types';

	export let tasks: Task[] = [];
	export let activeLabels: string[] = [];
	export let onToggle: (key: string) => void = () => {};
	export let onClear: () => void = () => {};

	$: model = labelFilterModel(tasks);
	$: show = model.hasLabeled;
	$: active = new Set(activeLabels);

	const chip =
		'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors';
	function chipClass(selected: boolean): string {
		return `${chip} ${
			selected
				? 'border-accent bg-accent-soft text-ink'
				: 'border-line-soft bg-surface text-ink-soft hover:text-ink'
		}`;
	}
</script>

{#if show}
	<div class="flex flex-wrap items-center gap-1.5">
		{#each model.options as opt (opt.key)}
			<button
				type="button"
				class={chipClass(active.has(opt.key))}
				aria-pressed={active.has(opt.key)}
				on:click={() => onToggle(opt.key)}
			>
				<span class="h-1.5 w-1.5 rounded-full {labelColorClass(opt.label)}" aria-hidden="true"></span>
				{opt.label}
				<span class="text-[11px] font-bold opacity-70">{opt.count}</span>
			</button>
		{/each}

		{#if model.hasLabeled && model.hasUnlabeled}
			<button
				type="button"
				class={chipClass(active.has(UNLABELED))}
				aria-pressed={active.has(UNLABELED)}
				on:click={() => onToggle(UNLABELED)}
			>
				<span class="h-1.5 w-1.5 rounded-full bg-line" aria-hidden="true"></span>
				Unlabeled
				<span class="text-[11px] font-bold opacity-70">{model.unlabeledCount}</span>
			</button>
		{/if}

		{#if activeLabels.length > 0}
			<button
				type="button"
				class="inline-flex h-9 shrink-0 items-center rounded-full px-3 text-xs font-semibold text-ink-soft hover:text-ink"
				on:click={onClear}
			>
				Clear
			</button>
		{/if}
	</div>
{/if}
