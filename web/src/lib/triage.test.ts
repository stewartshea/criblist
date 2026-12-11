// src/lib/triage.test.ts — the pure triage/labelling helpers shared by the
// board, list, sheet, and card: faceted label parsing & filtering, currency
// formatting, safe-URL extraction, card label prioritisation, and the semantic
// column-role predicates.
import { describe, it, expect } from 'vitest';
import {
	extractSafeUrls,
	formatCost,
	isCompletionColumn,
	isRejectedColumn,
	labelBadgeText,
	parseLabelFacet,
	prioritizeCardLabels
} from './format';
import { taskMatchesLabels, UNLABELED } from './sort';
import type { Task } from './types';

function task(overrides: Partial<Task> & { id: number }): Task {
	const { id, title, ...rest } = overrides;
	return {
		id,
		title: title ?? 't',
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
		...rest
	};
}

describe('parseLabelFacet', () => {
	it('splits a key:value label, lowercasing the key', () => {
		expect(parseLabelFacet('for:Mom')).toEqual({ key: 'for', value: 'Mom' });
		expect(parseLabelFacet('STORE:Amazon')).toEqual({ key: 'store', value: 'Amazon' });
	});

	it('treats a plain label and a leading colon as non-facets', () => {
		expect(parseLabelFacet('costco')).toBe(null);
		expect(parseLabelFacet(':nope')).toBe(null);
		expect(parseLabelFacet('')).toBe(null);
	});
});

describe('formatCost', () => {
	it('renders whole amounts and cents cleanly', () => {
		expect(formatCost(65)).toBe('$65');
		expect(formatCost(0)).toBe('$0');
		expect(formatCost(49.99)).toBe('$49.99');
		expect(formatCost(120.5)).toBe('$120.50');
	});

	it('returns empty for an unset cost', () => {
		expect(formatCost(null)).toBe('');
		expect(formatCost(undefined)).toBe('');
	});
});

describe('extractSafeUrls', () => {
	it('extracts http(s) URLs, dedupes, and strips trailing punctuation', () => {
		const urls = extractSafeUrls('See https://example.com/a, and https://example.com/a plus http://x.test/b.');
		expect(urls).toEqual(['https://example.com/a', 'http://x.test/b']);
	});

	it('never extracts a non-http scheme', () => {
		expect(extractSafeUrls('javascript:alert(1) data:text/html,x')).toEqual([]);
	});

	it('returns [] for empty input', () => {
		expect(extractSafeUrls(null)).toEqual([]);
		expect(extractSafeUrls('no links here')).toEqual([]);
	});
});

describe('prioritizeCardLabels', () => {
	it('orders recipient facets, then store, then other facets, then plain labels', () => {
		const ordered = prioritizeCardLabels(['plain', 'store:Amazon', 'for:Mom', 'to:Dad', 'misc:thing']);
		expect(ordered[0]).toBe('for:Mom');
		expect(ordered[1]).toBe('to:Dad');
		expect(ordered[2]).toBe('store:Amazon');
		expect(ordered[3]).toBe('misc:thing');
		expect(ordered[4]).toBe('plain');
	});

	it('dedupes case-insensitively', () => {
		expect(prioritizeCardLabels(['for:Mom', 'for:mom'])).toEqual(['for:Mom']);
	});
});

describe('labelBadgeText', () => {
	it('drops the facet key for a key:value label and keeps plain labels', () => {
		expect(labelBadgeText('for:Mom')).toBe('Mom');
		expect(labelBadgeText('costco')).toBe('costco');
	});
});

describe('taskMatchesLabels — plain labels (backwards compatible OR)', () => {
	const t = task({ id: 1, labels: ['costco'] });
	it('matches a task with any one of the plain labels', () => {
		expect(taskMatchesLabels(t, ['costco', 'superstore'])).toBe(true);
		expect(taskMatchesLabels(t, ['superstore'])).toBe(false);
	});
	it('passes everything for an empty filter', () => {
		expect(taskMatchesLabels(t, [])).toBe(true);
	});
});

describe('taskMatchesLabels — faceted key:value labels', () => {
	it('ORs within a key and ANDs across keys', () => {
		const momAmazon = task({ id: 1, labels: ['for:Mom', 'store:Amazon'] });
		const momLocal = task({ id: 2, labels: ['for:Mom', 'store:Local'] });
		const dadAmazon = task({ id: 3, labels: ['for:Dad', 'store:Amazon'] });

		// OR within `for`: Mom OR Dad.
		expect(taskMatchesLabels(dadAmazon, ['for:Mom', 'for:Dad'])).toBe(true);
		// AND across `for` and `store`.
		expect(taskMatchesLabels(momAmazon, ['for:Mom', 'store:Amazon'])).toBe(true);
		expect(taskMatchesLabels(momLocal, ['for:Mom', 'store:Amazon'])).toBe(false);
	});

	it('ANDs a plain group with a facet group', () => {
		const t = task({ id: 1, labels: ['for:Mom', 'costco'] });
		expect(taskMatchesLabels(t, ['costco', 'for:Mom'])).toBe(true);
		expect(taskMatchesLabels(t, ['superstore', 'for:Mom'])).toBe(false);
	});
});

describe('taskMatchesLabels — Unlabeled', () => {
	it('matches only tasks with no labels', () => {
		const unlabeled = task({ id: 1, labels: [] });
		const labeled = task({ id: 2, labels: ['costco'] });
		expect(taskMatchesLabels(unlabeled, [UNLABELED])).toBe(true);
		expect(taskMatchesLabels(labeled, [UNLABELED])).toBe(false);
		expect(taskMatchesLabels(unlabeled, [UNLABELED, 'costco'])).toBe(true);
		expect(taskMatchesLabels(labeled, [UNLABELED, 'costco'])).toBe(true);
	});
});

describe('column role predicates', () => {
	it('treats role done / Done / Purchased as completion lanes', () => {
		expect(isCompletionColumn({ role: 'done', title: 'Whatever' })).toBe(true);
		expect(isCompletionColumn({ role: 'default', title: 'Purchased' })).toBe(true);
		expect(isCompletionColumn({ role: 'default', title: 'Done' })).toBe(true);
		expect(isCompletionColumn({ role: 'default', title: 'Proposed' })).toBe(false);
	});

	it('never treats a rejected lane as a completion lane', () => {
		expect(isCompletionColumn({ role: 'rejected', title: 'Done' })).toBe(false);
		expect(isRejectedColumn({ role: 'rejected', title: 'Anything' })).toBe(true);
		expect(isRejectedColumn({ role: 'default', title: 'Rejected' })).toBe(true);
		expect(isRejectedColumn({ role: 'done', title: 'Rejected' })).toBe(false);
	});
});
