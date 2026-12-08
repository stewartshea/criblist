<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import { authAPI, tokenExpired } from '$lib/api';
	import { authStore, authActions } from '$lib/stores/auth';
	import MascotLogo from '$lib/components/MascotLogo.svelte';
	import ThemePicker from '$lib/components/ThemePicker.svelte';
	import { AlertCircle } from 'lucide-svelte';

	let view: 'signin' | 'register' = 'signin';
	let email = '';
	let password = '';
	let firstName = '';
	let lastName = '';
	let error = '';
	let loading = false;

	function fail(err: unknown, fallback: string) {
		const e = err as { response?: { data?: { error?: string } } };
		error = e.response?.data?.error || fallback;
	}

	/** Only same-origin relative paths are honoured, to avoid open redirects. */
	function nextPath(): string {
		if (!browser) return '/';
		const raw = new URLSearchParams(window.location.search).get('next');
		if (raw && raw.startsWith('/') && !raw.startsWith('//')) return raw;
		return '/';
	}

	async function handleLogin(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		loading = true;
		try {
			const res = await authAPI.login({ email, password });
			authActions.login(res.token, res.user);
			await goto(nextPath());
		} catch (err) {
			fail(err, 'Sign in failed. Check your email and password.');
		} finally {
			loading = false;
		}
	}

	async function handleRegister(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		if (!firstName.trim() || !lastName.trim()) {
			error = 'First and last name are required.';
			return;
		}
		loading = true;
		try {
			const res = await authAPI.register({ email, password, firstName, lastName });
			authActions.login(res.token, res.user);
			await goto(nextPath());
		} catch (err) {
			fail(err, 'Registration failed.');
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		if (!browser) return;
		if ($authStore.isAuthenticated && !tokenExpired()) goto('/');
	});

	const field =
		'w-full h-11 rounded-xl border border-line bg-surface px-4 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent';
	const label = 'mb-1 block text-sm font-medium text-ink-soft';
</script>

<div class="relative flex min-h-[100dvh] flex-col items-center justify-center px-4 py-10">
	<div class="absolute right-3 top-3"><ThemePicker /></div>

	<div class="mb-7 text-center">
		<div class="mb-2 inline-flex justify-center">
			<MascotLogo size={156} />
		</div>
		<h1 class="font-display text-3xl font-bold tracking-tight text-ink md:text-4xl">CribList</h1>
		<p class="mt-1 text-sm font-medium text-ink-soft">Private &amp; shared lists and boards for the whole family</p>
	</div>

	<div class="w-full max-w-md rounded-2xl border border-line-soft bg-surface p-6 shadow-soft md:p-8">
		{#if error}
			<div class="mb-5 flex items-start gap-2 rounded-xl border border-danger-line bg-danger px-4 py-3 text-sm text-danger-text" role="alert">
				<AlertCircle size={16} class="mt-0.5 shrink-0" aria-hidden="true" />
				<span>{error}</span>
			</div>
		{/if}

		{#if view === 'signin'}
			<h2 class="mb-5 text-center font-display text-2xl font-semibold text-ink">Sign in</h2>
			<form class="space-y-4" on:submit={handleLogin}>
				<div>
					<label class={label} for="email">Email</label>
					<input id="email" type="email" class={field} bind:value={email} required autocomplete="email" placeholder="you@example.com" />
				</div>
				<div>
					<label class={label} for="password">Password</label>
					<input id="password" type="password" class={field} bind:value={password} required autocomplete="current-password" placeholder="••••••••" />
				</div>
				<button
					type="submit"
					class="mt-2 h-11 w-full rounded-xl bg-primary font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
					disabled={loading}
				>
					{loading ? 'Signing in…' : 'Sign in'}
				</button>
			</form>
			<div class="mt-6 border-t border-line-soft pt-4 text-center text-sm text-ink-soft">
				No account yet?
				<button type="button" class="min-h-[44px] font-semibold text-accent hover:underline" on:click={() => (view = 'register', error = '')}>
					Create one
				</button>
			</div>
		{:else}
			<h2 class="mb-5 text-center font-display text-2xl font-semibold text-ink">Create your account</h2>
			<form class="space-y-4" on:submit={handleRegister}>
				<div class="grid grid-cols-2 gap-3">
					<div>
						<label class={label} for="first">First name</label>
						<input id="first" class={field} bind:value={firstName} required autocomplete="given-name" placeholder="Jane" />
					</div>
					<div>
						<label class={label} for="last">Last name</label>
						<input id="last" class={field} bind:value={lastName} required autocomplete="family-name" placeholder="Doe" />
					</div>
				</div>
				<div>
					<label class={label} for="remail">Email</label>
					<input id="remail" type="email" class={field} bind:value={email} required autocomplete="email" placeholder="you@example.com" />
				</div>
				<div>
					<label class={label} for="rpassword">Password</label>
					<input id="rpassword" type="password" class={field} bind:value={password} required minlength="6" autocomplete="new-password" placeholder="At least 6 characters" />
				</div>
				<button
					type="submit"
					class="mt-2 h-11 w-full rounded-xl bg-primary font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
					disabled={loading}
				>
					{loading ? 'Creating account…' : 'Create account'}
				</button>
			</form>
			<div class="mt-6 border-t border-line-soft pt-4 text-center text-sm text-ink-soft">
				Already have an account?
				<button type="button" class="min-h-[44px] font-semibold text-accent hover:underline" on:click={() => (view = 'signin', error = '')}>
					Sign in
				</button>
			</div>
		{/if}
	</div>
</div>
