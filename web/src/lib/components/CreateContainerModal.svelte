<script lang="ts">
	// Create a List (Wunderlist default) or a Project (Trello board default), in
	// the private or family space, with an icon, a colour, and starter columns.
	import { Plus, X, ListChecks, KanbanSquare, Lock, Users, LayoutTemplate } from 'lucide-svelte';
	import { goto } from '$app/navigation';
	import { uiStore, uiActions } from '$lib/stores/ui';
	import { appStore, containerActions } from '$lib/stores/app';
	import { CONTAINER_ICON_OPTIONS } from '$lib/icons';
	import {
		CUSTOM_FIELD_TYPE_LABEL,
		DEFAULT_LIST_COLUMNS,
		DEFAULT_PROJECT_COLUMNS,
		type ContainerKind,
		type ViewMode,
		type Visibility
	} from '$lib/types';
	import Modal from './Modal.svelte';
	import SegmentedControl from './SegmentedControl.svelte';
	import ContainerIcon from './ContainerIcon.svelte';

	// Semantic, theme-engine accent tokens — never a hardcoded hex. The token
	// value is what gets stored on the container; the matching Tailwind class
	// paints the swatch, so it stays legible in all 16 presets.
	const COLOR_OPTIONS: { value: string; label: string; swatch: string }[] = [
		{ value: 'primary', label: 'Primary', swatch: 'bg-primary' },
		{ value: 'accent', label: 'Accent', swatch: 'bg-accent' },
		{ value: 'ok', label: 'Green', swatch: 'bg-ok-line' },
		{ value: 'danger', label: 'Red', swatch: 'bg-danger-line' },
		{ value: 'ink', label: 'Ink', swatch: 'bg-ink' }
	];

	let kind: ContainerKind = 'list';
	let visibility: Visibility = 'family';
	let title = '';
	let icon = 'list-checks';
	let color: string | null = null;
	let defaultView: ViewMode = 'list';
	let columns: string[] = [...DEFAULT_LIST_COLUMNS];
	let customFieldIds: number[] = [];
	let creating = false;

	let lastOpen = false;
	let lastKind: ContainerKind | null = null;

	// A family container can only attach family-shared custom fields.
	$: compatibleFields = $appStore.customFields.filter(
		(f) => visibility === 'private' || f.visibility === 'family'
	);
	$: {
		const valid = new Set(compatibleFields.map((f) => f.id));
		if (customFieldIds.some((id) => !valid.has(id))) {
			customFieldIds = customFieldIds.filter((id) => valid.has(id));
		}
	}

	function reset() {
		kind = $uiStore.createDefaults.kind;
		visibility = $uiStore.createDefaults.visibility;
		title = '';
		color = null;
		defaultView = kind === 'project' ? 'board' : 'list';
		icon = kind === 'project' ? 'kanban' : 'list-checks';
		columns = [...(kind === 'project' ? DEFAULT_PROJECT_COLUMNS : DEFAULT_LIST_COLUMNS)];
		customFieldIds = [];
		lastKind = kind;
	}

	function toggleField(fieldId: number) {
		customFieldIds = customFieldIds.includes(fieldId)
			? customFieldIds.filter((id) => id !== fieldId)
			: [...customFieldIds, fieldId];
	}

	// Re-initialise each time the modal opens from a fresh default.
	$: if ($uiStore.createOpen && !lastOpen) reset();
	$: lastOpen = $uiStore.createOpen;

	// A kind change swaps in that kind's starter columns (until edited by hand).
	$: if (kind !== lastKind) {
		lastKind = kind;
		defaultView = kind === 'project' ? 'board' : 'list';
		icon = kind === 'project' ? 'kanban' : 'list-checks';
		columns = [...(kind === 'project' ? DEFAULT_PROJECT_COLUMNS : DEFAULT_LIST_COLUMNS)];
	}

	function setKind(v: string) {
		kind = v as ContainerKind;
	}
	function setVisibility(v: string) {
		visibility = v as Visibility;
	}
	function setDefaultView(v: string) {
		defaultView = v as ViewMode;
	}

	function addColumnRow() {
		columns = [...columns, ''];
	}
	function removeColumnRow(i: number) {
		columns = columns.filter((_, idx) => idx !== i);
	}

	function startFromTemplate() {
		uiActions.closeCreate();
		uiActions.selectTemplates();
		if (typeof window !== 'undefined' && window.location.pathname !== '/') goto('/');
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!title.trim() || creating) return;
		creating = true;
		try {
			const cleanColumns = columns.map((c, i) => ({ title: c.trim() || `Column ${i + 1}`, position: i }));
			const created = await containerActions.create({
				kind,
				title: title.trim(),
				icon: icon || null,
				color,
				visibility,
				defaultView,
				customFieldIds,
				columns: cleanColumns
			});
			if (created) uiActions.closeCreate();
		} finally {
			creating = false;
		}
	}

	const field =
		'w-full h-11 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';
	const label = 'block text-xs font-bold uppercase tracking-wide text-ink-soft mb-1.5';
</script>

<Modal open={$uiStore.createOpen} title="New list or project" onClose={() => uiActions.closeCreate()}>
	<form class="space-y-5" on:submit={submit}>
		<div>
			<p class={label}>Type</p>
			<SegmentedControl
				full
				ariaLabel="Type"
				value={kind}
				options={[
					{ value: 'list', label: 'List', icon: ListChecks },
					{ value: 'project', label: 'Project', icon: KanbanSquare }
				]}
				onChange={setKind}
			/>
			<p class="mt-1.5 text-xs text-ink-soft">
				{kind === 'project'
					? 'A Kanban board, opens on the board view.'
					: 'A Wunderlist checklist, opens on the list view.'}
			</p>
			<button
				type="button"
				class="mt-2 inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-xs font-semibold text-ink-soft hover:text-ink"
				on:click={startFromTemplate}
			>
				<LayoutTemplate size={13} strokeWidth={2.4} /> Or start from a template →
			</button>
		</div>

		<div>
			<label class={label} for="cc-title">Name</label>
			<input id="cc-title" class={field} bind:value={title} placeholder="e.g. Groceries" autocomplete="off" />
		</div>

		<div>
			<p class={label}>Icon</p>
			<div class="flex flex-wrap gap-1.5">
				{#each CONTAINER_ICON_OPTIONS as opt (opt.id)}
					<button
						type="button"
						class="flex h-11 w-11 items-center justify-center rounded-xl border {icon === opt.id
							? 'border-accent bg-accent-soft text-ink'
							: 'border-line-soft text-ink-soft hover:border-line hover:text-ink'}"
						aria-pressed={icon === opt.id}
						title={opt.label}
						aria-label={opt.label}
						on:click={() => (icon = opt.id)}
					>
						<ContainerIcon icon={opt.id} size={20} strokeWidth={2} />
					</button>
				{/each}
			</div>
		</div>

		<div>
			<p class={label}>Colour <span class="font-normal normal-case text-ink-soft">(optional)</span></p>
			<div class="flex flex-wrap gap-1.5">
				<button
					type="button"
					class="flex h-9 items-center rounded-full border px-3 text-xs font-semibold {color === null
						? 'border-accent bg-accent-soft text-ink'
						: 'border-line-soft text-ink-soft'}"
					on:click={() => (color = null)}
				>
					None
				</button>
				{#each COLOR_OPTIONS as opt (opt.value)}
					<button
						type="button"
						class="h-9 w-9 rounded-full border-2 {color === opt.value ? 'border-ink' : 'border-transparent'} {opt.swatch}"
						aria-label={opt.label}
						aria-pressed={color === opt.value}
						on:click={() => (color = opt.value)}
					></button>
				{/each}
			</div>
		</div>

		<div>
			<p class={label}>Shared with</p>
			<SegmentedControl
				full
				ariaLabel="Visibility"
				value={visibility}
				options={[
					{ value: 'private', label: 'Private (only me)', icon: Lock },
					{ value: 'family', label: 'Family shared', icon: Users }
				]}
				onChange={setVisibility}
			/>
		</div>

		<div>
			<p class={label}>Default view</p>
			<SegmentedControl
				full
				ariaLabel="Default view"
				value={defaultView}
				options={[
					{ value: 'list', label: 'List', icon: ListChecks },
					{ value: 'board', label: 'Board', icon: KanbanSquare }
				]}
				onChange={setDefaultView}
			/>
		</div>

		<div>
			<p class={label}>Columns</p>
			<div class="space-y-1.5">
				{#each columns as col, i}
					<div class="flex items-center gap-2">
						<input
							class={field}
							bind:value={columns[i]}
							placeholder="Column {i + 1}"
							aria-label="Column {i + 1} name"
						/>
						<button
							type="button"
							class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-soft hover:text-danger-text disabled:opacity-30"
							disabled={columns.length <= 1}
							aria-label="Remove column"
							on:click={() => removeColumnRow(i)}
						>
							<X size={17} strokeWidth={2.4} />
						</button>
					</div>
				{/each}
			</div>
			<button
				type="button"
				class="mt-1.5 flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-ink-soft hover:text-ink"
				on:click={addColumnRow}
			>
				<Plus size={15} strokeWidth={2.4} /> Add column
			</button>
		</div>

		<div>
			<div class="mb-1.5 flex items-center justify-between gap-2">
				<p class="text-xs font-bold uppercase tracking-wide text-ink-soft">
					Custom fields <span class="font-normal normal-case text-ink-soft">(optional)</span>
				</p>
				<a
					href="/settings#custom-fields"
					class="text-xs font-semibold text-link hover:underline"
					on:click={() => uiActions.closeCreate()}
				>
					Create in Settings
				</a>
			</div>
			{#if compatibleFields.length > 0}
				<div class="space-y-1.5">
					{#each compatibleFields as cf (cf.id)}
						<label
							class="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-line-soft bg-surface px-3 py-2 hover:border-line"
						>
							<input
								type="checkbox"
								class="h-4 w-4 shrink-0 rounded border-line text-primary focus:ring-accent"
								checked={customFieldIds.includes(cf.id)}
								on:change={() => toggleField(cf.id)}
							/>
							<span class="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{cf.name}</span>
							<span class="rounded-full bg-surface2 px-2 py-0.5 text-[11px] font-semibold text-ink-soft">
								{CUSTOM_FIELD_TYPE_LABEL[cf.fieldType]}
							</span>
						</label>
					{/each}
				</div>
			{:else}
				<p class="rounded-xl border border-dashed border-line-soft px-3 py-2.5 text-xs text-ink-soft">
					No custom fields yet. Define fields like Cost, Store, or Size in
					<a href="/settings#custom-fields" class="font-semibold text-link hover:underline" on:click={() => uiActions.closeCreate()}>
						Settings
					</a>
					to attach them here.
				</p>
			{/if}
		</div>

		<div class="flex justify-end gap-2 pt-1">
			<button
				type="button"
				class="h-11 rounded-xl px-4 text-sm font-semibold text-ink-soft hover:text-ink"
				on:click={() => uiActions.closeCreate()}
			>
				Cancel
			</button>
			<button
				type="submit"
				class="h-11 rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary disabled:opacity-50"
				disabled={!title.trim() || creating}
			>
				{creating ? 'Creating…' : 'Create'}
			</button>
		</div>
	</form>
</Modal>
