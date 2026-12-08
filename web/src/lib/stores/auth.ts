// src/lib/stores/auth.ts — the session, held in memory and mirrored to
// localStorage under `criblist.token`. The API client reads the same key.
import { writable } from 'svelte/store';
import { browser } from '$app/environment';
import { STORAGE_TOKEN_KEY, isTokenExpired } from '$lib/api';
import type { User } from '$lib/types';

interface AuthState {
	user: User | null;
	token: string | null;
	isAuthenticated: boolean;
	loading: boolean;
}

const initialAuthState: AuthState = {
	user: null,
	token: null,
	isAuthenticated: false,
	// Settled true on mount; until then the layout shows the splash so the
	// logged-out shell never flashes before bootstrap.
	loading: true
};

if (browser) {
	try {
		const token = localStorage.getItem(STORAGE_TOKEN_KEY);
		if (token && !isTokenExpired(token)) {
			initialAuthState.token = token;
			initialAuthState.isAuthenticated = true;
		}
	} catch {
		/* storage unavailable */
	}
}

export const authStore = writable<AuthState>(initialAuthState);

export const authActions = {
	login: (token: string, user: User) => {
		authStore.update((state) => ({
			...state,
			token,
			user,
			isAuthenticated: true,
			loading: false
		}));
		if (browser) {
			try {
				localStorage.setItem(STORAGE_TOKEN_KEY, token);
			} catch {
				/* storage unavailable */
			}
		}
	},

	logout: () => {
		authStore.update(() => ({
			token: null,
			user: null,
			isAuthenticated: false,
			loading: false
		}));
		if (browser) {
			try {
				localStorage.removeItem(STORAGE_TOKEN_KEY);
			} catch {
				/* storage unavailable */
			}
		}
	},

	setLoading: (loading: boolean) => {
		authStore.update((state) => ({ ...state, loading }));
	},

	setUser: (user: User) => {
		authStore.update((state) => ({ ...state, user }));
	}
};
