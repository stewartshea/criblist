// src/lib/my-day-planner.test.ts — the pure Day Planner engine.
//
// Pins down the promise of the My Day planner: it summarizes the day, then
// surfaces open tasks not already in My Day — undated ones included — ranked by
// due date, weather fit, and signal, with one clear reason badge each.
import { describe, it, expect } from 'vitest';
import { planMyDay, shouldExpandPlanner, summarizeCalendar } from './my-day-planner';
import type { CalendarEventItem, Column, Container, Task } from './types';

const TODAY = '2026-12-11';

function task(overrides: Partial<Task> & { id: number; title: string }): Task {
	return {
		listId: null,
		projectId: null,
		columnId: null,
		notes: null,
		visibility: 'private',
		ownerUserId: 'u1',
		assignedToUserId: null,
		priority: 'normal',
		starred: false,
		myDayDate: null,
		dueDate: null,
		recurrenceRule: null,
		labels: [],
		customFields: {},
		completed: false,
		completedAt: null,
		completedByUserId: null,
		position: 0,
		createdAt: null,
		updatedAt: null,
		subtasks: [],
		subtaskCount: 0,
		completedSubtaskCount: 0,
		...overrides
	};
}

function container(overrides: Partial<Container> & { id: number; title: string }): Container {
	return {
		kind: 'list',
		description: null,
		icon: null,
		color: null,
		visibility: 'private',
		defaultView: 'list',
		sortMode: 'manual',
		projectId: null,
		ownerUserId: 'u1',
		position: 0,
		columns: [],
		...overrides
	};
}

function column(id: number, title: string, role: Column['role'] = 'default'): Column {
	return { id, listId: null, projectId: 1, title, role, position: id };
}

function event(overrides: Partial<CalendarEventItem> & { id: number; startsAt: string }): CalendarEventItem {
	return {
		feedId: 1,
		feedName: 'Family',
		feedColor: 'primary',
		ownerUserId: 'u1',
		ownerName: 'You',
		ownerColor: null,
		uid: `uid-${overrides.id}`,
		title: 'Event',
		location: null,
		description: null,
		endsAt: overrides.startsAt,
		startDate: TODAY,
		endDate: TODAY,
		allDay: false,
		status: 'confirmed',
		busy: true,
		redacted: false,
		...overrides
	};
}

describe('summarizeCalendar', () => {
	const now = new Date('2026-12-11T09:00:00');

	it('counts all-day vs timed and picks the next upcoming event', () => {
		const events = [
			event({ id: 1, startsAt: '2026-12-11T08:00:00', endsAt: '2026-12-11T08:30:00' }),
			event({ id: 2, startsAt: '2026-12-11T11:00:00', busy: true }),
			event({ id: 3, startsAt: '2026-12-11T15:00:00', busy: false }),
			event({ id: 4, startsAt: '2026-12-11T00:00:00', allDay: true, busy: false })
		];
		const summary = summarizeCalendar(events, now);
		expect(summary.total).toBe(4);
		expect(summary.allDayCount).toBe(1);
		expect(summary.timedCount).toBe(3);
		expect(summary.busyCount).toBe(2);
		// The 8am event has passed; 11am is the next timed event.
		expect(summary.nextEvent?.id).toBe(2);
		expect(summary.busyLevel).toBe('moderate');
	});

	it('grades the busy level and handles an empty day', () => {
		expect(summarizeCalendar([], now).busyLevel).toBe('open');
		expect(
			summarizeCalendar(
				[
					event({ id: 1, startsAt: '2026-12-11T10:00:00' }),
					event({ id: 2, startsAt: '2026-12-11T11:00:00' }),
					event({ id: 3, startsAt: '2026-12-11T12:00:00' })
				],
				now
			).busyLevel
		).toBe('busy');
	});
});

describe('planMyDay — candidate filtering', () => {
	const containers = [container({ id: 1, title: 'Groceries' })];

	it('excludes completed, already-in-My-Day, rejected, and dismissed tasks', () => {
		const containersWithRejected = [
			container({
				id: 1,
				kind: 'project',
				title: 'Kitchen Reno',
				columns: [column(1, 'To Do'), column(2, 'Rejected', 'rejected')]
			})
		];
		const suggestions = planMyDay({
			today: TODAY,
			containers: containersWithRejected,
			dismissed: [9],
			tasks: [
				task({ id: 1, title: 'Open backlog', projectId: 1 }),
				task({ id: 2, title: 'Done already', projectId: 1, completed: true }),
				task({ id: 3, title: 'On my day', projectId: 1, myDayDate: TODAY }),
				task({ id: 4, title: 'Rejected idea', projectId: 1, columnId: 2 }),
				task({ id: 9, title: 'Dismissed for today', projectId: 1 })
			]
		});
		expect(suggestions.map((s) => s.task.id)).toEqual([1]);
	});

	it('returns nothing when every task is already handled', () => {
		expect(
			planMyDay({
				today: TODAY,
				containers,
				tasks: [task({ id: 1, title: 'Done', completed: true })]
			})
		).toEqual([]);
	});
});

describe('planMyDay — reasons and ordering', () => {
	const containers = [container({ id: 1, title: 'Groceries' })];

	it('labels overdue and due-today tasks and ranks them first', () => {
		const suggestions = planMyDay({
			today: TODAY,
			containers,
			tasks: [
				task({ id: 1, title: 'Backlog thing', listId: 1 }),
				task({ id: 2, title: 'Due today', listId: 1, dueDate: TODAY }),
				task({ id: 3, title: 'Late', listId: 1, dueDate: '2026-12-01' })
			]
		});
		expect(suggestions.map((s) => s.task.id)).toEqual([3, 2, 1]);
		expect(suggestions[0].reason).toBe('Overdue');
		expect(suggestions[1].reason).toBe('Due today');
		expect(suggestions[2].reason).toBe('No due date · Groceries');
	});

	it('uses the inbox label for a task with no container', () => {
		const suggestions = planMyDay({ today: TODAY, containers: [], tasks: [task({ id: 1, title: 'Loose end' })] });
		expect(suggestions[0].reason).toBe('No due date · Inbox');
	});

	it('boosts outdoor tasks on a nice day and indoor tasks on a wet day', () => {
		const outdoor = planMyDay({
			today: TODAY,
			containers,
			weather: { category: 'outdoor_friendly', condition: 'Clear sky', temperature: 72 },
			tasks: [
				task({ id: 1, title: 'Mow the lawn', listId: 1 }),
				task({ id: 2, title: 'Clean the kitchen', listId: 1 })
			]
		});
		expect(outdoor[0].task.id).toBe(1);
		expect(outdoor[0].reason).toBe('Nice weather · Outdoor / Errand');

		const indoor = planMyDay({
			today: TODAY,
			containers,
			weather: { category: 'indoor_preferred', condition: 'Rain', temperature: 52 },
			tasks: [
				task({ id: 1, title: 'Mow the lawn', listId: 1 }),
				task({ id: 2, title: 'Clean the kitchen', listId: 1 })
			]
		});
		expect(indoor[0].task.id).toBe(2);
		expect(indoor[0].reason).toBe('Cozy indoor pick');
	});

	it('surfaces assigned, starred, high-priority and in-progress tasks', () => {
		const project = container({
			id: 1,
			kind: 'project',
			title: 'Reno',
			columns: [column(1, 'To Do'), column(2, 'In Progress')]
		});
		const suggestions = planMyDay({
			today: TODAY,
			containers: [project],
			currentUserId: 'u1',
			tasks: [
				task({ id: 1, title: 'Assigned', projectId: 1, assignedToUserId: 'u1' }),
				task({ id: 2, title: 'Starred', projectId: 1, starred: true }),
				task({ id: 3, title: 'Urgent', projectId: 1, priority: 'urgent' }),
				task({ id: 4, title: 'WIP', projectId: 1, columnId: 2 })
			]
		});
		const byId = new Map(suggestions.map((s) => [s.task.id, s.reason]));
		expect(byId.get(1)).toBe('Assigned to you');
		expect(byId.get(2)).toBe('Starred');
		expect(byId.get(3)).toBe('Urgent priority');
		expect(byId.get(4)).toBe('In progress');
		// Urgent outranks assigned and starred.
		expect(suggestions[0].task.id).toBe(3);
	});

	it('favors quick wins on a busy day and deep project work on an open one', () => {
		const project = container({ id: 1, kind: 'project', title: 'Reno' });
		const tasks = [
			task({ id: 1, title: 'Quick errand', listId: 1 }),
			task({
				id: 2,
				title: 'Deep work',
				projectId: 1,
				subtasks: [{ id: 1, taskId: 2, title: 'step', completed: false, position: 0 }],
				subtaskCount: 1
			})
		];
		const busy = planMyDay({ today: TODAY, containers: [project], calendar: { busyLevel: 'busy' }, tasks });
		expect(busy[0].task.id).toBe(1);

		const open = planMyDay({ today: TODAY, containers: [project], calendar: { busyLevel: 'open' }, tasks });
		expect(open[0].task.id).toBe(2);
	});

	it('caps the number of suggestions', () => {
		const tasks = Array.from({ length: 20 }, (_, i) => task({ id: i + 1, title: `Task ${i + 1}`, listId: 1 }));
		expect(planMyDay({ today: TODAY, containers, tasks, limit: 5 })).toHaveLength(5);
	});
});

describe('shouldExpandPlanner', () => {
	it('expands below three active tasks and collapses at three or more', () => {
		expect(shouldExpandPlanner(0)).toBe(true);
		expect(shouldExpandPlanner(2)).toBe(true);
		expect(shouldExpandPlanner(3)).toBe(false);
	});
});
