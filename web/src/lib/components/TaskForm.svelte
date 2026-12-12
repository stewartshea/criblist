<script lang="ts">
	// The Task Detail body, shared by the mobile bottom sheet and the desktop
	// right-hand panel. Edits are optimistic and persisted by the store; the
	// title / notes / new-label fields keep local state so typing is never
	// clobbered by a store round-trip.
	import { X, Trash2, Sun, Star, Check, Plus, Lock, Users, Flag, User as UserIcon, Tag, CalendarDays, ChevronLeft, ChevronRight, Loader2, MessageSquare, Send, Link2, Gift, Eye, EyeOff } from 'lucide-svelte';
	import {
		allLabels,
		appStore,
		columnsFor,
		commentActions,
		containerOf,
		customFieldsForTask,
		labelsForContainer,
		subtaskActions,
		taskActions,
		wishlistActions
	} from '$lib/stores/app';
	import { uiStore, uiActions } from '$lib/stores/ui';
	import { calendarStore, calendarActions, availabilityFor } from '$lib/stores/calendar';
	import {
		canonicalLabel,
		containerTitle,
		extractSafeUrls,
		formatRelative,
		normalizeLabel,
		parseDate,
		PRIORITY_LABEL,
		PRIORITY_ORDER,
		safeHttpUrl
	} from '$lib/format';
	import { todayIso, type CustomField, type LabelOption, type Priority } from '$lib/types';
	import LabelCombobox from './LabelCombobox.svelte';

	export let taskId: number | null = null;
	export let onClose: () => void = () => {};

	$: task = $appStore.tasks.find((t) => t.id === taskId) ?? null;
	$: container = task ? containerOf($appStore, task) : null;
	// A guest claim on a publicly shared list. Hidden entirely while Surprise
	// mode is on, unless the owner has revealed claims this session.
	$: isPublicList = container?.kind === 'list' && Boolean(container.isPublic);
	$: claimHidden = Boolean(container?.publicHideClaims) && !$uiStore.revealClaims;
	$: claimLabel = task?.claimedByName ? `Claimed by ${task.claimedByName}` : 'Claimed';
	$: columns = columnsFor(container);
	$: memberOptions = $appStore.members.filter((m) => m.userId);
	// Suggest labels already used here first, then workspace-wide, minus the
	// ones already attached (case-insensitively).
	$: containerLabels = container ? labelsForContainer($appStore, container) : [];
	$: attachedLabelKeys = new Set((task?.labels ?? []).map(normalizeLabel));
	$: labelOptions = [...new Set([...containerLabels, ...$allLabels])]
		.filter((l) => !attachedLabelKeys.has(normalizeLabel(l)))
		.map((l) => ({ label: l })) as LabelOption[];

	// The task's loaded feedback thread (fetched when the sheet opens) and the
	// safe links extracted from its notes.
	$: comments = task ? ($appStore.comments[task.id] ?? []) : [];
	$: noteLinks = extractSafeUrls(notes);
	// Render only the custom fields attached to this task's container (plus any
	// field that already holds a saved value on the task).
	$: taskCustomFields = task ? customFieldsForTask($appStore, task, container) : [];

	let lastId = 0;
	let title = '';
	let notes = '';
	let newStep = '';
	let newComment = '';
	/** Local string drafts for text/number/currency/url/date custom fields. */
	let fieldDrafts: Record<string, string> = {};

	$: if (task && task.id !== lastId) {
		lastId = task.id;
		title = task.title;
		notes = task.notes ?? '';
		newStep = '';
		newComment = '';
		fieldDrafts = {};
		for (const [k, v] of Object.entries(task.customFields ?? {})) {
			if (v !== null && v !== undefined && typeof v !== 'boolean') {
				fieldDrafts[k] = String(v);
			}
		}
		if (task.id > 0) void commentActions.load(task.id);
	}

	function saveTitle() {
		if (!task) return;
		const clean = title.trim();
		if (!clean) {
			title = task.title;
			return;
		}
		if (clean !== task.title) void taskActions.update(task.id, { title: clean });
	}
	function saveNotes() {
		if (!task) return;
		if (notes !== (task.notes ?? '')) void taskActions.update(task.id, { notes: notes || null });
	}
	function onTitleKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			(event.currentTarget as HTMLInputElement).blur();
		}
	}
	function setPriority(event: Event) {
		if (!task) return;
		const value = (event.currentTarget as HTMLSelectElement).value as Priority;
		void taskActions.update(task.id, { priority: value });
	}
	function containerValue(): string {
		if (!task) return '';
		if (task.listId !== null) return `list-${task.listId}`;
		if (task.projectId !== null) return `project-${task.projectId}`;
		return '';
	}
	function changeContainer(value: string) {
		if (!task) return;
		if (value === '') {
			void taskActions.update(task.id, { listId: null, projectId: null });
			return;
		}
		const [kind, idStr] = value.split('-');
		const id = Number(idStr);
		const target = $appStore.containers.find((c) => c.id === id && c.kind === kind);
		const firstColumn = target ? columnsFor(target)[0]?.id ?? null : null;
		if (kind === 'list') {
			void taskActions.update(task.id, { listId: id, projectId: null, columnId: firstColumn });
		} else {
			void taskActions.update(task.id, { projectId: id, listId: null, columnId: firstColumn });
		}
	}
	function addStep(event: SubmitEvent) {
		event.preventDefault();
		if (!task || !newStep.trim()) return;
		void subtaskActions.create(task.id, newStep);
		newStep = '';
	}
	function addLabelByName(name: string) {
		if (!task) return;
		const clean = canonicalLabel(name);
		if (!clean) return;
		if (task.labels.some((l) => normalizeLabel(l) === normalizeLabel(clean))) return;
		void taskActions.update(task.id, { labels: [...task.labels, clean] });
	}
	function removeLabel(name: string) {
		if (!task) return;
		void taskActions.update(task.id, {
			labels: task.labels.filter((l) => normalizeLabel(l) !== normalizeLabel(name))
		});
	}
	function draftFor(field: CustomField): string {
		const k = String(field.id);
		if (k in fieldDrafts) return fieldDrafts[k];
		const v = task?.customFields?.[k];
		return v === null || v === undefined || typeof v === 'boolean' ? '' : String(v);
	}
	function setDraft(field: CustomField, value: string) {
		fieldDrafts = { ...fieldDrafts, [String(field.id)]: value };
	}
	function saveCustomField(field: CustomField) {
		if (!task) return;
		const k = String(field.id);
		const raw = (fieldDrafts[k] ?? '').trim();
		const prev = task.customFields?.[k];

		if (raw === '') {
			if (prev !== undefined && prev !== null) {
				void taskActions.update(task.id, { customFields: { [k]: null } });
			}
			return;
		}
		if (field.fieldType === 'currency' || field.fieldType === 'number') {
			const n = Number(raw);
			if (!Number.isFinite(n) || (field.fieldType === 'currency' && n < 0)) {
				fieldDrafts = { ...fieldDrafts, [k]: prev === undefined || prev === null ? '' : String(prev) };
				return;
			}
			const next = field.fieldType === 'currency' ? Math.round(n * 100) / 100 : n;
			if (next !== prev) void taskActions.update(task.id, { customFields: { [k]: next } });
			return;
		}
		if (field.fieldType === 'url') {
			const safe = safeHttpUrl(raw);
			if (!safe) {
				fieldDrafts = { ...fieldDrafts, [k]: prev === undefined || prev === null ? '' : String(prev) };
				return;
			}
			if (safe !== prev) void taskActions.update(task.id, { customFields: { [k]: safe } });
			return;
		}
		if (raw !== prev) {
			void taskActions.update(task.id, { customFields: { [k]: raw } });
		}
	}
	function toggleCustomCheckbox(field: CustomField) {
		if (!task) return;
		const k = String(field.id);
		const next = task.customFields?.[k] !== true;
		void taskActions.update(task.id, { customFields: { [k]: next } });
	}
	function onFieldKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			(event.currentTarget as HTMLInputElement).blur();
		}
	}
	function addComment(event: SubmitEvent) {
		event.preventDefault();
		if (!task || !newComment.trim()) return;
		void commentActions.add(task.id, newComment);
		newComment = '';
	}

	const fieldLabel = 'block text-xs font-bold uppercase tracking-wide text-ink-soft mb-1.5';
	const control =
		'w-full h-11 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';

	// ── Inline family availability ───────────────────────────────────────────
	// A due date is much easier to pick when you can see who is free. The heavy
	// lifting lives in the calendar store (cached per range); this is the hint.
	let showAvailability = false;
	let availView: Date = new Date();
	// A plain object (not a tracked `let`) so the guard below never becomes a
	// reactive dependency of itself.
	const calendarContext = { key: '' };

	$: dueDate = task?.dueDate ?? null;
	$: hasCalendars = $calendarStore.feeds.length > 0;
	$: dueAvailability = availabilityFor($calendarStore, dueDate);
	$: availDays = availGrid(availView);
	$: availLabel = availView.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
	$: availToday = todayIso();

	$: if (task) {
		// Load feeds once, and the due month's availability, when the due date
		// moves to a month we have not loaded yet.
		const key = dueDate ? dueDate.slice(0, 7) : 'none';
		if (key !== calendarContext.key) {
			calendarContext.key = key;
			void ensureCalendarContext(dueDate);
		}
	}

	async function ensureCalendarContext(due: string | null) {
		await calendarActions.loadFeeds();
		if (due) loadAvailMonth(parseDate(due));
	}

	function pad2(n: number): string {
		return n < 10 ? `0${n}` : String(n);
	}
	function isoOf(d: Date): string {
		return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
	}
	function monthBounds(dateIso: string): { from: string; to: string } {
		const d = parseDate(dateIso);
		const first = new Date(d.getFullYear(), d.getMonth(), 1);
		const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
		return { from: isoOf(first), to: isoOf(last) };
	}
	function loadAvailMonth(monthDate: Date) {
		const bounds = monthBounds(isoOf(monthDate));
		void calendarActions.loadAvailability(bounds.from, bounds.to);
	}
	/** A 6×7 grid of days covering the month, Sunday-first. */
	function availGrid(monthDate: Date): Date[] {
		const first = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1);
		const start = new Date(first);
		start.setDate(start.getDate() - start.getDay());
		const out: Date[] = [];
		for (let i = 0; i < 42; i++) {
			const c = new Date(start);
			c.setDate(start.getDate() + i);
			out.push(c);
		}
		return out;
	}
	function openAvailability() {
		showAvailability = !showAvailability;
		if (showAvailability) {
			const base = task?.dueDate ? parseDate(task.dueDate) : new Date();
			availView = new Date(base.getFullYear(), base.getMonth(), 1);
			loadAvailMonth(availView);
		}
	}
	function shiftAvailMonth(dir: number) {
		availView = new Date(availView.getFullYear(), availView.getMonth() + dir, 1);
		loadAvailMonth(availView);
	}
	function pickAvailDay(key: string) {
		if (!task) return;
		void taskActions.update(task.id, { dueDate: key });
	}
	function availabilitySummary(date: string): string {
		const a = $calendarStore.availability[date];
		if (!a) return 'Availability updates as calendars sync.';
		if (a.busyCount === 0) return 'Everyone is free that day.';
		const names = a.busyMembers.map((m) => m.name).join(', ');
		return `${a.eventCount} family event${a.eventCount === 1 ? '' : 's'}${names ? ` · ${names}` : ''}`;
	}
</script>

{#if task}
	<div class="flex items-center gap-1.5 pb-3">
		<button
			type="button"
			class="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-semibold transition-colors {task.myDayDate ===
			todayIso()
				? 'bg-accent text-on-accent'
				: 'bg-surface2 text-ink-soft hover:text-ink'}"
			aria-pressed={task.myDayDate === todayIso()}
			on:click={() => taskActions.toggleMyDay(task.id)}
		>
			<Sun size={15} strokeWidth={2.4} /> My Day
		</button>
		<button
			type="button"
			class="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-semibold transition-colors {task.starred
				? 'bg-accent text-on-accent'
				: 'bg-surface2 text-ink-soft hover:text-ink'}"
			aria-pressed={task.starred}
			on:click={() => taskActions.toggleStar(task.id)}
		>
			<Star size={15} strokeWidth={2.4} fill={task.starred ? 'currentColor' : 'none'} /> Star
		</button>
		<span class="ml-auto flex items-center gap-1">
			<button
				type="button"
				class="flex h-9 w-9 items-center justify-center rounded-full text-ink-soft hover:bg-danger hover:text-danger-text"
				aria-label="Delete task"
				on:click={() => taskActions.remove(task.id)}
			>
				<Trash2 size={17} strokeWidth={2.2} />
			</button>
			<button
				type="button"
				class="flex h-9 w-9 items-center justify-center rounded-full text-ink-soft hover:bg-surface2 hover:text-ink"
				aria-label="Close"
				on:click={onClose}
			>
				<X size={18} strokeWidth={2.2} />
			</button>
		</span>
	</div>

	<button
		type="button"
		class="mb-3 flex w-full items-center gap-2.5 text-left"
		on:click={() => taskActions.toggleDone(task.id)}
	>
		<span
			class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 {task.completed
				? 'border-primary bg-primary text-on-primary'
				: 'border-line text-transparent'}"
		>
			<Check size={15} strokeWidth={3.2} />
		</span>
		<span class="text-sm font-medium text-ink-soft">
			{task.completed ? 'Completed' : 'Mark complete'}
		</span>
	</button>

	<input
		class="mb-3 w-full rounded-xl border border-line bg-surface px-3 py-3 text-lg font-semibold text-ink focus:outline-none focus:ring-2 focus:ring-accent"
		bind:value={title}
		on:blur={saveTitle}
		on:keydown={onTitleKeydown}
		aria-label="Task title"
		placeholder="Task title"
	/>

	<div class="space-y-5">
		<div>
			<label class={fieldLabel} for="task-notes">Notes</label>
			<textarea
				id="task-notes"
				class="w-full rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
				rows="4"
				bind:value={notes}
				on:blur={saveNotes}
				placeholder="Add details, links, or context…"
			></textarea>
			{#if noteLinks.length > 0}
				<div class="mt-2 flex flex-wrap gap-1.5">
					{#each noteLinks as url (url)}
						<a
							href={url}
							target="_blank"
							rel="noopener noreferrer"
							class="inline-flex h-8 items-center gap-1.5 rounded-full border border-line-soft bg-surface px-3 text-xs font-semibold text-link hover:underline"
						>
							<Link2 size={12} strokeWidth={2.4} />
							<span class="max-w-[14rem] truncate">{url}</span>
						</a>
					{/each}
				</div>
			{/if}
		</div>

		{#if taskCustomFields.length > 0}
			<div class="space-y-3">
				{#each taskCustomFields as cf (cf.id)}
					{@const k = String(cf.id)}
					{@const val = task.customFields?.[k]}
					{#if cf.fieldType === 'checkbox'}
						<label class="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-line-soft bg-surface px-3 py-2 hover:border-line">
							<input
								type="checkbox"
								class="h-4 w-4 rounded border-line text-primary focus:ring-accent"
								checked={val === true}
								on:change={() => toggleCustomCheckbox(cf)}
							/>
							<span class="text-sm font-semibold text-ink">{cf.name}</span>
						</label>
					{:else if cf.fieldType === 'currency'}
						<div>
							<label class={fieldLabel} for="task-cf-{cf.id}">{cf.name}</label>
							<div class="relative">
								<span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-soft">$</span>
								<input
									id="task-cf-{cf.id}"
									type="number"
									min="0"
									step="0.01"
									inputmode="decimal"
									class="{control} pl-7 tabular-nums"
									placeholder="0.00"
									value={draftFor(cf)}
									on:input={(e) => setDraft(cf, e.currentTarget.value)}
									on:blur={() => saveCustomField(cf)}
									on:keydown={onFieldKeydown}
								/>
							</div>
						</div>
					{:else if cf.fieldType === 'number'}
						<div>
							<label class={fieldLabel} for="task-cf-{cf.id}">{cf.name}</label>
							<input
								id="task-cf-{cf.id}"
								type="number"
								step="any"
								inputmode="decimal"
								class="{control} tabular-nums"
								placeholder="Enter a number…"
								value={draftFor(cf)}
								on:input={(e) => setDraft(cf, e.currentTarget.value)}
								on:blur={() => saveCustomField(cf)}
								on:keydown={onFieldKeydown}
							/>
						</div>
					{:else if cf.fieldType === 'date'}
						<div>
							<label class={fieldLabel} for="task-cf-{cf.id}">{cf.name}</label>
							<input
								id="task-cf-{cf.id}"
								type="date"
								class={control}
								value={draftFor(cf)}
								on:change={(e) => {
									setDraft(cf, e.currentTarget.value);
									saveCustomField(cf);
								}}
							/>
						</div>
					{:else if cf.fieldType === 'url'}
						{@const safeUrl = safeHttpUrl(val)}
						<div>
							<label class={fieldLabel} for="task-cf-{cf.id}">{cf.name}</label>
							<input
								id="task-cf-{cf.id}"
								type="url"
								class={control}
								placeholder="https://…"
								value={draftFor(cf)}
								on:input={(e) => setDraft(cf, e.currentTarget.value)}
								on:blur={() => saveCustomField(cf)}
								on:keydown={onFieldKeydown}
							/>
							{#if safeUrl}
								<a
									href={safeUrl}
									target="_blank"
									rel="noopener noreferrer"
									class="mt-1.5 inline-flex h-8 items-center gap-1.5 rounded-full border border-line-soft bg-surface px-3 text-xs font-semibold text-link hover:underline"
								>
									<Link2 size={12} strokeWidth={2.4} />
									<span class="max-w-[14rem] truncate">{safeUrl}</span>
								</a>
							{/if}
						</div>
					{:else}
						<div>
							<label class={fieldLabel} for="task-cf-{cf.id}">{cf.name}</label>
							<input
								id="task-cf-{cf.id}"
								type="text"
								class={control}
								placeholder="Add {cf.name.toLowerCase()}…"
								value={draftFor(cf)}
								on:input={(e) => setDraft(cf, e.currentTarget.value)}
								on:blur={() => saveCustomField(cf)}
								on:keydown={onFieldKeydown}
							/>
						</div>
					{/if}
				{/each}
			</div>
		{/if}

		<div>
			<p class={fieldLabel}>Shared with</p>
			<div class="grid grid-cols-2 gap-2">
				<button
					type="button"
					class="flex h-11 items-center justify-center gap-2 rounded-xl border text-sm font-semibold {task.visibility ===
					'private'
						? 'border-accent bg-accent-soft text-ink'
						: 'border-line-soft text-ink-soft hover:text-ink'}"
					on:click={() => taskActions.update(task.id, { visibility: 'private' })}
				>
					<Lock size={15} strokeWidth={2.4} /> Private to me
				</button>
				<button
					type="button"
					class="flex h-11 items-center justify-center gap-2 rounded-xl border text-sm font-semibold {task.visibility ===
					'family'
						? 'border-accent bg-accent-soft text-ink'
						: 'border-line-soft text-ink-soft hover:text-ink'}"
					on:click={() => taskActions.update(task.id, { visibility: 'family' })}
				>
					<Users size={15} strokeWidth={2.4} /> Shared with family
				</button>
			</div>
		</div>

		{#if task.claimedAt && isPublicList}
			<div class="rounded-xl border border-ok-line bg-ok/60 p-3">
				{#if claimHidden}
					<div class="flex items-center gap-2">
						<EyeOff size={16} strokeWidth={2.4} class="shrink-0 text-ink-soft" />
						<span class="text-sm font-semibold text-ink">A guest claimed this item</span>
					</div>
					<p class="mt-1.5 text-xs text-ink-soft">
						Surprise mode is on, so claim details are hidden.
					</p>
					<button
						type="button"
						class="mt-2 inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-soft bg-surface px-3 text-xs font-semibold text-ink hover:bg-surface2"
						on:click={() => uiActions.setRevealClaims(true)}
					>
						<Eye size={14} strokeWidth={2.4} /> Reveal claims
					</button>
				{:else}
					<div class="flex flex-wrap items-center gap-2">
						<Gift size={16} strokeWidth={2.4} class="shrink-0 text-ok-text" />
						<span class="text-sm font-bold text-ok-text">{claimLabel}</span>
						{#if task.claimedAt}
							<span class="text-[11px] text-ink-soft">{formatRelative(task.claimedAt)}</span>
						{/if}
						<button
							type="button"
							class="ml-auto inline-flex h-9 items-center gap-1.5 rounded-lg border border-danger-line bg-danger px-3 text-xs font-semibold text-danger-text hover:opacity-90"
							on:click={() => wishlistActions.clearClaim(task.id)}
						>
							<X size={13} strokeWidth={2.6} /> Clear claim
						</button>
					</div>
					{#if task.claimedNote}
						<p class="mt-2 whitespace-pre-wrap text-sm text-ink">{task.claimedNote}</p>
					{/if}
				{/if}
			</div>
		{/if}

		<div class="grid grid-cols-2 gap-3">
			<div>
				<label class={fieldLabel} for="task-due">Due date</label>
				<input
					id="task-due"
					type="date"
					class={control}
					value={task.dueDate ?? ''}
					on:change={(e) => taskActions.update(task.id, { dueDate: e.currentTarget.value || null })}
				/>
			</div>
			<div>
				<label class={fieldLabel} for="task-priority">
					<Flag size={12} class="mr-1 inline align-[-1px]" /> Priority
				</label>
				<select
					id="task-priority"
					class={control}
					value={task.priority}
					on:change={setPriority}
				>
					{#each PRIORITY_ORDER as p}
						<option value={p}>{PRIORITY_LABEL[p]}</option>
					{/each}
				</select>
			</div>
		</div>

		{#if task.dueDate || hasCalendars}
			<div class="rounded-xl border border-line-soft bg-surface2/50 p-3">
				{#if hasCalendars}
					<div class="flex flex-wrap items-center gap-2">
						{#if task.dueDate && dueAvailability}
							<span
								class="inline-flex items-center gap-1.5 text-xs font-semibold {dueAvailability.busyCount ===
								0
									? 'text-ok-text'
									: 'text-ink-soft'}"
							>
								{#if dueAvailability.busyCount === 0}
									<Check size={13} strokeWidth={2.6} /> Everyone is free
								{:else}
									<Users size={13} strokeWidth={2.4} />
									{dueAvailability.eventCount} family event{dueAvailability.eventCount === 1 ? '' : 's'}{dueAvailability.busyMembers.length
										? ` · ${dueAvailability.busyMembers.map((m) => m.name).join(', ')}`
										: ''}
								{/if}
							</span>
						{:else if task.dueDate}
							<span class="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-soft">
								<Loader2 size={12} class="animate-spin" /> Checking availability…
							</span>
						{/if}
						<button
							type="button"
							class="ml-auto inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-xs font-semibold text-ink-soft hover:text-ink"
							aria-pressed={showAvailability}
							on:click={openAvailability}
						>
							<CalendarDays size={14} strokeWidth={2.2} /> Check family availability
						</button>
					</div>
					{#if showAvailability}
						<div class="mt-3 rounded-lg border border-line-soft bg-surface p-2">
							<div class="mb-1.5 flex items-center justify-between gap-2">
								<button
									type="button"
									class="flex h-9 w-9 items-center justify-center rounded-lg text-ink-soft hover:bg-surface2 hover:text-ink"
									aria-label="Previous month"
									on:click={() => shiftAvailMonth(-1)}
								>
									<ChevronLeft size={16} strokeWidth={2.2} />
								</button>
								<span class="font-display text-sm font-bold text-ink">{availLabel}</span>
								<button
									type="button"
									class="flex h-9 w-9 items-center justify-center rounded-lg text-ink-soft hover:bg-surface2 hover:text-ink"
									aria-label="Next month"
									on:click={() => shiftAvailMonth(1)}
								>
									<ChevronRight size={16} strokeWidth={2.2} />
								</button>
							</div>
							<div class="grid grid-cols-7 gap-1">
								{#each ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as wd, i (i)}
									<span
										class="py-0.5 text-center text-[10px] font-bold uppercase tracking-wide text-ink-soft"
										>{wd}</span
									>
								{/each}
								{#each availDays as day (isoOf(day))}
									{@const key = isoOf(day)}
									{@const inMonth = day.getMonth() === availView.getMonth()}
									{@const a = $calendarStore.availability[key]}
									{@const free = inMonth && a ? a.busyCount === 0 : false}
									{@const busy = inMonth && a ? a.busyCount > 0 : false}
									<button
										type="button"
										class="flex h-9 flex-col items-center justify-center rounded-lg text-xs font-semibold transition-colors {!inMonth
											? 'text-ink-soft/50'
											: task?.dueDate === key
												? 'border border-accent bg-accent-soft text-ink'
												: free
													? 'bg-ok text-ok-text hover:opacity-90'
													: 'text-ink hover:bg-surface2'} {key === availToday &&
										task?.dueDate !== key
											? 'ring-1 ring-inset ring-line'
											: ''}"
										on:click={() => pickAvailDay(key)}
										aria-label={key}
									>
										<span>{day.getDate()}</span>
										{#if busy}
											<span class="text-[9px] font-bold leading-none text-ink-soft"
												>{a?.busyCount}</span
											>
										{:else if free}
											<span class="mt-0.5 h-1 w-1 rounded-full bg-ok-text" aria-hidden="true"
											></span>
										{/if}
									</button>
								{/each}
							</div>
							{#if task.dueDate}
								<p class="mt-2 text-xs text-ink-soft">{availabilitySummary(task.dueDate)}</p>
							{/if}
						</div>
					{/if}
				{:else}
					<p class="flex flex-wrap items-center gap-1.5 text-xs text-ink-soft">
						<CalendarDays size={13} strokeWidth={2.2} />
						See who is free before you set a date.
						<a href="/settings#calendars" class="font-semibold text-link hover:underline"
							>Connect a calendar</a
						>
					</p>
				{/if}
			</div>
		{/if}

		<div class="grid grid-cols-2 gap-3">
			<div>
				<label class={fieldLabel} for="task-list">List / Project</label>
				<select id="task-list" class={control} value={containerValue()} on:change={(e) => changeContainer(e.currentTarget.value)}>
					<option value="">Inbox</option>
					<optgroup label="Private">
						{#each $appStore.containers.filter((c) => c.visibility === 'private') as c (`${c.kind}-${c.id}`)}
							<option value="{c.kind}-{c.id}">{containerTitle(c)}</option>
						{/each}
					</optgroup>
					<optgroup label="Family">
						{#each $appStore.containers.filter((c) => c.visibility === 'family') as c (`${c.kind}-${c.id}`)}
							<option value="{c.kind}-{c.id}">{containerTitle(c)}</option>
						{/each}
					</optgroup>
				</select>
			</div>
			<div>
				<label class={fieldLabel} for="task-column">Column</label>
				<select
					id="task-column"
					class={control}
					disabled={columns.length === 0}
					value={task.columnId ?? ''}
					on:change={(e) => taskActions.update(task.id, { columnId: e.currentTarget.value ? Number(e.currentTarget.value) : null })}
				>
					{#if columns.length === 0}
						<option value="">—</option>
					{:else}
						{#each columns as col (col.id)}
							<option value={col.id}>{col.title}</option>
						{/each}
					{/if}
				</select>
			</div>
		</div>

		<div>
			<label class={fieldLabel} for="task-assignee">
				<UserIcon size={12} class="mr-1 inline align-[-1px]" /> Assignee
			</label>
			<select
				id="task-assignee"
				class={control}
				value={task.assignedToUserId ?? ''}
				on:change={(e) => taskActions.update(task.id, { assignedToUserId: e.currentTarget.value || null })}
			>
				<option value="">Unassigned</option>
				{#each memberOptions as m (m.id)}
					<option value={m.userId ?? ''}>{m.name}</option>
				{/each}
			</select>
		</div>

		<div>
			<p class={fieldLabel}><Tag size={12} class="mr-1 inline align-[-1px]" /> Labels</p>
			{#if task.labels.length > 0}
				<div class="mb-2 flex flex-wrap gap-1.5">
					{#each task.labels as label (label)}
						<span class="inline-flex h-8 items-center gap-1.5 rounded-full bg-surface2 pl-3 pr-1.5 text-sm font-semibold text-ink">
							{label}
							<button
								type="button"
								class="flex h-6 w-6 items-center justify-center rounded-full hover:bg-surface"
								aria-label="Remove label {label}"
								on:click={() => removeLabel(label)}
							>
								<X size={13} strokeWidth={2.6} />
							</button>
						</span>
					{/each}
				</div>
			{/if}
			<LabelCombobox
				options={labelOptions}
				selected={task.labels}
				onSelect={addLabelByName}
				onCreate={addLabelByName}
				placeholder="Add a label…"
				ariaLabel="Add a label"
				primary
				inputId="task-add-label"
			/>
		</div>

		<div>
			<p class={fieldLabel}>
				<Check size={12} class="mr-1 inline align-[-1px]" /> Subtasks
				{#if task.subtasks.length > 0}
					<span class="ml-1 text-ink-soft">{task.subtasks.filter((s) => s.completed).length}/{task.subtasks.length}</span>
				{/if}
			</p>
			<div class="space-y-1.5">
				{#each task.subtasks as step (step.id)}
					<div class="flex items-center gap-2 rounded-lg border border-line-soft bg-surface px-2.5">
						<button
							type="button"
							class="flex h-9 w-9 shrink-0 items-center justify-center"
							role="checkbox"
							aria-checked={step.completed}
							aria-label={step.completed ? 'Mark step incomplete' : 'Complete step'}
							on:click={() => subtaskActions.toggle(task.id, step.id, !step.completed)}
						>
							<span
								class="flex h-5 w-5 items-center justify-center rounded-full border-2 {step.completed
									? 'border-primary bg-primary text-on-primary'
									: 'border-line text-transparent'}"
							>
								<Check size={12} strokeWidth={3.4} />
							</span>
						</button>
						<span class="flex-1 text-sm {step.completed ? 'text-ink-soft line-through' : 'text-ink'}">{step.title}</span>
						<button
							type="button"
							class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-soft hover:text-danger-text"
							aria-label="Delete step"
							on:click={() => subtaskActions.remove(task.id, step.id)}
						>
							<X size={15} strokeWidth={2.4} />
						</button>
					</div>
				{/each}
			</div>
			<form class="mt-2 flex gap-2" on:submit={addStep}>
				<input
					class="h-11 flex-1 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
					bind:value={newStep}
					placeholder="Add a step…"
					aria-label="Add a subtask"
				/>
				<button
					type="submit"
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-on-primary disabled:opacity-50"
					disabled={!newStep.trim()}
					aria-label="Add step"
				>
					<Plus size={18} strokeWidth={2.6} />
				</button>
			</form>
		</div>

		<div>
			<p class={fieldLabel}>
				<MessageSquare size={12} class="mr-1 inline align-[-1px]" /> Notes &amp; Feedback
				{#if comments.length > 0}
					<span class="ml-1 text-ink-soft">{comments.length}</span>
				{/if}
			</p>
			{#if comments.length > 0}
				<div class="space-y-2">
					{#each comments as c (c.id)}
						<div class="rounded-xl border border-line-soft bg-surface p-3 {c._pending ? 'opacity-60' : ''}">
							<div class="flex flex-wrap items-center gap-1.5">
								<span class="text-xs font-bold text-ink">{c.authorName || 'Someone'}</span>
								{#if c.authorKind === 'agent'}
									<span class="inline-flex h-5 items-center rounded-full bg-accent-soft px-2 text-[10px] font-bold uppercase tracking-wide text-ink">
										Agent
									</span>
								{/if}
								{#if c.transition}
									<span class="inline-flex h-5 items-center rounded-full bg-surface2 px-2 text-[10px] font-semibold text-ink-soft">
										{c.transition}
									</span>
								{/if}
								<span class="ml-auto text-[11px] text-ink-soft">{formatRelative(c.createdAt ?? '')}</span>
								<button
									type="button"
									class="flex h-8 w-8 items-center justify-center rounded-full text-ink-soft hover:bg-danger hover:text-danger-text"
									aria-label="Delete note"
									on:click={() => task && commentActions.remove(task.id, c.id)}
								>
									<Trash2 size={14} strokeWidth={2.2} />
								</button>
							</div>
							<p class="mt-1 whitespace-pre-wrap text-sm text-ink">{c.body}</p>
						</div>
					{/each}
				</div>
			{:else}
				<p class="text-xs text-ink-soft">No notes yet — add a decision, a reason, or a preference.</p>
			{/if}
			<form class="mt-2 flex gap-2" on:submit={addComment}>
				<input
					class="h-11 flex-1 rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
					bind:value={newComment}
					placeholder="Add a note…"
					aria-label="Add a note"
				/>
				<button
					type="submit"
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-on-primary disabled:opacity-50"
					disabled={!newComment.trim()}
					aria-label="Post note"
				>
					<Send size={17} strokeWidth={2.4} />
				</button>
			</form>
		</div>
	</div>
{/if}
