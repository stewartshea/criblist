// src/lib/stores/templates.ts — the reusable List & Project template catalog.
//
// The built-in gallery and the family's custom templates load once through
// `GET /api/v1/templates` and stay in this store. Every mutation below updates
// the store optimistically-ish (the server reply is authoritative) and shows a
// single toast through `notify` / `fail`. Adopting an instantiated container is
// delegated to `appActions` so the new list/project opens immediately.
import { writable, get } from 'svelte/store';
import {
	templatesAPI,
	type TemplateCreate,
	type TemplateSaveFromContainer,
	type TemplateSyncFromContainer,
	type TemplateUpdate
} from '$lib/api';
import type {
	InstantiateTemplateResponse,
	SyncTemplateResponse,
	TemplateRecord
} from '$lib/types';
import { appActions } from './app';
import { fail, notify } from './feedback';

export interface TemplatesState {
	loaded: boolean;
	loading: boolean;
	error: string;
	builtIn: TemplateRecord[];
	custom: TemplateRecord[];
	categories: string[];
}

const initialState: TemplatesState = {
	loaded: false,
	loading: false,
	error: '',
	builtIn: [],
	custom: [],
	categories: []
};

export const templatesStore = writable<TemplatesState>(initialState);

function errorMessage(err: unknown, fallback: string): string {
	if (typeof err === 'object' && err !== null) {
		const data = (err as { response?: { data?: { error?: string } } }).response?.data;
		if (data?.error) return data.error;
	}
	return fallback;
}

/** Find a template (built-in or custom) by its string id. */
export function templateById(state: TemplatesState, id: string): TemplateRecord | null {
	return (
		state.builtIn.find((t) => t.id === id) ?? state.custom.find((t) => t.id === id) ?? null
	);
}

/** Insert or replace a custom template in the store, preserving sort by position. */
function upsertCustom(template: TemplateRecord): void {
	templatesStore.update((s) => {
		const next = s.custom.filter((t) => t.id !== template.id);
		next.push(template);
		next.sort((a, b) => a.position - b.position || a.title.localeCompare(b.title));
		return { ...s, custom: next };
	});
}

export const templatesActions = {
	/** Load the gallery + custom templates once; `force` re-fetches. */
	async load(force = false): Promise<void> {
		if (get(templatesStore).loaded && !force) return;
		templatesStore.update((s) => ({ ...s, loading: true, error: '' }));
		try {
			const data = await templatesAPI.list();
			templatesStore.set({
				loaded: true,
				loading: false,
				error: '',
				builtIn: data.builtIn ?? [],
				custom: data.custom ?? [],
				categories: data.categories ?? []
			});
		} catch (err) {
			templatesStore.update((s) => ({
				...s,
				loading: false,
				error: errorMessage(err, 'Could not load templates.')
			}));
			throw err;
		}
	},

	/** Create a custom template (also used to fork a built-in / copy a custom). */
	async create(body: TemplateCreate): Promise<TemplateRecord | null> {
		try {
			const template = await templatesAPI.create(body);
			upsertCustom(template);
			appActions.bumpTemplateCount(1);
			notify(`Template “${template.title}” created.`);
			return template;
		} catch (err) {
			fail(errorMessage(err, 'Could not create the template.'));
			return null;
		}
	},

	/** Update a custom template's metadata and/or blueprint. */
	async update(id: string, body: TemplateUpdate): Promise<TemplateRecord | null> {
		try {
			const template = await templatesAPI.update(id, body);
			upsertCustom(template);
			notify(`Template “${template.title}” saved.`);
			return template;
		} catch (err) {
			fail(errorMessage(err, 'Could not save the template.'));
			return null;
		}
	},

	/** Delete a custom template. */
	async remove(id: string): Promise<boolean> {
		const existing = templateById(get(templatesStore), id);
		try {
			await templatesAPI.remove(id);
			templatesStore.update((s) => ({ ...s, custom: s.custom.filter((t) => t.id !== id) }));
			appActions.bumpTemplateCount(-1);
			if (existing) notify(`Deleted the template “${existing.title}”.`);
			return true;
		} catch (err) {
			fail(errorMessage(err, 'Could not delete the template.'));
			return false;
		}
	},

	/** Copy any built-in or visible custom template into a new editable one. */
	async duplicate(
		id: string,
		body: { title?: string; visibility?: TemplateRecord['visibility'] } = {}
	): Promise<TemplateRecord | null> {
		try {
			const template = await templatesAPI.duplicate(id, body);
			upsertCustom(template);
			appActions.bumpTemplateCount(1);
			notify(`Copied to “${template.title}”.`);
			return template;
		} catch (err) {
			fail(errorMessage(err, 'Could not copy the template.'));
			return null;
		}
	},

	/** Stamp out a live list/project and open it immediately. */
	async instantiate(
		id: string,
		body: { title?: string; visibility?: TemplateRecord['visibility']; anchorDate?: string | null } = {}
	): Promise<InstantiateTemplateResponse | null> {
		try {
			const res = await templatesAPI.instantiate(id, body);
			const container = appActions.adoptInstantiatedContainer(res);
			notify(
				`${container.kind === 'project' ? 'Project' : 'List'} “${container.title}” created from template.`
			);
			return res;
		} catch (err) {
			fail(errorMessage(err, 'Could not create from the template.'));
			return null;
		}
	},

	/** Snapshot a container into a new custom template (optionally linking it). */
	async saveFromContainer(body: TemplateSaveFromContainer): Promise<TemplateRecord | null> {
		try {
			const template = await templatesAPI.fromContainer(body);
			upsertCustom(template);
			appActions.bumpTemplateCount(1);
			if (body.linkContainer !== false) {
				appActions.setContainerSourceTemplate(
					body.containerKind,
					body.containerId,
					Number(template.id)
				);
			}
			notify(`Saved “${template.title}” as a template.`);
			return template;
		} catch (err) {
			fail(errorMessage(err, 'Could not save the template.'));
			return null;
		}
	},

	/** Refresh a custom template's blueprint from a container (dry-run or write). */
	async syncFromContainer(
		id: string,
		body: TemplateSyncFromContainer
	): Promise<SyncTemplateResponse | null> {
		try {
			const res = await templatesAPI.syncFromContainer(id, body);
			if (!res.dryRun) {
				upsertCustom(res.template);
				notify(`Updated the “${res.template.title}” template.`);
			}
			return res;
		} catch (err) {
			fail(errorMessage(err, 'Could not update the template.'));
			return null;
		}
	}
};

/** Reset on sign-out so the next session reloads from the server. */
export function resetTemplates(): void {
	templatesStore.set({ ...initialState });
}
