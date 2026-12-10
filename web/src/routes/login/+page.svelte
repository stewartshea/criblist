<script lang="ts">
	import { onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import { authAPI, tokenExpired } from '$lib/api';
	import { authStore, authActions } from '$lib/stores/auth';
	import MascotLogo from '$lib/components/MascotLogo.svelte';
	import ThemePicker from '$lib/components/ThemePicker.svelte';
	import { AlertCircle, Check, BookOpen, Bug } from 'lucide-svelte';
	import { DOCS_URL, SUPPORT_URL } from '$lib/links';

	let view: 'signin' | 'register' | 'forgot' = 'signin';
	let email = '';
	let password = '';
	let firstName = '';
	let lastName = '';
	let error = '';
	let notice = '';
	let loading = false;

	// Password reset state.
	let resetEmail = '';
	let resetRequestSent = false;
	let pendingResetToken = '';
	let resetNewPassword = '';

	function fail(err: unknown, fallback: string) {
		const e = err as { response?: { data?: { error?: string } } };
		error = e.response?.data?.error || fallback;
	}

	/** Only same-origin relative paths are honoured, to avoid open redirects. */
	function safeNext(value: string | null): string | null {
		return value && value.startsWith('/') && !value.startsWith('//') ? value : null;
	}

	function nextPath(): string {
		if (!browser) return '/';
		return safeNext(new URLSearchParams(window.location.search).get('next')) ?? '/';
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
		notice = '';
		if (!firstName.trim() || !lastName.trim()) {
			error = 'First and last name are required.';
			return;
		}
		loading = true;
		try {
			const res = await authAPI.register({
				email,
				password,
				firstName,
				lastName,
				next: browser ? safeNext(new URLSearchParams(window.location.search).get('next')) ?? undefined : undefined
			});
			if (res.requiresEmailVerification) {
				notice = res.message || 'Check your email to verify your account, then sign in.';
				view = 'signin';
				return;
			}
			authActions.login(res.token, res.user);
			await goto(nextPath());
		} catch (err) {
			fail(err, 'Registration failed.');
		} finally {
			loading = false;
		}
	}

	async function sendResetRequest(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		notice = '';
		loading = true;
		try {
			await authAPI.forgotPassword(resetEmail);
			resetRequestSent = true;
		} catch (err) {
			fail(err, 'Failed to send reset link.');
		} finally {
			loading = false;
		}
	}

	async function completeReset(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		loading = true;
		try {
			await authAPI.resetPassword(pendingResetToken, resetNewPassword);
			pendingResetToken = '';
			resetNewPassword = '';
			notice = 'Password updated — you can now sign in.';
			view = 'signin';
		} catch (err) {
			fail(err, 'Failed to reset password.');
		} finally {
			loading = false;
		}
	}

	onMount(async () => {
		if (!browser) return;
		const params = new URLSearchParams(window.location.search);

		// ?verify=… — an emailed link confirms the address, then the user signs in.
		const verifyParam = params.get('verify');
		if (verifyParam) {
			try {
				const res = await authAPI.verifyEmail(verifyParam);
				notice = res.message || 'Email verified — you can now sign in.';
			} catch (err) {
				fail(err, 'Verification failed.');
			}
			if (window.history.replaceState) window.history.replaceState(null, '', window.location.pathname);
		}

		// ?reset=… — an emailed link opens the "choose a new password" form.
		const resetParam = params.get('reset');
		if (resetParam) {
			pendingResetToken = resetParam;
			view = 'forgot';
			notice = 'Enter a new password to complete your password reset.';
			if (window.history.replaceState) window.history.replaceState(null, '', window.location.pathname);
		}

		if ($authStore.isAuthenticated && !tokenExpired()) {
			await goto(nextPath());
		}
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
		{#if notice}
			<div class="mb-5 flex items-start gap-2 rounded-xl border border-line-soft bg-surface2 px-4 py-3 text-sm text-ink-soft" role="status">
				<Check size={16} class="mt-0.5 shrink-0 text-ok-text" aria-hidden="true" />
				<span>{notice}</span>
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
			<div class="mt-4 text-center">
				<button type="button" class="min-h-[44px] text-sm font-medium text-ink-soft hover:text-ink" on:click={() => (view = 'forgot', error = '', notice = '')}>
					Forgot password?
				</button>
			</div>
			<div class="mt-2 border-t border-line-soft pt-4 text-center text-sm text-ink-soft">
				No account yet?
				<button type="button" class="min-h-[44px] font-semibold text-accent hover:underline" on:click={() => (view = 'register', error = '', notice = '')}>
					Create one
				</button>
			</div>
		{:else if view === 'register'}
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
				<button type="button" class="min-h-[44px] font-semibold text-accent hover:underline" on:click={() => (view = 'signin', error = '', notice = '')}>
					Sign in
				</button>
			</div>
		{:else}
			<h2 class="mb-5 text-center font-display text-2xl font-semibold text-ink">Reset password</h2>
			{#if pendingResetToken}
				<p class="mb-4 text-center text-sm text-ink-soft">Choose a new password for your account.</p>
				<form class="space-y-4" on:submit={completeReset}>
					<div>
						<label class={label} for="reset-new">New password</label>
						<input id="reset-new" type="password" class={field} bind:value={resetNewPassword} required minlength="6" autocomplete="new-password" placeholder="At least 6 characters" />
					</div>
					<button
						type="submit"
						class="mt-2 h-11 w-full rounded-xl bg-primary font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
						disabled={loading}
					>
						{loading ? 'Updating…' : 'Update password'}
					</button>
				</form>
			{:else}
				<p class="mb-4 text-center text-sm text-ink-soft">Enter your email and we&rsquo;ll send a password reset link.</p>
				<form class="space-y-4" on:submit={sendResetRequest}>
					<div>
						<label class={label} for="reset-email">Email</label>
						<input id="reset-email" type="email" class={field} bind:value={resetEmail} required autocomplete="email" placeholder="you@example.com" />
					</div>
					<button
						type="submit"
						class="mt-2 h-11 w-full rounded-xl bg-primary font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50"
						disabled={loading}
					>
						{loading ? 'Sending…' : 'Send reset link'}
					</button>
					{#if resetRequestSent}
						<p class="text-center text-sm text-ink-soft">If that email exists, a reset link has been sent.</p>
					{/if}
				</form>
			{/if}
			<div class="mt-6 border-t border-line-soft pt-4 text-center text-sm text-ink-soft">
				<button
					type="button"
					class="min-h-[44px] font-semibold text-accent hover:underline"
					on:click={() => (view = 'signin', resetRequestSent = false, error = '', notice = '')}
				>
					Back to sign in
				</button>
			</div>
		{/if}
	</div>

	<div class="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-sm text-ink-soft">
		<a
			href={DOCS_URL}
			target="_blank"
			rel="noopener noreferrer"
			class="inline-flex min-h-[44px] items-center gap-1.5 font-medium hover:text-ink"
		>
			<BookOpen size={15} strokeWidth={2.2} aria-hidden="true" /> Documentation
		</a>
		<a
			href={SUPPORT_URL}
			target="_blank"
			rel="noopener noreferrer"
			class="inline-flex min-h-[44px] items-center gap-1.5 font-medium hover:text-ink"
			title="Report an issue in the community Discord"
		>
			<Bug size={15} strokeWidth={2.2} aria-hidden="true" /> Report an issue
		</a>
	</div>
</div>
