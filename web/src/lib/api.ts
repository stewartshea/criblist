// src/lib/api.ts — the CribList API client plus the offline outbox.
//
// One axios instance carries the bearer token and turns a genuinely-expired
// 401 into a single `criblist:unauthorized` event. The domain wrappers below
// are the only place the rest of the app talks to `/api/v1/*`.
//
// The outbox parks optimistic task / subtask writes in localStorage
// (`criblist.outbox`) while offline and replays them, in order, when the
// connection returns. Client-generated (negative) ids are remapped to the
// server's ids on replay so an update queued offline still lands on the right
// row, and a create-then-complete pair replays as create-then-update.
import axios, { type AxiosInstance } from 'axios';
import { browser } from '$app/environment';
import { writable } from 'svelte/store';
import type {
	ActivityEntityType,
	ActivityPage,
	ArchivedItem,
	CalendarFeedView,
	CalendarRangeResponse,
	CalendarShareMode,
	CalendarTokenScope,
	CalendarTokenSummary,
	Column,
	Container,
	ContainerKind,
	CustomField,
	CustomFieldType,
	CustomFieldValues,
	DigestCadence,
	DigestTestResponse,
	Family,
	InstantiateTemplateResponse,
	Member,
	NotificationPreferences,
	NotificationPreferencesResponse,
	Priority,
	SortMode,
	Subtask,
	SyncTemplateResponse,
	Task,
	TaskComment,
	TemplateBlueprint,
	TemplateRecord,
	TemplatesListResponse,
	TemperatureUnit,
	TrashItem,
	User,
	ViewMode,
	Visibility,
	WeatherLocation,
	WeatherLocationOption,
	WeatherResponse,
	WishlistPublic,
	WishlistPublicTask
} from './types';

/** Fired after any successful non-GET mutation so views can refresh badges. */
export const DATA_CHANGED = 'criblist:data-changed';
/** Fired when a genuinely-expired token forces a sign-out. */
export const UNAUTHORIZED = 'criblist:unauthorized';

export const STORAGE_TOKEN_KEY = 'criblist.token';
export const OUTBOX_KEY = 'criblist.outbox';

// Same-origin (relative /api/v1); Vite proxies /api to the API. PUBLIC_ is the
// only env prefix exposed to the client (see vite.config.ts envPrefix).
const API_BASE_URL =
	browser && import.meta.env.PUBLIC_API_URL ? import.meta.env.PUBLIC_API_URL : '/api/v1';

export const api: AxiosInstance = axios.create({
	baseURL: API_BASE_URL,
	timeout: 15000,
	headers: { 'Content-Type': 'application/json' }
});

type JwtPayload = { userId?: string; exp?: number };

function decodeJwtPayload(token: string): JwtPayload | null {
	try {
		const parts = token.split('.');
		if (parts.length !== 3) return null;
		const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
		const json = decodeURIComponent(
			Array.prototype.map
				.call(atob(b64), (c: string) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
				.join('')
		);
		return JSON.parse(json);
	} catch {
		return null;
	}
}

function getToken(): string | null {
	if (!browser) return null;
	try {
		return localStorage.getItem(STORAGE_TOKEN_KEY);
	} catch {
		return null;
	}
}

export function isTokenExpired(token: string | null): boolean {
	if (!token) return false;
	try {
		const payload = decodeJwtPayload(token);
		if (!payload || !payload.exp) return false;
		return payload.exp * 1000 < Date.now();
	} catch {
		return false;
	}
}

export function tokenExpired(): boolean {
	return isTokenExpired(getToken());
}

api.interceptors.request.use((config) => {
	const token = getToken();
	if (token) config.headers.Authorization = `Bearer ${token}`;
	return config;
});

api.interceptors.response.use(
	(response) => {
		const method = (response.config.method || 'get').toLowerCase();
		const url = response.config.url || '';
		if (method !== 'get' && browser && !url.startsWith('/auth')) {
			window.dispatchEvent(new Event(DATA_CHANGED));
		}
		return response;
	},
	(error) => {
		const status = error?.response?.status;
		if (status === 401 && isTokenExpired(getToken())) {
			try {
				localStorage.removeItem(STORAGE_TOKEN_KEY);
			} catch {
				/* storage unavailable */
			}
			if (browser) window.dispatchEvent(new Event(UNAUTHORIZED));
		}
		return Promise.reject(error);
	}
);

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export interface AuthUser {
	id: string;
	email: string;
	firstName: string;
	lastName: string;
	emailVerified?: boolean;
	isPlatformAdmin?: boolean;
}

export interface AuthResponse {
	message?: string;
	/** Absent when the account must verify its email before signing in. */
	token: string;
	user: AuthUser;
	requiresEmailVerification?: boolean;
}

export interface MeResponse {
	user: AuthUser & { createdAt?: string };
	family: { id: string; name?: string; code?: string; role?: string };
}

export const authAPI = {
	register: (body: {
		email: string;
		password: string;
		firstName: string;
		lastName: string;
		next?: string;
	}) => api.post<AuthResponse>('/auth/register', body).then((r) => r.data),
	login: (body: { email: string; password: string }) =>
		api.post<AuthResponse>('/auth/login', body).then((r) => r.data),
	me: () => api.get<MeResponse>('/auth/me').then((r) => r.data),
	verifyEmail: (token: string) =>
		api.get<{ message: string }>('/auth/verify-email', { params: { token } }).then((r) => r.data),
	forgotPassword: (email: string) =>
		api.post<{ message: string }>('/auth/forgot-password', { email }).then((r) => r.data),
	resetPassword: (token: string, password: string) =>
		api.post<{ message: string }>('/auth/reset-password', { token, password }).then((r) => r.data)
};

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

export interface BootstrapResponse {
	user: (User & { emailVerified?: boolean }) | null;
	family: Family;
	members: Member[];
	customFields?: CustomField[];
	projects: RawContainer[];
	lists: RawContainer[];
	columns: Column[];
	tasks: Task[];
	counts: {
		inbox: number;
		myDay: number;
		starred: number;
		assignedToMe: number;
		upcoming: number;
		completed: number;
	};
}

type RawContainer = Omit<Container, 'kind'> & { description?: string | null };

export const bootstrapAPI = {
	get: () => api.get<BootstrapResponse>('/bootstrap').then((r) => r.data)
};

// ---------------------------------------------------------------------------
// Families
// ---------------------------------------------------------------------------

export interface Invitation {
	id: number;
	email: string;
	token: string;
	status: string;
	familyId?: string;
	createdAt?: string | null;
	acceptedAt?: string | null;
}

export interface InviteResponse {
	message: string;
	/** Whether the invitation was delivered by email (SMTP configured) or is link-only. */
	emailSent: boolean;
	/** The /join URL, always returned so the inviter can share it directly. */
	inviteUrl: string;
	invitation: Invitation;
}

export const familiesAPI = {
	get: () =>
		api
			.get<{ family: Family }>('/families')
			.then((r) => r.data.family),
	members: () => api.get<{ members: Member[] }>('/families/members').then((r) => r.data.members),
	invite: (email: string) =>
		api.post<InviteResponse>('/families/invitations', { email }).then((r) => r.data),
	invitations: () =>
		api.get<{ invitations: Invitation[] }>('/families/invitations').then((r) => r.data.invitations),
	revoke: (id: number) => api.delete(`/families/invitations/${id}`).then((r) => r.data),
	join: (familyId: string, token: string) =>
		api
			.post<{ message: string; familyId: string; token: string }>('/families/join', { familyId, token })
			.then((r) => r.data),
	/** The family's whole workspace as JSON (owner/admin get everything; a member gets what they can see). */
	exportData: (familyId: string) =>
		api.get<FamilyExport>(`/families/${familyId}/export`).then((r) => r.data),
	/** Replace the family's workspace from a previously exported JSON payload (owner/admin only). */
	restore: (familyId: string, payload: unknown) =>
		api.post<FamilyRestoreResult>(`/families/${familyId}/restore`, payload).then((r) => r.data)
};

export interface FamilyExportCounts {
	members: number;
	projects: number;
	lists: number;
	columns: number;
	tasks: number;
	subtasks: number;
	comments: number;
}

/** The JSON export/restore payload — see `api/src/family-export.ts`. */
export interface FamilyExport {
	format: string;
	version: number;
	/** `full` when an owner/admin exported, `visible` when scoped to the caller. */
	scope: 'full' | 'visible';
	exportedAt: string;
	family: { id: string; name: string | null };
	counts: FamilyExportCounts;
	members: unknown[];
	projects: unknown[];
	lists: unknown[];
	columns: unknown[];
	tasks: unknown[];
	comments: unknown[];
}

export interface FamilyRestoreResult {
	message: string;
	restored: FamilyExportCounts;
}

// ---------------------------------------------------------------------------
// Trash — deleted projects/lists, restore, purge, and the retention window
// ---------------------------------------------------------------------------

export interface TrashResponse {
	items: TrashItem[];
	archivedItems: ArchivedItem[];
	retentionDays: number;
	canManage: boolean;
}

export const trashAPI = {
	list: () =>
		api
			.get<TrashResponse>('/trash')
			.then((r) => r.data),
	restore: (kind: TrashItem['kind'], id: number) =>
		api.post<{ item: Container }>(`/trash/${kind}/${id}/restore`).then((r) => r.data.item),
	purge: (kind: TrashItem['kind'], id: number) =>
		api.delete(`/trash/${kind}/${id}`).then((r) => r.data),
	unarchive: (kind: ArchivedItem['kind'], id: number) =>
		kind === 'project'
			? projectsAPI.update(id, { archived: false })
			: listsAPI.update(id, { archived: false }),
	setRetention: (retentionDays: number) =>
		api
			.patch<{ retentionDays: number }>('/trash/settings', { retentionDays })
			.then((r) => r.data.retentionDays)
};

// ---------------------------------------------------------------------------
// Activity — the family's audit stream, newest first
// ---------------------------------------------------------------------------

export interface ActivityQuery {
	limit?: number;
	/** Keyset cursor: return events with an id strictly below this. */
	before?: number | null;
	entityType?: ActivityEntityType | null;
	action?: string | null;
	/** A `users.id`, to show one person's activity. */
	actor?: string | null;
}

export const activityAPI = {
	list: (query: ActivityQuery = {}) => {
		const params: Record<string, string> = {};
		if (query.limit) params.limit = String(query.limit);
		if (query.before) params.before = String(query.before);
		if (query.entityType) params.entityType = query.entityType;
		if (query.action) params.action = query.action;
		if (query.actor) params.actor = query.actor;
		return api.get<ActivityPage>('/activity', { params }).then((r) => r.data);
	}
};

// ---------------------------------------------------------------------------
// Calendar sync — inbound ICS feeds, outbound subscription tokens, and the
// unified calendar range (see api/src/routes/calendars.ts)
// ---------------------------------------------------------------------------

export interface CalendarTokenCreate {
	name?: string;
	scope?: CalendarTokenScope;
	includeCompleted?: boolean;
}

export interface CalendarTokenCreateResult {
	/** The one-time plaintext token (never recoverable afterwards). */
	token: string;
	/** The absolute ICS subscription URL derived from the token. */
	feedUrl: string;
	calendarToken: CalendarTokenSummary;
}

export interface CalendarFeedCreate {
	name: string;
	url: string;
	color?: string | null;
	shareMode?: CalendarShareMode;
}

export interface CalendarFeedUpdate {
	name?: string;
	url?: string;
	color?: string | null;
	shareMode?: CalendarShareMode;
	enabled?: boolean;
}

/** The result of one feed sync: how many events landed, or why it failed. */
export interface CalendarSyncResult {
	ok: boolean;
	/** True when the sync is still running in the background (won't block the request). */
	pending?: boolean;
	eventCount: number;
	error: string | null;
}

export interface CalendarFeedCreateResult {
	feed: CalendarFeedView;
	sync: CalendarSyncResult;
}

export interface CalendarFeedUpdateResult {
	feed: CalendarFeedView;
	/** Present only when the update changed the URL and triggered a re-sync. */
	sync?: CalendarSyncResult;
}

export interface CalendarFeedSyncResult {
	feed: CalendarFeedView;
	sync: CalendarSyncResult;
}

export interface CalendarSyncAllResult {
	synced: number;
	results: Array<{ id: number; ok: boolean; pending?: boolean; eventCount: number; error: string | null }>;
}

export const calendarsAPI = {
	listTokens: () =>
		api.get<{ tokens: CalendarTokenSummary[] }>('/calendars/tokens').then((r) => r.data.tokens),
	createToken: (body: CalendarTokenCreate = {}) =>
		api.post<CalendarTokenCreateResult>('/calendars/tokens', body).then((r) => r.data),
	revokeToken: (id: string) =>
		api.delete<{ message: string }>(`/calendars/tokens/${encodeURIComponent(id)}`).then((r) => r.data),
	feeds: () =>
		api
			.get<{ feeds: CalendarFeedView[]; timezone: string }>('/calendars/feeds')
			.then((r) => r.data),
	createFeed: (body: CalendarFeedCreate) =>
		api.post<CalendarFeedCreateResult>('/calendars/feeds', body).then((r) => r.data),
	updateFeed: (id: number, body: CalendarFeedUpdate) =>
		api.patch<CalendarFeedUpdateResult>(`/calendars/feeds/${id}`, body).then((r) => r.data),
	removeFeed: (id: number) =>
		api.delete<{ message: string }>(`/calendars/feeds/${id}`).then((r) => r.data),
	syncFeed: (id: number) =>
		api.post<CalendarFeedSyncResult>(`/calendars/feeds/${id}/sync`).then((r) => r.data),
	syncAll: () => api.post<CalendarSyncAllResult>('/calendars/sync').then((r) => r.data),
	events: (from: string, to: string) =>
		api
			.get<CalendarRangeResponse>('/calendars/events', { params: { from, to } })
			.then((r) => r.data),
	setTimezone: (timezone: string) =>
		api.patch<{ timezone: string }>('/calendars/settings', { timezone }).then((r) => r.data)
};

// ---------------------------------------------------------------------------
// Weather — the My Day briefing + weather-aware Day Planner
// (see api/src/routes/weather.ts)
// ---------------------------------------------------------------------------

export interface WeatherLocationUpdate {
	name: string;
	latitude: number;
	longitude: number;
	temperatureUnit?: TemperatureUnit;
}

export const weatherAPI = {
	/** The household location config plus the current/today forecast. */
	current: () => api.get<WeatherResponse>('/weather').then((r) => r.data),
	/** Search place names (Open-Meteo geocoding proxy). */
	searchLocations: (query: string) =>
		api
			.get<{ locations: WeatherLocationOption[] }>('/weather/locations', { params: { q: query } })
			.then((r) => r.data.locations),
	/** Set the household weather location and/or temperature unit. */
	setLocation: (body: WeatherLocationUpdate) =>
		api
			.put<{ location: WeatherLocation; temperatureUnit: TemperatureUnit }>('/weather/location', body)
			.then((r) => r.data)
};

// ---------------------------------------------------------------------------
// Email notification digests (see api/src/routes/notifications.ts)
// ---------------------------------------------------------------------------

export type NotificationPreferencesUpdate = Partial<
	Pick<
		NotificationPreferences,
		| 'dailyEnabled'
		| 'weeklyEnabled'
		| 'deliveryHour'
		| 'weeklyDay'
		| 'scope'
		| 'approachingDays'
		| 'includeOverdue'
		| 'includeApproaching'
		| 'includeStarredMyDay'
		| 'includeWeeklySummary'
		| 'skipWhenEmpty'
	>
>;

export const notificationsAPI = {
	/** The caller's digest preferences plus the household timezone and SMTP state. */
	getPreferences: () =>
		api.get<NotificationPreferencesResponse>('/notifications/preferences').then((r) => r.data),
	/** Partial, validated update. */
	updatePreferences: (body: NotificationPreferencesUpdate) =>
		api.put<NotificationPreferencesResponse>('/notifications/preferences', body).then((r) => r.data),
	/** Send a preview digest to the caller right now. */
	sendTest: (cadence: DigestCadence) =>
		api.post<DigestTestResponse>('/notifications/test', { cadence }).then((r) => r.data)
};

// ---------------------------------------------------------------------------
// Platform admin — instance settings, system overview, and the registry view
// ---------------------------------------------------------------------------

export interface AppSettings {
	signupEnabled: boolean;
	/** True when SIGNUP_ENABLED pins the setting, locking the Admin toggle. */
	signupEnvLocked: boolean;
	signupDbValue: boolean;
	emailVerification: boolean;
	smtpHost: string | null;
	smtpPort: number | null;
	smtpUser: string | null;
	smtpFrom: string | null;
	smtpConfigured: boolean;
}

export interface AppSettingsUpdate {
	signupEnabled?: boolean;
	emailVerification?: boolean;
	smtpHost?: string | null;
	smtpPort?: number | null;
	smtpUser?: string | null;
	smtpPass?: string | null;
	smtpFrom?: string | null;
}

export type ComponentStatus = 'ok' | 'warn' | 'down';

export interface OverviewMetric {
	label: string;
	value: string;
}

export interface OverviewComponent {
	key: string;
	name: string;
	status: ComponentStatus;
	summary: string;
	usagePct: number | null;
	metrics: OverviewMetric[];
}

export interface SystemOverview {
	generatedAt: string;
	instance: {
		node: string;
		platform: string;
		pid: number;
		uptimeSeconds: number;
		hostname: string;
		dataDir: string;
		memoryRssBytes: number;
		memoryHeapUsedBytes: number;
		loadAverage: number | null;
	};
	rollup: {
		families: number;
		activeFamilies: number;
		orphanedFamilies: number;
		accounts: number;
		platformAdmins: number;
		mcpTokens: number;
		familyDbFiles: number;
		familyDbBytes: number;
		familyDbWalBytes: number;
		registryBytes: number;
		diskFreeBytes: number | null;
		diskTotalBytes: number | null;
	};
	components: OverviewComponent[];
}

export interface RegistryFamilyRow {
	familyId: string;
	name: string;
	familyCode: string | null;
	status: string;
	accountCount: number;
	createdAt: string;
	updatedAt: string;
}

export interface RegistryUserRow {
	email: string;
	familyId: string;
	userId: string;
	role: string;
	isPlatformAdmin: boolean;
	lastLoginAt: string | null;
	mcpTokenCount: number;
	createdAt: string;
	updatedAt: string;
}

export interface RegistrySettingsView {
	signupEnabled: boolean;
	signupEnvLocked: boolean;
	emailVerification: boolean;
	smtpHost: string | null;
	smtpPort: number | null;
	smtpFrom: string | null;
	smtpUserSet: boolean;
	smtpPassSet: boolean;
	smtpConfigured: boolean;
	updatedAt: string;
}

export interface RegistryView {
	families: RegistryFamilyRow[];
	users: RegistryUserRow[];
	settings: RegistrySettingsView;
}

export const settingsAPI = {
	get: () => api.get<{ settings: AppSettings }>('/settings').then((r) => r.data.settings),
	update: (body: AppSettingsUpdate) =>
		api.put<{ message: string; settings: AppSettings }>('/settings', body).then((r) => r.data),
	test: () => api.post<{ message: string }>('/settings/test').then((r) => r.data),
	overview: () => api.get<{ overview: SystemOverview }>('/settings/overview').then((r) => r.data.overview),
	registry: () => api.get<{ registry: RegistryView }>('/settings/registry').then((r) => r.data.registry)
};

// ---------------------------------------------------------------------------
// Agent & MCP access — personal bearer tokens for the /mcp tool server
// ---------------------------------------------------------------------------

export type McpScope = 'read' | 'write';

export interface McpToken {
	id: string;
	name: string | null;
	scopes: McpScope[];
	allowPrivate: boolean;
	/** First few characters of the plaintext, safe to display in a listing. */
	tokenPrefix: string;
	createdAt: string;
	lastUsedAt: string | null;
	expiresAt: string | null;
}

export interface McpTokenCreate {
	name?: string;
	scopes?: McpScope[];
	allowPrivate?: boolean;
	expiresAt?: string | null;
}

export const mcpTokensAPI = {
	list: () => api.get<{ tokens: McpToken[] }>('/mcp/tokens').then((r) => r.data.tokens),
	create: (body: McpTokenCreate) =>
		api
			.post<{ token: string; mcpToken: McpToken }>('/mcp/tokens', body)
			.then((r) => r.data),
	revoke: (id: string) => api.delete(`/mcp/tokens/${id}`).then((r) => r.data)
};

// ---------------------------------------------------------------------------
// Containers — projects + lists share a shape and two route prefixes
// ---------------------------------------------------------------------------

export interface ColumnInput {
	title: string;
	color?: string | null;
	wipLimit?: number | null;
	position?: number;
}

export interface ContainerCreate {
	title: string;
	icon?: string | null;
	color?: string | null;
	visibility?: Visibility;
	defaultView?: ViewMode;
	sortMode?: SortMode;
	customFieldIds?: number[];
	position?: number;
	columns?: ColumnInput[];
}

export interface ProjectCreate extends ContainerCreate {
	description?: string | null;
}

export interface ProjectUpdate {
	title?: string;
	description?: string | null;
	icon?: string | null;
	color?: string | null;
	visibility?: Visibility;
	defaultView?: ViewMode;
	sortMode?: SortMode;
	customFieldIds?: number[];
	position?: number;
	archived?: boolean;
}

export interface ListCreate extends ContainerCreate {
	projectId?: number | null;
}

export interface ListUpdate {
	title?: string;
	icon?: string | null;
	color?: string | null;
	visibility?: Visibility;
	defaultView?: ViewMode;
	sortMode?: SortMode;
	customFieldIds?: number[];
	projectId?: number | null;
	position?: number;
	archived?: boolean;
}

// ---------------------------------------------------------------------------
// Custom fields — user-defined task fields created in Settings
// ---------------------------------------------------------------------------

export interface CustomFieldCreate {
	name: string;
	fieldType: CustomFieldType;
	visibility?: Visibility;
	position?: number;
}

export interface CustomFieldUpdate {
	name?: string;
	fieldType?: CustomFieldType;
	visibility?: Visibility;
	position?: number;
}

export const customFieldsAPI = {
	list: () => api.get<{ customFields: CustomField[] }>('/custom-fields').then((r) => r.data.customFields),
	create: (body: CustomFieldCreate) =>
		api.post<{ customField: CustomField }>('/custom-fields', body).then((r) => r.data.customField),
	update: (id: number, body: CustomFieldUpdate) =>
		api.patch<{ customField: CustomField }>(`/custom-fields/${id}`, body).then((r) => r.data.customField),
	remove: (id: number) => api.delete<{ message: string }>(`/custom-fields/${id}`).then((r) => r.data)
};

export const projectsAPI = {
	create: (body: ProjectCreate) =>
		api.post<{ project: Container }>('/projects', body).then((r) => r.data.project),
	update: (id: number, body: ProjectUpdate) =>
		api.patch<{ project: Container }>(`/projects/${id}`, body).then((r) => r.data.project),
	remove: (id: number) => api.delete(`/projects/${id}`).then((r) => r.data)
};

export const listsAPI = {
	create: (body: ListCreate) =>
		api.post<{ list: Container }>('/lists', body).then((r) => r.data.list),
	update: (id: number, body: ListUpdate) =>
		api.patch<{ list: Container }>(`/lists/${id}`, body).then((r) => r.data.list),
	remove: (id: number) => api.delete(`/lists/${id}`).then((r) => r.data)
};

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

export const columnsAPI = {
	create: (body: {
		listId?: number | null;
		projectId?: number | null;
		title: string;
		color?: string | null;
		wipLimit?: number | null;
		role?: Column['role'];
		position?: number;
	}) => api.post<{ column: Column }>('/columns', body).then((r) => r.data.column),
	update: (id: number, body: Partial<Pick<Column, 'title' | 'position' | 'wipLimit' | 'color' | 'role'>>) =>
		api.patch<{ column: Column }>(`/columns/${id}`, body).then((r) => r.data.column),
	remove: (id: number) => api.delete(`/columns/${id}`).then((r) => r.data),
	/** Rewrite a board's column order in one transaction (left to right). */
	reorder: (body: { listId?: number | null; projectId?: number | null; order: number[] }) =>
		api.post<{ columns: Column[] }>('/columns/reorder', body).then((r) => r.data.columns)
};

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export interface TaskCreate {
	title: string;
	listId?: number | null;
	projectId?: number | null;
	columnId?: number | null;
	notes?: string | null;
	visibility?: Visibility;
	assignedToUserId?: string | null;
	priority?: Priority;
	starred?: boolean;
	myDayDate?: string | null;
	dueDate?: string | null;
	recurrenceRule?: string | null;
	labels?: string[];
	customFields?: CustomFieldValues;
	position?: number;
}

export interface TaskUpdate {
	title?: string;
	notes?: string | null;
	visibility?: Visibility;
	assignedToUserId?: string | null;
	priority?: Priority;
	starred?: boolean;
	myDayDate?: string | null;
	dueDate?: string | null;
	recurrenceRule?: string | null;
	labels?: string[];
	customFields?: CustomFieldValues;
	completed?: boolean;
	position?: number;
	listId?: number | null;
	projectId?: number | null;
	columnId?: number | null;
}

export const tasksAPI = {
	create: (body: TaskCreate) => api.post<{ task: Task }>('/tasks', body).then((r) => r.data.task),
	update: (id: number, body: TaskUpdate) =>
		api.patch<{ task: Task }>(`/tasks/${id}`, body).then((r) => r.data.task),
	remove: (id: number) => api.delete(`/tasks/${id}`).then((r) => r.data),
	comments: (taskId: number) =>
		api.get<{ comments: TaskComment[] }>(`/tasks/${taskId}/comments`).then((r) => r.data.comments),
	addComment: (taskId: number, body: { body: string; transition?: string | null; authorKind?: 'user' | 'agent' }) =>
		api.post<{ comment: TaskComment }>(`/tasks/${taskId}/comments`, body).then((r) => r.data.comment),
	removeComment: (commentId: number) =>
		api.delete<{ message: string }>(`/comments/${commentId}`).then((r) => r.data)
};

// ---------------------------------------------------------------------------
// Subtasks
// ---------------------------------------------------------------------------

export const subtasksAPI = {
	create: (taskId: number, body: { title: string; position?: number }) =>
		api
			.post<{ subtask: Subtask; task: Task }>(`/tasks/${taskId}/subtasks`, body)
			.then((r) => r.data),
	update: (id: number, body: { title?: string; completed?: boolean; position?: number }) =>
		api.patch<{ subtask: Subtask; task: Task }>(`/subtasks/${id}`, body).then((r) => r.data),
	remove: (id: number) => api.delete(`/subtasks/${id}`).then((r) => r.data)
};

// ---------------------------------------------------------------------------
// Public wishlists / registries — authenticated share management, plus the
// unauthenticated guest view (see api/src/routes/wishlists.ts)
// ---------------------------------------------------------------------------

export interface WishlistShareSettings {
	description?: string | null;
	allowClaims?: boolean;
	hideClaims?: boolean;
}

export interface WishlistShareEnable extends WishlistShareSettings {
	regenerate?: boolean;
}

export interface WishlistShareResult {
	list: Container;
	/** The absolute public URL (only returned by enable/regenerate). */
	shareUrl: string;
}

export const wishlistShareAPI = {
	/** Enable (or regenerate) the public link and return the updated list + URL. */
	enable: (listId: number, body: WishlistShareEnable = {}) =>
		api.post<WishlistShareResult>(`/lists/${listId}/share`, body).then((r) => r.data),
	/** Update the welcome note and claim settings. */
	update: (listId: number, body: WishlistShareSettings) =>
		api.patch<{ list: Container }>(`/lists/${listId}/share`, body).then((r) => r.data.list),
	/** Revoke the public link. */
	revoke: (listId: number) =>
		api.delete<{ list: Container }>(`/lists/${listId}/share`).then((r) => r.data.list),
	/** The owner/family clears a guest's claim on a task. */
	clearClaim: (taskId: number) =>
		api.delete<{ task: Task }>(`/tasks/${taskId}/claim`).then((r) => r.data.task)
};

/**
 * The guest API is deliberately separate from the authenticated client: it has
 * no bearer token and talks to `/api/wish` (outside `/api/v1`). The guest's
 * per-claim secrets are sent as `X-Claim-Secrets` so the server can return the
 * caller's own notes and mark `claimedByMe` — never anyone else's.
 */
const PUBLIC_API_BASE =
	browser && import.meta.env.PUBLIC_API_URL
		? import.meta.env.PUBLIC_API_URL.replace(/\/api\/v1\/?$/, '/api')
		: '/api';

const publicApi: AxiosInstance = axios.create({
	baseURL: PUBLIC_API_BASE,
	timeout: 15000,
	headers: { 'Content-Type': 'application/json' }
});

export interface WishlistClaimResult {
	task: WishlistPublicTask;
	/** The one-time secret that lets this browser undo its own claim. */
	claimSecret: string;
}

export const wishlistPublicAPI = {
	get: (token: string, claimSecrets: string[] = []) =>
		publicApi
			.get<{ wishlist: WishlistPublic }>(`/wish/${encodeURIComponent(token)}`, {
				headers: claimSecrets.length ? { 'X-Claim-Secrets': claimSecrets.join(',') } : {}
			})
			.then((r) => r.data.wishlist),
	claim: (token: string, taskId: number, body: { name?: string | null; note?: string | null }) =>
		publicApi
			.post<WishlistClaimResult>(`/wish/${encodeURIComponent(token)}/tasks/${taskId}/claim`, body)
			.then((r) => r.data),
	unclaim: (token: string, taskId: number, claimSecret: string) =>
		publicApi
			.post<{ task: WishlistPublicTask }>(`/wish/${encodeURIComponent(token)}/tasks/${taskId}/unclaim`, {
				claimSecret
			})
			.then((r) => r.data.task)
};

// ---------------------------------------------------------------------------
// Templates — the built-in gallery plus the family's custom List/Project
// templates, and the two "from a container" workflows (see api/src/templates.ts)
// ---------------------------------------------------------------------------

export interface TemplateCreate {
	title?: string;
	description?: string | null;
	category?: string | null;
	kind?: ContainerKind;
	icon?: string | null;
	color?: string | null;
	visibility?: Visibility;
	defaultView?: ViewMode;
	sortMode?: SortMode;
	position?: number;
	/** Fork a built-in gallery template, seeding the fields/blueprint from it. */
	sourceBuiltinId?: string | null;
	/** Clone an existing visible custom template. */
	sourceTemplateId?: number | null;
	blueprint?: TemplateBlueprint;
}

export interface TemplateUpdate {
	title?: string;
	description?: string | null;
	category?: string | null;
	kind?: ContainerKind;
	icon?: string | null;
	color?: string | null;
	visibility?: Visibility;
	defaultView?: ViewMode;
	sortMode?: SortMode;
	position?: number;
	blueprint?: TemplateBlueprint;
}

export interface TemplateSaveFromContainer {
	containerKind: ContainerKind;
	containerId: number;
	title?: string;
	description?: string | null;
	category?: string | null;
	visibility?: Visibility;
	includeCompleted?: boolean;
	linkContainer?: boolean;
}

export interface TemplateSyncFromContainer {
	containerKind: ContainerKind;
	containerId: number;
	includeCompleted?: boolean;
	dryRun?: boolean;
}

/** A template id is `builtin:<slug>` or a numeric custom id; encode it for a URL. */
function templatePath(id: string): string {
	return `/templates/${encodeURIComponent(id)}`;
}

export const templatesAPI = {
	list: (params: { category?: string; kind?: ContainerKind } = {}) => {
		const query: Record<string, string> = {};
		if (params.category) query.category = params.category;
		if (params.kind) query.kind = params.kind;
		return api.get<TemplatesListResponse>('/templates', { params: query }).then((r) => r.data);
	},
	get: (id: string) =>
		api.get<{ template: TemplateRecord }>(templatePath(id)).then((r) => r.data.template),
	create: (body: TemplateCreate) =>
		api.post<{ template: TemplateRecord }>('/templates', body).then((r) => r.data.template),
	update: (id: string, body: TemplateUpdate) =>
		api.patch<{ template: TemplateRecord }>(templatePath(id), body).then((r) => r.data.template),
	remove: (id: string) => api.delete(templatePath(id)).then((r) => r.data),
	duplicate: (id: string, body: { title?: string; visibility?: Visibility } = {}) =>
		api
			.post<{ template: TemplateRecord }>(`${templatePath(id)}/duplicate`, body)
			.then((r) => r.data.template),
	instantiate: (
		id: string,
		body: { title?: string; visibility?: Visibility; anchorDate?: string | null } = {}
	) =>
		api
			.post<InstantiateTemplateResponse>(`${templatePath(id)}/instantiate`, body)
			.then((r) => r.data),
	fromContainer: (body: TemplateSaveFromContainer) =>
		api
			.post<{ template: TemplateRecord }>('/templates/from-container', body)
			.then((r) => r.data.template),
	syncFromContainer: (id: string, body: TemplateSyncFromContainer) =>
		api
			.post<SyncTemplateResponse>(`${templatePath(id)}/sync-from-container`, body)
			.then((r) => r.data)
};

// ---------------------------------------------------------------------------
// The offline outbox
// ---------------------------------------------------------------------------

export type OutboxOp =
	| { op: 'task.create'; tempId: number; body: TaskCreate; queuedAt: string }
	| { op: 'task.update'; id: number; patch: TaskUpdate; queuedAt: string }
	| { op: 'task.delete'; id: number; queuedAt: string }
	| { op: 'subtask.create'; tempId: number; taskId: number; title: string; position: number; queuedAt: string }
	| { op: 'subtask.update'; id: number; patch: { title?: string; completed?: boolean }; queuedAt: string }
	| { op: 'subtask.delete'; id: number; queuedAt: string };

/** Distributes `Omit` over a union so the op's discriminant survives. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type NewOutboxOp = DistributiveOmit<OutboxOp, 'queuedAt'>;

/** Number of queued offline writes; the UI shows a badge while it is non-zero. */
export const outboxCount = writable(0);

export function isOffline(): boolean {
	return browser && typeof navigator !== 'undefined' && navigator.onLine === false;
}

function readQueue(): OutboxOp[] {
	if (!browser) return [];
	try {
		const raw = localStorage.getItem(OUTBOX_KEY);
		return raw ? (JSON.parse(raw) as OutboxOp[]) : [];
	} catch {
		return [];
	}
}

function writeQueue(queue: OutboxOp[]): void {
	if (!browser) return;
	try {
		if (queue.length === 0) localStorage.removeItem(OUTBOX_KEY);
		else localStorage.setItem(OUTBOX_KEY, JSON.stringify(queue.slice(-200)));
	} catch {
		/* storage unavailable — in-memory only */
	}
	outboxCount.set(queue.length);
}

export function enqueue(op: NewOutboxOp): void {
	const queue = readQueue();
	queue.push({ ...op, queuedAt: new Date().toISOString() } as OutboxOp);
	writeQueue(queue);
}

/**
 * Fold a follow-up edit into a task that is still queued for creation, so an
 * offline "create then check it off" replays as a single create.
 */
export function amendQueuedCreate(tempId: number, patch: TaskUpdate): boolean {
	const queue = readQueue();
	const idx = queue.findIndex((o) => o.op === 'task.create' && o.tempId === tempId);
	if (idx === -1) return false;
	const entry = queue[idx];
	if (entry.op !== 'task.create') return false;
	// `completed` is not part of the create body; it maps onto nothing there, so
	// it is dropped and the later state is represented by the local row only.
	const { completed, ...rest } = patch;
	void completed;
	queue[idx] = { ...entry, body: { ...entry.body, ...rest } };
	writeQueue(queue);
	return true;
}

/** Drop a queued create entirely (the task was deleted before it synced). */
export function dropQueuedCreate(tempId: number): boolean {
	const queue = readQueue();
	const next = queue.filter((o) => !(o.op === 'task.create' && o.tempId === tempId));
	if (next.length === queue.length) return false;
	writeQueue(next);
	return true;
}

export function refreshOutboxCount(): void {
	outboxCount.set(readQueue().length);
}

function mapId(idMap: Map<number, number>, id: number | null | undefined): number | null | undefined {
	if (id === null || id === undefined) return id;
	return idMap.get(id) ?? id;
}

async function replayOp(op: OutboxOp, idMap: Map<number, number>): Promise<void> {
	switch (op.op) {
		case 'task.create': {
			const body: TaskCreate = {
				...op.body,
				listId: (mapId(idMap, op.body.listId) as number | null) ?? null,
				projectId: (mapId(idMap, op.body.projectId) as number | null) ?? null,
				columnId: (mapId(idMap, op.body.columnId) as number | null) ?? null
			};
			const created = await tasksAPI.create(body);
			idMap.set(op.tempId, created.id);
			return;
		}
		case 'task.update':
			await tasksAPI.update(mapId(idMap, op.id) as number, op.patch);
			return;
		case 'task.delete':
			await tasksAPI.remove(mapId(idMap, op.id) as number);
			return;
		case 'subtask.create': {
			const res = await subtasksAPI.create(mapId(idMap, op.taskId) as number, {
				title: op.title,
				position: op.position
			});
			idMap.set(op.tempId, res.subtask.id);
			return;
		}
		case 'subtask.update':
			await subtasksAPI.update(mapId(idMap, op.id) as number, op.patch);
			return;
		case 'subtask.delete':
			await subtasksAPI.remove(mapId(idMap, op.id) as number);
			return;
	}
}

/**
 * Replay every queued write, in order. A failing op stays queued (and blocks
 * the ops behind it, which depend on its id) rather than being dropped.
 * Returns how many reached the server.
 */
export async function flushOutbox(): Promise<number> {
	const queue = readQueue();
	outboxCount.set(queue.length);
	if (queue.length === 0) return 0;

	const idMap = new Map<number, number>();
	const remaining: OutboxOp[] = [];
	let synced = 0;
	let blocked = false;

	for (const op of queue) {
		if (blocked) {
			remaining.push(op);
			continue;
		}
		try {
			await replayOp(op, idMap);
			synced++;
		} catch {
			blocked = true;
			remaining.push(op);
		}
	}

	writeQueue(remaining);
	return synced;
}

/**
 * Flush once on start (awaited before the interval arms), then every 30s and on
 * the browser's `online` event. Returns the stop function for onDestroy.
 */
export function startOutboxSync(onSynced?: () => void | Promise<void>): () => void {
	if (!browser) return () => {};
	let stopped = false;
	let timer: ReturnType<typeof setInterval> | undefined;

	const run = async () => {
		if (isOffline()) return;
		const synced = await flushOutbox();
		if (synced > 0 && onSynced) await onSynced();
	};

	void (async () => {
		await run();
		if (stopped) return;
		timer = setInterval(() => void run(), 60_000);
	})();

	const onOnline = () => void run();
	window.addEventListener('online', onOnline);

	return () => {
		stopped = true;
		if (timer) clearInterval(timer);
		window.removeEventListener('online', onOnline);
	};
}
