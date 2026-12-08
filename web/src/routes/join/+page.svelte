<script lang="ts">
	// Accept a family invitation: /join?family=<id>&token=<token>. Requires being
	// signed in; the account is moved into the inviting family.
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import { authAPI, familiesAPI, STORAGE_TOKEN_KEY } from '$lib/api';
	import { authStore, authActions } from '$lib/stores/auth';
	import { loadApp } from '$lib/stores/app';
	import MascotLogo from '$lib/components/MascotLogo.svelte';

	let status: 'working' | 'error' | 'signin' = 'working';
	let message = '';
	let nextUrl = '';

	async function accept(familyId: string, token: string) {
		try {
			const res = await familiesAPI.join(familyId, token);
			if (browser) localStorage.setItem(STORAGE_TOKEN_KEY, res.token);
			const me = await authAPI.me();
			authActions.login(res.token, me.user);
			await loadApp();
			await goto('/');
		} catch (err) {
			const e = err as { response?: { data?: { error?: string } } };
			status = 'error';
			message = e.response?.data?.error || 'This invitation could not be accepted.';
		}
	}

	onMount(() => {
		if (!browser) return;
		const params = new URLSearchParams(window.location.search);
		const familyId = params.get('family') ?? '';
		const token = params.get('token') ?? '';
		nextUrl = `/join?family=${encodeURIComponent(familyId)}&token=${encodeURIComponent(token)}`;
		if (!familyId || !token) {
			status = 'error';
			message = 'This invitation link is missing information.';
			return;
		}
		if (!$authStore.isAuthenticated) {
			status = 'signin';
			return;
		}
		void accept(familyId, token);
	});
</script>

<div class="flex min-h-[100dvh] flex-col items-center justify-center px-4 py-10">
	<div class="w-full max-w-md rounded-2xl border border-line-soft bg-surface p-6 text-center shadow-soft md:p-8">
		<div class="mb-2 inline-flex justify-center">
			<MascotLogo size={136} />
		</div>
		<h1 class="font-display text-2xl font-bold text-ink">Join your family</h1>

		{#if status === 'working'}
			<p class="mt-3 text-sm text-ink-soft">Accepting your invitation…</p>
			<div class="mx-auto mt-4 h-7 w-7 animate-spin rounded-full border-4 border-accent border-t-transparent"></div>
		{:else if status === 'signin'}
			<p class="mt-3 text-sm text-ink-soft">Sign in to accept the invitation and join the family.</p>
			<a
				href="/login?next={encodeURIComponent(nextUrl)}"
				class="mt-5 inline-flex h-11 items-center justify-center rounded-xl bg-primary px-5 text-sm font-semibold text-on-primary"
			>
				Sign in to continue
			</a>
		{:else}
			<p class="mt-3 text-sm text-danger-text">{message}</p>
			<a href="/" class="mt-5 inline-flex h-11 items-center justify-center rounded-xl border border-line px-5 text-sm font-semibold text-ink">
				Back to CribList
			</a>
		{/if}
	</div>
</div>
