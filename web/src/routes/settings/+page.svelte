<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import { familiesAPI, flushOutbox, refreshOutboxCount, outboxCount, mcpTokensAPI } from '$lib/api';
	import { appStore, loadApp, resetApp } from '$lib/stores/app';
	import { authActions } from '$lib/stores/auth';
	import { notify, fail } from '$lib/stores/feedback';
	import ThemePicker from '$lib/components/ThemePicker.svelte';
	import AdminPanel from '$lib/components/AdminPanel.svelte';
	import { Copy, LogOut, RefreshCw, Mail, UserPlus, Check, KeyRound, Trash2, Shield, DatabaseBackup, Upload } from 'lucide-svelte';
	import type { Invitation, McpToken } from '$lib/api';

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
