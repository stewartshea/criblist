<script lang="ts">
	// A reusable, keyboard-accessible type-ahead label picker — the sanctioned
	// replacement for a wrapped pill wall. It renders a single compact input plus
	// an anchored, backdrop-dismiss popover of suggestions, grouped by facet key
	// when `key:value` labels exist. Parents render the active/attached chips.
	//
	// Theme-safe: only semantic tokens (bg-surface, border-line, text-ink, …), and
	// label dots reuse the shared `labelColorClass` hash. Never a hardcoded hex.
	import { Tag, Filter, Plus, Check } from 'lucide-svelte';
	import { labelColorClass, labelBadgeText, normalizeLabel, parseLabelFacet } from '$lib/format';
	import type { LabelOption } from '$lib/types';

	export let options: LabelOption[] = [];
	/** Already-selected / attached labels (matched case-insensitively). */
	export let selected: string[] = [];
	export let onSelect: (label: string) => void = () => {};
	export let onCreate: ((label: string) => void) | null = null;
	export let placeholder = 'Add a label…';
	export let ariaLabel = 'Labels';
	export let icon: 'tag' | 'filter' = 'tag';
	/** A primary (h-11) or secondary (h-10) control height. */
	export let primary = false;
	export let inputId = 'label-combobox';
	/** Called when Backspace is pressed on an empty query (removes last chip). */
	export let onBackspaceRemove: (() => void) | null = null;

	let query = '';
	let open = false;
	let highlight = 0;

	$: selectedKeys = new Set(selected.map(normalizeLabel));

	function facetValueMatch(opt: LabelOption, q: string): boolean {
		const facet = parseLabelFacet(opt.label);
		if (!facet) return false;
		return facet.value.toLowerCase().includes(q);
	}

	$: available = options.filter((o) => !selectedKeys.has(normalizeLabel(o.label)));
	$: q = query.trim().toLowerCase();
	$: filtered = q
		? available.filter((o) => normalizeLabel(o.label).includes(q) || facetValueMatch(o, q))
		: available;

	$: hasFacets = filtered.some((o) => parseLabelFacet(o.label));
	$: groups = buildGroups(filtered, hasFacets);
	$: flat = groups.flatMap((g) => g.options);

	interface Group {
		key: string;
		title: string;
		options: LabelOption[];
	}

	function buildGroups(list: LabelOption[], group: boolean): Group[] {
		if (!group) return [{ key: '', title: '', options: list }];
		const map = new Map<string, LabelOption[]>();
		const plain: LabelOption[] = [];
		for (const opt of list) {
			const facet = parseLabelFacet(opt.label);
			if (!facet) {
				plain.push(opt);
				continue;
			}
			const arr = map.get(facet.key) ?? [];
			arr.push(opt);
			map.set(facet.key, arr);
		}
		const out: Group[] = [...map.entries()]
			.sort((a, b) => a[0].localeCompare(b[0]))
			.map(([key, opts]) => ({
				key,
				title: key.charAt(0).toUpperCase() + key.slice(1),
				options: opts.sort((a, b) => a.label.localeCompare(b.label))
			}));
		if (plain.length > 0) out.push({ key: '__plain', title: map.size > 0 ? 'Other' : '', options: plain });
		return out;
	}

	const canCreate = (): boolean => {
		const clean = query.trim();
		if (!clean || !onCreate) return false;
		return !options.some((o) => normalizeLabel(o.label) === normalizeLabel(clean));
	};

	function openList() {
		open = true;
		highlight = 0;
	}
	function closeList() {
		open = false;
		query = '';
	}
	function choose(label: string) {
		onSelect(label);
		query = '';
		highlight = 0;
	}
	function optionValue(opt: LabelOption): string {
		return opt.value ?? opt.label;
	}
	function submit() {
		if (highlight >= 0 && highlight < flat.length) {
			const opt = flat[highlight];
			if (opt) {
				choose(optionValue(opt));
				return;
			}
		}
		if (canCreate() && onCreate) {
			onCreate(query.trim());
			query = '';
			highlight = 0;
		}
	}
	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			if (!open) openList();
			else highlight = Math.min(highlight + 1, Math.max(0, flat.length - 1));
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			highlight = Math.max(highlight - 1, 0);
		} else if (event.key === 'Enter') {
			event.preventDefault();
			submit();
		} else if (event.key === 'Escape') {
			if (open) {
				event.preventDefault();
				closeList();
			}
		} else if (event.key === 'Backspace' && query === '' && onBackspaceRemove) {
			onBackspaceRemove();
		}
	}

	let highlightId = '';
	$: highlightId = open && flat[highlight] ? `${inputId}-opt-${highlight}` : '';
</script>

<div class="relative">
	<div
		class="flex items-center gap-2 rounded-xl border bg-surface px-3 {primary
			? 'h-11'
			: 'h-10'} border-line focus-within:ring-2 focus-within:ring-accent"
	>
		{#if icon === 'filter'}
			<Filter size={16} strokeWidth={2.2} class="shrink-0 text-ink-soft" />
		{:else}
			<Tag size={16} strokeWidth={2.2} class="shrink-0 text-ink-soft" />
		{/if}
		<input
			id={inputId}
			class="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-soft focus:outline-none"
			role="combobox"
			aria-expanded={open}
			aria-controls="{inputId}-list"
			aria-autocomplete="list"
			aria-activedescendant={highlightId}
			aria-label={ariaLabel}
			autocomplete="off"
			{placeholder}
			bind:value={query}
			on:focus={openList}
			on:click={openList}
			on:keydown={onKeydown}
			on:blur={() => {
				// Delay so a click on a suggestion lands before the close.
				setTimeout(() => (open = false), 120);
			}}
		/>
	</div>

	{#if open}
		<!-- svelte-ignore a11y-click-events-have-key-events -->
		<!-- svelte-ignore a11y-no-static-element-interactions -->
		<div class="fixed inset-0 z-30" on:click={closeList} aria-hidden="true"></div>

		<div
			id="{inputId}-list"
			class="absolute left-0 right-0 z-40 mt-1 max-h-72 overflow-y-auto rounded-xl border border-line bg-surface py-1 shadow-soft"
			role="listbox"
		>
			{#if flat.length === 0 && !canCreate()}
				<p class="px-3 py-2 text-sm text-ink-soft">No matching labels.</p>
			{/if}

			{#each groups as group (group.key)}
				{#if group.options.length > 0}
					{#if group.title}
						<p class="px-3 pb-0.5 pt-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-soft">
							{group.title}
						</p>
					{/if}
					{#each group.options as opt (opt.label)}
						{@const index = flat.indexOf(opt)}
						<button
							type="button"
							id="{inputId}-opt-{index}"
							class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm {index === highlight
								? 'bg-surface2 text-ink'
								: 'text-ink hover:bg-surface2'}"
							role="option"
							aria-selected={index === highlight}
							on:mousedown={(e) => e.preventDefault()}
							on:click={() => choose(optionValue(opt))}
							on:mouseenter={() => (highlight = index)}
						>
							<span class="h-2 w-2 shrink-0 rounded-full {opt.dot ?? labelColorClass(opt.label)}" aria-hidden="true"></span>
							<span class="min-w-0 flex-1 truncate">{labelBadgeText(opt.label)}</span>
							{#if parseLabelFacet(opt.label)}
								<span class="shrink-0 text-[11px] font-semibold text-ink-soft">{opt.label.split(':')[0]}:</span>
							{/if}
							{#if opt.count !== undefined}
								<span class="shrink-0 text-[11px] font-bold text-ink-soft">{opt.count}</span>
							{/if}
							{#if selectedKeys.has(normalizeLabel(opt.label))}
								<Check size={13} strokeWidth={2.6} class="shrink-0 text-ink-soft" />
							{/if}
						</button>
					{/each}
				{/if}
			{/each}

			{#if canCreate()}
				<button
					type="button"
					class="mt-0.5 flex w-full items-center gap-2 border-t border-line-soft px-3 py-2 text-left text-sm text-ink hover:bg-surface2"
					on:mousedown={(e) => e.preventDefault()}
					on:click={() => {
						onCreate?.(query.trim());
						query = '';
						highlight = 0;
					}}
				>
					<Plus size={14} strokeWidth={2.6} class="shrink-0 text-ink-soft" />
					<span class="min-w-0 flex-1 truncate">
						Create <span class="font-semibold">{query.trim()}</span>
					</span>
				</button>
			{/if}
		</div>
	{/if}
</div>
