// src/lib/search.ts — a small, pure, client-side search over the loaded
// workspace. Everything here is deterministic and free of Svelte/store
// coupling so it can be reasoned about (and unit-tested) on its own.
//
// The query is lowercased and split on whitespace, and every token must appear
// as a case-insensitive substring in at least one searchable field of a
// candidate item (a "multi-word AND"). Searching happens entirely against the
// in-memory `$appStore`, so it is instant, works offline, and inherits the
// server's visibility and trash/archive filtering for free.
import { containerTitle } from './format';
import type { Container, Task } from './types';

/** The slice of the app store search reads: active containers and tasks. */
export interface SearchState {
	containers: Container[];
	tasks: Task[];
}

/** One matching task, with the reason it matched when its title did not. */
export interface TaskMatch {
	task: Task;
	/**
	 * A short, plain-text hint (`Note: …` / `Subtask: …`) shown when the task
	 * matched only through its notes or a subtask. Null when the title matched
	 * or no single non-title field explains the hit. Never rendered as HTML.
	 */
	matchHint: string | null;
}

export interface SearchResults {
	/** The trimmed query, echoed back for display. */
	query: string;
	/** The lowercased query tokens (empty for a blank query). */
	tokens: string[];
	/** Matching, active projects and lists (open + archived/deleted excluded). */
	containers: Container[];
	/** Matching open tasks, never interleaved with completed ones. */
	openTasks: TaskMatch[];
	/** Matching completed tasks (the collapsible bottom drawer). */
	completedTasks: TaskMatch[];
}

/** Split a query into lowercased, whitespace-delimited tokens. */
export function tokenizeQuery(query: string): string[] {
	return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** The empty result state for a blank query (or a workspace with no matches). */
function emptyResults(query = ''): SearchResults {
	return { query, tokens: [], containers: [], openTasks: [], completedTasks: [] };
}

/**
 * The container a task lives in: its list first, else its project, else null
 * (an Inbox task). Pure so search stands alone without importing the store.
 */
export function containerOf(state: SearchState, task: Task): Container | null {
	if (task.listId !== null) {
		const list = state.containers.find((c) => c.kind === 'list' && c.id === task.listId);
		if (list) return list;
	}
	if (task.projectId !== null) {
		return state.containers.find((c) => c.kind === 'project' && c.id === task.projectId) ?? null;
	}
	return null;
}

/** True when every token is a substring of at least one of the given fields. */
function fieldsMatch(fields: string[], tokens: string[]): boolean {
	return tokens.every((token) => fields.some((field) => field.toLowerCase().includes(token)));
}

/** A container is searchable only while it is neither archived nor deleted. */
function isActiveContainer(c: Container): boolean {
	return !c.archivedAt && !c.deletedAt;
}

/** A task is searchable while it, and its container, are active. */
function isActiveTask(state: SearchState, task: Task): boolean {
	const container = containerOf(state, task);
	return container === null || isActiveContainer(container);
}

/** Everything a task is searched against: title, notes, labels, subtasks, container. */
function taskFields(state: SearchState, task: Task): string[] {
	const container = containerOf(state, task);
	return [
		task.title,
		task.notes ?? '',
		...(task.labels ?? []),
		...(task.subtasks ?? []).map((subtask) => subtask.title),
		container ? containerTitle(container) : ''
	];
}

/** A short plain-text window around the first token hit inside `text`. */
function snippet(text: string, tokens: string[]): string {
	const collapsed = text.replace(/\s+/g, ' ').trim();
	const lower = collapsed.toLowerCase();
	let index = -1;
	for (const token of tokens) {
		const at = lower.indexOf(token);
		if (at !== -1 && (index === -1 || at < index)) index = at;
	}
	if (index === -1) return collapsed.length > 48 ? `${collapsed.slice(0, 48)}…` : collapsed;
	const start = Math.max(0, index - 16);
	const end = Math.min(collapsed.length, index + 32);
	const piece = collapsed.slice(start, end);
	return `${start > 0 ? '…' : ''}${piece}${end < collapsed.length ? '…' : ''}`;
}

/**
 * Why a task matched, when its title alone does not explain the hit. Prefers a
 * note snippet, then a subtask title; returns null when the title matched.
 */
function matchHint(state: SearchState, task: Task, tokens: string[]): string | null {
	const title = task.title.toLowerCase();
	if (tokens.every((token) => title.includes(token))) return null;

	const notes = task.notes ?? '';
	if (notes && fieldsMatch([notes], tokens)) {
		return `Note: ${snippet(notes, tokens)}`;
	}

	const subtask = (task.subtasks ?? []).find((s) => fieldsMatch([s.title], tokens));
	if (subtask) return `Subtask: ${subtask.title}`;

	return null;
}

/**
 * Rank tasks inside one group: a title match sorts before a notes/subtask/
 * label-only match, a title prefix match comes first among those, and ties
 * break by `position, id`. The result is stable for a given workspace.
 */
function compareTaskMatches(a: TaskMatch, b: TaskMatch, tokens: string[]): number {
	const at = a.task.title.toLowerCase();
	const bt = b.task.title.toLowerCase();
	const aTitle = tokens.every((token) => at.includes(token)) ? 0 : 1;
	const bTitle = tokens.every((token) => bt.includes(token)) ? 0 : 1;
	if (aTitle !== bTitle) return aTitle - bTitle;

	const query = tokens.join(' ');
	const aPrefix = at.startsWith(query) ? 0 : 1;
	const bPrefix = bt.startsWith(query) ? 0 : 1;
	if (aPrefix !== bPrefix) return aPrefix - bPrefix;

	return a.task.position - b.task.position || a.task.id - b.task.id;
}

/**
 * Search the workspace for a query. A blank/whitespace-only query returns the
 * empty state; otherwise every token must match at least one field of an item.
 * Containers are ordered prefix-first then A–Z; tasks are split into open and
 * completed sets (never interleaved).
 */
export function searchWorkspace(state: SearchState, query: string): SearchResults {
	const tokens = tokenizeQuery(query);
	const trimmed = query.trim();
	if (tokens.length === 0) return emptyResults(trimmed);

	const queryText = tokens.join(' ');

	const containers = state.containers
		.filter(isActiveContainer)
		.filter((c) => fieldsMatch([containerTitle(c)], tokens))
		.sort((a, b) => {
			const aPrefix = containerTitle(a).toLowerCase().startsWith(queryText) ? 0 : 1;
			const bPrefix = containerTitle(b).toLowerCase().startsWith(queryText) ? 0 : 1;
			if (aPrefix !== bPrefix) return aPrefix - bPrefix;
			return containerTitle(a).localeCompare(containerTitle(b));
		});

	const matched = state.tasks
		.filter((task) => isActiveTask(state, task))
		.filter((task) => fieldsMatch(taskFields(state, task), tokens))
		.map((task) => ({ task, matchHint: matchHint(state, task, tokens) }));

	const openTasks = matched.filter((m) => !m.task.completed).sort((a, b) => compareTaskMatches(a, b, tokens));
	const completedTasks = matched
		.filter((m) => m.task.completed)
		.sort((a, b) => compareTaskMatches(a, b, tokens));

	return { query: trimmed, tokens, containers, openTasks, completedTasks };
}
