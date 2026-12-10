<script lang="ts">
	// The events + due tasks for one day, shared by the Calendar view's
	// selected-day panel and the Week/Agenda day cards. Kept presentational:
	// the parent owns the data and the mutations.
	import { Check, Clock, Lock, MapPin } from 'lucide-svelte';
	import type { CalendarEventItem, CalendarTaskItem } from '$lib/types';

	export let events: CalendarEventItem[] = [];
	export let tasks: CalendarTaskItem[] = [];
	export let onOpenTask: (id: number) => void = () => {};
	export let onToggleTask: (id: number, done: boolean) => void = () => {};

	/** Feed colors are semantic token names; map them to theme dot classes. */
	const DOT: Record<string, string> = {
		primary: 'bg-primary',
		accent: 'bg-accent',
		ok: 'bg-ok-line',
		danger: 'bg-danger-line',
		ink: 'bg-ink'
	};
	function dotClass(color: string | null): string {
		return (color && DOT[color]) || 'bg-primary';
	}

	function timeLabel(event: CalendarEventItem): string {
		if (event.allDay) return 'All day';
		const start = new Date(event.startsAt);
		const end = new Date(event.endsAt);
		if (Number.isNaN(start.getTime())) return 'All day';
		const fmt = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
		return Number.isNaN(end.getTime()) ? fmt(start) : `${fmt(start)} – ${fmt(end)}`;
	}
</script>

{#if events.length > 0}
	<ul class="space-y-1.5">
		{#each events as event (event.id)}
			<li class="flex items-start gap-2 rounded-lg border border-line-soft bg-surface px-2.5 py-2">
				<span
					class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full {dotClass(event.feedColor)}"
					aria-hidden="true"
				></span>
				<div class="min-w-0 flex-1">
					<p class="flex items-center gap-1.5 text-sm font-medium text-ink">
						{#if event.redacted}
							<Lock size={12} strokeWidth={2.4} class="shrink-0 text-ink-soft" aria-hidden="true" />
						{/if}
						<span class="min-w-0 truncate"
							>{event.redacted ? `Busy · ${event.ownerName}` : event.title}</span
						>
					</p>
					<p class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-soft">
						<span class="inline-flex items-center gap-1"
							><Clock size={11} strokeWidth={2.2} />{timeLabel(event)}</span
						>
						<span class="truncate">{event.ownerName}</span>
						{#if event.redacted}
							<span class="rounded-full bg-surface2 px-1.5 py-0.5 text-[10px] font-semibold"
								>Busy only</span
							>
						{:else}
							<span class="truncate">{event.feedName}</span>
						{/if}
					</p>
					{#if event.location}
						<p class="mt-0.5 flex items-center gap-1 text-xs text-ink-soft">
							<MapPin size={11} strokeWidth={2.2} class="shrink-0" />
							<span class="truncate">{event.location}</span>
						</p>
					{/if}
				</div>
			</li>
		{/each}
	</ul>
{/if}

{#if tasks.length > 0}
	<ul class="space-y-1">
		{#each tasks as task (task.id)}
			<li class="flex items-center gap-1 rounded-lg border border-line-soft bg-surface pr-2">
				<button
					type="button"
					class="flex h-11 w-11 shrink-0 items-center justify-center"
					role="checkbox"
					aria-checked={task.completed}
					aria-label={task.completed ? 'Mark task incomplete' : 'Complete task'}
					on:click={() => onToggleTask(task.id, !task.completed)}
				>
					<span
						class="flex h-5 w-5 items-center justify-center rounded-full border-2 {task.completed
							? 'border-primary bg-primary text-on-primary'
							: 'border-line text-transparent'}"
					>
						<Check size={12} strokeWidth={3.4} />
					</span>
				</button>
				<button
					type="button"
					class="min-w-0 flex-1 py-2 text-left"
					on:click={() => onOpenTask(task.id)}
				>
					<span
						class="block truncate text-sm {task.completed
							? 'text-ink-soft line-through'
							: 'text-ink'}">{task.title}</span
					>
					{#if task.containerTitle}
						<span class="block truncate text-xs text-ink-soft">{task.containerTitle}</span>
					{/if}
				</button>
			</li>
		{/each}
	</ul>
{/if}

{#if events.length === 0 && tasks.length === 0}
	<p class="rounded-lg border border-dashed border-line-soft px-3 py-3 text-center text-xs text-ink-soft">
		Nothing scheduled.
	</p>
{/if}
