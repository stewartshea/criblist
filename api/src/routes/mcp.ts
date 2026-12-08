// routes/mcp.ts
// Agent access token management, mounted under /api/v1/mcp so the existing JWT
// guard protects it. A token is personal — it belongs to the account that minted
// it and acts as that account — so any signed-in member may mint, list and
// revoke their own; nobody can see another member's tokens.
//
// The plaintext token is returned exactly once, from POST /tokens. It is never
// stored (only its SHA-256 hash is) and never logged.
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { type AuthEnv } from '../auth';
import { createMcpToken, listMcpTokens, revokeMcpToken } from '../mcp/tokens';

const mcpRoutes = new Hono<AuthEnv>();

const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  scopes: z.array(z.enum(['read', 'write'])).optional(),
  allowPrivate: z.boolean().optional(),
  expiresAt: z.string().datetime().nullish(),
});

// GET /tokens — this account's tokens (hashes never leave the registry).
mcpRoutes.get('/tokens', async (c) => {
  const tokens = await listMcpTokens(c.get('familyId'), c.get('userId'));
  return c.json({ tokens });
});

// POST /tokens — mint one. The plaintext is in this response and nowhere else.
mcpRoutes.post('/tokens', zValidator('json', createTokenSchema), async (c) => {
  const body = c.req.valid('json');
  const { id, plaintext, summary } = await createMcpToken(c.get('familyId'), c.get('userId'), {
    name: body.name ?? null,
    scopes: body.scopes,
    allowPrivate: body.allowPrivate,
    expiresAt: body.expiresAt ?? null,
  });
  c.get('log').info('mcp token created', {
    event: 'mcp_token_created',
    tokenId: id,
    familyId: c.get('familyId'),
    userId: c.get('userId'),
  });
  // `token` is the one-time plaintext; `mcpToken` is the stored metadata.
  return c.json({ token: plaintext, mcpToken: summary }, 201);
});

// DELETE /tokens/:id — revoke. Access ends at the next request.
mcpRoutes.delete('/tokens/:id', async (c) => {
  const id = c.req.param('id');
  const removed = await revokeMcpToken(c.get('familyId'), c.get('userId'), id);
  if (!removed) return c.json({ error: 'Token not found' }, 404);
  c.get('log').info('mcp token revoked', {
    event: 'mcp_token_revoked',
    tokenId: id,
    familyId: c.get('familyId'),
    userId: c.get('userId'),
  });
  return c.json({ message: 'Token revoked' });
});

export default mcpRoutes;
export { mcpRoutes };
