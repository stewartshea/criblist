// routes/templates.ts
// The reusable template surface: the built-in gallery plus the family's custom
// List & Project templates, and the two "from a container" workflows.
//
// Everything here is thin: validation lives in Zod, behavior and privacy in
// `../templates.ts`, and the built-in catalog in `../template-gallery.ts`. A
// `:id` is either a `builtin:<slug>` or a numeric custom id.
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { AuthEnv } from '../auth';
import { TEMPLATE_CATEGORIES } from '../template-gallery';
import {
  TemplateError,
  createCustomTemplate,
  deleteCustomTemplate,
  duplicateTemplate,
  getTemplateById,
  instantiateTemplate,
  listTemplates,
  saveContainerAsTemplate,
  syncTemplateFromContainer,
  templateBlueprintSchema,
  updateCustomTemplate,
} from '../templates';

const templateRoutes = new Hono<AuthEnv>();

const VISIBILITY = z.enum(['private', 'family']);
const VIEW = z.enum(['list', 'board']);
const KIND = z.enum(['list', 'project']);
const SORT_MODE = z.enum(['manual', 'label', 'due', 'priority', 'alpha']);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a YYYY-MM-DD date');

/** Map a TemplateError onto its HTTP status; anything else bubbles to onError. */
function fail(c: any, err: unknown) {
  if (err instanceof TemplateError) return c.json({ error: err.message }, err.status);
  throw err;
}

// ---------------------------------------------------------------------------
// GET / — the gallery + the caller's custom templates
// ---------------------------------------------------------------------------
templateRoutes.get('/', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const q = c.req.query();
  const kind = q.kind === 'list' || q.kind === 'project' ? q.kind : null;

  const { builtIn, custom } = await listTemplates(db, userId, {
    category: q.category ?? null,
    kind,
  });
  return c.json({ builtIn, custom, categories: [...TEMPLATE_CATEGORIES] });
});

// ---------------------------------------------------------------------------
// POST / — create a custom template (from scratch or forked from a source)
// ---------------------------------------------------------------------------
templateRoutes.post(
  '/',
  zValidator(
    'json',
    z.object({
      title: z.string().trim().min(1).max(200).optional(),
      description: z.string().max(2000).nullish(),
      category: z.string().max(120).nullish(),
      kind: KIND.optional(),
      icon: z.string().max(60).nullish(),
      color: z.string().max(60).nullish(),
      visibility: VISIBILITY.optional(),
      defaultView: VIEW.optional(),
      sortMode: SORT_MODE.optional(),
      position: z.number().int().optional(),
      sourceBuiltinId: z.string().max(120).nullish(),
      sourceTemplateId: z.number().int().positive().nullish(),
      blueprint: templateBlueprintSchema.optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    const body = c.req.valid('json');
    try {
      const template = await createCustomTemplate(db, userId, body);
      return c.json({ template }, 201);
    } catch (err) {
      return fail(c, err);
    }
  },
);

// ---------------------------------------------------------------------------
// POST /from-container — snapshot a visible list/project into a custom template
// (registered before the /:id routes)
// ---------------------------------------------------------------------------
templateRoutes.post(
  '/from-container',
  zValidator(
    'json',
    z.object({
      containerKind: KIND,
      containerId: z.number().int().positive(),
      title: z.string().trim().min(1).max(200).optional(),
      description: z.string().max(2000).nullish(),
      category: z.string().max(120).nullish(),
      visibility: VISIBILITY.optional(),
      includeCompleted: z.boolean().optional(),
      linkContainer: z.boolean().optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    try {
      const template = await saveContainerAsTemplate(db, userId, c.req.valid('json'));
      return c.json({ template }, 201);
    } catch (err) {
      return fail(c, err);
    }
  },
);

// ---------------------------------------------------------------------------
// GET /:id — one built-in or visible custom template
// ---------------------------------------------------------------------------
templateRoutes.get('/:id', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  const template = await getTemplateById(db, userId, c.req.param('id'));
  if (!template) return c.json({ error: 'Template not found' }, 404);
  return c.json({ template });
});

// ---------------------------------------------------------------------------
// PATCH /:id — update metadata and/or blueprint (custom templates only)
// ---------------------------------------------------------------------------
templateRoutes.patch(
  '/:id',
  zValidator(
    'json',
    z.object({
      title: z.string().trim().min(1).max(200).optional(),
      description: z.string().max(2000).nullish(),
      category: z.string().max(120).nullish(),
      kind: KIND.optional(),
      icon: z.string().max(60).nullish(),
      color: z.string().max(60).nullish(),
      visibility: VISIBILITY.optional(),
      defaultView: VIEW.optional(),
      sortMode: SORT_MODE.optional(),
      position: z.number().int().optional(),
      blueprint: templateBlueprintSchema.optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    try {
      const template = await updateCustomTemplate(db, userId, c.req.param('id'), c.req.valid('json'));
      return c.json({ template });
    } catch (err) {
      return fail(c, err);
    }
  },
);

// ---------------------------------------------------------------------------
// DELETE /:id — remove a custom template (built-ins are read-only)
// ---------------------------------------------------------------------------
templateRoutes.delete('/:id', async (c) => {
  const db = c.get('db');
  const userId = c.get('userId');
  try {
    await deleteCustomTemplate(db, userId, c.req.param('id'));
    return c.json({ ok: true });
  } catch (err) {
    return fail(c, err);
  }
});

// ---------------------------------------------------------------------------
// POST /:id/duplicate — copy any built-in or visible custom template
// ---------------------------------------------------------------------------
templateRoutes.post(
  '/:id/duplicate',
  zValidator(
    'json',
    z.object({
      title: z.string().trim().min(1).max(200).optional(),
      visibility: VISIBILITY.optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    try {
      const template = await duplicateTemplate(db, userId, c.req.param('id'), c.req.valid('json'));
      return c.json({ template }, 201);
    } catch (err) {
      return fail(c, err);
    }
  },
);

// ---------------------------------------------------------------------------
// POST /:id/instantiate — stamp out a live list or project
// ---------------------------------------------------------------------------
templateRoutes.post(
  '/:id/instantiate',
  zValidator(
    'json',
    z.object({
      title: z.string().trim().min(1).max(200).optional(),
      visibility: VISIBILITY.optional(),
      anchorDate: isoDate.nullish(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    try {
      const result = await instantiateTemplate(db, userId, c.req.param('id'), c.req.valid('json'));
      return c.json(result, 201);
    } catch (err) {
      return fail(c, err);
    }
  },
);

// ---------------------------------------------------------------------------
// POST /:id/sync-from-container — refresh a custom template from a container
// ---------------------------------------------------------------------------
templateRoutes.post(
  '/:id/sync-from-container',
  zValidator(
    'json',
    z.object({
      containerKind: KIND,
      containerId: z.number().int().positive(),
      includeCompleted: z.boolean().optional(),
      dryRun: z.boolean().optional(),
    }),
  ),
  async (c) => {
    const db = c.get('db');
    const userId = c.get('userId');
    try {
      const result = await syncTemplateFromContainer(db, userId, c.req.param('id'), c.req.valid('json'));
      return c.json(result);
    } catch (err) {
      return fail(c, err);
    }
  },
);

export { templateRoutes };
