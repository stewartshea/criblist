<script lang="ts">
	// A Trello-style board card. Click opens the sheet; the drag handlers come
	// from the board. Labels render as semantic strip bars; a checklist bar
	// fills green once every step is done.
	import { Star, CalendarDays, Check, Lock, Users, MoveRight, AlignLeft } from 'lucide-svelte';
	import { taskActions } from '$lib/stores/app';
	import { uiActions } from '$lib/stores/ui';
	import { dueTone, formatDue, labelColorClass, PRIORITY_STRIP } from '$lib/format';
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
	$: strips =
		task.labels.length > 0
			? task.labels.map((label) => labelColorClass(label))
			: task.priority !== 'normal'
				? [PRIORITY_STRIP[task.priority]]
				: [];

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
	{#if strips.length > 0}
		<div class="mb-2 flex items-center gap-1">
			{#each strips as cls, i (i)}
				<span class="h-1.5 w-8 rounded-full {cls}"></span>
			{/each}
		</div>
	{/if}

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

		{#if task.notes}
			<span class="inline-flex h-6 w-6 items-center justify-center rounded-full bg-surface2 text-ink-soft" title="Has notes">
				<AlignLeft size={12} strokeWidth={2.4} />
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
			class="mt-2.5 flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-line-soft text-sm font-semibold text-ink-soft hover:text-ink md:hidden"
			on:click|stopPropagation={onMove}
		>
			<MoveRight size={16} strokeWidth={2.4} /> Move
		</button>
	{/if}
</article>
