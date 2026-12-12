// The CribList data model shared by the API client, the stores, and the UI.
// Mirrors the server's camelCase REST shapes one-to-one (see
// api/src/workspace-core.ts).

export type Visibility = 'private' | 'family';

/** A container is either a Wunderlist "list" or a Trello "project". */
export type ContainerKind = 'list' | 'project';

/** The default view a container opens in. Lists default to `list`, projects to `board`. */
export type ViewMode = 'list' | 'board';

export type Priority = 'low' | 'normal' | 'high' | 'urgent';

/** A persisted container (list/project) ordering. `manual` is the position order. */
export type SortMode = 'manual' | 'label' | 'due' | 'priority' | 'alpha';

/**
 * Supported value types for user-defined custom task fields.
 * Users create custom fields in Settings (e.g. Cost [currency], Store [text],
 * Product Link [url], Wrapped [checkbox]) and attach them per project/list.
 */
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'currency', 'url', 'date', 'checkbox'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];
export type CustomFieldValue = string | number | boolean | null;
export type CustomFieldValues = Record<string, CustomFieldValue>;

export const CUSTOM_FIELD_TYPE_LABEL: Record<CustomFieldType, string> = {
	text: 'Text',
	number: 'Number',
	currency: 'Currency ($)',
	url: 'Link (URL)',
	date: 'Date',
	checkbox: 'Checkbox'
};

export interface CustomField {
	id: number;
	key: string;
	name: string;
	fieldType: CustomFieldType;
	visibility: Visibility;
	ownerUserId: string;
	position: number;
	createdAt?: string | null;
	updatedAt?: string | null;
}

/**
 * The semantic role of a Kanban column. `done` marks a completion lane (e.g.
 * Purchased); `rejected` marks a lane that never completes a card (e.g.
 * Rejected); `default` falls back to the column title.
 */
export type ColumnRole = 'default' | 'done' | 'rejected';

export type SmartView = 'my_day' | 'starred' | 'inbox' | 'assigned' | 'upcoming';

export interface User {
	id: string;
	email: string;
	firstName: string;
	lastName: string;
	/** True for the single platform administrator of this instance. */
	isPlatformAdmin?: boolean;
	emailVerified?: boolean;
}

export interface Family {
	id: string;
	name?: string;
	code?: string;
	role?: string;
	memberCount?: number;
	/** Days a deleted project/list stays recoverable. Defaults to 7. */
	trashRetentionDays?: number;
	/** Deleted projects + lists visible to this account, for the sidebar badge. */
	trashCount?: number;
	/** Custom templates visible to this account, for the sidebar badge. */
	templateCount?: number;
	/** The household's IANA timezone (see `GET /api/v1/bootstrap`). */
	timezone?: string;
	/** The household weather location name, or null when unset. */
	weatherLocationName?: string | null;
	weatherLatitude?: number | null;
	weatherLongitude?: number | null;
	/** The household's preferred temperature unit for the weather briefing. */
	temperatureUnit?: TemperatureUnit;
	/** True once a full weather location is configured for the household. */
	weatherConfigured?: boolean;
}

export interface TrashItem {
	kind: ContainerKind;
	id: number;
	title: string;
	visibility: Visibility;
	ownerUserId: string;
	projectId: number | null;
	icon: string | null;
	color: string | null;
	deletedAt: string;
	purgeAt: string;
	daysRemaining: number;
	taskCount: number;
	deletedByUserId: string | null;
	deletedByName: string | null;
}

export interface ArchivedItem {
	kind: ContainerKind;
	id: number;
	title: string;
	visibility: Visibility;
	ownerUserId: string;
	projectId: number | null;
	icon: string | null;
	color: string | null;
	archivedAt: string;
	taskCount: number;
}

/** The kind of thing an activity event is about. */
export type ActivityEntityType =
	| 'project'
	| 'list'
	| 'column'
	| 'task'
	| 'subtask'
	| 'member'
	| 'invitation'
	| 'household'
	| 'family'
	| 'template'
	| 'calendar';

/** One entry in the family activity stream (see `api/src/activity.ts`). */
export interface ActivityEvent {
	id: number;
	actorUserId: string;
	actorName: string;
	/** A dotted verb, e.g. `task.completed`, `project.archived`. */
	action: string;
	entityType: ActivityEntityType;
	entityId: string | null;
	/** A verb phrase without the actor: "completed the task “Buy milk”". */
	summary: string;
	metadata: Record<string, unknown>;
	visibility: Visibility;
	createdAt: string;
}

export interface ActivityPage {
	events: ActivityEvent[];
	/** The id to pass as `before` for the next page, or null at the end. */
	nextCursor: number | null;
	hasMore: boolean;
}

// ---------------------------------------------------------------------------
// Calendar sync (Phase 1) — inbound ICS feeds, outbound tokens, unified range.
// Mirrors api/src/calendar-sync.ts and api/src/calendar-tokens.ts.
// ---------------------------------------------------------------------------

/** How much of an inbound feed is shared with other household members. */
export type CalendarShareMode = 'private' | 'busy_only' | 'family';

/** Which tasks an outbound subscription link exports. */
export type CalendarTokenScope = 'all' | 'family' | 'assigned';

/** A pending one of these is a secret subscription link the user can revoke. */
export interface CalendarTokenSummary {
	id: string;
	name: string | null;
	scope: CalendarTokenScope;
	includeCompleted: boolean;
	/** First few characters of the plaintext, safe to display in a listing. */
	tokenPrefix: string;
	createdAt: string;
	lastUsedAt: string | null;
}

/** One connected external calendar. `url` is a bearer secret: owner-only. */
export interface CalendarFeedView {
	id: number;
	ownerUserId: string;
	ownerName: string;
	ownerColor: string | null;
	name: string;
	/** Only ever non-null for the feed's owner. */
	url: string | null;
	color: string | null;
	shareMode: CalendarShareMode;
	enabled: boolean;
	lastSyncedAt: string | null;
	lastError: string | null;
	consecutiveErrors: number;
	isOwner: boolean;
	createdAt: string | null;
	updatedAt: string | null;
}

/** One expanded occurrence from a connected feed, privacy-filtered by the API. */
export interface CalendarEventItem {
	id: number;
	feedId: number;
	feedName: string;
	feedColor: string | null;
	ownerUserId: string;
	ownerName: string;
	ownerColor: string | null;
	uid: string;
	title: string;
	location: string | null;
	description: string | null;
	startsAt: string;
	endsAt: string;
	startDate: string;
	endDate: string;
	allDay: boolean;
	status: string;
	/** False for a `TRANSP:TRANSPARENT` event (does not block free time). */
	busy: boolean;
	/** True when a non-owner sees a `busy_only` feed: title/location are hidden. */
	redacted: boolean;
}

/** A CribList task with a due date, as returned in the unified range. */
export interface CalendarTaskItem {
	id: number;
	title: string;
	dueDate: string;
	completed: boolean;
	priority: Priority;
	visibility: Visibility;
	ownerUserId: string;
	assignedToUserId: string | null;
	listId: number | null;
	projectId: number | null;
	containerTitle: string | null;
}

/** Per-day busy/event/task counts and the members contributing busy events. */
export interface DayAvailability {
	busyCount: number;
	eventCount: number;
	taskCount: number;
	busyMembers: Array<{ userId: string; name: string; color: string | null; count: number }>;
}

/** The unified calendar read: feed metadata, events, due tasks, and availability. */
export interface CalendarRangeResponse {
	from: string;
	to: string;
	timezone: string;
	feeds: CalendarFeedView[];
	events: CalendarEventItem[];
	tasks: CalendarTaskItem[];
	availability: Record<string, DayAvailability>;
}

// ---------------------------------------------------------------------------
// Weather — the My Day briefing + weather-aware Day Planner
// (see api/src/weather.ts and api/src/routes/weather.ts)
// ---------------------------------------------------------------------------

/** The household's preferred temperature unit. */
export type TemperatureUnit = 'fahrenheit' | 'celsius';

/**
 * How the current weather should bias the Day Planner:
 *   - `outdoor_friendly` — clear, mild, dry
 *   - `indoor_preferred` — wet, snowy, foggy, or extreme
 *   - `neutral`          — overcast or otherwise unremarkable
 */
export type WeatherPlannerCategory = 'outdoor_friendly' | 'indoor_preferred' | 'neutral';

export interface WeatherLocation {
	name: string;
	latitude: number;
	longitude: number;
}

export interface WeatherCurrent {
	temperature: number;
	apparentTemperature: number | null;
	high: number | null;
	low: number | null;
	/** Today's maximum chance of precipitation, 0–100, or null. */
	precipitationProbability: number | null;
	weatherCode: number;
	condition: string;
	category: WeatherPlannerCategory;
	isDay: boolean;
}

export interface WeatherResponse {
	configured: boolean;
	location: WeatherLocation | null;
	temperatureUnit: TemperatureUnit;
	current: WeatherCurrent | null;
	fetchedAt: string | null;
	error: string | null;
}

/** One candidate from the place-name search. */
export interface WeatherLocationOption {
	name: string;
	admin1: string | null;
	country: string | null;
	latitude: number;
	longitude: number;
}

export interface Member {
	id: number;
	name: string;
	memberType?: string | null;
	email?: string | null;
	avatar?: string | null;
	color?: string | null;
	/** The account behind this member, when they have signed in. */
	userId?: string | null;
	role?: string | null;
	hasAccount?: boolean;
}

export interface Column {
	id: number;
	listId: number | null;
	projectId: number | null;
	title: string;
	color?: string | null;
	wipLimit?: number | null;
	/** The lane's semantic role (see `ColumnRole`). */
	role?: ColumnRole;
	position: number;
	createdAt?: string | null;
	/** Set only on optimistic rows that have not reached the server yet. */
	_pending?: boolean;
}

export interface Subtask {
	id: number;
	taskId: number;
	title: string;
	completed: boolean;
	position: number;
	createdAt?: string | null;
	_pending?: boolean;
}

/** One entry in a task's append-only feedback / decision thread. */
export interface TaskComment {
	id: number;
	taskId: number;
	authorUserId: string | null;
	authorName: string | null;
	authorKind: 'user' | 'agent';
	body: string;
	transition: string | null;
	createdAt: string | null;
	/** Set only on optimistic rows that have not reached the server yet. */
	_pending?: boolean;
}

/** A candidate option in the type-ahead label combobox. */
export interface LabelOption {
	/** Canonical label text (used for facet parsing and the default color). */
	label: string;
	/** The value passed to onSelect; defaults to `label`. */
	value?: string;
	/** Optional dot class override; defaults to the label's hashed color. */
	dot?: string;
	count?: number;
}

export interface Task {
	id: number;
	/** The list this task lives in; null for a project-only or Inbox task. */
	listId: number | null;
	/** The project this task's board belongs to; null for a plain list. */
	projectId: number | null;
	columnId: number | null;
	title: string;
	notes: string | null;
	visibility: Visibility;
	ownerUserId: string;
	/** A `users.id`, matched against a member's `userId`. */
	assignedToUserId: string | null;
	priority: Priority;
	starred: boolean;
	/** ISO date (YYYY-MM-DD) the task was added to My Day; null when not. */
	myDayDate: string | null;
	/** ISO date (YYYY-MM-DD) or null. */
	dueDate: string | null;
	recurrenceRule: string | null;
	labels: string[];
	/** Custom field values keyed by stringified `custom_fields.id`. */
	customFields?: CustomFieldValues;
	completed: boolean;
	completedAt: string | null;
	completedByUserId: string | null;
	position: number;
	createdAt: string | null;
	updatedAt: string | null;
	subtasks: Subtask[];
	subtaskCount: number;
	completedSubtaskCount: number;
	/** Number of feedback comments on the task (from the bootstrap snapshot). */
	commentCount?: number;
	/** The most recent feedback comment, or null (from the bootstrap snapshot). */
	latestComment?: TaskComment | null;
	// ---------------------------------------------------------------------
	// Guest claims on a publicly shared list (see api/src/routes/wishlists.ts)
	// ---------------------------------------------------------------------
	claimedAt?: string | null;
	claimedByName?: string | null;
	claimedNote?: string | null;
	/** Optimistic rows render dimmed until the server confirms them. */
	_pending?: boolean;
}

export interface Container {
	id: number;
	kind: ContainerKind;
	title: string;
	description: string | null;
	icon: string | null;
	color: string | null;
	visibility: Visibility;
	defaultView: ViewMode;
	/** The persisted ordering everyone in the household sees. */
	sortMode: SortMode;
	/** Custom field IDs enabled on this container (see `appStore.customFields`). */
	customFieldIds?: number[];
	/** For lists nested inside a project; null for a top-level list. */
	projectId: number | null;
	ownerUserId: string;
	position: number;
	columns: Column[];
	createdAt?: string | null;
	updatedAt?: string | null;
	/** Set when the container sits in the trash. */
	deletedAt?: string | null;
	/** Set when the container is archived but not deleted. */
	archivedAt?: string | null;
	/** The custom template this container was instantiated from, or null. */
	sourceTemplateId?: number | null;
	// ---------------------------------------------------------------------
	// Public wishlist / registry sharing (lists only; see api/src/routes/wishlists.ts)
	// ---------------------------------------------------------------------
	/** True while a public `/w/:token` link is live. The UI keys its Public indicators off this. */
	isPublic?: boolean;
	/** The full share token (only present while public). */
	publicShareToken?: string | null;
	/** Whether guests may claim ("I got this") items. */
	publicAllowClaims?: boolean;
	/** Surprise mode: hide claim badges from the owner until they reveal them. */
	publicHideClaims?: boolean;
	publicSharedAt?: string | null;
	_pending?: boolean;
}

export interface Counts {
	inbox: number;
	myDay: number;
	starred: number;
	assignedToMe: number;
	upcoming: number;
	completed: number;
}

// ---------------------------------------------------------------------------
// Public wishlist / registry guest view (see api/src/routes/wishlists.ts)
// A sanitized, unauthenticated payload: no internal user ids, emails, or
// custom fields that are not attached to the list.
// ---------------------------------------------------------------------------

export interface WishlistPublicCustomField {
	id: number;
	key: string;
	name: string;
	fieldType: CustomFieldType;
}

export interface WishlistPublicColumn {
	id: number;
	title: string;
	role: ColumnRole;
	position: number;
}

export interface WishlistPublicTask {
	id: number;
	title: string;
	notes: string | null;
	priority: Priority;
	dueDate: string | null;
	labels: string[];
	columnId: number | null;
	position: number;
	completed: boolean;
	customFields: CustomFieldValues;
	subtasks: Subtask[];
	claimed: boolean;
	claimedAt: string | null;
	claimedByName: string | null;
	/** True when the caller holds this claim's secret (its own claim). */
	claimedByMe: boolean;
	/** Only returned to the guest who holds the claim's secret. */
	claimedNote: string | null;
}

export interface WishlistPublic {
	title: string;
	description: string | null;
	icon: string | null;
	color: string | null;
	ownerFirstName: string | null;
	allowClaims: boolean;
	hideClaims: boolean;
	sharedAt: string | null;
	columns: WishlistPublicColumn[];
	customFields: WishlistPublicCustomField[];
	availableCount: number;
	claimedCount: number;
	tasks: WishlistPublicTask[];
}

export interface WishlistPublicResponse {
	wishlist: WishlistPublic;
}

export const DEFAULT_LIST_COLUMNS = ['To Do', 'Doing', 'Done'] as const;
export const DEFAULT_PROJECT_COLUMNS = ['To Do', 'In Progress', 'Blocked', 'Done'] as const;

export function initialsOf(name: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (parts.length === 0) return '?';
	if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
	return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Today as YYYY-MM-DD in the browser's local timezone. */
export function todayIso(): string {
	const d = new Date();
	return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

let tempCounter = 0;
/** A stable, negative id for optimistic rows created before the server replies. */
export function localId(): number {
	tempCounter += 1;
	return -(Math.floor(Math.random() * 1_000_000) * 1_000_000 + tempCounter);
}

// ---------------------------------------------------------------------------
// Reusable List & Project templates (see api/src/templates.ts)
//
// A template captures a workflow once — columns, tasks, subtasks, notes,
// labels, priorities, view/sort defaults — so a household can stamp it out
// again and again. Two tiers share one shape: code-defined built-in gallery
// templates (`isBuiltIn: true`, id `builtin:<slug>`) and custom templates that
// live in the family database (id is the numeric row as a string).
// ---------------------------------------------------------------------------

/** A column definition inside a template blueprint. */
export interface TemplateColumn {
	title: string;
	color?: string | null;
	wipLimit?: number | null;
	/** The lane's semantic role; `default` when omitted. */
	role?: ColumnRole;
	position?: number;
}

/** A subtask definition inside a template task. */
export interface TemplateSubtask {
	title: string;
	position?: number;
}

export interface TemplateCustomField {
	key: string;
	name: string;
	fieldType: CustomFieldType;
}

/** A task definition inside a template blueprint. */
export interface TemplateTask {
	title: string;
	notes?: string | null;
	priority: Priority;
	labels: string[];
	/** Portable custom field values keyed by field `key`. */
	customFields?: CustomFieldValues;
	/** The index of the blueprint column this task lands in, or null. */
	columnIndex?: number | null;
	/** Due date relative to the instantiation anchor (e.g. `+7d`), or null. */
	dueOffsetDays?: number | null;
	subtasks: TemplateSubtask[];
}

/** The columns + tasks a template stamps out. */
export interface TemplateBlueprint {
	columns: TemplateColumn[];
	tasks: TemplateTask[];
	customFields?: TemplateCustomField[];
}

/** A built-in gallery or custom template, in one canonical camelCase shape. */
export interface TemplateRecord {
	/** `builtin:<slug>` for a gallery template, the numeric id as a string otherwise. */
	id: string;
	isBuiltIn: boolean;
	title: string;
	description: string | null;
	category: string | null;
	kind: ContainerKind;
	icon: string | null;
	color: string | null;
	visibility: Visibility;
	ownerUserId: string | null;
	defaultView: ViewMode;
	sortMode: SortMode;
	sourceBuiltinId: string | null;
	position: number;
	blueprint: TemplateBlueprint;
	taskCount: number;
	subtaskCount: number;
	createdAt: string | null;
	updatedAt: string | null;
}

/** The summary of how a container differs from a template's blueprint. */
export interface TemplateDiff {
	added: number;
	removed: number;
	updated: number;
	totalTasks: number;
	addedTitles: string[];
	removedTitles: string[];
	updatedTitles: string[];
}

export interface TemplatesListResponse {
	builtIn: TemplateRecord[];
	custom: TemplateRecord[];
	categories: string[];
}

/** The container + tasks a template instantiation produced. */
export interface InstantiateTemplateResponse {
	kind: ContainerKind;
	container: Container;
	tasks: Task[];
}

export interface SyncTemplateResponse {
	diff: TemplateDiff;
	template: TemplateRecord;
	dryRun: boolean;
}

// ---------------------------------------------------------------------------
// Email notification digests (see api/src/notifications.ts)
// ---------------------------------------------------------------------------

/** Which of the caller's visible tasks a digest includes. */
export type NotificationScope = 'all' | 'assigned_or_private' | 'assigned' | 'family';

export type DigestCadence = 'daily' | 'weekly';

export interface NotificationPreferences {
	userId: string;
	dailyEnabled: boolean;
	weeklyEnabled: boolean;
	/** 0..23, evaluated in the household timezone. */
	deliveryHour: number;
	/** 0..6, 0 = Sunday. */
	weeklyDay: number;
	scope: NotificationScope;
	approachingDays: number;
	includeOverdue: boolean;
	includeApproaching: boolean;
	includeStarredMyDay: boolean;
	includeWeeklySummary: boolean;
	skipWhenEmpty: boolean;
	lastDailySentDate: string | null;
	lastWeeklySentDate: string | null;
	lastSentAt: string | null;
	lastError: string | null;
	createdAt: string | null;
	updatedAt: string | null;
}

export interface NotificationPreferencesResponse {
	preferences: NotificationPreferences;
	timezone: string;
	smtpConfigured: boolean;
}

export interface DigestTestResponse {
	message: string;
	counts: {
		overdue: number;
		dueToday: number;
		approaching: number;
		starredMyDay: number;
		total: number;
	};
}
