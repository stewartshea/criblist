<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import {
		familiesAPI,
		flushOutbox,
		refreshOutboxCount,
		outboxCount,
		mcpTokensAPI,
		calendarsAPI,
		weatherAPI,
		notificationsAPI
	} from '$lib/api';
	import { appStore, customFieldActions, loadApp, resetApp } from '$lib/stores/app';
	import { calendarActions } from '$lib/stores/calendar';
	import { authActions } from '$lib/stores/auth';
	import { notify, warn, fail } from '$lib/stores/feedback';
	import ThemePicker from '$lib/components/ThemePicker.svelte';
	import AdminPanel from '$lib/components/AdminPanel.svelte';
	import SegmentedControl from '$lib/components/SegmentedControl.svelte';
	import {
		Copy,
		LogOut,
		RefreshCw,
		Mail,
		UserPlus,
		Check,
		KeyRound,
		Trash2,
		Shield,
		DatabaseBackup,
		Upload,
		CalendarDays,
		Plus,
		Link2,
		BookOpen,
		Bug,
		LifeBuoy,
		SlidersHorizontal,
		Lock,
		Users,
		Pencil,
		X,
		MapPin,
		CloudSun,
		Bell
	} from 'lucide-svelte';
	import { DOCS_URL, SUPPORT_URL, SECURITY_URL } from '$lib/links';
	import type { Invitation, McpToken } from '$lib/api';
	import {
		CUSTOM_FIELD_TYPES,
		CUSTOM_FIELD_TYPE_LABEL,
		type CalendarFeedView,
		type CalendarShareMode,
		type CalendarTokenScope,
		type CalendarTokenSummary,
		type CustomField,
		type CustomFieldType,
		type DigestCadence,
		type NotificationPreferences,
		type NotificationScope,
		type TemperatureUnit,
		type Visibility,
		type WeatherLocationOption
	} from '$lib/types';

	let invitations: Invitation[] = [];
	let canManage = true;
	let inviteEmail = '';
	let inviteLink = '';
	let inviting = false;
	let syncing = false;
	let copied = false;

	// ── Agent & MCP access ──────────────────────────────────────────────────
	let mcpTokens: McpToken[] = [];
	let mcpName = '';
	let mcpReadOnly = false;
	let mcpAllowPrivate = true;
	let minting = false;
	/** The one-time plaintext, shown in the mint result until dismissed or reload. */
	let newToken: string | null = null;
	let copiedToken = false;
	let copiedConfig = false;

	// ── Data (export / restore) ──────────────────────────────────────────────
	let exporting = false;
	let restoring = false;

	// ── Calendars ────────────────────────────────────────────────────────────
	const COLOR_OPTIONS: { value: string; label: string; swatch: string }[] = [
		{ value: 'primary', label: 'Primary', swatch: 'bg-primary' },
		{ value: 'accent', label: 'Accent', swatch: 'bg-accent' },
		{ value: 'ok', label: 'Green', swatch: 'bg-ok-line' },
		{ value: 'danger', label: 'Red', swatch: 'bg-danger-line' },
		{ value: 'ink', label: 'Ink', swatch: 'bg-ink' }
	];
	const FEED_DOT: Record<string, string> = {
		primary: 'bg-primary',
		accent: 'bg-accent',
		ok: 'bg-ok-line',
		danger: 'bg-danger-line',
		ink: 'bg-ink'
	};
	const SHARE_MODE_OPTIONS: { value: CalendarShareMode; label: string }[] = [
		{ value: 'busy_only', label: 'Busy only — show free/busy times' },
		{ value: 'family', label: 'Shared with family — full details' },
		{ value: 'private', label: 'Private — only me' }
	];
	const TOKEN_SCOPE_OPTIONS: { value: CalendarTokenScope; label: string }[] = [
		{ value: 'all', label: 'All my visible tasks' },
		{ value: 'family', label: 'Family shared tasks only' },
		{ value: 'assigned', label: 'Assigned to me' }
	];
	// A pragmatic list of common IANA zones; the current saved value and the
	// browser's own zone are always merged in below.
	const COMMON_TIMEZONES = [
		'UTC',
		'Africa/Johannesburg',
		'America/Anchorage',
		'America/Chicago',
		'America/Denver',
		'America/Los_Angeles',
		'America/Mexico_City',
		'America/New_York',
		'America/Phoenix',
		'America/Sao_Paulo',
		'America/Toronto',
		'America/Vancouver',
		'Asia/Dubai',
		'Asia/Hong_Kong',
		'Asia/Kolkata',
		'Asia/Shanghai',
		'Asia/Singapore',
		'Asia/Tokyo',
		'Australia/Perth',
		'Australia/Sydney',
		'Europe/Amsterdam',
		'Europe/Berlin',
		'Europe/Dublin',
		'Europe/Lisbon',
		'Europe/London',
		'Europe/Madrid',
		'Europe/Paris',
		'Europe/Rome',
		'Europe/Stockholm',
		'Pacific/Auckland'
	];

	let calendarFeeds: CalendarFeedView[] = [];
	let calendarTokens: CalendarTokenSummary[] = [];
	let feedName = '';
	let feedUrl = '';
	let feedColor: string | null = null;
	let feedShareMode: CalendarShareMode = 'busy_only';
	let addingFeed = false;
	let syncingFeedId: number | null = null;
	let selectedTimezone = '';
	let savingTimezone = false;
	let tokenLabel = '';
	let tokenScope: CalendarTokenScope = 'all';
	let tokenIncludeCompleted = false;
	let creatingToken = false;
	let newCalendarToken: { token: string; feedUrl: string } | null = null;
	let copiedCalendarLink = false;

	$: ownFeeds = calendarFeeds.filter((f) => f.isOwner);
	$: sharedFeeds = calendarFeeds.filter((f) => !f.isOwner);
	$: timezoneOptions = buildTimezoneOptions(selectedTimezone || $appStore.family?.timezone || 'UTC');

	function buildTimezoneOptions(current: string): string[] {
		const set = new Set<string>(COMMON_TIMEZONES);
		if (current) set.add(current);
		if (browser) {
			const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
			if (local) set.add(local);
		}
		return [...set].sort();
	}
	function feedDot(color: string | null): string {
		return (color && FEED_DOT[color]) || 'bg-primary';
	}
	function shareModeLabel(mode: CalendarShareMode): string {
		if (mode === 'family') return 'Family';
		if (mode === 'busy_only') return 'Busy only';
		return 'Private';
	}
	function calendarScopeLabel(token: CalendarTokenSummary): string {
		if (token.scope === 'family') return 'Family shared';
		if (token.scope === 'assigned') return 'Assigned to me';
		return 'All my visible tasks';
	}
	function calError(err: unknown, fallback: string): string {
		const e = err as { response?: { data?: { error?: string } } };
		return e.response?.data?.error || fallback;
	}

	async function loadCalendars() {
		try {
			const data = await calendarsAPI.feeds();
			calendarFeeds = data.feeds;
			selectedTimezone = selectedTimezone || $appStore.family?.timezone || data.timezone || 'UTC';
		} catch {
			calendarFeeds = [];
		}
		try {
			calendarTokens = await calendarsAPI.listTokens();
		} catch {
			calendarTokens = [];
		}
	}

	async function saveTimezone() {
		if (!selectedTimezone) return;
		savingTimezone = true;
		try {
			const { timezone } = await calendarsAPI.setTimezone(selectedTimezone);
			appStore.update((s) => ({
				...s,
				family: s.family ? { ...s.family, timezone } : s.family
			}));
			notify(`Household timezone set to ${timezone}.`);
			void calendarActions.refresh();
		} catch (err) {
			fail(calError(err, 'Could not save the timezone.'));
		} finally {
			savingTimezone = false;
		}
	}

	function useBrowserTimezone() {
		if (!browser) return;
		const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
		if (!local) return;
		selectedTimezone = local;
		void saveTimezone();
	}

	async function addFeed(event: SubmitEvent) {
		event.preventDefault();
		if (!feedName.trim() || !feedUrl.trim() || addingFeed) return;
		addingFeed = true;
		try {
			const res = await calendarsAPI.createFeed({
				name: feedName.trim(),
				url: feedUrl.trim(),
				color: feedColor,
				shareMode: feedShareMode
			});
			feedName = '';
			feedUrl = '';
			feedColor = null;
			feedShareMode = 'busy_only';
			await loadCalendars();
			void calendarActions.refresh();
			const sync = res.sync;
			if (sync?.pending) {
				// The calendar was added; its first fetch is still running on the
				// server, so report it now and follow up when the sync settles.
				notify(`Added “${res.feed.name}” — syncing…`);
				void reportFeedSync(res.feed.id, res.feed.name);
			} else if (sync?.ok) {
				notify(
					`Connected “${res.feed.name}” — ${sync.eventCount} event${sync.eventCount === 1 ? '' : 's'} synced.`
				);
			} else {
				// The feed WAS created; only its first fetch/parse failed. Say so
				// plainly and point at the retry, rather than reading as a failed add.
				warn(
					`Added “${res.feed.name}”, but its first sync failed${sync?.error ? `: ${sync.error}` : ''}. CribList will retry automatically, or press “Sync now” on the calendar.`
				);
			}
		} catch (err) {
			fail(calError(err, 'Could not add that calendar.'));
		} finally {
			addingFeed = false;
		}
	}

	/**
	 * Follow up on a feed whose first sync is running in the background: poll a
	 * bounded number of times and report the eventual outcome as a toast. The
	 * feed row itself always reflects the live state.
	 */
	async function reportFeedSync(feedId: number, name: string) {
		for (let attempt = 0; attempt < 8; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 2500));
			try {
				const { feeds } = await calendarsAPI.feeds();
				calendarFeeds = feeds;
				const feed = feeds.find((f) => f.id === feedId);
				if (!feed) return;
				if (feed.lastError) {
					warn(`“${name}” couldn't sync: ${feed.lastError}`);
					return;
				}
				if (feed.lastSyncedAt) {
					void calendarActions.refresh();
					notify(`“${name}” is up to date.`);
					return;
				}
			} catch {
				return;
			}
		}
	}

	async function updateFeedShareMode(feed: CalendarFeedView, value: string) {
		try {
			const res = await calendarsAPI.updateFeed(feed.id, {
				shareMode: value as CalendarShareMode
			});
			calendarFeeds = calendarFeeds.map((f) => (f.id === feed.id ? res.feed : f));
			notify('Share mode updated.');
			void calendarActions.refresh();
		} catch (err) {
			fail(calError(err, 'Could not update the share mode.'));
		}
	}

	async function syncFeedNow(id: number) {
		syncingFeedId = id;
		try {
			const res = await calendarsAPI.syncFeed(id);
			await loadCalendars();
			void calendarActions.refresh();
			if (res.sync.pending) {
				notify(`Syncing “${res.feed.name}”…`);
				void reportFeedSync(res.feed.id, res.feed.name);
			} else if (res.sync.error) {
				fail(res.sync.error);
			} else {
				notify(`Synced — ${res.sync.eventCount} event${res.sync.eventCount === 1 ? '' : 's'}.`);
			}
		} catch (err) {
			fail(calError(err, 'Could not sync that calendar.'));
		} finally {
			syncingFeedId = null;
		}
	}

	async function removeFeed(feed: CalendarFeedView) {
		if (!browser) return;
		if (!window.confirm(`Remove “${feed.name}”? Its cached events are deleted.`)) return;
		try {
			await calendarsAPI.removeFeed(feed.id);
			calendarFeeds = calendarFeeds.filter((f) => f.id !== feed.id);
			notify('Calendar removed.');
			void calendarActions.refresh();
		} catch (err) {
			fail(calError(err, 'Could not remove that calendar.'));
		}
	}

	async function createCalendarToken(event: SubmitEvent) {
		event.preventDefault();
		if (creatingToken) return;
		creatingToken = true;
		try {
			const res = await calendarsAPI.createToken({
				name: tokenLabel.trim() || undefined,
				scope: tokenScope,
				includeCompleted: tokenIncludeCompleted
			});
			newCalendarToken = { token: res.token, feedUrl: res.feedUrl };
			tokenLabel = '';
			await loadCalendars();
			notify('Subscription link created — copy it now, it is shown once.');
		} catch (err) {
			fail(calError(err, 'Could not create the subscription link.'));
		} finally {
			creatingToken = false;
		}
	}

	async function revokeCalendarToken(id: string) {
		try {
			await calendarsAPI.revokeToken(id);
			if (newCalendarToken) newCalendarToken = null;
			await loadCalendars();
			notify('Subscription link revoked.');
		} catch (err) {
			fail(calError(err, 'Could not revoke the link.'));
		}
	}

	async function copyCalendarLink() {
		if (!browser || !newCalendarToken) return;
		try {
			await navigator.clipboard.writeText(newCalendarToken.feedUrl);
			copiedCalendarLink = true;
			setTimeout(() => (copiedCalendarLink = false), 1500);
		} catch {
			fail('Could not copy to the clipboard.');
		}
	}

	// ── Weather location ────────────────────────────────────────────────────
	let weatherLocationName = '';
	let weatherUnit: TemperatureUnit = 'fahrenheit';
	let weatherConfigured = false;
	let weatherQuery = '';
	let weatherResults: WeatherLocationOption[] = [];
	let weatherSearching = false;
	let weatherSaving = false;
	let weatherSearchTimer: ReturnType<typeof setTimeout> | null = null;

	async function loadWeatherConfig() {
		try {
			const w = await weatherAPI.current();
			weatherConfigured = w.configured;
			weatherLocationName = w.location?.name ?? '';
			weatherUnit = w.temperatureUnit;
		} catch {
			/* the section simply reads as unconfigured */
		}
	}

	function weatherOptionLabel(opt: WeatherLocationOption): string {
		return [opt.name, opt.admin1, opt.country].filter(Boolean).join(', ');
	}

	function onWeatherQueryInput() {
		if (weatherSearchTimer) clearTimeout(weatherSearchTimer);
		weatherSearchTimer = setTimeout(() => void searchWeather(), 350);
	}

	async function searchWeather() {
		const q = weatherQuery.trim();
		if (q.length < 2) {
			weatherResults = [];
			return;
		}
		weatherSearching = true;
		try {
			weatherResults = await weatherAPI.searchLocations(q);
		} catch {
			weatherResults = [];
		} finally {
			weatherSearching = false;
		}
	}

	async function saveWeatherLocation(opt: WeatherLocationOption) {
		weatherSaving = true;
		try {
			const res = await weatherAPI.setLocation({
				name: weatherOptionLabel(opt),
				latitude: opt.latitude,
				longitude: opt.longitude,
				temperatureUnit: weatherUnit
			});
			weatherLocationName = res.location.name;
			weatherConfigured = true;
			weatherQuery = '';
			weatherResults = [];
			notify(`Weather location set to ${res.location.name}.`);
		} catch (err) {
			fail(calError(err, 'Could not save the weather location.'));
		} finally {
			weatherSaving = false;
		}
	}

	function handleDraftUnit(v: string) {
		weatherUnit = v as TemperatureUnit;
	}

	async function saveWeatherUnit(unit: string) {
		weatherUnit = unit as TemperatureUnit;
		if (!weatherConfigured || !weatherLocationName) return;
		weatherSaving = true;
		try {
			await weatherAPI.setLocation({
				name: weatherLocationName,
				latitude: $appStore.family?.weatherLatitude ?? 0,
				longitude: $appStore.family?.weatherLongitude ?? 0,
				temperatureUnit: weatherUnit
			});
			notify('Temperature unit updated.');
		} catch (err) {
			fail(calError(err, 'Could not change the temperature unit.'));
		} finally {
			weatherSaving = false;
		}
	}

	// ── Email notification digests ──────────────────────────────────────────
	let notifPrefs: NotificationPreferences | null = null;
	let notifTimezone = '';
	let notifSmtpConfigured = false;
	let savingNotif = false;
	let sendingPreview = false;

	const NOTIF_SCOPE_OPTIONS: { value: NotificationScope; label: string }[] = [
		{ value: 'all', label: 'All my visible tasks (family + my private)' },
		{ value: 'assigned_or_private', label: 'Assigned to me + my private tasks' },
		{ value: 'assigned', label: 'Only tasks assigned to me' },
		{ value: 'family', label: 'Family shared tasks only' }
	];
	const NOTIF_APPROACHING_OPTIONS = [
		{ value: 1, label: 'Today & tomorrow' },
		{ value: 3, label: 'Next 3 days' },
		{ value: 7, label: 'Next 7 days' },
		{ value: 14, label: 'Next 14 days' }
	];
	const NOTIF_WEEKDAYS = [
		'Sunday',
		'Monday',
		'Tuesday',
		'Wednesday',
		'Thursday',
		'Friday',
		'Saturday'
	];
	const NOTIF_HOURS = Array.from({ length: 24 }, (_, h) => ({
		value: h,
		label: `${String(h).padStart(2, '0')}:00`
	}));

	async function loadNotifications() {
		try {
			const data = await notificationsAPI.getPreferences();
			notifPrefs = data.preferences;
			notifTimezone = data.timezone;
			notifSmtpConfigured = data.smtpConfigured;
		} catch {
			notifPrefs = null;
		}
	}

	async function saveNotifications() {
		if (!notifPrefs) return;
		savingNotif = true;
		try {
			const data = await notificationsAPI.updatePreferences({
				dailyEnabled: notifPrefs.dailyEnabled,
				weeklyEnabled: notifPrefs.weeklyEnabled,
				deliveryHour: notifPrefs.deliveryHour,
				weeklyDay: notifPrefs.weeklyDay,
				scope: notifPrefs.scope,
				approachingDays: notifPrefs.approachingDays,
				includeOverdue: notifPrefs.includeOverdue,
				includeApproaching: notifPrefs.includeApproaching,
				includeStarredMyDay: notifPrefs.includeStarredMyDay,
				includeWeeklySummary: notifPrefs.includeWeeklySummary,
				skipWhenEmpty: notifPrefs.skipWhenEmpty
			});
			notifPrefs = data.preferences;
			notifTimezone = data.timezone;
			notifSmtpConfigured = data.smtpConfigured;
			notify('Notification preferences saved.');
		} catch (err) {
			fail(calError(err, 'Could not save your notification preferences.'));
		} finally {
			savingNotif = false;
		}
	}

	async function sendPreviewDigest() {
		if (!notifPrefs) return;
		const cadence: DigestCadence = notifPrefs.dailyEnabled
			? 'daily'
			: notifPrefs.weeklyEnabled
				? 'weekly'
				: 'daily';
		sendingPreview = true;
		try {
			const res = await notificationsAPI.sendTest(cadence);
			notify(`${res.message} ${res.counts.total} task${res.counts.total === 1 ? '' : 's'} included.`);
		} catch (err) {
			fail(calError(err, 'Could not send the preview digest.'));
		} finally {
			sendingPreview = false;
		}
	}

	$: mcpOrigin = browser ? window.location.origin : 'http://localhost:3011';
	$: mcpConfig = newToken
		? `{
  "mcpServers": {
    "criblist": {
      "type": "http",
      "url": "${mcpOrigin}/mcp",
      "headers": {
        "Authorization": "Bearer ${newToken}"
      }
    }
  }
}`
		: '';

	$: user = $appStore.user;
	$: family = $appStore.family;
	$: memberCount = $appStore.members.length;
	$: isPlatformAdmin = $appStore.user?.isPlatformAdmin ?? false;

	// ── Custom task fields ──────────────────────────────────────────────────
	const STARTER_CUSTOM_FIELDS: Array<{ name: string; fieldType: CustomFieldType }> = [
		{ name: 'Cost', fieldType: 'currency' },
		{ name: 'Product Link', fieldType: 'url' },
		{ name: 'Store', fieldType: 'text' },
		{ name: 'Size', fieldType: 'text' }
	];

	let newFieldName = '';
	let newFieldType: CustomFieldType = 'text';
	let newFieldVisibility: Visibility = 'family';
	let creatingField = false;
	let editingFieldId: number | null = null;
	let editFieldName = '';

	$: customFields = $appStore.customFields;

	function setNewFieldVisibility(v: string) {
		newFieldVisibility = v as Visibility;
	}

	function fieldUsageCount(fieldId: number): number {
		return $appStore.containers.filter(
			(c) => !c.archivedAt && !c.deletedAt && (c.customFieldIds ?? []).includes(fieldId)
		).length;
	}

	async function createField(event: SubmitEvent) {
		event.preventDefault();
		const name = newFieldName.trim();
		if (!name || creatingField) return;
		creatingField = true;
		try {
			const created = await customFieldActions.create({
				name,
				fieldType: newFieldType,
				visibility: newFieldVisibility
			});
			if (created) {
				newFieldName = '';
				newFieldType = 'text';
			}
		} finally {
			creatingField = false;
		}
	}

	async function quickAddField(preset: { name: string; fieldType: CustomFieldType }) {
		if (creatingField) return;
		creatingField = true;
		try {
			await customFieldActions.create({
				name: preset.name,
				fieldType: preset.fieldType,
				visibility: newFieldVisibility
			});
		} finally {
			creatingField = false;
		}
	}

	function startRenameField(f: CustomField) {
		editingFieldId = f.id;
		editFieldName = f.name;
	}

	async function saveRenameField(event: SubmitEvent, id: number) {
		event.preventDefault();
		const clean = editFieldName.trim();
		if (!clean) return;
		await customFieldActions.update(id, { name: clean });
		editingFieldId = null;
	}

	async function deleteField(f: CustomField) {
		if (!browser) return;
		const used = fieldUsageCount(f.id);
		const msg =
			used > 0
				? `Delete “${f.name}”? It is attached to ${used} ${used === 1 ? 'project/list' : 'projects/lists'} and all saved values will be removed.`
				: `Delete custom field “${f.name}”?`;
		if (!window.confirm(msg)) return;
		await customFieldActions.remove(f.id);
	}

	async function loadInvitations() {
		try {
			invitations = await familiesAPI.invitations();
			canManage = true;
		} catch {
			canManage = false;
			invitations = [];
		}
	}

	async function invite(event: SubmitEvent) {
		event.preventDefault();
		const email = inviteEmail.trim();
		if (!email) return;
		inviting = true;
		try {
			const res = await familiesAPI.invite(email);
			const fid = res.invitation.familyId ?? family?.id ?? '';
			inviteLink =
				res.inviteUrl || `${browser ? window.location.origin : ''}/join?family=${fid}&token=${res.invitation.token}`;
			inviteEmail = '';
			await loadInvitations();
			notify(
				res.emailSent
					? `Invitation emailed to ${email}.`
					: 'Invitation created — share the link with your family member.'
			);
		} catch (err) {
			const e = err as { response?: { data?: { error?: string } } };
			fail(e.response?.data?.error || 'Could not create the invitation.');
		} finally {
			inviting = false;
		}
	}

	async function revoke(id: number) {
		try {
			await familiesAPI.revoke(id);
			await loadInvitations();
			notify('Invitation revoked.');
		} catch {
			fail('Could not revoke the invitation.');
		}
	}

	async function copy(value: string) {
		if (!browser) return;
		try {
			await navigator.clipboard.writeText(value);
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch {
			fail('Could not copy to the clipboard.');
		}
	}

	async function loadMcpTokens() {
		try {
			mcpTokens = await mcpTokensAPI.list();
		} catch {
			mcpTokens = [];
		}
	}

	async function mintMcpToken(event: SubmitEvent) {
		event.preventDefault();
		minting = true;
		try {
			const res = await mcpTokensAPI.create({
				name: mcpName.trim() || undefined,
				scopes: mcpReadOnly ? ['read'] : ['read', 'write'],
				allowPrivate: mcpAllowPrivate
			});
			newToken = res.token;
			mcpName = '';
			await loadMcpTokens();
			notify('Agent token created — copy it now, it is shown only once.');
		} catch (err) {
			const e = err as { response?: { data?: { error?: string } } };
			fail(e.response?.data?.error || 'Could not create the token.');
		} finally {
			minting = false;
		}
	}

	async function revokeMcpToken(id: string) {
		try {
			await mcpTokensAPI.revoke(id);
			if (newToken) newToken = null;
			await loadMcpTokens();
			notify('Token revoked.');
		} catch {
			fail('Could not revoke the token.');
		}
	}

	async function copyText(value: string, which: 'token' | 'config') {
		if (!browser) return;
		try {
			await navigator.clipboard.writeText(value);
			if (which === 'token') {
				copiedToken = true;
				setTimeout(() => (copiedToken = false), 1500);
			} else {
				copiedConfig = true;
				setTimeout(() => (copiedConfig = false), 1500);
			}
		} catch {
			fail('Could not copy to the clipboard.');
		}
	}

	function scopeLabel(token: McpToken): string {
		const base = token.scopes.includes('write') ? 'Read & write' : 'Read only';
		return token.allowPrivate ? base : `${base} · family only`;
	}

	function formatDate(value: string | null): string {
		if (!value) return 'never';
		try {
			return new Date(value).toLocaleDateString();
		} catch {
			return value;
		}
	}

	async function exportData() {
		if (!family?.id) return;
		exporting = true;
		try {
			const data = await familiesAPI.exportData(family.id);
			const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = `criblist-${family.id}-${data.exportedAt.slice(0, 10)}.json`;
			a.click();
			URL.revokeObjectURL(url);
			notify(`Exported ${data.counts.tasks} tasks and ${data.counts.lists} lists.`);
		} catch {
			fail('Could not export the family data.');
		} finally {
			exporting = false;
		}
	}

	async function restoreData(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file || !family?.id || !browser) return;

		const confirmed = window.confirm(
			'Restoring replaces this family’s lists, projects, tasks, columns and members with the file’s contents. Continue?'
		);
		if (!confirmed) return;

		restoring = true;
		try {
			const payload = JSON.parse(await file.text());
			const res = await familiesAPI.restore(family.id, payload);
			await loadApp();
			notify(`Restored ${res.restored.tasks} tasks and ${res.restored.lists} lists from ${file.name}.`);
		} catch (err) {
			const e = err as { response?: { data?: { error?: string } }; message?: string };
			fail(e.response?.data?.error || e.message || 'Could not restore from that file.');
		} finally {
			restoring = false;
		}
	}

	async function syncNow() {
		syncing = true;
		try {
			await flushOutbox();
			await loadApp();
			refreshOutboxCount();
			notify('Workspace synced.');
		} catch {
			fail('Could not reach the server.');
		} finally {
			syncing = false;
		}
	}

	function signOut() {
		authActions.logout();
		resetApp();
		goto('/login');
	}

	onMount(() => {
		refreshOutboxCount();
		void loadInvitations();
		void loadMcpTokens();
		void loadCalendars();
		void loadWeatherConfig();
		void loadNotifications();
	});

	const card = 'rounded-2xl border border-line-soft bg-surface p-5 shadow-sm';
	const label = 'block text-xs font-bold uppercase tracking-wide text-ink-soft mb-1.5';
	const field =
		'h-11 w-full rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';
</script>

<div class="mx-auto max-w-2xl space-y-5">
	<header>
		<h1 class="font-display text-2xl font-bold text-ink">Settings</h1>
		<p class="text-sm text-ink-soft">Your account, family sharing, and appearance.</p>
	</header>

	<section class={card}>
		<div class="mb-3 flex items-center justify-between gap-3">
			<h2 class="font-display text-lg font-semibold text-ink">Account</h2>
			{#if isPlatformAdmin}
				<span class="inline-flex items-center gap-1.5 rounded-full border border-accent/40 bg-accent-soft px-2.5 py-1 text-xs font-semibold text-ink">
					<Shield size={13} strokeWidth={2.6} class="text-accent" /> Platform Admin
				</span>
			{/if}
		</div>
		<dl class="space-y-2 text-sm">
			<div class="flex justify-between gap-4">
				<dt class="text-ink-soft">Name</dt>
				<dd class="font-medium text-ink">{user ? `${user.firstName} ${user.lastName}` : '—'}</dd>
			</div>
			<div class="flex justify-between gap-4">
				<dt class="text-ink-soft">Email</dt>
				<dd class="truncate font-medium text-ink">{user?.email ?? '—'}</dd>
			</div>
			<div class="flex justify-between gap-4">
				<dt class="text-ink-soft">Family</dt>
				<dd class="font-medium text-ink">{family?.name ?? '—'} · {memberCount} {memberCount === 1 ? 'member' : 'members'}</dd>
			</div>
			{#if family?.code}
				<div class="flex items-center justify-between gap-4">
					<dt class="text-ink-soft">Family code</dt>
					<dd class="flex items-center gap-2 font-mono font-medium text-ink">
						{family.code}
						<button type="button" class="flex h-8 w-8 items-center justify-center rounded-lg text-ink-soft hover:bg-surface2" aria-label="Copy family code" on:click={() => copy(family?.code ?? '')}>
							{#if copied}<Check size={15} class="text-ok-text" />{:else}<Copy size={15} />{/if}
						</button>
					</dd>
				</div>
			{/if}
		</dl>
	</section>

	<section class={card}>
		<h2 class="mb-1 font-display text-lg font-semibold text-ink">Appearance</h2>
		<p class="mb-3 text-sm text-ink-soft">Pick one of eight palettes, light or dark, or build your own.</p>
		<div class="flex items-center justify-between rounded-xl border border-line-soft px-4 py-3">
			<span class="text-sm font-medium text-ink">Theme</span>
			<div class="flex items-center gap-2">
				<span class="text-sm text-ink-soft">Customise</span>
				<ThemePicker variant="surface" />
			</div>
		</div>
	</section>

	<section class={card} id="custom-fields">
		<h2 class="mb-1 flex items-center gap-2 font-display text-lg font-semibold text-ink">
			<SlidersHorizontal size={18} strokeWidth={2.4} /> Custom task fields
		</h2>
		<p class="mb-4 text-sm text-ink-soft">
			Create reusable fields like Cost, Store, Size, or Product Link. Fields stay off by default — attach them
			only to the projects or lists that need them in each project&rsquo;s settings.
		</p>

		<form class="space-y-3 rounded-xl border border-line-soft bg-surface2/40 p-3.5" on:submit={createField}>
			<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
				<div>
					<label class={label} for="cf-name">Field name</label>
					<input
						id="cf-name"
						class={field}
						type="text"
						maxlength="60"
						bind:value={newFieldName}
						placeholder="e.g. Cost, Store, Size, Warranty"
						autocomplete="off"
					/>
				</div>
				<div>
					<label class={label} for="cf-type">Type</label>
					<select id="cf-type" class={field} bind:value={newFieldType}>
						{#each CUSTOM_FIELD_TYPES as t (t)}
							<option value={t}>{CUSTOM_FIELD_TYPE_LABEL[t]}</option>
						{/each}
					</select>
				</div>
			</div>

			<div class="flex flex-col gap-2 sm:flex-row sm:items-end">
				<div class="flex-1">
					<p class={label}>Visibility</p>
					<SegmentedControl
						full
						ariaLabel="Custom field visibility"
						value={newFieldVisibility}
						options={[
							{ value: 'family', label: 'Family', icon: Users },
							{ value: 'private', label: 'Private', icon: Lock }
						]}
						onChange={setNewFieldVisibility}
					/>
				</div>
				<button
					type="submit"
					class="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-50"
					disabled={creatingField || !newFieldName.trim()}
				>
					<Plus size={16} strokeWidth={2.6} /> {creatingField ? 'Adding…' : 'Add field'}
				</button>
			</div>
		</form>

		{#if customFields.length > 0}
			<ul class="mt-4 space-y-2">
				{#each customFields as cf (cf.id)}
					{@const used = fieldUsageCount(cf.id)}
					<li class="rounded-xl border border-line-soft bg-surface px-3 py-2.5">
						{#if editingFieldId === cf.id}
							<form class="flex items-center gap-2" on:submit={(e) => saveRenameField(e, cf.id)}>
								<input
									class="h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
									bind:value={editFieldName}
									maxlength="60"
									aria-label="Rename custom field"
								/>
								<button
									type="submit"
									class="h-10 rounded-lg bg-primary px-3 text-xs font-semibold text-on-primary disabled:opacity-50"
									disabled={!editFieldName.trim()}
								>
									Save
								</button>
								<button
									type="button"
									class="flex h-10 w-10 items-center justify-center rounded-lg text-ink-soft hover:bg-surface2 hover:text-ink"
									aria-label="Cancel"
									on:click={() => (editingFieldId = null)}
								>
									<X size={16} strokeWidth={2.4} />
								</button>
							</form>
						{:else}
							<div class="flex items-center gap-2.5">
								<div class="min-w-0 flex-1">
									<div class="flex flex-wrap items-center gap-1.5">
										<span class="truncate text-sm font-semibold text-ink">{cf.name}</span>
										<span class="rounded-full bg-surface2 px-2 py-0.5 text-[11px] font-semibold text-ink-soft">
											{CUSTOM_FIELD_TYPE_LABEL[cf.fieldType]}
										</span>
										<span class="inline-flex items-center gap-1 rounded-full bg-surface2 px-2 py-0.5 text-[11px] font-semibold text-ink-soft">
											{#if cf.visibility === 'private'}
												<Lock size={10} strokeWidth={2.4} /> Private
											{:else}
												<Users size={10} strokeWidth={2.4} /> Family
											{/if}
										</span>
									</div>
									<p class="mt-0.5 text-xs text-ink-soft">
										{#if used > 0}
											Attached to {used} {used === 1 ? 'project/list' : 'projects/lists'}
										{:else}
											Not attached to any project or list yet
										{/if}
									</p>
								</div>
								<button
									type="button"
									class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-soft hover:bg-surface2 hover:text-ink"
									aria-label="Rename {cf.name}"
									on:click={() => startRenameField(cf)}
								>
									<Pencil size={15} strokeWidth={2.2} />
								</button>
								<button
									type="button"
									class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-soft hover:bg-danger hover:text-danger-text"
									aria-label="Delete {cf.name}"
									on:click={() => deleteField(cf)}
								>
									<Trash2 size={15} strokeWidth={2.2} />
								</button>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{:else}
			<div class="mt-4 rounded-xl border border-dashed border-line-soft p-3.5">
				<p class="text-xs font-semibold text-ink-soft">No custom fields yet. Quick-add a common one or create your own above:</p>
				<div class="mt-2 flex flex-wrap gap-1.5">
					{#each STARTER_CUSTOM_FIELDS as preset (preset.name)}
						<button
							type="button"
							class="inline-flex h-9 items-center gap-1.5 rounded-full border border-line-soft bg-surface px-3 text-xs font-semibold text-ink hover:border-line hover:bg-surface2 disabled:opacity-50"
							disabled={creatingField}
							on:click={() => quickAddField(preset)}
						>
							<Plus size={12} strokeWidth={2.6} />
							{preset.name}
							<span class="text-ink-soft">({CUSTOM_FIELD_TYPE_LABEL[preset.fieldType]})</span>
						</button>
					{/each}
				</div>
			</div>
		{/if}
	</section>

	<section class={card}>
		<h2 class="mb-1 font-display text-lg font-semibold text-ink">Family sharing</h2>
		<p class="mb-3 text-sm text-ink-soft">
			Invite someone by email. We&rsquo;ll build a link you can send them directly.
		</p>

		{#if canManage}
			<form class="flex flex-col gap-2 sm:flex-row" on:submit={invite}>
				<input class={field} type="email" bind:value={inviteEmail} placeholder="family@example.com" aria-label="Invite email" />
				<button
					type="submit"
					class="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-50"
					disabled={inviting || !inviteEmail.trim()}
				>
					<UserPlus size={16} strokeWidth={2.4} /> {inviting ? 'Sending…' : 'Invite'}
				</button>
			</form>

			{#if inviteLink}
				<div class="mt-3 flex items-center gap-2 rounded-xl border border-line-soft bg-surface2/60 p-2">
					<input class="min-w-0 flex-1 bg-transparent px-2 text-sm text-ink" readonly value={inviteLink} aria-label="Invitation link" />
					<button type="button" class="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line-soft px-3 text-sm font-semibold text-ink-soft hover:text-ink" on:click={() => copy(inviteLink)}>
						{#if copied}<Check size={15} class="text-ok-text" />{:else}<Copy size={15} />{/if} Copy
					</button>
				</div>
			{/if}

			{#if invitations.length > 0}
				<ul class="mt-4 space-y-1.5">
					{#each invitations as inv (inv.id)}
						<li class="flex items-center gap-3 rounded-xl border border-line-soft px-3 py-2 text-sm">
							<Mail size={15} class="shrink-0 text-ink-soft" />
							<span class="min-w-0 flex-1 truncate text-ink">{inv.email}</span>
							<span class="rounded-full bg-surface2 px-2 py-0.5 text-[11px] font-semibold text-ink-soft">{inv.status}</span>
							{#if inv.status === 'pending'}
								<button type="button" class="text-xs font-semibold text-danger-text hover:underline" on:click={() => revoke(inv.id)}>Revoke</button>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		{:else}
			<p class="text-sm text-ink-soft">Only the family owner can invite new members.</p>
		{/if}
	</section>

	<section class={card}>
		<h2 class="mb-1 flex items-center gap-2 font-display text-lg font-semibold text-ink">
			<KeyRound size={18} strokeWidth={2.4} /> Agent &amp; MCP access
		</h2>
		<p class="mb-3 text-sm text-ink-soft">
			Give Claude Desktop, Cursor, OpenCode or another MCP client your own token to read and edit your lists. A token
			acts as you, so it only ever sees what you can see.
		</p>

		{#if newToken}
			<div class="mb-4 space-y-3 rounded-xl border border-line-soft bg-surface2/60 p-3">
				<div>
					<p class="text-xs font-bold uppercase tracking-wide text-ink-soft">New token — copy it now</p>
					<p class="mt-0.5 text-sm text-ink-soft">This value is shown once and cannot be recovered.</p>
				</div>
				<div class="flex items-center gap-2 rounded-xl border border-line bg-surface p-2">
					<input class="min-w-0 flex-1 bg-transparent px-2 font-mono text-xs text-ink" readonly value={newToken} aria-label="MCP token" />
					<button type="button" class="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line-soft px-3 text-sm font-semibold text-ink-soft hover:text-ink" on:click={() => copyText(newToken ?? '', 'token')}>
						{#if copiedToken}<Check size={15} class="text-ok-text" />{:else}<Copy size={15} />{/if} Copy
					</button>
				</div>
				<div>
					<div class="mb-1 flex items-center justify-between">
						<p class="text-xs font-bold uppercase tracking-wide text-ink-soft">MCP config</p>
						<button type="button" class="flex items-center gap-1.5 text-xs font-semibold text-ink-soft hover:text-ink" on:click={() => copyText(mcpConfig, 'config')}>
							{#if copiedConfig}<Check size={13} class="text-ok-text" />{:else}<Copy size={13} />{/if} Copy config
						</button>
					</div>
					<pre class="max-h-64 overflow-auto rounded-xl border border-line bg-surface p-3 text-xs text-ink">{mcpConfig}</pre>
				</div>
				<button type="button" class="text-xs font-semibold text-ink-soft hover:underline" on:click={() => (newToken = null)}>Dismiss</button>
			</div>
		{/if}

		<form class="space-y-3" on:submit={mintMcpToken}>
			<div class="flex flex-col gap-2 sm:flex-row">
				<input class={field} type="text" bind:value={mcpName} placeholder="Token name (e.g. Claude)" aria-label="Token name" />
				<button type="submit" class="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-50" disabled={minting}>
					<KeyRound size={16} strokeWidth={2.4} /> {minting ? 'Creating…' : 'Create token'}
				</button>
			</div>
			<div class="flex flex-wrap items-center gap-x-5 gap-y-2">
				<label class="flex items-center gap-2 text-sm text-ink">
					<input type="checkbox" bind:checked={mcpReadOnly} class="h-4 w-4 rounded border-line" /> Read-only
				</label>
				<label class="flex items-center gap-2 text-sm text-ink">
					<input type="checkbox" bind:checked={mcpAllowPrivate} class="h-4 w-4 rounded border-line" /> Allow private items
				</label>
			</div>
		</form>

		{#if mcpTokens.length > 0}
			<ul class="mt-4 space-y-1.5">
				{#each mcpTokens as token (token.id)}
					<li class="flex items-center gap-3 rounded-xl border border-line-soft px-3 py-2 text-sm">
						<KeyRound size={15} class="shrink-0 text-ink-soft" />
						<div class="min-w-0 flex-1">
							<div class="truncate font-medium text-ink">{token.name || 'Untitled token'}</div>
							<div class="truncate text-xs text-ink-soft">
								<code class="font-mono">{token.tokenPrefix}…</code> · {scopeLabel(token)} · last used {formatDate(token.lastUsedAt)}
							</div>
						</div>
						<button type="button" class="flex shrink-0 items-center gap-1 text-xs font-semibold text-danger-text hover:underline" on:click={() => revokeMcpToken(token.id)}>
							<Trash2 size={14} /> Revoke
						</button>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="mt-4 text-sm text-ink-soft">No tokens yet. Create one to connect an agent.</p>
		{/if}
	</section>

	<section class={card} id="calendars">
		<h2 class="mb-1 flex items-center gap-2 font-display text-lg font-semibold text-ink">
			<CalendarDays size={18} strokeWidth={2.4} /> Calendars
		</h2>
		<p class="mb-4 text-sm text-ink-soft">
			See the whole household&rsquo;s schedule in one place, and subscribe to your CribList due dates from
			Google, Hotmail / Outlook.com, or Apple Calendar. Connected feeds refresh every 15 minutes — no OAuth
			setup required.
		</p>

		<!-- Household timezone -->
		<div class="rounded-xl border border-line-soft p-3">
			<label class={label} for="household-timezone">Household timezone</label>
			<div class="flex flex-col gap-2 sm:flex-row">
				<select id="household-timezone" class={field} bind:value={selectedTimezone}>
					{#each timezoneOptions as tz (tz)}
						<option value={tz}>{tz}</option>
					{/each}
				</select>
				<div class="flex shrink-0 flex-wrap gap-2">
					<button
						type="button"
						class="inline-flex h-9 items-center rounded-lg border border-line px-3 text-sm font-semibold text-ink hover:bg-surface2 disabled:opacity-50"
						on:click={saveTimezone}
						disabled={savingTimezone}
						>Save</button
					>
					<button
						type="button"
						class="inline-flex h-9 items-center rounded-lg border border-line px-3 text-sm font-semibold text-ink-soft hover:text-ink"
						on:click={useBrowserTimezone}
						>Use my browser timezone</button
					>
				</div>
			</div>
			<p class="mt-2 text-xs text-ink-soft">
				Events are expanded and grouped per day in this timezone.
			</p>
		</div>

		<!-- Connected calendars (inbound ICS) -->
		<div class="mt-5">
			<h3 class="mb-2 flex items-center gap-2 font-display text-base font-semibold text-ink">
				<CalendarDays size={16} strokeWidth={2.2} /> Connected calendars
			</h3>
			<form class="space-y-3 rounded-xl border border-line-soft p-3" on:submit={addFeed}>
				<input
					class={field}
					bind:value={feedName}
					placeholder="Calendar name (e.g. Family)"
					aria-label="Calendar name"
				/>
				<input
					class={field}
					bind:value={feedUrl}
					placeholder="https://… or webcal://…"
					aria-label="ICS URL"
				/>
				<div class="flex flex-wrap items-center gap-3">
					<div class="flex flex-wrap items-center gap-1.5">
						<button
							type="button"
							class="h-9 rounded-full border px-3 text-xs font-semibold {feedColor === null
								? 'border-accent bg-accent-soft text-ink'
								: 'border-line-soft text-ink-soft'}"
							on:click={() => (feedColor = null)}>None</button
						>
						{#each COLOR_OPTIONS as opt (opt.value)}
							<button
								type="button"
								class="h-9 w-9 rounded-full border-2 {feedColor === opt.value
									? 'border-ink'
									: 'border-transparent'} {opt.swatch}"
								aria-label={opt.label}
								aria-pressed={feedColor === opt.value}
								on:click={() => (feedColor = opt.value)}
							></button>
						{/each}
					</div>
					<label class="sr-only" for="feed-add-share">Share mode</label>
					<select
						id="feed-add-share"
						class="h-9 rounded-lg border border-line bg-surface px-2 text-sm text-ink"
						bind:value={feedShareMode}
					>
						{#each SHARE_MODE_OPTIONS as opt (opt.value)}
							<option value={opt.value}>{opt.label}</option>
						{/each}
					</select>
				</div>
				<button
					type="submit"
					class="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-50"
					disabled={addingFeed || !feedName.trim() || !feedUrl.trim()}
				>
					<Plus size={16} strokeWidth={2.4} /> {addingFeed ? 'Adding…' : 'Add calendar'}
				</button>
			</form>

			<details class="mt-3 rounded-xl border border-line-soft px-3 py-2 text-sm">
				<summary class="cursor-pointer font-semibold text-ink">Where do I find my ICS link?</summary>
				<div class="mt-2 space-y-2 text-ink-soft">
					<p>
						<span class="font-semibold text-ink">Google Calendar:</span> open the calendar&rsquo;s Settings →
						&ldquo;Integrate calendar&rdquo; → copy the <em>Secret address in iCal format</em>.
					</p>
					<p>
						<span class="font-semibold text-ink">Hotmail / Outlook.com:</span> Settings → Calendar → Shared
						calendars → Publish a calendar, then copy the ICS link.
					</p>
					<p>
						<span class="font-semibold text-ink">Apple iCloud:</span> on iCloud.com, select the calendar →
						click the share icon → Public Calendar → copy the <em>webcal://</em> link.
					</p>
				</div>
			</details>

			{#if ownFeeds.length > 0}
				<ul class="mt-3 space-y-2">
					{#each ownFeeds as feed (feed.id)}
						<li class="rounded-xl border border-line-soft px-3 py-2">
							<div class="flex flex-wrap items-center gap-2">
								<span class="h-2.5 w-2.5 shrink-0 rounded-full {feedDot(feed.color)}"></span>
								<span class="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{feed.name}</span>
								<label class="sr-only" for="feed-share-{feed.id}">Share mode</label>
								<select
									id="feed-share-{feed.id}"
									class="h-9 rounded-lg border border-line bg-surface px-2 text-xs font-semibold text-ink"
									value={feed.shareMode}
									on:change={(e) => updateFeedShareMode(feed, e.currentTarget.value)}
								>
									{#each SHARE_MODE_OPTIONS as opt (opt.value)}
										<option value={opt.value}>{opt.label}</option>
									{/each}
								</select>
							</div>
							<div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink-soft">
								<span>Last synced {formatDate(feed.lastSyncedAt)}</span>
								{#if feed.lastError}
									<span
										class="rounded-full border border-danger-line bg-danger px-2 py-0.5 font-semibold text-danger-text"
										>{feed.lastError}</span
									>
								{/if}
								<button
									type="button"
									class="ml-auto inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-2.5 text-xs font-semibold text-ink hover:bg-surface2 disabled:opacity-50"
									on:click={() => syncFeedNow(feed.id)}
									disabled={syncingFeedId === feed.id}
								>
									<RefreshCw size={13} class={syncingFeedId === feed.id ? 'animate-spin' : ''} /> Sync now
								</button>
								<button
									type="button"
									class="inline-flex h-9 items-center gap-1.5 rounded-lg border border-danger-line px-2.5 text-xs font-semibold text-danger-text hover:bg-danger"
									on:click={() => removeFeed(feed)}
								>
									<Trash2 size={13} /> Remove
								</button>
							</div>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="mt-3 text-sm text-ink-soft">No calendars connected yet.</p>
			{/if}

			{#if sharedFeeds.length > 0}
				<h3 class="mb-2 mt-4 font-display text-base font-semibold text-ink">Shared with you</h3>
				<ul class="space-y-2">
					{#each sharedFeeds as feed (feed.id)}
						<li class="flex items-center gap-3 rounded-xl border border-line-soft px-3 py-2 text-sm">
							<span class="h-2.5 w-2.5 shrink-0 rounded-full {feedDot(feed.color)}"></span>
							<div class="min-w-0 flex-1">
								<div class="truncate font-medium text-ink">{feed.name}</div>
								<div class="truncate text-xs text-ink-soft">
									{feed.ownerName} · last synced {formatDate(feed.lastSyncedAt)}
								</div>
							</div>
							<span
								class="shrink-0 rounded-full bg-surface2 px-2 py-0.5 text-[11px] font-semibold text-ink-soft"
								>{shareModeLabel(feed.shareMode)}</span
							>
						</li>
					{/each}
				</ul>
			{/if}
		</div>

		<!-- Outbound ICS -->
		<div class="mt-5">
			<h3 class="mb-2 flex items-center gap-2 font-display text-base font-semibold text-ink">
				<Link2 size={16} strokeWidth={2.2} /> Sync CribList tasks to external calendars
			</h3>

			{#if newCalendarToken}
				<div class="mb-3 space-y-2 rounded-xl border border-line-soft bg-surface2/60 p-3">
					<p class="text-xs font-bold uppercase tracking-wide text-ink-soft">
						New subscription link — copy it now
					</p>
					<p class="text-sm text-ink-soft">This link is shown once. Revoke it here if it ever leaks.</p>
					<div class="flex items-center gap-2 rounded-xl border border-line bg-surface p-2">
						<input
							class="min-w-0 flex-1 bg-transparent px-2 font-mono text-xs text-ink"
							readonly
							value={newCalendarToken.feedUrl}
							aria-label="Subscription URL"
						/>
						<button
							type="button"
							class="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line-soft px-3 text-sm font-semibold text-ink-soft hover:text-ink"
							on:click={copyCalendarLink}
						>
							{#if copiedCalendarLink}<Check size={15} class="text-ok-text" />{:else}<Copy size={15} />{/if}
							Copy
						</button>
					</div>
					<p class="text-xs text-ink-soft">
						Google Calendar: Other calendars → From URL. Hotmail / Outlook.com: Add calendar → Subscribe from
						web. Apple Calendar: File → New Calendar Subscription.
					</p>
					<button
						type="button"
						class="text-xs font-semibold text-ink-soft hover:underline"
						on:click={() => (newCalendarToken = null)}>Dismiss</button
					>
				</div>
			{/if}

			<form class="space-y-3 rounded-xl border border-line-soft p-3" on:submit={createCalendarToken}>
				<div class="flex flex-col gap-2 sm:flex-row">
					<input
						class={field}
						bind:value={tokenLabel}
						placeholder="Label (optional)"
						aria-label="Link label"
					/>
					<label class="sr-only" for="token-scope">Scope</label>
					<select id="token-scope" class={field} bind:value={tokenScope}>
						{#each TOKEN_SCOPE_OPTIONS as opt (opt.value)}
							<option value={opt.value}>{opt.label}</option>
						{/each}
					</select>
				</div>
				<label class="flex items-center gap-2 text-sm text-ink">
					<input type="checkbox" bind:checked={tokenIncludeCompleted} class="h-4 w-4 rounded border-line" />
					Include completed tasks
				</label>
				<button
					type="submit"
					class="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-50"
					disabled={creatingToken}
				>
					<Link2 size={16} strokeWidth={2.4} />
					{creatingToken ? 'Creating…' : 'Create subscription link'}
				</button>
			</form>

			{#if calendarTokens.length > 0}
				<ul class="mt-3 space-y-1.5">
					{#each calendarTokens as token (token.id)}
						<li class="flex items-center gap-3 rounded-xl border border-line-soft px-3 py-2 text-sm">
							<Link2 size={15} class="shrink-0 text-ink-soft" />
							<div class="min-w-0 flex-1">
								<div class="truncate font-medium text-ink">{token.name || 'Subscription link'}</div>
								<div class="truncate text-xs text-ink-soft">
									<code class="font-mono">{token.tokenPrefix}…</code> · {calendarScopeLabel(token)}
									{token.includeCompleted ? ' · completed included' : ''} · last fetched {formatDate(
										token.lastUsedAt
									)}
								</div>
							</div>
							<button
								type="button"
								class="flex shrink-0 items-center gap-1 text-xs font-semibold text-danger-text hover:underline"
								on:click={() => revokeCalendarToken(token.id)}
							>
								<Trash2 size={14} /> Revoke
							</button>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="mt-3 text-sm text-ink-soft">No subscription links yet.</p>
			{/if}
		</div>
	</section>

	<section class={card} id="weather">
		<h2 class="mb-1 flex items-center gap-2 font-display text-lg font-semibold text-ink">
			<CloudSun size={18} strokeWidth={2.4} /> Weather
		</h2>
		<p class="mb-4 text-sm text-ink-soft">
			Set the household location for the My Day briefing and the weather-aware Day Planner. The
			forecast comes from Open-Meteo and needs no account or API key.
		</p>

		{#if weatherConfigured}
			<div class="flex flex-wrap items-center gap-3 rounded-xl border border-line-soft p-3">
				<span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface2 text-primary">
					<MapPin size={16} strokeWidth={2.2} />
				</span>
				<div class="min-w-0 flex-1">
					<p class="truncate text-sm font-semibold text-ink">{weatherLocationName}</p>
					<p class="text-xs text-ink-soft">Used for the household weather briefing.</p>
				</div>
				<div class="shrink-0">
					<span class="sr-only">Temperature unit</span>
					<SegmentedControl
						ariaLabel="Temperature unit"
						value={weatherUnit}
						options={[
							{ value: 'fahrenheit', label: '°F' },
							{ value: 'celsius', label: '°C' }
						]}
						onChange={(v) => saveWeatherUnit(v)}
					/>
				</div>
			</div>
		{/if}

		<div class="mt-3 rounded-xl border border-line-soft p-3">
			<label class={label} for="weather-location-search"
				>{weatherConfigured ? 'Change location' : 'Location'}</label
			>
			<input
				id="weather-location-search"
				class={field}
				placeholder="Search for your town or city…"
				bind:value={weatherQuery}
				on:input={onWeatherQueryInput}
				aria-label="Search for a weather location"
			/>
			{#if !weatherConfigured}
				<div class="mt-3">
					<p class="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-soft">Temperature unit</p>
					<SegmentedControl
						ariaLabel="Temperature unit"
						value={weatherUnit}
						options={[
							{ value: 'fahrenheit', label: '°F' },
							{ value: 'celsius', label: '°C' }
						]}
						onChange={handleDraftUnit}
					/>
				</div>
			{/if}
			{#if weatherSearching}
				<p class="mt-2 text-xs text-ink-soft">Searching…</p>
			{:else if weatherResults.length > 0}
				<ul class="mt-2 space-y-1">
					{#each weatherResults as opt (weatherOptionLabel(opt))}
						<li>
							<button
								type="button"
								class="flex min-h-[44px] w-full items-center gap-2 rounded-lg border border-line-soft bg-surface px-3 text-left text-sm text-ink hover:border-line disabled:opacity-50"
								disabled={weatherSaving}
								on:click={() => saveWeatherLocation(opt)}
							>
								<MapPin size={14} strokeWidth={2.2} class="shrink-0 text-ink-soft" />
								<span class="min-w-0 flex-1 truncate">{weatherOptionLabel(opt)}</span>
							</button>
						</li>
					{/each}
				</ul>
			{:else if weatherQuery.trim().length >= 2}
				<p class="mt-2 text-xs text-ink-soft">No matching places — try another spelling.</p>
			{/if}
		</div>
	</section>

	<section class={card} id="notifications">
		<h2 class="mb-1 flex items-center gap-2 font-display text-lg font-semibold text-ink">
			<Bell size={18} strokeWidth={2.4} /> Email notifications
		</h2>
		<p class="mb-4 text-sm text-ink-soft">
			Get a proactive email digest of the tasks that are overdue or coming up. Daily and weekly
			digests are sent in the household timezone and only ever include tasks you are allowed to
			see.
		</p>

		{#if !notifSmtpConfigured}
			<p class="mb-4 rounded-xl border border-line-soft bg-surface2 p-3 text-xs text-ink-soft">
				Outbound email (SMTP) isn&rsquo;t configured on this instance yet. You can save your
				preferences now; digests will begin sending once a platform admin configures SMTP.
			</p>
		{/if}

		{#if notifPrefs}
			<div class="rounded-xl border border-line-soft p-3">
				<label class="flex min-h-[44px] items-center gap-3">
					<input type="checkbox" class="h-5 w-5" bind:checked={notifPrefs.dailyEnabled} />
					<span class="text-sm font-semibold text-ink">Daily morning digest</span>
				</label>
				<div class="mt-2">
					<label class={label} for="notif-hour">Delivery time ({notifTimezone})</label>
					<select id="notif-hour" class={field} bind:value={notifPrefs.deliveryHour}>
						{#each NOTIF_HOURS as h (h.value)}
							<option value={h.value}>{h.label}</option>
						{/each}
					</select>
				</div>
			</div>

			<div class="mt-3 rounded-xl border border-line-soft p-3">
				<label class="flex min-h-[44px] items-center gap-3">
					<input type="checkbox" class="h-5 w-5" bind:checked={notifPrefs.weeklyEnabled} />
					<span class="text-sm font-semibold text-ink">Weekly planning digest</span>
				</label>
				<div class="mt-2">
					<label class={label} for="notif-weekday">Day of week</label>
					<select id="notif-weekday" class={field} bind:value={notifPrefs.weeklyDay}>
						{#each NOTIF_WEEKDAYS as day, i (day)}
							<option value={i}>{day}</option>
						{/each}
					</select>
					<p class="mt-1.5 text-xs text-ink-soft">
						Uses the same delivery time as the daily digest.
					</p>
				</div>
			</div>

			<div class="mt-3 grid gap-3 sm:grid-cols-2">
				<div>
					<label class={label} for="notif-scope">Task scope</label>
					<select id="notif-scope" class={field} bind:value={notifPrefs.scope}>
						{#each NOTIF_SCOPE_OPTIONS as opt (opt.value)}
							<option value={opt.value}>{opt.label}</option>
						{/each}
					</select>
				</div>
				<div>
					<label class={label} for="notif-window">Approaching window</label>
					<select id="notif-window" class={field} bind:value={notifPrefs.approachingDays}>
						{#each NOTIF_APPROACHING_OPTIONS as opt (opt.value)}
							<option value={opt.value}>{opt.label}</option>
						{/each}
					</select>
				</div>
			</div>

			<fieldset class="mt-4">
				<legend class={label}>Categories to include</legend>
				<div class="space-y-1">
					<label class="flex min-h-[36px] items-center gap-3 text-sm text-ink">
						<input type="checkbox" class="h-5 w-5" bind:checked={notifPrefs.includeOverdue} />
						Overdue tasks
					</label>
					<label class="flex min-h-[36px] items-center gap-3 text-sm text-ink">
						<input type="checkbox" class="h-5 w-5" bind:checked={notifPrefs.includeApproaching} />
						Due today &amp; approaching
					</label>
					<label class="flex min-h-[36px] items-center gap-3 text-sm text-ink">
						<input type="checkbox" class="h-5 w-5" bind:checked={notifPrefs.includeStarredMyDay} />
						My Day &amp; Starred
					</label>
					<label class="flex min-h-[36px] items-center gap-3 text-sm text-ink">
						<input type="checkbox" class="h-5 w-5" bind:checked={notifPrefs.includeWeeklySummary} />
						Weekly activity recap (weekly digest)
					</label>
					<label class="flex min-h-[36px] items-center gap-3 text-sm text-ink">
						<input type="checkbox" class="h-5 w-5" bind:checked={notifPrefs.skipWhenEmpty} />
						Only send when there are tasks to show
					</label>
				</div>
			</fieldset>

			<div class="mt-4 flex flex-col gap-2 sm:flex-row">
				<button
					type="button"
					class="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary hover:opacity-90 disabled:opacity-50"
					on:click={saveNotifications}
					disabled={savingNotif}
				>
					<Check size={16} strokeWidth={2.6} /> {savingNotif ? 'Saving…' : 'Save preferences'}
				</button>
				<button
					type="button"
					class="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-line px-4 text-sm font-semibold text-ink hover:bg-surface2 disabled:opacity-50"
					on:click={sendPreviewDigest}
					disabled={sendingPreview || !notifSmtpConfigured}
				>
					<Mail size={16} strokeWidth={2.4} /> {sendingPreview ? 'Sending…' : 'Send preview digest'}
				</button>
			</div>
		{:else}
			<p class="text-sm text-ink-soft">Loading notification preferences…</p>
		{/if}
	</section>

	<section class={card}>
		<h2 class="mb-1 flex items-center gap-2 font-display text-lg font-semibold text-ink">
			<DatabaseBackup size={18} strokeWidth={2.4} /> Data
		</h2>
		<p class="mb-3 text-sm text-ink-soft">
			Move this family&rsquo;s whole dataset in and out as JSON — a portable copy you can keep anywhere,
			separate from the encrypted volume backup.
		</p>

		<div class="flex flex-col gap-2 sm:flex-row">
			<button
				type="button"
				class="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-line px-4 text-sm font-semibold text-ink hover:bg-surface2 disabled:opacity-50"
				on:click={exportData}
				disabled={exporting}
			>
				<DatabaseBackup size={16} strokeWidth={2.4} /> {exporting ? 'Exporting…' : 'Export family data'}
			</button>

			{#if canManage}
				<label
					class="inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary {restoring
						? 'opacity-50'
						: ''}"
				>
					<Upload size={16} strokeWidth={2.4} /> {restoring ? 'Restoring…' : 'Restore from file'}
					<input
						type="file"
						accept="application/json,.json"
						class="hidden"
						on:change={restoreData}
						disabled={restoring}
					/>
				</label>
			{/if}
		</div>

		<p class="mt-3 text-xs text-ink-soft">
			{#if canManage}
				A restore replaces this family&rsquo;s data with the file&rsquo;s contents. The export is readable JSON,
				not the encrypted volume — treat it as private household information.
			{:else}
				Export includes everything shared with you. Only an owner or admin can restore.
			{/if}
		</p>
	</section>

	<section class={card}>
		<h2 class="mb-1 font-display text-lg font-semibold text-ink">Offline changes</h2>
		<p class="mb-3 text-sm text-ink-soft">
			{$outboxCount > 0 ? `${$outboxCount} change(s) waiting to sync.` : 'Everything is synced.'}
		</p>
		<button
			type="button"
			class="inline-flex h-11 items-center gap-2 rounded-xl border border-line px-4 text-sm font-semibold text-ink hover:bg-surface2 disabled:opacity-50"
			on:click={syncNow}
			disabled={syncing}
		>
			<RefreshCw size={16} strokeWidth={2.4} class={syncing ? 'animate-spin' : ''} /> Sync now
		</button>
	</section>

	<section class={card}>
		<h2 class="mb-1 flex items-center gap-2 font-display text-lg font-semibold text-ink">
			<LifeBuoy size={18} strokeWidth={2.4} /> Help &amp; support
		</h2>
		<p class="mb-3 text-sm text-ink-soft">
			The docs site covers installation, the user guide, configuration, and the security model. Found a
			bug or something behaving unexpectedly? Report it in the community Discord — no GitHub account
			needed.
		</p>
		<div class="flex flex-col gap-2 sm:flex-row">
			<a
				href={DOCS_URL}
				target="_blank"
				rel="noopener noreferrer"
				class="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary hover:opacity-90"
			>
				<BookOpen size={16} strokeWidth={2.4} /> Documentation
			</a>
			<a
				href={SUPPORT_URL}
				target="_blank"
				rel="noopener noreferrer"
				class="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-line px-4 text-sm font-semibold text-ink hover:bg-surface2"
			>
				<Bug size={16} strokeWidth={2.4} /> Report an issue
			</a>
		</div>
		<p class="mt-3 text-xs text-ink-soft">
			Please report security problems through a
			<a
				href={SECURITY_URL}
				target="_blank"
				rel="noopener noreferrer"
				class="font-semibold text-accent hover:underline">private advisory</a
			>, not a public channel.
		</p>
	</section>

	{#if isPlatformAdmin}
		<AdminPanel isAdmin={isPlatformAdmin} />
	{/if}

	<section class={card}>
		<button
			type="button"
			class="inline-flex h-11 items-center gap-2 rounded-xl border border-danger-line px-4 text-sm font-semibold text-danger-text hover:bg-danger"
			on:click={signOut}
		>
			<LogOut size={16} strokeWidth={2.4} /> Sign out
		</button>
	</section>
</div>
