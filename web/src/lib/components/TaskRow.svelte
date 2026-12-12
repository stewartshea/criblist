<script lang="ts">
	// A Wunderlist-style task row: tactile checkbox, title, context badges, and a
	// one-tap star. Used by ListView for both container and smart views
	// (showContext adds the container + private/family badges).
	import { Star, Check, Sun, Lock, Users, CalendarDays, Flag, FileText, Gift, Globe } from 'lucide-svelte';
	import { containerOf, taskActions, appStore } from '$lib/stores/app';
	import { uiActions, uiStore } from '$lib/stores/ui';
	import { containerTitle, dueTone, formatCustomFieldValue, formatDue, labelColorClass, PRIORITY_LABEL } from '$lib/format';
	import { todayIso, type Member, type Task } from '$lib/types';
	import Avatar from './Avatar.svelte';
	import ContainerIcon from './ContainerIcon.svelte';

	export let task: Task;
	export let showContext = false;
	export let members: Member[] = [];

	let pop = false;

	$: subtasks = task.subtasks ?? [];
	$: subDone = subtasks.filter((s) => s.completed).length;
	$: subTotal = subtasks.length;
	$: assignee = members.find((m) => m.userId && m.userId === task.assignedToUserId) ?? null;
	$: container = showContext ? containerOf($appStore, task) : null;
	// Guest-claim badge: shown unless the list is in Surprise mode and the owner
	// has not chosen to reveal claims this session.
	$: claimContainer = containerOf($appStore, task);
	$: claimHidden = Boolean(claimContainer?.publicHideClaims) && !$uiStore.revealClaims;
	$: claimLabel = task.claimedByName ? `Claimed by ${task.claimedByName}` : 'Claimed';
	$: tone = dueTone(task.dueDate);
	$: inMyDay = task.myDayDate === todayIso();
	$: fieldBadges = $appStore.customFields
		.map((f) => {
			const text = formatCustomFieldValue(f.fieldType, task.customFields?.[String(f.id)], f.name);
			return text ? { id: f.id, name: f.name, fieldType: f.fieldType, text } : null;
		})
		.filter((x): x is NonNullable<typeof x> => x !== null)
		.slice(0, 3);

	function toggle() {
		pop = true;
		if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
			try {
				navigator.vibrate?.(task.completed ? 8 : 12);
			} catch {
				/* vibration not permitted */
			}
		}
		void taskActions.toggleDone(task.id);
		setTimeout(() => (pop = false), 240);
	}

	const pill =
		'inline-flex items-center gap-1 rounded-full px-2 h-6 text-[11px] font-semibold whitespace-nowrap';
</script>

<div
	class="group flex items-start gap-2.5 rounded-xl border border-line-soft bg-surface p-3.5 shadow-sm transition-colors hover:border-line {task._pending
		? 'opacity-60'
		: ''}"
>
	<button
		type="button"
		role="checkbox"
		aria-checked={task.completed}
		aria-label={task.completed ? 'Mark incomplete' : 'Mark complete'}
		class="-my-1.5 -ml-1.5 flex h-11 w-11 shrink-0 items-center justify-center"
		on:click|stopPropagation={toggle}
	>
		<span
			class="flex h-6 w-6 items-center justify-center rounded-full border-2 transition-all {task.completed
				? 'border-primary bg-primary text-on-primary'
				: 'border-line bg-surface text-transparent group-hover:border-ink-soft'} {pop ? 'check-pop' : ''}"
		>
			<Check size={15} strokeWidth={3.2} />
		</span>
	</button>

	<button type="button" class="min-w-0 flex-1 text-left" on:click={() => uiActions.openSheet(task.id)}>
		<span
			class="block text-[15px] font-medium leading-snug break-words {task.completed
				? 'text-ink-soft line-through'
				: 'text-ink'}">{task.title}</span
		>

		<div class="mt-1.5 flex flex-wrap items-center gap-1.5">
			{#if showContext && container}
				<span class="{pill} bg-surface2 text-ink-soft">
					<ContainerIcon icon={container.icon} kind={container.kind} size={12} strokeWidth={2.3} />
					<span class="max-w-[9rem] truncate">{containerTitle(container)}</span>
				</span>
			{/if}
			{#if showContext}
				<span class="{pill} {task.visibility === 'private' ? 'bg-surface2 text-ink-soft' : 'bg-accent-soft text-ink'}">
					{#if task.visibility === 'private'}<Lock size={11} strokeWidth={2.4} /> Private{:else}<Users size={11} strokeWidth={2.4} /> Family{/if}
				</span>
				{#if container?.isPublic}
					<span class="{pill} bg-accent text-on-accent font-bold uppercase tracking-wide" title="On a publicly shared list">
						<Globe size={11} strokeWidth={2.6} /> Public
					</span>
				{/if}
			{/if}

			{#if task.claimedAt && !claimHidden}
				<span class="{pill} border border-ok-line bg-ok text-ok-text" title={task.claimedNote ?? claimLabel}>
					<Gift size={11} strokeWidth={2.4} /> {claimLabel}
				</span>
			{/if}

			{#if subTotal > 0}
				<span class="{pill} {subDone === subTotal ? 'bg-ok text-ok-text' : 'bg-surface2 text-ink-soft'}">
					<Check size={11} strokeWidth={3} /> {subDone}/{subTotal}
				</span>
			{/if}

			{#if task.dueDate}
				<span
					class="{pill} {tone === 'danger'
						? 'bg-danger text-danger-text'
						: tone === 'soon'
							? 'bg-accent-soft text-ink'
							: 'bg-surface2 text-ink-soft'}"
				>
					<CalendarDays size={11} strokeWidth={2.4} /> {formatDue(task.dueDate)}
				</span>
			{/if}

			{#if task.priority === 'high' || task.priority === 'urgent'}
				<span class="{pill} {task.priority === 'urgent' ? 'bg-danger text-danger-text' : 'bg-accent-soft text-ink'}">
					<Flag size={11} strokeWidth={2.4} /> {PRIORITY_LABEL[task.priority]}
				</span>
			{/if}

			{#each fieldBadges as badge (badge.id)}
				<span
					class="{pill} bg-surface2 text-ink {badge.fieldType === 'currency' || badge.fieldType === 'number'
						? 'tabular-nums'
						: ''}"
					title={badge.name}
				>
					<span class="max-w-[8rem] truncate">{badge.text}</span>
				</span>
			{/each}

			{#each task.labels as label (label)}
				<span class="{pill} bg-surface2 text-ink-soft">
					<span class="h-1.5 w-1.5 rounded-full {labelColorClass(label)}" aria-hidden="true"></span>
					{label}
				</span>
			{/each}

			{#if task.notes}
				<span class="{pill} bg-surface2 text-ink-soft" title="Has notes">
					<FileText size={11} strokeWidth={2.4} />
				</span>
			{/if}

			{#if inMyDay}
				<span class="{pill} bg-accent-soft text-ink" title="In My Day"><Sun size={11} strokeWidth={2.4} /></span>
			{/if}
		</div>
	</button>

	<div class="flex shrink-0 items-center gap-0.5">
		{#if assignee}
			<Avatar member={assignee} size={24} />
		{/if}
		<button
			type="button"
			class="flex h-9 w-9 items-center justify-center rounded-full transition-colors {task.starred
				? 'text-accent'
				: 'text-ink-soft hover:text-ink'}"
			aria-pressed={task.starred}
			aria-label={task.starred ? 'Remove star' : 'Star task'}
			on:click|stopPropagation={() => taskActions.toggleStar(task.id)}
		>
			<Star size={18} strokeWidth={2.2} fill={task.starred ? 'currentColor' : 'none'} />
		</button>
	</div>
</div>
