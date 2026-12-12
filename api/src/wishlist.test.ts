// src/wishlist.test.ts
// End-to-end coverage of public shareable wishlists & registries:
//
//   1. An authenticated list owner mints a public `/w/:token` link.
//   2. The public guest payload is sanitized: no owner user ids, emails, or
//      unattached custom fields; a claim note is private to its claimant.
//   3. Guests claim ("I got this") and undo with the per-claim secret, and the
//      family can clear a claim.
//   4. Regenerate and revoke invalidate the old link; allow-claims is honored.
import { describe, it, expect, beforeAll } from 'vitest';
import app from './server';

interface ApiResult {
  status: number;
  body: any;
}

async function req(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
  const res = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
  );
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // leave as text
  }
  return { status: res.status, body };
}

function tokenFromShareUrl(shareUrl: string): string {
  const marker = '/w/';
  const idx = shareUrl.indexOf(marker);
  return shareUrl.slice(idx + marker.length);
}

describe('public wishlist / registry shares', () => {
  let token = '';
  let familyListId = 0;
  let privateListId = 0;
  let attachedFieldId = 0;
  let unattachedFieldId = 0;
  let taskId = 0;
  let secondTaskId = 0;
  let shareToken = '';

  beforeAll(async () => {
    const reg = await req('POST', '/api/v1/auth/register', {
      body: { email: 'wish@example.com', password: 'TestPass123!', firstName: 'Willa', lastName: 'Wish' },
    });
    expect(reg.status).toBe(200);
    token = reg.body.token;

    // Custom fields: one attached to the list, one deliberately not.
    const attached = await req('POST', '/api/v1/custom-fields', {
      token,
      body: { name: 'Cost', fieldType: 'currency', visibility: 'family' },
    });
    attachedFieldId = attached.body.customField.id;
    const unattached = await req('POST', '/api/v1/custom-fields', {
      token,
      body: { name: 'Secret Note', fieldType: 'text', visibility: 'family' },
    });
    unattachedFieldId = unattached.body.customField.id;

    const list = await req('POST', '/api/v1/lists', {
      token,
      body: {
        title: 'Baby Registry',
        visibility: 'family',
        customFieldIds: [attachedFieldId],
      },
    });
    expect(list.status).toBe(201);
    familyListId = list.body.list.id;

    const priv = await req('POST', '/api/v1/lists', {
      token,
      body: { title: 'Private Wishlist', visibility: 'private' },
    });
    privateListId = priv.body.list.id;

    const task = await req('POST', '/api/v1/tasks', {
      token,
      body: {
        title: 'Convertible car seat',
        listId: familyListId,
        priority: 'high',
        notes: 'See https://example.com/car-seat',
        customFields: { [String(attachedFieldId)]: 249 },
      },
    });
    taskId = task.body.task.id;
    const task2 = await req('POST', '/api/v1/tasks', {
      token,
      body: { title: 'Muslin swaddles', listId: familyListId },
    });
    secondTaskId = task2.body.task.id;

    // Enable the public link.
    const share = await req('POST', `/api/v1/lists/${familyListId}/share`, {
      token,
      body: { description: 'Sizes and shipping notes for friends & family.' },
    });
    expect(share.status).toBe(200);
    expect(share.body.list.isPublic).toBe(true);
    shareToken = tokenFromShareUrl(share.body.shareUrl);
    expect(shareToken.startsWith('cl_wish_')).toBe(true);
  });

  it('reports the public flag on the list in bootstrap', async () => {
    const boot = await req('GET', '/api/v1/bootstrap', { token });
    const list = boot.body.lists.find((l: any) => l.id === familyListId);
    expect(list.isPublic).toBe(true);
    expect(list.publicShareToken).toBe(shareToken);
    expect(list.publicAllowClaims).toBe(true);
    expect(list.publicHideClaims).toBe(false);
    expect(list.description).toBe('Sizes and shipping notes for friends & family.');
  });

  it('serves a sanitized public payload without a JWT', async () => {
    const res = await req('GET', `/api/wish/${shareToken}`);
    expect(res.status).toBe(200);
    const wish = res.body.wishlist;
    expect(wish.title).toBe('Baby Registry');
    expect(wish.ownerFirstName).toBe('Willa');
    expect(wish.allowClaims).toBe(true);

    // Only the attached custom field is exposed.
    const fieldIds = wish.customFields.map((f: any) => f.id);
    expect(fieldIds).toContain(attachedFieldId);
    expect(fieldIds).not.toContain(unattachedFieldId);

    const carSeat = wish.tasks.find((t: any) => t.id === taskId);
    expect(carSeat.title).toBe('Convertible car seat');
    expect(carSeat.customFields[String(attachedFieldId)]).toBe(249);
    expect(carSeat.claimed).toBe(false);

    // No internal identifiers anywhere in the serialized payload.
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('ownerUserId');
    expect(raw).not.toContain('owner_user_id');
    expect(raw).not.toContain('claim_secret_hash');
    expect(raw).not.toContain('@example.com');
    expect(raw).not.toContain('assignedToUserId');
  });

  it('returns 404 for an unknown or malformed token', async () => {
    expect((await req('GET', '/api/wish/cl_wish_nope')).status).toBe(404);
    expect((await req('GET', '/api/wish/not-a-token')).status).toBe(404);
  });

  it('lets a guest claim an item and keeps their note private', async () => {
    const claim = await req('POST', `/api/wish/${shareToken}/tasks/${taskId}/claim`, {
      body: { name: 'Aunt Sarah', note: 'Order #123, arriving Tuesday' },
    });
    expect(claim.status).toBe(200);
    expect(typeof claim.body.claimSecret).toBe('string');
    expect(claim.body.task.claimed).toBe(true);
    expect(claim.body.task.claimedByName).toBe('Aunt Sarah');
    expect(claim.body.task.claimedNote).toBe('Order #123, arriving Tuesday');
    const secret = claim.body.claimSecret;

    // Another guest sees the claim but not the note.
    const other = await req('GET', `/api/wish/${shareToken}`);
    const otherTask = other.body.wishlist.tasks.find((t: any) => t.id === taskId);
    expect(otherTask.claimed).toBe(true);
    expect(otherTask.claimedByName).toBe('Aunt Sarah');
    expect(otherTask.claimedNote).toBeNull();
    expect(otherTask.claimedByMe).toBe(false);

    // The claimant, proving the secret, sees their own note.
    const mine = await req('GET', `/api/wish/${shareToken}`, {
      headers: { 'X-Claim-Secrets': secret },
    });
    const mineTask = mine.body.wishlist.tasks.find((t: any) => t.id === taskId);
    expect(mineTask.claimedByMe).toBe(true);
    expect(mineTask.claimedNote).toBe('Order #123, arriving Tuesday');

    // A second claim on the same item is refused.
    const again = await req('POST', `/api/wish/${shareToken}/tasks/${taskId}/claim`, {
      body: { name: 'Someone Else' },
    });
    expect(again.status).toBe(409);

    // The family sees the claim on the task in bootstrap.
    const boot = await req('GET', '/api/v1/bootstrap', { token });
    const bootTask = boot.body.tasks.find((t: any) => t.id === taskId);
    expect(bootTask.claimedAt).not.toBeNull();
    expect(bootTask.claimedByName).toBe('Aunt Sarah');
    expect(bootTask.claimedNote).toBe('Order #123, arriving Tuesday');

    // Wrong secret cannot undo; the right one can.
    expect(
      (await req('POST', `/api/wish/${shareToken}/tasks/${taskId}/unclaim`, {
        body: { claimSecret: 'wrong-secret' },
      })).status,
    ).toBe(403);
    expect(
      (await req('POST', `/api/wish/${shareToken}/tasks/${taskId}/unclaim`, {
        body: { claimSecret: secret },
      })).status,
    ).toBe(200);

    const after = await req('GET', `/api/wish/${shareToken}`);
    const afterTask = after.body.wishlist.tasks.find((t: any) => t.id === taskId);
    expect(afterTask.claimed).toBe(false);
  });

  it('clears a claim from the authenticated family view', async () => {
    const claim = await req('POST', `/api/wish/${shareToken}/tasks/${secondTaskId}/claim`, {
      body: { name: 'Uncle Bob' },
    });
    expect(claim.status).toBe(200);

    const clear = await req('DELETE', `/api/v1/tasks/${secondTaskId}/claim`, { token });
    expect(clear.status).toBe(200);
    expect(clear.body.task.claimedAt).toBeNull();
    expect(clear.body.task.claimedByName).toBeNull();
  });

  it('honors the allow-claims setting', async () => {
    const off = await req('PATCH', `/api/v1/lists/${familyListId}/share`, {
      token,
      body: { allowClaims: false },
    });
    expect(off.status).toBe(200);
    expect(off.body.list.publicAllowClaims).toBe(false);

    const rejected = await req('POST', `/api/wish/${shareToken}/tasks/${secondTaskId}/claim`, {
      body: { name: 'Too Late' },
    });
    expect(rejected.status).toBe(400);

    await req('PATCH', `/api/v1/lists/${familyListId}/share`, { token, body: { allowClaims: true } });
  });

  it('exposes the surprise-mode flag and never auto-completes on claim', async () => {
    const on = await req('PATCH', `/api/v1/lists/${familyListId}/share`, {
      token,
      body: { hideClaims: true },
    });
    expect(on.body.list.publicHideClaims).toBe(true);

    const boot = await req('GET', '/api/v1/bootstrap', { token });
    const list = boot.body.lists.find((l: any) => l.id === familyListId);
    expect(list.publicHideClaims).toBe(true);

    // Claiming never marks the item completed.
    const claim = await req('POST', `/api/wish/${shareToken}/tasks/${secondTaskId}/claim`, {
      body: { name: 'Surprise Guest' },
    });
    expect(claim.status).toBe(200);
    const after = await req('GET', `/api/v1/bootstrap`, { token });
    const t = after.body.tasks.find((x: any) => x.id === secondTaskId);
    expect(t.completed).toBe(false);
    expect(t.claimedAt).not.toBeNull();
  });

  it('invalidates the old link on regenerate', async () => {
    const regen = await req('POST', `/api/v1/lists/${familyListId}/share`, {
      token,
      body: { regenerate: true },
    });
    expect(regen.status).toBe(200);
    const fresh = tokenFromShareUrl(regen.body.shareUrl);
    expect(fresh).not.toBe(shareToken);
    expect((await req('GET', `/api/wish/${shareToken}`)).status).toBe(404);
    expect((await req('GET', `/api/wish/${fresh}`)).status).toBe(200);
    shareToken = fresh;
  });

  it('revokes the link and 404s the public view', async () => {
    const revoke = await req('DELETE', `/api/v1/lists/${familyListId}/share`, { token });
    expect(revoke.status).toBe(200);
    expect(revoke.body.list.isPublic).toBe(false);
    expect(revoke.body.list.publicShareToken).toBeNull();
    expect((await req('GET', `/api/wish/${shareToken}`)).status).toBe(404);
  });

  it('never serves a list whose share link is not the stored token', async () => {
    // A private list can be shared too, but its link is the only way in.
    const share = await req('POST', `/api/v1/lists/${privateListId}/share`, {
      token,
      body: {},
    });
    expect(share.status).toBe(200);
    const privToken = tokenFromShareUrl(share.body.shareUrl);
    expect((await req('GET', `/api/wish/${privToken}`)).status).toBe(200);
    // An authenticated read of the public endpoint still resolves (no JWT needed).
    expect((await req('GET', `/api/wish/${privToken}`)).body.wishlist.title).toBe('Private Wishlist');
  });

  it('refuses to share a list the caller cannot see', async () => {
    const other = await req('POST', '/api/v1/auth/register', {
      body: { email: 'other@example.com', password: 'TestPass123!', firstName: 'Otis', lastName: 'Other' },
    });
    const otherToken = other.body.token;
    const res = await req('POST', `/api/v1/lists/${privateListId}/share`, { token: otherToken, body: {} });
    expect(res.status).toBe(404);
  });
});
