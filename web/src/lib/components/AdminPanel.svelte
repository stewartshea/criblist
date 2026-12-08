<script lang="ts">
	// The Platform Admin panel: instance settings (sign-up, email verification,
	// SMTP), a live system overview, and a read-only registry inspector. The
	// settings page only mounts this for platform admins, so everything loads on
	// mount — the same refresh the Admin section does when it appears.
	import { onMount } from 'svelte';
	import { notify, fail } from '$lib/stores/feedback';
	import {
		settingsAPI,
		type AppSettings,
		type ComponentStatus,
		type RegistryUserRow,
		type RegistryView,
		type SystemOverview
	} from '$lib/api';
	import { Shield, RefreshCw, Mail, Save } from 'lucide-svelte';

	export let isAdmin = true;

	// ── Instance settings ───────────────────────────────────────────────────
	let appSettings: AppSettings | null = null;
	let savingSettings = false;
	let testingSmtp = false;
	let smtpHost = '';
	let smtpPort: number | null = 587;
	let smtpUser = '';
	let smtpPass = '';
	let smtpFrom = '';
	let signupEnabled = true;
	let signupEnvLocked = false;
	let emailVerificationSetting = false;

	// ── System overview ─────────────────────────────────────────────────────
	let systemOverview: SystemOverview | null = null;
	let loadingOverview = false;
	let overviewError = '';

	// ── Registry inspector ──────────────────────────────────────────────────
	let registryView: RegistryView | null = null;
	let loadingRegistry = false;
	let registryError = '';

	function formatBytes(bytes: number | null | undefined): string {
		if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
		if (bytes < 1024) return `${Math.round(bytes)} B`;
		const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
		let value = bytes / 1024;
		let i = 0;
		while (value >= 1024 && i < units.length - 1) {
			value /= 1024;
			i += 1;
		}
		return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
	}

	function formatDuration(seconds: number): string {
		if (!Number.isFinite(seconds) || seconds < 0) return '—';
		const s = Math.floor(seconds);
		const d = Math.floor(s / 86_400);
		const h = Math.floor((s % 86_400) / 3600);
		const m = Math.floor((s % 3600) / 60);
		if (d > 0) return `${d}d ${h}h`;
		if (h > 0) return `${h}h ${m}m`;
		if (m > 0) return `${m}m ${s % 60}s`;
		return `${s}s`;
	}

	function fmtDate(iso: string | null | undefined): string {
		if (!iso) return '—';
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return iso;
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
	}

	function statusDot(status: ComponentStatus): string {
		return status === 'ok' ? 'bg-ok-text' : status === 'warn' ? 'bg-accent' : 'bg-danger-text';
	}
	function statusText(status: ComponentStatus): string {
		return status === 'ok' ? 'text-ok-text' : status === 'warn' ? 'text-ink-soft' : 'text-danger-text';
	}
	function statusLabel(status: ComponentStatus): string {
		return status === 'ok' ? 'OK' : status === 'warn' ? 'Attention' : 'Down';
	}

	$: overviewTiles = systemOverview
		? [
				{
					label: 'Families',
					value: String(systemOverview.rollup.activeFamilies),
					hint:
						systemOverview.rollup.orphanedFamilies > 0
							? `${systemOverview.rollup.orphanedFamilies} retained · no accounts`
							: 'all with accounts'
				},
				{
					label: 'Accounts',
					value: String(systemOverview.rollup.accounts),
					hint: `${systemOverview.rollup.platformAdmins} platform admin${systemOverview.rollup.platformAdmins === 1 ? '' : 's'}`
				},
				{
					label: 'Family DBs',
					value: String(systemOverview.rollup.familyDbFiles),
					hint: formatBytes(systemOverview.rollup.familyDbBytes)
				},
				{ label: 'Registry size', value: formatBytes(systemOverview.rollup.registryBytes), hint: 'control plane' },
				{
					label: 'Uptime',
					value: formatDuration(systemOverview.instance.uptimeSeconds),
					hint: `PID ${systemOverview.instance.pid}`
				},
				{
					label: 'Memory (RSS)',
					value: formatBytes(systemOverview.instance.memoryRssBytes),
					hint: `heap ${formatBytes(systemOverview.instance.memoryHeapUsedBytes)}`
				}
			]
		: [];

	let registryActiveFamilies = 0;
	$: registryActiveFamilies = registryView
		? registryView.families.filter((f) => f.accountCount > 0).length
		: 0;
	$: registryRetainedFamilies = registryView
		? registryView.families.length - registryActiveFamilies
		: 0;

	const card = 'rounded-2xl border border-line-soft bg-surface p-5 shadow-sm';
	const label = 'block text-xs font-bold uppercase tracking-wide text-ink-soft mb-1.5';
	const field =
		'h-11 w-full rounded-xl border border-line bg-surface px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';

	async function loadAppSettings() {
		try {
			const s = await settingsAPI.get();
			appSettings = s;
			smtpHost = s.smtpHost || '';
			smtpPort = s.smtpPort || 587;
			smtpUser = s.smtpUser || '';
			smtpFrom = s.smtpFrom || '';
			signupEnabled = s.signupEnabled;
			signupEnvLocked = s.signupEnvLocked === true;
			emailVerificationSetting = s.emailVerification;
		} catch {
			appSettings = null;
		}
	}

	async function saveAppSettings() {
		savingSettings = true;
		try {
			const body: Record<string, unknown> = {
				signupEnabled,
				emailVerification: emailVerificationSetting,
				smtpHost: smtpHost.trim() || null,
				smtpPort: smtpPort || null,
				smtpUser: smtpUser.trim() || null,
				smtpFrom: smtpFrom.trim() || null
			};
			// Only send the password when the admin actually typed one, so saving
			// other fields never wipes a stored credential.
			if (smtpPass.trim()) body.smtpPass = smtpPass.trim();
			const res = await settingsAPI.update(body as any);
			appSettings = res.settings;
			smtpPass = '';
			notify('Settings saved.');
		} catch (err) {
			const e = err as { response?: { data?: { error?: string } } };
			fail(e.response?.data?.error || 'Failed to save settings.');
		} finally {
			savingSettings = false;
		}
	}

	function toggleSignup(event: Event) {
		signupEnabled = (event.currentTarget as HTMLInputElement).checked;
		void saveAppSettings();
	}

	function toggleEmailVerification(event: Event) {
		emailVerificationSetting = (event.currentTarget as HTMLInputElement).checked;
		void saveAppSettings();
	}

	async function testSmtp() {
		testingSmtp = true;
		try {
			const res = await settingsAPI.test();
			notify(res.message || 'Test email sent.');
		} catch (err) {
			const e = err as { response?: { data?: { error?: string } } };
			fail(e.response?.data?.error || 'Test failed.');
		} finally {
			testingSmtp = false;
		}
	}

	async function loadOverview() {
		loadingOverview = true;
		overviewError = '';
		try {
			systemOverview = await settingsAPI.overview();
		} catch (err) {
			systemOverview = null;
			const e = err as { response?: { data?: { error?: string } } };
			overviewError = e.response?.data?.error || 'Could not load system status.';
		} finally {
			loadingOverview = false;
		}
	}

	async function loadRegistry() {
		loadingRegistry = true;
		registryError = '';
		try {
			registryView = await settingsAPI.registry();
		} catch (err) {
			registryView = null;
			const e = err as { response?: { data?: { error?: string } } };
			registryError = e.response?.data?.error || 'Could not load the registry.';
		} finally {
			loadingRegistry = false;
		}
	}

	onMount(() => {
		if (!isAdmin) return;
		void loadAppSettings();
		void loadOverview();
		void loadRegistry();
	});
</script>

<section class="{card} border-accent/40">
	<div class="mb-4 flex items-center gap-2">
		<Shield size={20} strokeWidth={2.4} class="text-accent" />
		<div>
			<h2 class="font-display text-lg font-semibold text-ink">Platform Admin</h2>
			<p class="text-sm text-ink-soft">Instance-wide settings and a read-only view of this server.</p>
		</div>
	</div>

	<!-- Instance settings -->
	<div class="rounded-xl border border-line-soft p-4">
		<h3 class="mb-3 font-display text-sm font-semibold text-ink">Instance settings</h3>
		<div class="space-y-3">
			<label class="flex items-start gap-3 text-sm text-ink">
				<input
					type="checkbox"
					class="mt-0.5 h-4 w-4 rounded border-line"
					checked={signupEnabled}
					disabled={signupEnvLocked}
					on:change={toggleSignup}
				/>
				<span>
					Allow new account sign up
					<span class="block text-xs text-ink-soft">When off, registration is blocked for new accounts.</span>
				</span>
			</label>
			{#if signupEnvLocked}
				<p class="text-xs text-ink-soft">
					Controlled by the <span class="font-mono">SIGNUP_ENABLED</span> environment variable — this toggle is locked.
				</p>
			{/if}
			<label class="flex items-start gap-3 text-sm text-ink">
				<input
					type="checkbox"
					class="mt-0.5 h-4 w-4 rounded border-line"
					checked={emailVerificationSetting}
					on:change={toggleEmailVerification}
				/>
				<span>
					Require email verification
					<span class="block text-xs text-ink-soft">New users must click a link emailed to them before they can sign in. Requires SMTP.</span>
				</span>
			</label>
			{#if emailVerificationSetting && appSettings && !appSettings.smtpConfigured}
				<div class="rounded-xl border border-danger-line bg-danger px-3 py-2 text-sm text-danger-text">
					Email verification is on, but SMTP is not configured — verification emails will not be sent, and new accounts will be stuck unable to sign in. Configure SMTP below before enabling it.
				</div>
			{/if}
		</div>
	</div>

	<!-- SMTP -->
	<div class="mt-4 rounded-xl border border-line-soft p-4">
		<h3 class="mb-1 flex items-center gap-2 font-display text-sm font-semibold text-ink">
			<Mail size={16} strokeWidth={2.4} /> SMTP / outbound email
		</h3>
		<p class="mb-3 text-sm text-ink-soft">
			Used to deliver invitations, email verification, password reset, and test messages.
		</p>
		<div class="grid gap-3 sm:grid-cols-2">
			<div>
				<label class={label} for="smtp-host">Host</label>
				<input id="smtp-host" class={field} type="text" bind:value={smtpHost} placeholder="smtp.example.com" />
			</div>
			<div>
				<label class={label} for="smtp-port">Port</label>
				<input id="smtp-port" class={field} type="number" bind:value={smtpPort} placeholder="587" />
			</div>
			<div>
				<label class={label} for="smtp-user">Username</label>
				<input id="smtp-user" class={field} type="text" bind:value={smtpUser} placeholder="user@example.com" />
			</div>
			<div>
				<label class={label} for="smtp-pass">Password</label>
				<input id="smtp-pass" class={field} type="password" bind:value={smtpPass} placeholder="••••••" autocomplete="new-password" />
			</div>
			<div class="sm:col-span-2">
				<label class={label} for="smtp-from">From address</label>
				<input id="smtp-from" class={field} type="text" bind:value={smtpFrom} placeholder="CribList <criblist@example.com>" />
			</div>
		</div>
		<div class="mt-3 flex flex-wrap gap-2">
			<button
				type="button"
				class="inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
				on:click={saveAppSettings}
				disabled={savingSettings}
			>
				<Save size={16} strokeWidth={2.4} /> {savingSettings ? 'Saving…' : 'Save settings'}
			</button>
			<button
				type="button"
				class="inline-flex h-11 items-center gap-2 rounded-xl border border-line px-4 text-sm font-semibold text-ink hover:bg-surface2 disabled:opacity-50"
				on:click={testSmtp}
				disabled={testingSmtp}
			>
				{testingSmtp ? 'Sending…' : 'Send test email'}
			</button>
		</div>
	</div>

	<!-- System status -->
	<div class="mt-4 rounded-xl border border-line-soft p-4">
		<div class="mb-3 flex items-start justify-between gap-3">
			<div>
				<h3 class="font-display text-sm font-semibold text-ink">System status</h3>
				<p class="text-sm text-ink-soft">Roll-up of this instance: accounts, storage, and component health.</p>
			</div>
			<button
				type="button"
				class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-semibold text-ink-soft hover:text-ink disabled:opacity-50"
				on:click={loadOverview}
				disabled={loadingOverview}
			>
				<RefreshCw size={14} class={loadingOverview ? 'animate-spin' : ''} /> Refresh
			</button>
		</div>

		{#if overviewError}
			<div class="rounded-xl border border-danger-line bg-danger px-3 py-2 text-sm text-danger-text">{overviewError}</div>
		{:else if !systemOverview}
			<p class="text-sm text-ink-soft">Loading system status…</p>
		{:else}
			<div class="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
				{#each overviewTiles as tile (tile.label)}
					<div class="rounded-xl border border-line-soft bg-surface px-3 py-2.5">
						<p class="text-xs leading-tight text-ink-soft">{tile.label}</p>
						<p class="mt-0.5 font-display text-2xl font-semibold leading-tight text-ink">{tile.value}</p>
						<p class="mt-0.5 text-[11px] leading-tight text-ink-soft">{tile.hint}</p>
					</div>
				{/each}
			</div>

			<h4 class="mb-2 text-xs font-bold uppercase tracking-wider text-ink-soft">Components</h4>
			<div class="flex flex-col divide-y divide-line-soft overflow-hidden rounded-xl border border-line-soft">
				{#each systemOverview.components as cmp (cmp.key)}
					<div class="flex flex-col gap-2 p-3">
						<div class="flex items-start gap-2">
							<span class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full {statusDot(cmp.status)}" aria-hidden="true"></span>
							<div class="min-w-0 flex-1">
								<div class="flex flex-wrap items-baseline gap-x-2">
									<span class="font-medium text-ink">{cmp.name}</span>
									<span class="text-xs font-semibold {statusText(cmp.status)}">{statusLabel(cmp.status)}</span>
								</div>
								<p class="break-words text-sm text-ink-soft">{cmp.summary}</p>
							</div>
						</div>
						{#if cmp.usagePct !== null}
							<div class="ml-[18px] h-1.5 overflow-hidden rounded-full bg-surface2" aria-hidden="true">
								<div class="h-full {statusDot(cmp.status)}" style={`width: ${Math.min(100, Math.max(0, cmp.usagePct))}%`}></div>
							</div>
						{/if}
						<div class="ml-[18px] flex flex-wrap gap-x-4 gap-y-1">
							{#each cmp.metrics as m (m.label)}
								<span class="text-xs text-ink-soft">{m.label}: <span class="text-ink">{m.value}</span></span>
							{/each}
						</div>
					</div>
				{/each}
			</div>

			<p class="mt-3 break-words text-[11px] text-ink-soft">
				Node {systemOverview.instance.node} · {systemOverview.instance.platform} · host {systemOverview.instance.hostname} · PID {systemOverview.instance.pid} · data {systemOverview.instance.dataDir}
			</p>
		{/if}
	</div>

	<!-- Registry inspector -->
	<div class="mt-4 rounded-xl border border-line-soft p-4">
		<div class="mb-3 flex items-start justify-between gap-3">
			<div>
				<h3 class="font-display text-sm font-semibold text-ink">Instance registry</h3>
				<p class="text-sm text-ink-soft">Read-only rows of the control plane: families and accounts. Secrets and reset tokens are never shown.</p>
			</div>
			<button
				type="button"
				class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-semibold text-ink-soft hover:text-ink disabled:opacity-50"
				on:click={loadRegistry}
				disabled={loadingRegistry}
			>
				<RefreshCw size={14} class={loadingRegistry ? 'animate-spin' : ''} /> Refresh
			</button>
		</div>

		{#if registryError}
			<div class="rounded-xl border border-danger-line bg-danger px-3 py-2 text-sm text-danger-text">{registryError}</div>
		{:else if !registryView}
			<p class="text-sm text-ink-soft">Loading registry…</p>
		{:else}
			<div class="space-y-4">
				<section>
					<h4 class="mb-2 text-xs font-bold uppercase tracking-wider text-ink-soft">Families ({registryActiveFamilies})</h4>
					{#if registryRetainedFamilies > 0}
						<p class="mb-2 text-xs text-ink-soft">+ {registryRetainedFamilies} retained without accounts</p>
					{/if}
					{#if registryView.families.length === 0}
						<p class="text-sm text-ink-soft">No families provisioned yet.</p>
					{:else}
						<div class="overflow-x-auto rounded-xl border border-line-soft">
							<table class="w-full min-w-[560px] text-sm">
								<thead>
									<tr class="bg-surface2 text-left text-xs text-ink-soft">
										<th class="px-3 py-2 font-semibold">Family</th>
										<th class="px-3 py-2 font-semibold">Name</th>
										<th class="px-3 py-2 font-semibold">Code</th>
										<th class="px-3 py-2 font-semibold">Members</th>
										<th class="px-3 py-2 font-semibold">Created</th>
									</tr>
								</thead>
								<tbody>
									{#each registryView.families as fam (fam.familyId)}
										<tr class="border-t border-line-soft">
											<td class="whitespace-nowrap px-3 py-2 font-mono text-xs text-ink">{fam.familyId}</td>
											<td class="whitespace-nowrap px-3 py-2 text-ink">{fam.name}</td>
											<td class="whitespace-nowrap px-3 py-2 font-mono text-xs text-ink-soft">{fam.familyCode || '—'}</td>
											<td class="whitespace-nowrap px-3 py-2">
												{#if fam.accountCount > 0}
													<span class="inline-flex items-center gap-1.5">
														<span class="h-2 w-2 rounded-full bg-ok-text" aria-hidden="true"></span>
														<span class="text-ink">{fam.accountCount}</span>
													</span>
												{:else}
													<span class="inline-flex items-center rounded-full bg-surface2 px-2 py-0.5 text-[11px] text-ink-soft">none · retained</span>
												{/if}
											</td>
											<td class="whitespace-nowrap px-3 py-2 tabular-nums text-ink-soft">{fmtDate(fam.createdAt)}</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/if}
				</section>

				<section>
					<h4 class="mb-2 text-xs font-bold uppercase tracking-wider text-ink-soft">Accounts ({registryView.users.length})</h4>
					{#if registryView.users.length === 0}
						<p class="text-sm text-ink-soft">No accounts yet.</p>
					{:else}
						<div class="overflow-x-auto rounded-xl border border-line-soft">
							<table class="w-full min-w-[720px] text-sm">
								<thead>
									<tr class="bg-surface2 text-left text-xs text-ink-soft">
										<th class="px-3 py-2 font-semibold">Email</th>
										<th class="px-3 py-2 font-semibold">Role</th>
										<th class="px-3 py-2 font-semibold">Admin</th>
										<th class="px-3 py-2 font-semibold">Family</th>
										<th class="px-3 py-2 font-semibold">MCP tokens</th>
										<th class="px-3 py-2 font-semibold">Last sign-in</th>
									</tr>
								</thead>
								<tbody>
									{#each registryView.users as usr (usr.userId + usr.familyId)}
										<tr class="border-t border-line-soft">
											<td class="whitespace-nowrap px-3 py-2 text-ink">{usr.email}</td>
											<td class="whitespace-nowrap px-3 py-2 text-ink-soft">{usr.role}</td>
											<td class="whitespace-nowrap px-3 py-2">
												{#if usr.isPlatformAdmin}
													<span class="inline-flex items-center gap-1.5">
														<span class="h-2 w-2 rounded-full bg-ok-text" aria-hidden="true"></span>
														<span class="text-ink">platform admin</span>
													</span>
												{:else}
													<span class="text-ink-soft">—</span>
												{/if}
											</td>
											<td class="whitespace-nowrap px-3 py-2 font-mono text-xs text-ink-soft">{usr.familyId}</td>
											<td class="whitespace-nowrap px-3 py-2 tabular-nums text-ink-soft">{usr.mcpTokenCount}</td>
											<td class="whitespace-nowrap px-3 py-2 tabular-nums text-ink-soft">{fmtDate(usr.lastLoginAt)}</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/if}
				</section>
			</div>
		{/if}
	</div>
</section>
