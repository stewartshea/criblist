<script lang="ts">
	import { browser } from '$app/environment';
	import { goto, afterNavigate } from '$app/navigation';
	import { onDestroy, onMount } from 'svelte';
	import { fly } from 'svelte/transition';
	import '../app.css';
	import { restoreThemeEarly } from '$lib/theme';
	import { authStore, authActions } from '$lib/stores/auth';
	import { appStore, loadApp, resetApp, syncApp } from '$lib/stores/app';
	import { resetTemplates } from '$lib/stores/templates';
	import { uiStore, uiActions } from '$lib/stores/ui';
	import { UNAUTHORIZED, outboxCount, refreshOutboxCount } from '$lib/api';
	import { initialsOf } from '$lib/types';
	import CribListMark from '$lib/components/CribListMark.svelte';
	import ThemePicker from '$lib/components/ThemePicker.svelte';
	import FeedbackToasts from '$lib/components/FeedbackToasts.svelte';
	import Sidebar from '$lib/components/Sidebar.svelte';
	import BottomNav from '$lib/components/BottomNav.svelte';
	import TaskSheet from '$lib/components/TaskSheet.svelte';
	import CreateContainerModal from '$lib/components/CreateContainerModal.svelte';
	import {
		Menu,
		PanelLeftClose,
		PanelLeftOpen,
		Plus,
		LogOut,
		Settings as SettingsIcon,
		RefreshCw,
		Search,
		Shield,
		BookOpen,
		Bug,
		ExternalLink
	} from 'lucide-svelte';
	import { DOCS_URL, SUPPORT_URL } from '$lib/links';

	// Apply the saved palette before first paint.
	restoreThemeEarly();

	let path = '';
	afterNavigate(({ to }) => {
		path = to?.url.pathname ?? '';
	});

	let showAccountMenu = false;
	let booted = false;

	function onUnauthorized() {
		authActions.logout();
		resetApp();
		resetTemplates();
		goto('/login');
	}

	onMount(() => {
		path = window.location.pathname;
		authActions.setLoading(false);
		refreshOutboxCount();
		isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
		window.addEventListener(UNAUTHORIZED, onUnauthorized);
		if ('serviceWorker' in navigator) {
			navigator.serviceWorker.register('/sw.js').catch(() => {
				/* offline support is optional */
			});
		}
	});

	onDestroy(() => {
		if (browser) window.removeEventListener(UNAUTHORIZED, onUnauthorized);
	});

	// Load the workspace once per signed-in session.
	$: if (browser && $authStore.isAuthenticated && !booted) {
		booted = true;
		void syncApp().catch(() => {
			/* the store surfaces the error */
		});
	}

	const PUBLIC_PATHS = new Set(['/login', '/join']);
	/** Routes reachable without a session: auth pages and public wishlist links. */
	function isPublicPath(p: string): boolean {
		return PUBLIC_PATHS.has(p) || p.startsWith('/w/');
	}

	// Auth guard.
	$: if (browser && $authStore.loading === false && path) {
		if (!$authStore.isAuthenticated && !isPublicPath(path)) goto('/login');
		else if ($authStore.isAuthenticated && path === '/login') goto('/');
	}

	function handleLogout() {
		showAccountMenu = false;
		authActions.logout();
		resetApp();
		resetTemplates();
		booted = false;
		goto('/login');
	}
	function selectStart() {
		uiActions.selectSmart('my_day');
		goto('/');
	}

	// The workspace lives at `/`; any other route (notably `/settings`) must be
	// left when the sidebar picks a smart view or container, so the selection is
	// actually visible instead of being applied behind the settings page.
	function goToWorkspace() {
		if (path !== '/') goto('/');
	}

	$: standalone = path === '/login' || path === '/join' || path.startsWith('/w/');

	// Platform-aware hint for the desktop search pill.
	let isMac = false;
	$: shortcutHint = isMac ? '⌘K' : 'Ctrl K';

	/**
	 * Open (or refocus) the global search view. Leaves any non-workspace route
	 * first — the workspace lives at `/` — so the search view is actually shown.
	 */
	function activateSearch() {
		goToWorkspace();
		uiActions.openSearch();
	}

	/** True when keystrokes should type rather than trigger shortcuts. */
	function isTypingTarget(target: EventTarget | null): boolean {
		if (!(target instanceof HTMLElement)) return false;
		const tag = target.tagName;
		return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
	}

	function handleGlobalKeydown(e: KeyboardEvent) {
		if (standalone || !$authStore.isAuthenticated) return;

		// Cmd+K / Ctrl+K opens or refocuses search from anywhere.
		if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
			e.preventDefault();
			activateSearch();
			return;
		}

		const modalOpen =
			$uiStore.sheetTaskId !== null || $uiStore.createOpen || $uiStore.mobileNavOpen;

		// `/` opens search only when not typing and no modal is open.
		if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !modalOpen && !isTypingTarget(e.target)) {
			e.preventDefault();
			activateSearch();
			return;
		}

		// Escape clears the query, then returns to the previous view.
		if (e.key === 'Escape' && $uiStore.selection.kind === 'search' && !modalOpen) {
			if ($uiStore.searchQuery) uiActions.setSearchQuery('');
			else uiActions.closeSearch();
		}
	}
</script>

<svelte:window on:keydown={handleGlobalKeydown} />

<FeedbackToasts />

{#if $authStore.loading}
	<div class="flex min-h-[80vh] items-center justify-center">
		<div class="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent"></div>
	</div>
{:else if standalone}
	<slot />
{:else if !$authStore.isAuthenticated}
	<div class="flex min-h-[80vh] items-center justify-center">
		<div class="h-8 w-8 animate-spin rounded-full border-4 border-accent border-t-transparent"></div>
	</div>
{:else}
	<header class="sticky top-0 z-40 border-b border-on-primary/10 bg-primary shadow-sm">
		<div class="mx-auto flex items-center gap-1.5 px-3 py-2.5 sm:gap-2 md:gap-3 {$uiStore.wideView ? 'max-w-none' : 'max-w-6xl'}">
			<button
				type="button"
				class="flex h-11 w-11 items-center justify-center rounded-full text-on-primary hover:bg-on-primary/10 md:hidden"
				aria-label="Open menu"
				on:click={() => uiActions.openMobileNav()}
			>
				<Menu size={20} strokeWidth={2.2} />
			</button>

			<button type="button" class="flex items-center gap-2.5" on:click={selectStart} aria-label="CribList home">
				<span class="flex h-9 w-9 items-center justify-center rounded-full border border-accent/60 bg-accent/15 text-accent">
					<CribListMark size={20} />
				</span>
				<span class="hidden font-display text-lg font-bold tracking-tight text-on-primary sm:inline">CribList</span>
			</button>

			<button
				type="button"
				class="hidden h-10 w-10 items-center justify-center rounded-full text-on-primary/80 hover:bg-on-primary/10 md:flex"
				aria-label={$uiStore.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
				on:click={() => uiActions.toggleSidebar()}
			>
				{#if $uiStore.sidebarCollapsed}<PanelLeftOpen size={19} strokeWidth={2.2} />{:else}<PanelLeftClose size={19} strokeWidth={2.2} />{/if}
			</button>

			<div class="ml-auto flex items-center gap-2">
				<button
					type="button"
					class="flex h-10 w-10 items-center justify-center rounded-full text-on-primary/80 hover:bg-on-primary/10 md:hidden"
					aria-label="Search"
					on:click={activateSearch}
				>
					<Search size={19} strokeWidth={2.2} />
				</button>
				<button
					type="button"
					class="hidden h-10 items-center gap-2 rounded-full bg-on-primary/10 px-3 text-sm font-medium text-on-primary hover:bg-on-primary/20 md:inline-flex"
					aria-label="Search lists, projects, and tasks"
					title={shortcutHint}
					on:click={activateSearch}
				>
					<Search size={16} strokeWidth={2.4} />
					<span>Search…</span>
					<kbd
						class="hidden rounded bg-on-primary/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-on-primary/80 lg:inline-block"
						>{shortcutHint}</kbd
					>
				</button>
				{#if $outboxCount > 0}
					<span class="hidden items-center rounded-full bg-on-primary/15 px-2.5 py-1 text-xs font-semibold text-on-primary sm:inline-flex">
						{$outboxCount} to sync
					</span>
				{/if}
				<button
					type="button"
					class="hidden h-10 items-center gap-1.5 rounded-full bg-accent px-4 text-sm font-semibold text-on-accent shadow-sm hover:opacity-90 md:inline-flex"
					on:click={() => uiActions.openCreate()}
				>
					<Plus size={17} strokeWidth={2.6} /> New
				</button>
				<ThemePicker />
				<div class="relative">
					<button
						type="button"
						class="flex h-10 w-10 items-center justify-center rounded-full bg-accent font-display text-sm font-bold text-on-accent"
						on:click={() => (showAccountMenu = !showAccountMenu)}
						aria-label="Account menu"
					>
						{$appStore.user ? initialsOf(`${$appStore.user.firstName} ${$appStore.user.lastName}`) : '?'}
					</button>
					{#if showAccountMenu}
						<!-- svelte-ignore a11y-click-events-have-key-events -->
						<!-- svelte-ignore a11y-no-static-element-interactions -->
						<div class="fixed inset-0 z-40" on:click={() => (showAccountMenu = false)} aria-hidden="true"></div>
						<div class="absolute right-0 z-50 mt-2 w-56 rounded-xl border border-line-soft bg-surface py-1 shadow-soft">
							<div class="border-b border-line-soft px-4 py-2">
								<p class="truncate text-sm font-semibold text-ink">
									{$appStore.user ? `${$appStore.user.firstName} ${$appStore.user.lastName}` : 'Signed in'}
								</p>
								{#if $appStore.user?.isPlatformAdmin}
									<span class="mt-1 inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-ink">
										<Shield size={12} strokeWidth={2.6} class="text-accent" /> Platform Admin
									</span>
								{/if}
								<p class="truncate text-xs text-ink-soft">{$appStore.family?.name ?? $authStore.user?.email ?? ''}</p>
							</div>
							<a
								href="/settings"
								class="flex min-h-[44px] items-center gap-2 px-4 text-sm text-ink hover:bg-surface2"
								on:click={() => (showAccountMenu = false)}
							>
								<SettingsIcon size={16} strokeWidth={2.2} /> Settings
							</a>
							<a
								href={DOCS_URL}
								target="_blank"
								rel="noopener noreferrer"
								class="flex min-h-[44px] items-center gap-2 border-t border-line-soft px-4 text-sm text-ink hover:bg-surface2"
								on:click={() => (showAccountMenu = false)}
							>
								<BookOpen size={16} strokeWidth={2.2} /> Documentation
								<ExternalLink size={13} class="ml-auto text-ink-soft" aria-hidden="true" />
							</a>
							<a
								href={SUPPORT_URL}
								target="_blank"
								rel="noopener noreferrer"
								class="flex min-h-[44px] items-center gap-2 px-4 text-sm text-ink hover:bg-surface2"
								on:click={() => (showAccountMenu = false)}
							>
								<Bug size={16} strokeWidth={2.2} /> Report an issue
								<ExternalLink size={13} class="ml-auto text-ink-soft" aria-hidden="true" />
							</a>
							<button
								type="button"
								class="flex w-full min-h-[44px] items-center gap-2 px-4 text-left text-sm text-danger-text hover:bg-surface2"
								on:click={handleLogout}
							>
								<LogOut size={16} strokeWidth={2.2} /> Sign out
							</button>
						</div>
					{/if}
				</div>
			</div>
		</div>
	</header>

	{#if $appStore.error && !$appStore.loaded}
		<div class="mx-auto mt-4 max-w-6xl px-3">
			<div class="flex items-center gap-3 rounded-xl border border-danger-line bg-danger px-4 py-3 text-sm text-danger-text">
				<span class="flex-1">{$appStore.error}</span>
				<button
					type="button"
					class="inline-flex items-center gap-1.5 rounded-lg border border-danger-line px-3 py-1.5 font-semibold"
					on:click={() => loadApp()}
				>
					<RefreshCw size={15} strokeWidth={2.4} /> Retry
				</button>
			</div>
		</div>
	{/if}

	<div class="mx-auto flex gap-6 px-3 py-4 {$uiStore.wideView ? 'max-w-none' : 'max-w-6xl'}">
		<aside class="hidden shrink-0 md:block {$uiStore.sidebarCollapsed ? 'w-16' : 'w-64'}">
			<div class="sticky top-20 max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-2xl border border-line-soft bg-surface">
				<Sidebar collapsed={$uiStore.sidebarCollapsed} onGoWorkspace={goToWorkspace} />
			</div>
		</aside>
		<main class="min-w-0 flex-1 pb-24 md:pb-4">
			<slot />
		</main>
	</div>

	<BottomNav />

	{#if $uiStore.mobileNavOpen}
		<div class="fixed inset-0 z-50 md:hidden">
			<!-- svelte-ignore a11y-click-events-have-key-events -->
			<!-- svelte-ignore a11y-no-static-element-interactions -->
			<div class="absolute inset-0 bg-ink/40" on:click={() => uiActions.closeMobileNav()} aria-hidden="true"></div>
			<div
				class="absolute inset-y-0 left-0 w-72 max-w-[85vw] border-r border-line-soft bg-surface shadow-soft"
				in:fly={{ x: -300, duration: 200 }}
			>
				<Sidebar onGoWorkspace={goToWorkspace} onNavigate={() => uiActions.closeMobileNav()} />
			</div>
		</div>
	{/if}

	<TaskSheet />
	<CreateContainerModal />
{/if}
