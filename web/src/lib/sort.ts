// src/lib/sort.ts — pure sorting, grouping, and filtering helpers shared by the
// list view, the board, and the smart views. Everything here is deterministic
// and side-effect free so it can be reasoned about (and tested) on its own:
// label matching is case-insensitive, multi-label tasks appear under each of
// their labels, and every tie breaks by `position, id`.
import type { SortMode, Task } from './types';
import { canonicalLabel, distinctLabels, normalizeLabel, parseLabelFacet } from './format';

/** The sentinel filter key for tasks that carry no labels. */
export const UNLABELED = '\u0000unlabeled';

/** The facet key of a `key:value` label (lowercased), or null for a plain label. */
export function labelFacetKey(label: string): string | null {
	return parseLabelFacet(label)?.key ?? null;
}

/** The sort picker's human labels, in menu order. */
export const SORT_MODE_LABELS: Record<SortMode, string> = {
	manual: 'Manual',
	label: 'Label',
	due: 'Due date',
	priority: 'Priority',
	alpha: 'Title A–Z'
};

export const SORT_MODE_OPTIONS: { value: SortMode; label: string }[] = (
	['manual', 'label', 'due', 'priority', 'alpha'] as SortMode[]
).map((value) => ({ value, label: SORT_MODE_LABELS[value] }));

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

/** The first label A–Z (case-insensitive), or null when the task has none. */
export function primaryLabel(task: Task): string | null {
	const labels = (task.labels ?? []).map(canonicalLabel).filter(Boolean);
	if (labels.length === 0) return null;
	return labels.slice().sort((a, b) => a.localeCompare(b))[0];
}

function byPositionThenId(a: Task, b: Task): number {
	return a.position - b.position || a.id - b.id;
}

/** Order two tasks by a sort mode, always tie-breaking by `position, id`. */
export function compareTasks(a: Task, b: Task, mode: SortMode): number {
	switch (mode) {
		case 'label': {
			const ap = primaryLabel(a);
			const bp = primaryLabel(b);
			if (ap === null && bp === null) return byPositionThenId(a, b);
			if (ap === null) return 1; // unlabeled sorts last
			if (bp === null) return -1;
			const ak = normalizeLabel(ap);
			const bk = normalizeLabel(bp);
			if (ak !== bk) return ak < bk ? -1 : 1;
			return byPositionThenId(a, b);
		}
		case 'due': {
			const ad = a.dueDate ?? '9999-12-31';
			const bd = b.dueDate ?? '9999-12-31';
			if (ad !== bd) return ad < bd ? -1 : 1;
			return byPositionThenId(a, b);
		}
		case 'priority': {
			const ar = PRIORITY_RANK[a.priority] ?? 2;
			const br = PRIORITY_RANK[b.priority] ?? 2;
			if (ar !== br) return ar - br;
			return byPositionThenId(a, b);
		}
		case 'alpha': {
			const at = a.title.toLowerCase();
			const bt = b.title.toLowerCase();
			if (at !== bt) return at < bt ? -1 : 1;
			return byPositionThenId(a, b);
		}
		default:
			return byPositionThenId(a, b);
	}
}

/** A sorted copy of `tasks` for the given mode. */
export function sortTasks(tasks: Task[], mode: SortMode): Task[] {
	return [...tasks].sort((a, b) => compareTasks(a, b, mode));
}

export interface LabelGroup {
	/** Normalized label key, used for filter matching and panel identity. */
	key: string;
	/** Canonical display casing (e.g. `Costco`). */
	label: string;
	tasks: Task[];
}

export interface LabelGroups {
	groups: LabelGroup[];
	/** Active tasks that carry no labels; always rendered last. */
	unlabeled: Task[];
}

/**
 * Group active tasks under their labels, case-insensitively: a task with
 * `["Costco", "Superstore"]` appears under both. Groups are ordered A–Z and
 * each group's (and the unlabeled set's) tasks by `position, id`.
 */
export function groupTasksByLabel(tasks: Task[]): LabelGroups {
	const map = new Map<string, LabelGroup>();
	const unlabeled: Task[] = [];
	for (const task of tasks) {
		const labels = distinctLabels(task.labels ?? []);
		if (labels.length === 0) {
			unlabeled.push(task);
			continue;
		}
		for (const label of labels) {
			const key = normalizeLabel(label);
			const group = map.get(key) ?? { key, label, tasks: [] };
			group.tasks.push(task);
			map.set(key, group);
		}
	}
	const groups = [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
	for (const group of groups) group.tasks.sort(byPositionThenId);
	unlabeled.sort(byPositionThenId);
	return { groups, unlabeled };
}

/**
 * True when a task passes the active label filter (an empty filter passes all).
 *
 * Faceted semantics: plain labels (no `:`) are OR-matched among themselves —
 * 100% backwards compatible with the multi-store Groceries workflow — while
 * each `key:` forms its own group that is OR within (`for:Mom` + `for:Dad`) and
 * AND across keys (`for:Mom` + `store:Amazon`). `Unlabeled` matches only tasks
 * with no labels.
 */
export function taskMatchesLabels(task: Task, activeLabels: string[]): boolean {
	if (activeLabels.length === 0) return true;
	const labels = (task.labels ?? []).map(normalizeLabel).filter(Boolean);
	const unlabeledActive = activeLabels.includes(UNLABELED);
	if (labels.length === 0) return unlabeledActive;

	const nonUnlabeled = activeLabels.filter((label) => label !== UNLABELED);
	if (nonUnlabeled.length === 0) return false;

	const present = new Set(labels);
	const plain = new Set<string>();
	const facets = new Map<string, Set<string>>();
	for (const raw of nonUnlabeled) {
		const clean = normalizeLabel(raw);
		if (!clean) continue;
		const facet = parseLabelFacet(clean);
		if (!facet) {
			plain.add(clean);
		} else {
			const set = facets.get(facet.key) ?? new Set<string>();
			set.add(clean);
			facets.set(facet.key, set);
		}
	}

	// Plain labels are one OR group; each facet key is its own OR group; all
	// groups must match.
	if (plain.size > 0 && ![...plain].some((label) => present.has(label))) return false;
	for (const values of facets.values()) {
		if (![...values].some((label) => present.has(label))) return false;
	}
	return true;
}

export interface LabelFilterOption {
	key: string;
	label: string;
	count: number;
}

export interface LabelFilterModel {
	options: LabelFilterOption[];
	/** Count of tasks with no labels (rendered as an optional Unlabeled chip). */
	unlabeledCount: number;
	hasLabeled: boolean;
	hasUnlabeled: boolean;
}

/** Build the filter chip model: distinct labels + counts and whether unlabeled work exists. */
export function labelFilterModel(tasks: Task[]): LabelFilterModel {
	const counts = new Map<string, { label: string; count: number }>();
	let unlabeledCount = 0;
	for (const task of tasks) {
		const labels = distinctLabels(task.labels ?? []);
		if (labels.length === 0) {
			unlabeledCount += 1;
			continue;
		}
		for (const label of labels) {
			const key = normalizeLabel(label);
			const entry = counts.get(key) ?? { label, count: 0 };
			entry.count += 1;
			counts.set(key, entry);
		}
	}
	const options: LabelFilterOption[] = [...counts.entries()]
		.map(([key, value]) => ({ key, label: value.label, count: value.count }))
		.sort((a, b) => a.label.localeCompare(b.label));
	return {
		options,
		unlabeledCount,
		hasLabeled: options.length > 0,
		hasUnlabeled: unlabeledCount > 0
	};
}
