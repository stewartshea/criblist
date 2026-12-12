// src/lib/stores/app.ts — the single source of truth for the app's data.
//
// Everything loads once through `/api/v1/bootstrap`; every mutation below
// updates the store immediately (so the UI never waits on the network) and
// then persists. A write that cannot reach the server while offline is parked
// in the outbox and replayed later — see $lib/api.
import { writable, derived, get, type Readable } from 'svelte/store';
import {
	amendQueuedCreate,
	bootstrapAPI,
	columnsAPI,
	customFieldsAPI,
	dropQueuedCreate,
	enqueue,
	isOffline,
	listsAPI,
	projectsAPI,
	startOutboxSync,
	subtasksAPI,
	tasksAPI,
	wishlistShareAPI,
	type ContainerCreate,
	type CustomFieldCreate,
	type CustomFieldUpdate,
	type ProjectUpdate,
	type TaskCreate,
	type TaskUpdate,
	type WishlistShareSettings
} from '$lib/api';
import type {
	Column,
	ColumnRole,
	Container,
	CustomField,
	CustomFieldValues,
	Family,
	InstantiateTemplateResponse,
	Member,
	SmartView,
	Subtask,
	Task,
	TaskComment,
	User
} from '$lib/types';
import {
	DEFAULT_LIST_COLUMNS,
	DEFAULT_PROJECT_COLUMNS,
	localId,
	todayIso
} from '$lib/types';
import { distinctLabels, isCompletionColumn, isRejectedColumn } from '$lib/format';
import { fail, notify } from './feedback';
import { uiActions } from './ui';
import { resetCalendar } from './calendar';

export interface AppState {
	loaded: boolean;
	loading: boolean;
	error: string;
	user: User | null;
	family: Family | null;
	members: Member[];
	customFields: CustomField[];
	containers: Container[];
	tasks: Task[];
	/** Loaded feedback threads, keyed by task id (fetched on demand). */
	comments: Record<number, TaskComment[]>;
}

const initialState: AppState = {
	loaded: false,
	loading: false,
	error: '',
	user: null,
	family: null,
	members: [],
	customFields: [],
	containers: [],
	tasks: [],
	comments: {}
};

export const appStore = writable<AppState>(initialState);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function hasResponse(err: unknown): boolean {
	return (
		typeof err === 'object' &&
		err !== null &&
		'response' in err &&
		!!(err as { response?: unknown }).response
	);
}

function errorMessage(err: unknown, fallback: string): string {
	if (typeof err === 'object' && err !== null) {
		const data = (err as { response?: { data?: { error?: string } } }).response?.data;
		if (data?.error) return data.error;
	}
	return fallback;
}

function byPosition(a: { position: number }, b: { position: number }): number {
	return a.position - b.position;
}

/** Chronological order for a feedback thread, tie-broken by id. */
function byCommentTime(a: TaskComment, b: TaskComment): number {
	return (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id - b.id;
}

function taskPatch(id: number, patch: Partial<Task>): void {
	appStore.update((s) => ({
		...s,
		tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t))
	}));
}

function replaceTask(id: number, saved: Task): void {
	appStore.update((s) => ({
		...s,
		tasks: s.tasks.map((t) =>
			t.id === id
				? {
						...saved,
						subtasks: saved.subtasks ?? t.subtasks ?? [],
						commentCount: saved.commentCount ?? t.commentCount ?? 0,
						latestComment: saved.latestComment ?? t.latestComment ?? null
					}
				: t
		)
	}));
}

/** Recompute a task's comment meta from its loaded thread. */
function setTaskCommentsMeta(taskId: number, comments: TaskComment[]): void {
	appStore.update((s) => ({
		...s,
		comments: { ...s.comments, [taskId]: comments },
		tasks: s.tasks.map((t) =>
			t.id === taskId
				? {
						...t,
						commentCount: comments.length,
						latestComment: comments.length > 0 ? comments[comments.length - 1] : null
					}
				: t
		)
	}));
}

function removeTaskLocal(id: number): Task | undefined {
	let removed: Task | undefined;
	appStore.update((s) => {
		removed = s.tasks.find((t) => t.id === id);
		return { ...s, tasks: s.tasks.filter((t) => t.id !== id) };
	});
	return removed;
}

function taskSubtasks(taskId: number, fn: (subs: Subtask[]) => Subtask[]): void {
	appStore.update((s) => ({
		...s,
		tasks: s.tasks.map((t) => {
			if (t.id !== taskId) return t;
			const subtasks = fn(t.subtasks ?? []);
			return {
				...t,
				subtasks,
				subtaskCount: subtasks.length,
				completedSubtaskCount: subtasks.filter((x) => x.completed).length
			};
		})
	}));
}

function withCounts(task: Task, subtasks: Subtask[]): Task {
	return {
		...task,
		subtasks,
		subtaskCount: subtasks.length,
		completedSubtaskCount: subtasks.filter((s) => s.completed).length
	};
}

function nextTaskPosition(state: AppState, input: Pick<TaskCreate, 'listId' | 'projectId'>): number {
	const siblings = state.tasks.filter(
		(t) => t.listId === (input.listId ?? null) && t.projectId === (input.projectId ?? null)
	);
	return siblings.reduce((max, t) => Math.max(max, t.position + 1), 0);
}

// ---------------------------------------------------------------------------
// Container / column lookups
// ---------------------------------------------------------------------------

export function containerByKey(state: AppState, kind: Container['kind'], id: number | null): Container | null {
	if (id === null) return null;
	return state.containers.find((c) => c.kind === kind && c.id === id) ?? null;
}

export function containerById(state: AppState, id: number | null, kind?: Container['kind']): Container | null {
	if (id === null) return null;
	if (kind) return state.containers.find((c) => c.kind === kind && c.id === id) ?? null;
	return state.containers.find((c) => c.id === id) ?? null;
}

export function containerOf(state: AppState, task: Task): Container | null {
	if (task.listId !== null) {
		const list = state.containers.find((c) => c.kind === 'list' && c.id === task.listId);
		if (list) return list;
	}
	if (task.projectId !== null) {
		return state.containers.find((c) => c.kind === 'project' && c.id === task.projectId) ?? null;
	}
	return null;
}

/** A container's ordered columns, synthesising sensible defaults if missing. */
export function columnsFor(container: Container | null): Column[] {
	if (!container) return [];
	if (container.columns && container.columns.length > 0) {
		return [...container.columns].sort(byPosition);
	}
	const defaults = container.kind === 'project' ? DEFAULT_PROJECT_COLUMNS : DEFAULT_LIST_COLUMNS;
	return defaults.map((title, i) => ({
		id: -(container.id * 100 + i) - 1,
		listId: container.kind === 'list' ? container.id : null,
		projectId: container.kind === 'project' ? container.id : null,
		title,
		position: i,
		wipLimit: null
	}));
}

/**
 * The completion lane a card should land in when checked off: an explicit
 * `done` role, a Done/Completed/Purchased title, else the last column — but
 * never a rejected lane, so a board ending in `Rejected` does not falsely
 * complete cards. Returns null when no safe completion lane exists.
 */
export function doneColumn(columns: Column[]): Column | null {
	if (columns.length === 0) return null;
	const completion = columns.find(isCompletionColumn);
	if (completion) return completion;
	const last = columns[columns.length - 1];
	if (!last || isRejectedColumn(last)) return null;
	return last;
}

export function tasksForContainer(state: AppState, container: Container): Task[] {
	const tasks =
		container.kind === 'project'
			? state.tasks.filter((t) => t.projectId === container.id)
			: state.tasks.filter((t) => t.listId === container.id);
	return tasks.sort((a, b) => a.position - b.position || a.id - b.id);
}

/** Split a list of tasks into the incomplete set and the completed set. */
export function splitCompleted(tasks: Task[]): { active: Task[]; completed: Task[] } {
	const active: Task[] = [];
	const completed: Task[] = [];
	for (const t of tasks) (t.completed ? completed : active).push(t);
	return { active, completed };
}

// ---------------------------------------------------------------------------
// Derived views
// ---------------------------------------------------------------------------

export const privateContainers = derived(appStore, ($a) =>
	$a.containers
		.filter((c) => c.visibility === 'private' && !c.archivedAt && !c.deletedAt)
		.sort(byPosition)
);
export const familyContainers = derived(appStore, ($a) =>
	$a.containers
		.filter((c) => c.visibility === 'family' && !c.archivedAt && !c.deletedAt)
		.sort(byPosition)
);

/**
 * Every distinct label in use, canonicalized and deduped case-insensitively,
 * for the sheet's label suggestions.
 */
export const allLabels = derived(appStore, ($a) => {
	const set = new Set<string>();
	for (const t of $a.tasks) for (const l of t.labels ?? []) set.add(l);
	return distinctLabels(set);
});

/** The distinct labels already used by tasks in one container (labels first). */
export function labelsForContainer(state: AppState, container: Container): string[] {
	return distinctLabels(
		state.tasks
			.filter((t) =>
				container.kind === 'project' ? t.projectId === container.id : t.listId === container.id
			)
			.flatMap((t) => t.labels ?? [])
	);
}

function smartSort(a: Task, b: Task): number {
	const ad = a.dueDate ?? '9999-12-31';
	const bd = b.dueDate ?? '9999-12-31';
	if (ad !== bd) return ad < bd ? -1 : 1;
	return a.position - b.position;
}

export const smartTasks: Readable<Record<SmartView, Task[]>> = derived(appStore, ($a) => {
	const today = todayIso();
	const me = $a.user?.id ?? null;
	const open = $a.tasks.filter((t) => !t.completed);
	return {
		my_day: open.filter((t) => t.myDayDate === today).sort(smartSort),
		starred: open.filter((t) => t.starred).sort(smartSort),
		inbox: open
			.filter((t) => t.listId === null && t.projectId === null)
			.sort(smartSort),
		assigned: me ? open.filter((t) => t.assignedToUserId === me).sort(smartSort) : [],
		upcoming: open
			.filter((t) => t.dueDate !== null && t.dueDate >= today)
			.sort(smartSort)
	};
});

export const smartCounts: Readable<Record<SmartView, number>> = derived(smartTasks, ($v) => ({
	my_day: $v.my_day.length,
	starred: $v.starred.length,
	inbox: $v.inbox.length,
	assigned: $v.assigned.length,
	upcoming: $v.upcoming.length
}));

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

let startedOutbox = false;

export async function loadApp(): Promise<void> {
	appStore.update((s) => ({ ...s, loading: true, error: '' }));
	try {
		const data = await bootstrapAPI.get();
		const containers: Container[] = [
			...(data.projects ?? []).map((p) => ({
				...p,
				kind: 'project' as const,
				sourceTemplateId: p.sourceTemplateId ?? null
			})),
			...(data.lists ?? []).map((l) => ({
				...l,
				kind: 'list' as const,
				sourceTemplateId: l.sourceTemplateId ?? null
			}))
		].sort(byPosition);
		const tasks: Task[] = (data.tasks ?? []).map((t) =>
			withCounts({ ...t }, (t.subtasks ?? []).slice().sort(byPosition))
		);
		appStore.set({
			loaded: true,
			loading: false,
			error: '',
			user: data.user ?? null,
			family: data.family ?? null,
			members: data.members ?? [],
			customFields: (data.customFields ?? []).slice().sort(byPosition),
			containers,
			tasks,
			// Keep any feedback threads already loaded so an open sheet's thread
			// survives a background resync.
			comments: get(appStore).comments
		});
	} catch (err) {
		appStore.update((s) => ({
			...s,
			loading: false,
			error: errorMessage(err, 'Could not load your workspace.')
		}));
		throw err;
	}
}

/** Flush the outbox then reload the workspace. Called on boot and reconnect. */
export async function syncApp(): Promise<void> {
	if (!startedOutbox) {
		startedOutbox = true;
		startOutboxSync(async () => {
			await loadApp();
			notify('Offline changes synced.');
		});
	}
	await loadApp();
}

// ---------------------------------------------------------------------------
// Task mutations
// ---------------------------------------------------------------------------

function mergeCustomFields(
	current: CustomFieldValues | undefined,
	patch: CustomFieldValues
): CustomFieldValues {
	const next: CustomFieldValues = { ...(current ?? {}) };
	for (const [k, v] of Object.entries(patch)) {
		if (v === null || v === undefined || v === '') delete next[k];
		else next[k] = v;
	}
	return next;
}

function applyLocal(task: Task, patch: TaskUpdate, state: AppState): Task {
	const next: Task = { ...task };
	if (patch.title !== undefined) next.title = patch.title;
	if (patch.notes !== undefined) next.notes = patch.notes ?? null;
	if (patch.visibility !== undefined) next.visibility = patch.visibility;
	if (patch.assignedToUserId !== undefined) next.assignedToUserId = patch.assignedToUserId ?? null;
	if (patch.priority !== undefined) next.priority = patch.priority;
	if (patch.starred !== undefined) next.starred = patch.starred;
	if (patch.myDayDate !== undefined) next.myDayDate = patch.myDayDate ?? null;
	if (patch.dueDate !== undefined) next.dueDate = patch.dueDate ?? null;
	if (patch.recurrenceRule !== undefined) next.recurrenceRule = patch.recurrenceRule ?? null;
	if (patch.labels !== undefined) next.labels = patch.labels;
	if (patch.customFields !== undefined) {
		next.customFields = mergeCustomFields(task.customFields, patch.customFields);
	}
	if (patch.position !== undefined) next.position = patch.position;
	if (patch.listId !== undefined) next.listId = patch.listId ?? null;
	if (patch.projectId !== undefined) next.projectId = patch.projectId ?? null;
	if (patch.columnId !== undefined) next.columnId = patch.columnId ?? null;
	if (patch.completed !== undefined) {
		next.completed = patch.completed;
		next.completedAt = patch.completed ? new Date().toISOString() : null;
		next.completedByUserId = patch.completed ? state.user?.id ?? null : null;
	}
	next.updatedAt = new Date().toISOString();
	return next;
}

export const taskActions = {
	async create(input: TaskCreate): Promise<Task> {
		const state = get(appStore);
		const container = containerById(
			state,
			input.listId ?? input.projectId ?? null
		);
		const tempId = localId();
		const now = new Date().toISOString();
		const task: Task = {
			id: tempId,
			listId: input.listId ?? null,
			projectId: input.projectId ?? null,
			columnId: input.columnId ?? null,
			title: input.title.trim(),
			notes: input.notes ?? null,
			visibility: input.visibility ?? container?.visibility ?? 'private',
			ownerUserId: state.user?.id ?? '',
			assignedToUserId: input.assignedToUserId ?? null,
			priority: input.priority ?? 'normal',
			starred: input.starred ?? false,
			myDayDate: input.myDayDate ?? null,
			dueDate: input.dueDate ?? null,
			recurrenceRule: input.recurrenceRule ?? null,
			labels: input.labels ?? [],
			customFields: input.customFields ?? {},
			completed: false,
			completedAt: null,
			completedByUserId: null,
			position: input.position ?? nextTaskPosition(state, input),
			createdAt: now,
			updatedAt: now,
			subtasks: [],
			subtaskCount: 0,
			completedSubtaskCount: 0,
			_pending: true
		};
		appStore.update((s) => ({ ...s, tasks: [...s.tasks, task] }));

		if (isOffline()) {
			enqueue({ op: 'task.create', tempId, body: input });
			return task;
		}
		try {
			const saved = await tasksAPI.create(input);
			replaceTask(tempId, saved);
			return saved;
		} catch (err) {
			if (hasResponse(err)) {
				removeTaskLocal(tempId);
				fail(errorMessage(err, 'Could not add the task.'));
			} else {
				enqueue({ op: 'task.create', tempId, body: input });
			}
			return task;
		}
	},

	async update(id: number, patch: TaskUpdate): Promise<void> {
		const state = get(appStore);
		const prev = state.tasks.find((t) => t.id === id);
		if (!prev) return;

		// A task that is still only queued for creation folds the edit in.
		if (id < 0) {
			amendQueuedCreate(id, patch);
			taskPatch(id, applyLocal(prev, patch, state));
			return;
		}

		taskPatch(id, applyLocal(prev, patch, state));
		if (isOffline()) {
			enqueue({ op: 'task.update', id, patch });
			return;
		}
		try {
			const saved = await tasksAPI.update(id, patch);
			replaceTask(id, saved);
		} catch (err) {
			if (hasResponse(err)) {
				taskPatch(id, prev);
				fail(errorMessage(err, 'Could not save the task.'));
			} else {
				enqueue({ op: 'task.update', id, patch });
			}
		}
	},

	async remove(id: number): Promise<void> {
		const removed = removeTaskLocal(id);
		uiActions.closeSheet();
		if (!removed) return;
		if (id < 0) {
			dropQueuedCreate(id);
			return;
		}
		if (isOffline()) {
			enqueue({ op: 'task.delete', id });
			return;
		}
		try {
			await tasksAPI.remove(id);
		} catch (err) {
			if (hasResponse(err)) {
				appStore.update((s) => ({ ...s, tasks: [...s.tasks, removed] }));
				fail(errorMessage(err, 'Could not delete the task.'));
			} else {
				enqueue({ op: 'task.delete', id });
			}
		}
	},

	async setDone(id: number, done: boolean): Promise<void> {
		const state = get(appStore);
		const task = state.tasks.find((t) => t.id === id);
		if (!task) return;
		const columns = columnsFor(containerOf(state, task));
		const patch: TaskUpdate = { completed: done };
		if (columns.length > 0) {
			const target = done ? doneColumn(columns) : columns[0];
			if (target) patch.columnId = target.id;
		}
		await taskActions.update(id, patch);
	},

	async toggleDone(id: number): Promise<void> {
		const task = get(appStore).tasks.find((t) => t.id === id);
		if (!task) return;
		await taskActions.setDone(id, !task.completed);
	},

	async toggleStar(id: number): Promise<void> {
		const task = get(appStore).tasks.find((t) => t.id === id);
		if (!task) return;
		await taskActions.update(id, { starred: !task.starred });
	},

	async toggleMyDay(id: number): Promise<void> {
		const task = get(appStore).tasks.find((t) => t.id === id);
		if (!task) return;
		const today = todayIso();
		await taskActions.update(id, { myDayDate: task.myDayDate === today ? null : today });
	},

	/** Drag-and-drop / Move control: reassign the column and keep Done in sync. */
	async move(id: number, columnId: number, position: number): Promise<void> {
		const state = get(appStore);
		const task = state.tasks.find((t) => t.id === id);
		if (!task) return;
		const columns = columnsFor(containerOf(state, task));
		const target = columns.find((c) => c.id === columnId) ?? null;
		const patch: TaskUpdate = { columnId, position };
		if (target && isRejectedColumn(target)) {
			// A rejected lane never completes a card.
			patch.completed = false;
		} else if (target && isCompletionColumn(target)) {
			patch.completed = true;
		} else if (task.completed) {
			// Moving out of a completion lane reopens the card.
			patch.completed = false;
		}
		await taskActions.update(id, patch);
	},

	/** Move a card and optionally attach a feedback note in one step. */
	async triage(id: number, columnId: number, position: number, note?: string | null): Promise<void> {
		const state = get(appStore);
		const task = state.tasks.find((t) => t.id === id);
		if (task) {
			const columns = columnsFor(containerOf(state, task));
			const from = columns.find((c) => c.id === task.columnId)?.title ?? 'Unknown';
			const to = columns.find((c) => c.id === columnId)?.title ?? 'Unknown';
			await taskActions.move(id, columnId, position);
			if (note && note.trim()) {
				await commentActions.add(id, note, { transition: `${from} → ${to}` });
			}
		}
	}
};

// ---------------------------------------------------------------------------
// Subtask mutations
// ---------------------------------------------------------------------------

export const subtaskActions = {
	async create(taskId: number, title: string): Promise<void> {
		const clean = title.trim();
		if (!clean) return;
		const existing = get(appStore).tasks.find((t) => t.id === taskId)?.subtasks ?? [];
		const tempId = localId();
		const subtask: Subtask = {
			id: tempId,
			taskId,
			title: clean,
			completed: false,
			position: existing.length,
			_pending: true
		};
		taskSubtasks(taskId, (subs) => [...subs, subtask]);

		if (isOffline()) {
			enqueue({ op: 'subtask.create', tempId, taskId, title: clean, position: existing.length });
			return;
		}
		try {
			const res = await subtasksAPI.create(taskId, { title: clean });
			if (res.task) replaceTask(taskId, res.task);
			else taskSubtasks(taskId, (subs) => subs.map((s) => (s.id === tempId ? res.subtask : s)));
		} catch (err) {
			if (hasResponse(err)) {
				taskSubtasks(taskId, (subs) => subs.filter((s) => s.id !== tempId));
				fail(errorMessage(err, 'Could not add the step.'));
			} else {
				enqueue({ op: 'subtask.create', tempId, taskId, title: clean, position: existing.length });
			}
		}
	},

	async toggle(taskId: number, subtaskId: number, completed: boolean): Promise<void> {
		taskSubtasks(taskId, (subs) =>
			subs.map((s) => (s.id === subtaskId ? { ...s, completed } : s))
		);
		if (isOffline()) {
			enqueue({ op: 'subtask.update', id: subtaskId, patch: { completed } });
			return;
		}
		try {
			const res = await subtasksAPI.update(subtaskId, { completed });
			if (res.task) replaceTask(taskId, res.task);
		} catch (err) {
			if (hasResponse(err)) fail(errorMessage(err, 'Could not update the step.'));
			else enqueue({ op: 'subtask.update', id: subtaskId, patch: { completed } });
		}
	},

	async remove(taskId: number, subtaskId: number): Promise<void> {
		taskSubtasks(taskId, (subs) => subs.filter((s) => s.id !== subtaskId));
		if (subtaskId < 0) return; // never reached the server; nothing to delete
		if (isOffline()) {
			enqueue({ op: 'subtask.delete', id: subtaskId });
			return;
		}
		try {
			await subtasksAPI.remove(subtaskId);
		} catch (err) {
			if (hasResponse(err)) fail(errorMessage(err, 'Could not delete the step.'));
			else enqueue({ op: 'subtask.delete', id: subtaskId });
		}
	}
};

// ---------------------------------------------------------------------------
// Comment mutations — the task feedback thread (loaded on demand)
// ---------------------------------------------------------------------------

export const commentActions = {
	/** Fetch and cache a task's full thread (skips a not-yet-saved task). */
	async load(taskId: number): Promise<void> {
		if (taskId < 0 || isOffline()) return;
		try {
			const comments = (await tasksAPI.comments(taskId)).slice().sort(byCommentTime);
			setTaskCommentsMeta(taskId, comments);
		} catch {
			/* leave any existing thread in place */
		}
	},

	async add(
		taskId: number,
		body: string,
		opts: { transition?: string | null; authorKind?: 'user' | 'agent' } = {}
	): Promise<void> {
		const clean = body.trim();
		if (!clean) return;
		const state = get(appStore);
		const existing = state.comments[taskId] ?? [];
		const tempId = localId();
		const optimistic: TaskComment = {
			id: tempId,
			taskId,
			authorUserId: state.user?.id ?? null,
			authorName: state.user
				? `${state.user.firstName} ${state.user.lastName}`.trim()
				: null,
			authorKind: opts.authorKind ?? 'user',
			body: clean,
			transition: opts.transition ?? null,
			createdAt: new Date().toISOString(),
			_pending: true
		};
		setTaskCommentsMeta(taskId, [...existing, optimistic]);

		if (isOffline()) {
			setTaskCommentsMeta(taskId, existing);
			fail('Connect to the internet to add a note.');
			return;
		}
		try {
			const saved = await tasksAPI.addComment(taskId, {
				body: clean,
				transition: opts.transition ?? null,
				authorKind: opts.authorKind ?? 'user'
			});
			const current = get(appStore).comments[taskId] ?? [];
			setTaskCommentsMeta(taskId, current.map((c) => (c.id === tempId ? saved : c)));
		} catch (err) {
			setTaskCommentsMeta(taskId, existing);
			fail(errorMessage(err, 'Could not add the note.'));
		}
	},

	async remove(taskId: number, commentId: number): Promise<void> {
		const existing = get(appStore).comments[taskId] ?? [];
		setTaskCommentsMeta(taskId, existing.filter((c) => c.id !== commentId));
		if (commentId < 0) return;
		if (isOffline()) {
			setTaskCommentsMeta(taskId, existing);
			fail('Connect to the internet to delete a note.');
			return;
		}
		try {
			await tasksAPI.removeComment(commentId);
		} catch (err) {
			setTaskCommentsMeta(taskId, existing);
			fail(errorMessage(err, 'Could not delete the note.'));
		}
	}
};

// ---------------------------------------------------------------------------
// Container + column mutations
// ---------------------------------------------------------------------------

/** Replace one container's column array in the store. */
function setContainerColumns(kind: Container['kind'], id: number, columns: Column[]): void {
	appStore.update((s) => ({
		...s,
		containers: s.containers.map((c) => (c.kind === kind && c.id === id ? { ...c, columns } : c))
	}));
}

/** Rewrite positions to a clean 0..n-1 run for the given order. */
function reindexColumns(columns: Column[]): Column[] {
	return columns.map((column, position) => ({ ...column, position }));
}

/**
 * A container created before board columns were persisted has no `columns`
 * rows; `columnsFor` synthesises the defaults. Materialise them on the server
 * the first time the board is rearranged or extended, so a synthetic column is
 * never silently dropped when the first real one is added.
 */
async function ensureColumns(container: Container): Promise<Column[]> {
	const existing = columnsFor(container);
	if (existing.length === 0 || (container.columns && container.columns.length > 0)) return existing;
	const created: Column[] = [];
	for (const column of existing) {
		try {
			created.push(
				await columnsAPI.create({
					listId: container.kind === 'list' ? container.id : null,
					projectId: container.kind === 'project' ? container.id : null,
					title: column.title,
					color: column.color ?? null,
					wipLimit: column.wipLimit ?? null,
					position: column.position
				})
			);
		} catch (err) {
			fail(errorMessage(err, 'Could not prepare the board columns.'));
			return existing;
		}
	}
	setContainerColumns(container.kind, container.id, created);
	return created;
}

function columnParent(container: Container): { listId: number | null; projectId: number | null } {
	return {
		listId: container.kind === 'list' ? container.id : null,
		projectId: container.kind === 'project' ? container.id : null
	};
}

export const containerActions = {
	async create(input: ContainerCreate & { kind: Container['kind']; description?: string | null }): Promise<Container | null> {
		if (isOffline()) {
			fail('Connect to the internet to create a list or project.');
			return null;
		}
		try {
			const created =
				input.kind === 'project'
					? await projectsAPI.create(input)
					: await listsAPI.create(input);
			const container: Container = { ...created, kind: input.kind };
			appStore.update((s) => ({ ...s, containers: [...s.containers, container] }));
			uiActions.selectContainer(container.kind, container.id, container.defaultView);
			notify(`${input.kind === 'project' ? 'Project' : 'List'} “${container.title}” created.`);
			return container;
		} catch (err) {
			fail(errorMessage(err, 'Could not create it.'));
			return null;
		}
	},

	async update(kind: Container['kind'], id: number, patch: ProjectUpdate): Promise<void> {
		const container = containerById(get(appStore), id, kind);
		if (!container) return;
		appStore.update((s) => ({
			...s,
			containers: s.containers.map((c) => (c.kind === kind && c.id === id ? { ...c, ...patch } : c))
		}));
		try {
			const saved =
				container.kind === 'project'
					? await projectsAPI.update(id, patch)
					: await listsAPI.update(id, patch);
			appStore.update((s) => ({
				...s,
				containers: s.containers.map((c) => (c.kind === kind && c.id === id ? { ...saved, kind: container.kind } : c))
			}));
		} catch (err) {
			fail(errorMessage(err, 'Could not save the changes.'));
		}
	},

	async archive(kind: Container['kind'], id: number): Promise<void> {
		const container = containerById(get(appStore), id, kind);
		if (!container) return;
		try {
			if (kind === 'project') await projectsAPI.update(id, { archived: true });
			else await listsAPI.update(id, { archived: true });
			await loadApp();
			uiActions.selectSmart('my_day');
			notify(`Archived “${container.title}”. Find it in Recently deleted.`);
		} catch (err) {
			fail(errorMessage(err, 'Could not archive it.'));
		}
	},

	async remove(kind: Container['kind'], id: number): Promise<void> {
		const container = containerById(get(appStore), id, kind);
		if (!container) return;
		appStore.update((s) => ({
			...s,
			containers: s.containers.filter((c) => !(c.kind === kind && c.id === id)),
			tasks: s.tasks.filter((t) =>
				container.kind === 'project' ? t.projectId !== id : t.listId !== id
			)
		}));
		uiActions.selectSmart('my_day');
		try {
			const result =
				container.kind === 'project' ? await projectsAPI.remove(id) : await listsAPI.remove(id);
			const retentionDays = Number((result as { retentionDays?: number })?.retentionDays ?? 7);
			appStore.update((s) => ({
				...s,
				family: s.family
					? { ...s.family, trashCount: (s.family.trashCount ?? 0) + 1 }
					: s.family
			}));
			notify(
				`Moved to Recently deleted. It stays recoverable for ${retentionDays} ${
					retentionDays === 1 ? 'day' : 'days'
				}.`
			);
		} catch (err) {
			fail(errorMessage(err, 'Could not delete it.'));
		}
	},

	/**
	 * Add a column. Without an `index` it lands at the far right; with one it is
	 * inserted at that spot — so a new stage can go *before* an existing column
	 * when the flow calls for it.
	 */
	async addColumn(container: Container, title: string, role: ColumnRole = 'default', index?: number): Promise<void> {
		const clean = title.trim();
		if (!clean) return;
		const existing = await ensureColumns(container);
		const insertAt = index === undefined ? existing.length : Math.max(0, Math.min(index, existing.length));
		try {
			const column = await columnsAPI.create({
				listId: container.kind === 'list' ? container.id : null,
				projectId: container.kind === 'project' ? container.id : null,
				title: clean,
				role,
				position: insertAt
			});
			const next = [...existing];
			next.splice(insertAt, 0, column);
			setContainerColumns(container.kind, container.id, reindexColumns(next));
			if (next.some((c) => c.id < 0)) return;
			try {
				// The create left a duplicate position; normalise the run so the
				// new column lands exactly where it was inserted on reload too.
				const saved = await columnsAPI.reorder({
					...columnParent(container),
					order: next.map((c) => c.id)
				});
				setContainerColumns(container.kind, container.id, saved);
			} catch {
				/* the optimistic order stands; a reload re-sorts by position then id */
			}
		} catch (err) {
			fail(errorMessage(err, 'Could not add the column.'));
		}
	},

	/** Set a column's semantic role, optimistically then persisted. */
	async setColumnRole(columnId: number, role: ColumnRole): Promise<void> {
		appStore.update((s) => ({
			...s,
			containers: s.containers.map((c) => ({
				...c,
				columns: c.columns.map((col) => (col.id === columnId ? { ...col, role } : col))
			}))
		}));
		if (columnId < 0) return;
		try {
			await columnsAPI.update(columnId, { role });
		} catch (err) {
			fail(errorMessage(err, 'Could not update the column.'));
		}
	},

	/** Move a column to a new left-to-right index (0-based, final position). */
	async moveColumn(container: Container, columnId: number, toIndex: number): Promise<void> {
		const ordered = await ensureColumns(container);
		const from = ordered.findIndex((c) => c.id === columnId);
		if (from === -1) return;
		const next = [...ordered];
		const [moved] = next.splice(from, 1);
		next.splice(Math.max(0, Math.min(toIndex, next.length)), 0, moved);
		if (next.every((c, i) => c.id === ordered[i]?.id)) return;

		setContainerColumns(container.kind, container.id, reindexColumns(next));
		if (next.some((c) => c.id < 0)) return;
		try {
			const saved = await columnsAPI.reorder({
				...columnParent(container),
				order: next.map((c) => c.id)
			});
			setContainerColumns(container.kind, container.id, saved);
		} catch (err) {
			fail(errorMessage(err, 'Could not rearrange the columns.'));
			setContainerColumns(container.kind, container.id, ordered);
		}
	},

	async renameColumn(containerId: number, columnId: number, title: string): Promise<void> {
		const clean = title.trim();
		if (!clean) return;
		appStore.update((s) => ({
			...s,
			containers: s.containers.map((c) => ({
				...c,
				columns: c.columns.map((col) =>
					col.id === columnId ? { ...col, title: clean } : col
				)
			}))
		}));
		if (columnId < 0) return;
		try {
			await columnsAPI.update(columnId, { title: clean });
		} catch (err) {
			fail(errorMessage(err, 'Could not rename the column.'));
		}
	},

	async removeColumn(containerId: number, columnId: number): Promise<void> {
		appStore.update((s) => ({
			...s,
			containers: s.containers.map((c) => ({
				...c,
				columns: c.columns.filter((col) => col.id !== columnId)
			}))
		}));
		if (columnId < 0) return;
		try {
			await columnsAPI.remove(columnId);
		} catch (err) {
			fail(errorMessage(err, 'Could not delete the column.'));
		}
	}
};

// ---------------------------------------------------------------------------
// Public wishlist / registry sharing
// ---------------------------------------------------------------------------

/** Swap one list in the store with the server's fresh copy. */
function replaceContainer(next: Container): void {
	appStore.update((s) => ({
		...s,
		containers: s.containers.map((c) =>
			c.kind === next.kind && c.id === next.id ? { ...next, kind: c.kind } : c
		)
	}));
}

export const wishlistActions = {
	/** Enable (or regenerate) a list's public link; returns the absolute URL. */
	async enable(
		listId: number,
		body: WishlistShareSettings & { regenerate?: boolean } = {}
	): Promise<string | null> {
		try {
			const res = await wishlistShareAPI.enable(listId, body);
			replaceContainer({ ...res.list, kind: 'list' });
			notify(body.regenerate ? 'New public link created.' : 'Public link is live.');
			return res.shareUrl;
		} catch (err) {
			fail(errorMessage(err, 'Could not update the public link.'));
			return null;
		}
	},

	/** Update the welcome note and claim settings. */
	async update(listId: number, body: WishlistShareSettings): Promise<boolean> {
		try {
			const list = await wishlistShareAPI.update(listId, body);
			replaceContainer({ ...list, kind: 'list' });
			return true;
		} catch (err) {
			fail(errorMessage(err, 'Could not save the wishlist settings.'));
			return false;
		}
	},

	/** Revoke the public link. */
	async revoke(listId: number): Promise<boolean> {
		try {
			const list = await wishlistShareAPI.revoke(listId);
			replaceContainer({ ...list, kind: 'list' });
			notify('Public link turned off.');
			return true;
		} catch (err) {
			fail(errorMessage(err, 'Could not turn off the public link.'));
			return false;
		}
	},

	/** The owner/family clears a guest's claim on a task. */
	async clearClaim(taskId: number): Promise<void> {
		const prev = get(appStore).tasks.find((t) => t.id === taskId);
		if (!prev) return;
		taskPatch(taskId, { claimedAt: null, claimedByName: null, claimedNote: null });
		try {
			const saved = await wishlistShareAPI.clearClaim(taskId);
			replaceTask(taskId, saved);
			notify('Claim cleared.');
		} catch (err) {
			taskPatch(taskId, prev);
			fail(errorMessage(err, 'Could not clear the claim.'));
		}
	}
};

// ---------------------------------------------------------------------------
// Custom fields — user-defined task fields created in Settings
// ---------------------------------------------------------------------------

/** Resolve the ordered custom field definitions attached to one container. */
export function customFieldsForContainer(state: AppState, container: Container | null): CustomField[] {
	if (!container) return [];
	const ids = container.customFieldIds ?? [];
	if (ids.length === 0) return [];
	const byId = new Map(state.customFields.map((f) => [f.id, f]));
	const out: CustomField[] = [];
	for (const id of ids) {
		const def = byId.get(id);
		if (def) out.push(def);
	}
	return out;
}

/** Resolve all custom fields to render for a task: container's + any saved values. */
export function customFieldsForTask(state: AppState, task: Task, container: Container | null): CustomField[] {
	const attached = customFieldsForContainer(state, container);
	const seen = new Set(attached.map((f) => f.id));
	const out = [...attached];
	const values = task.customFields ?? {};
	for (const field of state.customFields) {
		if (seen.has(field.id)) continue;
		const v = values[String(field.id)];
		if (v !== undefined && v !== null && v !== '') {
			seen.add(field.id);
			out.push(field);
		}
	}
	return out;
}

export const customFieldActions = {
	async refresh(): Promise<void> {
		try {
			const list = await customFieldsAPI.list();
			appStore.update((s) => ({ ...s, customFields: list.slice().sort(byPosition) }));
		} catch {
			/* ignore background refresh failure */
		}
	},

	async create(input: CustomFieldCreate): Promise<CustomField | null> {
		if (isOffline()) {
			fail('Connect to the internet to create a custom field.');
			return null;
		}
		try {
			const created = await customFieldsAPI.create(input);
			appStore.update((s) => ({
				...s,
				customFields: [...s.customFields, created].sort(byPosition)
			}));
			notify(`Custom field “${created.name}” created.`);
			return created;
		} catch (err) {
			fail(errorMessage(err, 'Could not create the custom field.'));
			return null;
		}
	},

	async update(id: number, patch: CustomFieldUpdate): Promise<CustomField | null> {
		if (isOffline()) {
			fail('Connect to the internet to update a custom field.');
			return null;
		}
		try {
			const saved = await customFieldsAPI.update(id, patch);
			appStore.update((s) => ({
				...s,
				customFields: s.customFields.map((f) => (f.id === id ? saved : f)).sort(byPosition),
				// If a field flipped to private, detach it locally from family containers.
				containers:
					saved.visibility === 'private'
						? s.containers.map((c) =>
								c.visibility === 'family'
									? { ...c, customFieldIds: (c.customFieldIds ?? []).filter((fid) => fid !== id) }
									: c
							)
						: s.containers
			}));
			notify(`Updated “${saved.name}”.`);
			return saved;
		} catch (err) {
			fail(errorMessage(err, 'Could not update the custom field.'));
			return null;
		}
	},

	async remove(id: number): Promise<void> {
		if (isOffline()) {
			fail('Connect to the internet to delete a custom field.');
			return;
		}
		const prev = get(appStore).customFields.find((f) => f.id === id);
		const idKey = String(id);
		try {
			await customFieldsAPI.remove(id);
			appStore.update((s) => ({
				...s,
				customFields: s.customFields.filter((f) => f.id !== id),
				containers: s.containers.map((c) => ({
					...c,
					customFieldIds: (c.customFieldIds ?? []).filter((fid) => fid !== id)
				})),
				tasks: s.tasks.map((t) => {
					if (!t.customFields || !(idKey in t.customFields)) return t;
					const next = { ...t.customFields };
					delete next[idKey];
					return { ...t, customFields: next };
				})
			}));
			notify(prev ? `Deleted “${prev.name}”.` : 'Custom field deleted.');
		} catch (err) {
			fail(errorMessage(err, 'Could not delete the custom field.'));
		}
	}
};

// ---------------------------------------------------------------------------
// Template-driven app-store updates
// ---------------------------------------------------------------------------

/**
 * Actions that keep the workspace in step with the template flows: adopt a
 * freshly instantiated container, record a container↔template link, and keep
 * the sidebar's template count honest — all without a full bootstrap reload.
 */
export const appActions = {
	/**
	 * Insert a newly instantiated container and its tasks into the store, then
	 * open it. Idempotent per `(kind, id)` so a re-run never duplicates rows.
	 */
	adoptInstantiatedContainer(res: InstantiateTemplateResponse): Container {
		const container: Container = {
			...res.container,
			kind: res.kind,
			sourceTemplateId: res.container.sourceTemplateId ?? null
		};
		const tasks: Task[] = (res.tasks ?? []).map((t) =>
			withCounts({ ...t }, (t.subtasks ?? []).slice().sort(byPosition))
		);
		const belongs = (t: Task): boolean =>
			container.kind === 'project' ? t.projectId === container.id : t.listId === container.id;
		appStore.update((s) => ({
			...s,
			containers: [
				...s.containers.filter((c) => !(c.kind === container.kind && c.id === container.id)),
				container
			],
			tasks: [...s.tasks.filter((t) => !belongs(t)), ...tasks]
		}));
		// If the template created/attached custom fields we haven't loaded yet, refresh them.
		const known = new Set(get(appStore).customFields.map((f) => f.id));
		if ((container.customFieldIds ?? []).some((id) => !known.has(id))) {
			void customFieldActions.refresh();
		}
		uiActions.selectContainer(container.kind, container.id, container.defaultView);
		return container;
	},

	/** Point a container at the custom template it was saved from. */
	setContainerSourceTemplate(
		kind: Container['kind'],
		id: number,
		sourceTemplateId: number | null
	): void {
		appStore.update((s) => ({
			...s,
			containers: s.containers.map((c) =>
				c.kind === kind && c.id === id ? { ...c, sourceTemplateId } : c
			)
		}));
	},

	/** Nudge the family's visible custom-template count (after create/delete). */
	bumpTemplateCount(delta = 1): void {
		appStore.update((s) => ({
			...s,
			family: s.family
				? {
						...s.family,
						templateCount: Math.max(0, (s.family.templateCount ?? 0) + delta)
					}
				: s.family
		}));
	}
};

// ---------------------------------------------------------------------------
// Bootstrap-on-auth
// ---------------------------------------------------------------------------

export function resetApp(): void {
	appStore.set({ ...initialState });
	resetCalendar();
}
