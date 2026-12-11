// src/lib/my-day-planner.ts — the pure engine behind the My Day briefing and
// the smart Day Planner.
//
// Nothing here touches the network, the DOM, or a Svelte store: it takes the
// current tasks, containers, today's calendar summary and the current weather,
// and returns a ranked list of suggestions with a plain reason badge. That
// keeps the ranking rule testable and keeps the component a thin renderer.
//
// The planner deliberately reaches for tasks that are NOT yet in My Day:
//   - due-today and overdue open tasks, so nothing slips;
//   - undated tasks, which is where most of a household's backlog lives;
// and biases them by the weather (outdoor tasks on a nice day, indoor tasks on
// a wet one) and by how busy the calendar is (quick wins on a packed day,
// deeper project work when the day is wide open).
import type {
	CalendarEventItem,
	Container,
	Task,
	WeatherPlannerCategory
} from './types';
import { isRejectedColumn } from './format';

// ---------------------------------------------------------------------------
// Calendar summary
// ---------------------------------------------------------------------------

export interface CalendarDaySummary {
	total: number;
	allDayCount: number;
	timedCount: number;
	busyCount: number;
	/** The next timed event still to come today, or null. */
	nextEvent: CalendarEventItem | null;
	busyLevel: 'open' | 'moderate' | 'busy';
}

/**
 * Summarize today's events: how many, all-day vs. timed, how many block time,
 * and the next timed event. `busyCount >= 3` reads as a packed day, 0 as wide
 * open, anything between as moderate.
 */
export function summarizeCalendar(
	events: CalendarEventItem[],
	now: Date = new Date()
): CalendarDaySummary {
	let allDayCount = 0;
	let busyCount = 0;
	let nextEvent: CalendarEventItem | null = null;
	const nowMs = now.getTime();

	for (const event of events) {
		if (event.allDay) allDayCount += 1;
		if (event.busy) busyCount += 1;
		if (event.allDay) continue;
		const startMs = new Date(event.startsAt).getTime();
		if (Number.isNaN(startMs) || startMs < nowMs) continue;
		if (!nextEvent || new Date(nextEvent.startsAt).getTime() > startMs) nextEvent = event;
	}

	const total = events.length;
	const busyLevel: CalendarDaySummary['busyLevel'] =
		busyCount >= 3 ? 'busy' : busyCount === 0 ? 'open' : 'moderate';

	return {
		total,
		allDayCount,
		timedCount: total - allDayCount,
		busyCount,
		nextEvent,
		busyLevel
	};
}

// ---------------------------------------------------------------------------
// Task suggestions
// ---------------------------------------------------------------------------

export type PlannerReasonKind =
	| 'overdue'
	| 'due_today'
	| 'weather_outdoor'
	| 'weather_indoor'
	| 'assigned'
	| 'starred'
	| 'priority'
	| 'in_progress'
	| 'backlog';

export interface PlannerSuggestion {
	task: Task;
	score: number;
	/** The badge text, e.g. "Overdue" or "Nice weather · Outdoor / Errand". */
	reason: string;
	reasonKind: PlannerReasonKind;
	/** The task's list/project title, or null for the Inbox. */
	containerTitle: string | null;
}

export interface PlannerWeather {
	category: WeatherPlannerCategory;
	condition: string;
	temperature: number;
}

export interface PlannerInput {
	tasks: Task[];
	containers: Container[];
	/** Today as YYYY-MM-DD (browser-local), matching `Task.myDayDate`. */
	today: string;
	currentUserId?: string | null;
	weather?: PlannerWeather | null;
	calendar?: Pick<CalendarDaySummary, 'busyLevel'> | null;
	/** Task ids the user dismissed for today. */
	dismissed?: Iterable<number>;
	/** Cap on the number of suggestions returned (default 8). */
	limit?: number;
}

/** Words that hint a task is best done outdoors, on a nice day. */
const OUTDOOR_HINTS = [
	'outdoor',
	'outside',
	'errand',
	'yard',
	'garden',
	'mow',
	'rake',
	'grocer',
	'shop',
	'store',
	'market',
	'walk',
	'hike',
	'park',
	'run',
	'bike',
	'patio',
	'grill',
	'barbecue',
	'plant',
	'mulch',
	'leaves',
	'wash the car',
	'car wash'
];

/** Words that hint a task is best done indoors, on a wet or extreme day. */
const INDOOR_HINTS = [
	'clean',
	'tidy',
	'organi',
	'laundry',
	'cook',
	'bake',
	'kitchen',
	'desk',
	'paperwork',
	'file',
	'budget',
	'read',
	'repair',
	'fix',
	'indoor',
	'sort',
	'vacuum',
	'closet',
	'garage',
	'dishes',
	'dust',
	'mop',
	'fold',
	'iron',
	'bill',
	'computer',
	'study',
	'homework',
	'paint'
];

function taskText(task: Task): string {
	return `${task.title} ${task.notes ?? ''} ${(task.labels ?? []).join(' ')}`.toLowerCase();
}

function matchesAny(text: string, hints: string[]): boolean {
	return hints.some((hint) => text.includes(hint));
}

function containerFor(task: Task, containers: Container[]): Container | null {
	if (task.listId !== null) {
		const list = containers.find((c) => c.kind === 'list' && c.id === task.listId);
		if (list) return list;
	}
	if (task.projectId !== null) {
		return containers.find((c) => c.kind === 'project' && c.id === task.projectId) ?? null;
	}
	return null;
}

function columnFor(task: Task, container: Container | null) {
	if (!container || task.columnId === null) return null;
	return container.columns?.find((c) => c.id === task.columnId) ?? null;
}

function isRejected(task: Task, container: Container | null): boolean {
	const column = columnFor(task, container);
	return column ? isRejectedColumn(column) : false;
}

function isInProgress(task: Task, container: Container | null): boolean {
	const column = columnFor(task, container);
	if (!column) return false;
	return /progress|doing/i.test(column.title);
}

interface ScoredReason {
	kind: PlannerReasonKind;
	score: number;
	label: string;
}

/**
 * Rank the open tasks that are not already in My Day into a short list of
 * suggestions, each tagged with the single strongest reason to do it now.
 */
export function planMyDay(input: PlannerInput): PlannerSuggestion[] {
	const {
		tasks,
		containers,
		today,
		currentUserId = null,
		weather = null,
		calendar = null,
		limit = 8
	} = input;
	const dismissed = new Set<number>(input.dismissed ?? []);

	const suggestions: PlannerSuggestion[] = [];

	for (const task of tasks) {
		if (task.completed) continue;
		if (task.myDayDate === today) continue;
		if (dismissed.has(task.id)) continue;

		const container = containerFor(task, containers);
		if (isRejected(task, container)) continue;

		const reasons: ScoredReason[] = [];

		if (task.dueDate && task.dueDate < today) {
			reasons.push({ kind: 'overdue', score: 1000, label: 'Overdue' });
		} else if (task.dueDate === today) {
			reasons.push({ kind: 'due_today', score: 900, label: 'Due today' });
		}

		if (weather) {
			const text = taskText(task);
			if (weather.category === 'outdoor_friendly' && matchesAny(text, OUTDOOR_HINTS)) {
				reasons.push({ kind: 'weather_outdoor', score: 700, label: 'Nice weather · Outdoor / Errand' });
			}
			if (weather.category === 'indoor_preferred' && matchesAny(text, INDOOR_HINTS)) {
				reasons.push({ kind: 'weather_indoor', score: 700, label: 'Cozy indoor pick' });
			}
		}

		if (task.priority === 'urgent') {
			reasons.push({ kind: 'priority', score: 660, label: 'Urgent priority' });
		} else if (task.priority === 'high') {
			reasons.push({ kind: 'priority', score: 640, label: 'High priority' });
		}
		if (currentUserId && task.assignedToUserId === currentUserId) {
			reasons.push({ kind: 'assigned', score: 620, label: 'Assigned to you' });
		}
		if (task.starred) {
			reasons.push({ kind: 'starred', score: 580, label: 'Starred' });
		}
		if (isInProgress(task, container)) {
			reasons.push({ kind: 'in_progress', score: 500, label: 'In progress' });
		}

		if (reasons.length === 0) {
			const title = container ? container.title : 'Inbox';
			reasons.push({ kind: 'backlog', score: 100, label: `No due date · ${title}` });
		}

		const best = reasons.reduce((a, b) => (b.score > a.score ? b : a));
		let score = best.score;

		// Calendar-capacity awareness: quick wins rise on a packed day, deeper
		// project work rises when the day is wide open.
		if (calendar?.busyLevel === 'busy') {
			const lightweight = (task.subtasks?.length ?? task.subtaskCount ?? 0) === 0;
			score += lightweight ? 40 : -20;
		} else if (calendar?.busyLevel === 'open') {
			const deep = task.projectId !== null && (task.subtasks?.length ?? 0) > 0;
			if (deep) score += 40;
		}

		suggestions.push({
			task,
			score,
			reason: best.label,
			reasonKind: best.kind,
			containerTitle: container ? container.title : null
		});
	}

	suggestions.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		const ad = a.task.dueDate ?? '9999-12-31';
		const bd = b.task.dueDate ?? '9999-12-31';
		if (ad !== bd) return ad < bd ? -1 : 1;
		if (a.task.position !== b.task.position) return a.task.position - b.task.position;
		return a.task.id - b.task.id;
	});

	return suggestions.slice(0, Math.max(0, limit));
}

/**
 * The planner starts expanded on a light day and collapses once My Day already
 * has a few things in it, so it never fights the tasks the person chose.
 */
export function shouldExpandPlanner(activeMyDayCount: number): boolean {
	return activeMyDayCount < 3;
}
