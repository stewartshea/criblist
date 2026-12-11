// src/lib/search.test.ts — the pure search helper.
//
// The promise this suite pins down: case-insensitive multi-word AND matching
// across active projects, lists, and tasks (title, notes, labels, subtask
// titles, and the parent container title), with open and completed tasks kept
// apart, deterministic ordering, and a plain-text hint when a task matched on
// something other than its title.
import { describe, it, expect } from 'vitest';
import {
	containerOf,
	searchWorkspace,
	tokenizeQuery,
	type SearchState
} from './search';
import type { Container, Subtask, Task } from './types';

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

function subtask(id: number, title: string, completed = false): Subtask {
	return { id, taskId: 0, title, completed, position: id };
}

describe('tokenizeQuery', () => {
	it('lowercases, trims, and splits on whitespace', () => {
		expect(tokenizeQuery('  Costco   MILK ')).toEqual(['costco', 'milk']);
	});

	it('returns an empty list for a blank query', () => {
		expect(tokenizeQuery('')).toEqual([]);
		expect(tokenizeQuery('   \t\n ')).toEqual([]);
	});
});

describe('searchWorkspace — empty and whitespace queries', () => {
	const state: SearchState = {
		containers: [container({ id: 1, title: 'Groceries' })],
		tasks: [task({ id: 1, title: 'Milk', listId: 1 })]
	};

	it('returns the empty result state', () => {
		for (const q of ['', '   ', '\t\n']) {
			const res = searchWorkspace(state, q);
			expect(res.tokens).toEqual([]);
			expect(res.containers).toEqual([]);
			expect(res.openTasks).toEqual([]);
			expect(res.completedTasks).toEqual([]);
		}
	});
});

describe('searchWorkspace — containers', () => {
	const state: SearchState = {
		containers: [
			container({ id: 1, title: 'Groceries' }),
			container({ id: 2, title: 'Costco run' }),
			container({ id: 3, kind: 'project', title: 'Kitchen Reno' })
		],
		tasks: []
	};

	it('matches case-insensitively on the title', () => {
		const res = searchWorkspace(state, 'GROCERY');
		// "Groceries" does not contain "grocery" — no match; proves substring, not fuzzy.
		expect(res.containers.map((c) => c.id)).toEqual([]);
		const hit = searchWorkspace(state, 'groc');
		expect(hit.containers.map((c) => c.id)).toEqual([1]);
	});

	it('matches projects and lists alike', () => {
		const res = searchWorkspace(state, 'kitchen');
		expect(res.containers.map((c) => c.id)).toEqual([3]);
	});

	it('orders a title prefix match ahead of a substring match', () => {
		const withBoth: SearchState = {
			containers: [
				container({ id: 1, title: 'Weekly Costco run' }),
				container({ id: 2, title: 'Costco' })
			],
			tasks: []
		};
		const res = searchWorkspace(withBoth, 'costco');
		expect(res.containers.map((c) => c.id)).toEqual([2, 1]);
	});

	it('orders equal-prefix matches alphabetically', () => {
		const withAlpha: SearchState = {
			containers: [
				container({ id: 1, title: 'Groceries' }),
				container({ id: 2, title: 'Groceries list' })
			],
			tasks: []
		};
		const res = searchWorkspace(withAlpha, 'groceries');
		expect(res.containers.map((c) => c.id)).toEqual([1, 2]);
	});
});

describe('searchWorkspace — multi-word AND', () => {
	const state: SearchState = {
		containers: [container({ id: 1, title: 'Groceries' })],
		tasks: [
			task({ id: 1, title: 'Buy milk', listId: 1 }),
			task({ id: 2, title: 'Buy olive oil', listId: 1 })
		]
	};

	it('requires every token to appear in some field', () => {
		expect(searchWorkspace(state, 'buy milk').openTasks.map((m) => m.task.id)).toEqual([1]);
		expect(searchWorkspace(state, 'olive oil').openTasks.map((m) => m.task.id)).toEqual([2]);
		// "milk olive" spans two different tasks — no single task satisfies both.
		expect(searchWorkspace(state, 'milk olive').openTasks).toEqual([]);
	});

	it('narrows by container title plus item title', () => {
		expect(searchWorkspace(state, 'groceries milk').openTasks.map((m) => m.task.id)).toEqual([1]);
		const other: SearchState = {
			...state,
			containers: [container({ id: 1, title: 'Hardware Store' })]
		};
		expect(searchWorkspace(other, 'groceries milk').openTasks).toEqual([]);
	});
});

describe('searchWorkspace — task fields and hints', () => {
	const state: SearchState = {
		containers: [container({ id: 1, title: 'Home Maintenance' })],
		tasks: [
			task({ id: 1, title: 'Replace furnace filter', listId: 1 }),
			task({ id: 2, title: 'Order supplies', listId: 1, notes: '16×25×1 MERV 11 filter' }),
			task({ id: 3, title: 'Shop', listId: 1, labels: ['Costco'] }),
			task({
				id: 4,
				title: 'Seasonal prep',
				listId: 1,
				subtasks: [subtask(1, 'Buy spare filter')]
			})
		]
	};

	it('matches on notes and produces a plain-text note hint', () => {
		const res = searchWorkspace(state, 'merv');
		expect(res.openTasks.map((m) => m.task.id)).toEqual([2]);
		expect(res.openTasks[0].matchHint).toContain('Note:');
		expect(res.openTasks[0].matchHint).toContain('MERV 11');
	});

	it('matches on a label', () => {
		expect(searchWorkspace(state, 'costco').openTasks.map((m) => m.task.id)).toEqual([3]);
	});

	it('matches on a subtask title and produces a subtask hint', () => {
		const res = searchWorkspace(state, 'spare');
		expect(res.openTasks.map((m) => m.task.id)).toEqual([4]);
		expect(res.openTasks[0].matchHint).toBe('Subtask: Buy spare filter');
	});

	it('returns no hint when the title itself matched', () => {
		const res = searchWorkspace(state, 'furnace');
		expect(res.openTasks.map((m) => m.task.id)).toEqual([1]);
		expect(res.openTasks[0].matchHint).toBeNull();
	});
});

describe('searchWorkspace — open vs completed and ordering', () => {
	const state: SearchState = {
		containers: [container({ id: 1, title: 'Groceries' })],
		tasks: [
			task({ id: 1, title: 'Milk', listId: 1, position: 5 }),
			task({ id: 2, title: 'Organic milk powder', listId: 1, position: 1 }),
			task({ id: 3, title: 'Old milk', listId: 1, position: 0, completed: true }),
			task({ id: 4, title: 'Order', listId: 1, position: 3, notes: 'milk powder' })
		]
	};

	it('never interleaves completed matches with open matches', () => {
		const res = searchWorkspace(state, 'milk');
		expect(res.openTasks.map((m) => m.task.id)).toEqual([1, 2, 4]);
		expect(res.completedTasks.map((m) => m.task.id)).toEqual([3]);
	});

	it('sorts a title match before a notes-only match', () => {
		const res = searchWorkspace(state, 'milk');
		expect(res.openTasks.map((m) => m.task.id)).toEqual([1, 2, 4]);
		expect(res.openTasks[2].matchHint).toContain('Note:');
	});

	it('prefers a title prefix match ahead of position', () => {
		const res = searchWorkspace(state, 'milk');
		// "Milk" is a prefix (id 1, position 5); "Organic milk powder" is a
		// title match but not a prefix (id 2, position 1). Prefix wins.
		expect(res.openTasks.map((m) => m.task.id)).toEqual([1, 2, 4]);
	});
});

describe('searchWorkspace — archived and deleted exclusion', () => {
	const state: SearchState = {
		containers: [
			container({ id: 1, title: 'Groceries' }),
			container({ id: 2, title: 'Groceries archive', archivedAt: '2026-01-01' }),
			container({ id: 3, title: 'Groceries deleted', deletedAt: '2026-01-01' })
		],
		tasks: [
			task({ id: 1, title: 'Milk', listId: 1 }),
			task({ id: 2, title: 'Milk', listId: 2 }),
			task({ id: 3, title: 'Milk', listId: 3 })
		]
	};

	it('excludes archived and deleted containers', () => {
		expect(searchWorkspace(state, 'groceries').containers.map((c) => c.id)).toEqual([1]);
	});

	it('excludes tasks living in an archived or deleted container', () => {
		expect(searchWorkspace(state, 'milk').openTasks.map((m) => m.task.id)).toEqual([1]);
	});
});

describe('containerOf', () => {
	const state: SearchState = {
		containers: [
			container({ id: 1, title: 'Groceries' }),
			container({ id: 2, kind: 'project', title: 'Kitchen Reno' })
		],
		tasks: []
	};

	it('resolves a list before a project, and null for Inbox', () => {
		expect(containerOf(state, task({ id: 1, title: 'a', listId: 1 }))?.id).toBe(1);
		expect(containerOf(state, task({ id: 2, title: 'b', projectId: 2 }))?.id).toBe(2);
		expect(containerOf(state, task({ id: 3, title: 'c' }))).toBeNull();
	});
});
