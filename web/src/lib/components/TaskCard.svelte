<script lang="ts">
	// A Trello-style board card. Click opens the sheet; the drag handlers come
	// from the board. The metadata row is compact and readable — an optional cost
	// badge, up to three label badges (with a +N overflow), a 2-line notes
	// preview, a link indicator, and any feedback count — never a pill wall.
	import { Star, CalendarDays, Check, Lock, Users, MoveRight, Link2, MessageSquare, Gift } from 'lucide-svelte';
	import { appStore, containerOf, taskActions } from '$lib/stores/app';
	import { uiActions, uiStore } from '$lib/stores/ui';
	import {
		dueTone,
		extractSafeUrls,
		formatCustomFieldValue,
		formatDue,
		labelColorClass,
		labelBadgeText,
		prioritizeCardLabels,
		safeHttpUrl
	} from '$lib/format';
	import type { Member, Task } from '$lib/types';
	import Avatar from './Avatar.svelte';

	export let task: Task;
	export let members: Member[] = [];
	export let draggable = true;
	export let onDragStart: (event: DragEvent) => void = () => {};
	export let onDragEnd: (event: DragEvent) => void = () => {};
	export let onMove: (() => void) | null = null;

	$: subtasks = task.subtasks ?? [];
	$: subDone = subtasks.filter((s) => s.completed).length;
	$: subTotal = subtasks.length;
	$: allDone = subTotal > 0 && subDone === subTotal;
	$: assignee = members.find((m) => m.userId && m.userId === task.assignedToUserId) ?? null;
	$: tone = dueTone(task.dueDate);
	$: orderedLabels = prioritizeCardLabels(task.labels ?? []);
	$: shownLabels = orderedLabels.slice(0, 3);
	$: overflowLabels = orderedLabels.slice(3);
	$: fieldBadges = $appStore.customFields
		.map((f) => {
			const val = task.customFields?.[String(f.id)];
			const text = formatCustomFieldValue(f.fieldType, val, f.name);
			return text ? { id: f.id, name: f.name, fieldType: f.fieldType, text, url: f.fieldType === 'url' ? safeHttpUrl(val) : null } : null;
		})
		.filter((x): x is NonNullable<typeof x> => x !== null)
		.slice(0, 3);
	$: hasLink = extractSafeUrls(task.notes).length > 0 || fieldBadges.some((b) => b.url !== null);
	$: latestComment = task.latestComment ?? null;
	$: commentCount = task.commentCount ?? 0;
	// Guest-claim badge: hidden in Surprise mode until the owner reveals claims.
	$: claimContainer = containerOf($appStore, task);
	$: claimHidden = Boolean(claimContainer?.publicHideClaims) && !$uiStore.revealClaims;
	$: claimLabel = task.claimedByName ? `Claimed by ${task.claimedByName}` : 'Claimed';

	function open() {
		uiActions.openSheet(task.id);
	}
	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			open();
		}
	}
</script>

<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
<!-- svelte-ignore a11y-no-noninteractive-element-to-interactive-role -->
<article
	{draggable}
	class="cursor-pointer rounded-xl border border-line-soft bg-surface p-3.5 shadow-card transition-colors hover:border-line {task._pending
		? 'opacity-60'
		: ''}"
	role="button"
	tabindex="0"
	aria-label={task.title}
	on:click={open}
	on:keydown={onKeydown}
	on:dragstart={onDragStart}
	on:dragend={onDragEnd}
>
	<div class="flex items-start gap-2">
		<h4
			class="min-w-0 flex-1 text-[15px] font-semibold leading-snug text-ink break-words {task.completed
				? 'line-through opacity-70'
				: ''}"
		>
			{task.title}
		</h4>
		<button
			type="button"
			class="-mr-1 -mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors {task.starred
				? 'text-accent'
				: 'text-ink-soft hover:text-ink'}"
			aria-pressed={task.starred}
			aria-label={task.starred ? 'Remove star' : 'Star task'}
			on:click|stopPropagation={() => taskActions.toggleStar(task.id)}
		>
			<Star size={17} strokeWidth={2.2} fill={task.starred ? 'currentColor' : 'none'} />
		</button>
	</div>

	{#if fieldBadges.length > 0 || shownLabels.length > 0}
		<div class="mt-2 flex flex-wrap items-center gap-1">
			{#each fieldBadges as badge (badge.id)}
				<span
					class="inline-flex h-6 max-w-full items-center rounded-full bg-surface2 px-2 text-[11px] font-bold text-ink {badge.fieldType ===
						'currency' || badge.fieldType === 'number'
						? 'tabular-nums'
						: ''}"
					title={badge.name}
				>
					<span class="truncate">{badge.text}</span>
				</span>
			{/each}
			{#each shownLabels as label (label)}
				<span
					class="inline-flex h-6 max-w-full items-center gap-1 rounded-full bg-surface2 px-2 text-[11px] font-semibold text-ink-soft"
				>
					<span class="h-1.5 w-1.5 shrink-0 rounded-full {labelColorClass(label)}" aria-hidden="true"></span>
					<span class="truncate">{labelBadgeText(label)}</span>
				</span>
			{/each}
			{#if overflowLabels.length > 0}
				<span
					class="inline-flex h-6 items-center rounded-full bg-surface2 px-2 text-[11px] font-bold text-ink-soft"
					title={overflowLabels.join(', ')}
				>
					+{overflowLabels.length}
				</span>
			{/if}
		</div>
	{/if}

	{#if task.notes}
		<p class="mt-2 line-clamp-2 text-xs text-ink-soft">{task.notes}</p>
	{/if}

	{#if latestComment}
		<p class="mt-1 line-clamp-1 text-xs text-ink-soft">{latestComment.body}</p>
	{/if}

	{#if subTotal > 0}
		<div class="mt-2.5 flex items-center gap-2">
			<div class="h-1.5 flex-1 overflow-hidden rounded-full bg-surface2">
				<div
					class="h-full rounded-full transition-all {allDone ? 'bg-ok-text' : 'bg-primary'}"
					style="width: {Math.round((subDone / subTotal) * 100)}%"
				></div>
			</div>
			<span class="text-[11px] font-bold text-ink-soft">{subDone}/{subTotal}</span>
		</div>
	{/if}

	<div class="mt-2.5 flex flex-wrap items-center gap-1.5">
		{#if task.dueDate}
			<span
				class="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-semibold {tone ===
				'danger'
					? 'bg-danger text-danger-text'
					: tone === 'soon'
						? 'bg-accent-soft text-ink'
						: 'bg-surface2 text-ink-soft'}"
			>
				<CalendarDays size={11} strokeWidth={2.4} /> {formatDue(task.dueDate)}
			</span>
		{/if}

		{#if subTotal > 0}
			<span class="inline-flex h-6 items-center gap-1 rounded-full bg-surface2 px-2 text-[11px] font-semibold text-ink-soft">
				<Check size={11} strokeWidth={3} /> {subDone}/{subTotal}
			</span>
		{/if}

		{#if commentCount > 0}
			<span class="inline-flex h-6 items-center gap-1 rounded-full bg-surface2 px-2 text-[11px] font-semibold text-ink-soft" title="Feedback notes">
				<MessageSquare size={11} strokeWidth={2.4} /> {commentCount}
			</span>
		{/if}

		{#if task.claimedAt && !claimHidden}
			<span
				class="inline-flex h-6 items-center gap-1 rounded-full border border-ok-line bg-ok px-2 text-[11px] font-bold text-ok-text"
				title={task.claimedNote ?? claimLabel}
			>
				<Gift size={11} strokeWidth={2.6} /> {claimLabel}
			</span>
		{/if}

		{#if hasLink}
			<span class="inline-flex h-6 w-6 items-center justify-center rounded-full bg-surface2 text-ink-soft" title="Has a link">
				<Link2 size={12} strokeWidth={2.4} />
			</span>
		{/if}

		<span
			class="inline-flex h-6 w-6 items-center justify-center rounded-full {task.visibility === 'private'
				? 'bg-surface2 text-ink-soft'
				: 'bg-accent-soft text-ink'}"
			title={task.visibility === 'private' ? 'Private' : 'Shared with family'}
		>
			{#if task.visibility === 'private'}<Lock size={12} strokeWidth={2.4} />{:else}<Users size={12} strokeWidth={2.4} />{/if}
		</span>

		<span class="ml-auto flex items-center gap-1.5">
			{#if assignee}
				<Avatar member={assignee} size={22} />
			{/if}
		</span>
	</div>

	{#if onMove}
		<button
			type="button"
			class="mt-2.5 flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-line-soft text-sm font-semibold text-ink-soft hover:text-ink"
			on:click|stopPropagation={onMove}
		>
			<MoveRight size={16} strokeWidth={2.4} /> Triage / Move
		</button>
	{/if}
</article>
