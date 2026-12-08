<!--
  Thanks for contributing to CribList! A few notes before you fill this in.

  Read AGENTS.md in the repository root first — it documents the design system,
  the two-list-view UX, the tenant boundary, and the visibility rule that the
  rest of the codebase depends on.
-->

## What does this change?

<!-- A short description of the change, and the reasoning behind it. A diff is
     self-evident; the *why* is not, so explain that. -->

Closes #

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Refactor / cleanup
- [ ] Documentation
- [ ] Dependency or tooling

## How was it tested?

<!-- What you ran, and what you saw. `npm test` from the repo root runs both
     workspaces (api vitest, web checks). Describe any manual steps. -->

- [ ] `npm test` passes
- [ ] `cd web && npm run check` passes (if the web app changed)
- [ ] Tested in the browser

## UX checklist

CribList has 16 theme presets and a mobile-first layout, so a change that looks
right in one theme on a wide screen is not done. Tick what applies to a UI change.

- [ ] **Semantic theme tokens only** — I used `bg-surface`, `text-ink`,
      `bg-primary`/`bg-accent`, `border-line`, `--chart-1…6`, etc. No hardcoded
      hex and no raw Tailwind palette color (a `bg-green-600` renders wrong or
      invisibly in 15 of the 16 presets). Verified in at least one light **and**
      one dark preset.
- [ ] **Tap targets** — primary actions are `h-11` (44px); secondary/segmented
      controls are no smaller than `h-9`. The board card's check and star meet
      44px even though the card is dense (pad the hit area, not the glyph).
- [ ] **Lucide stroke icons** — icons come from `lucide-svelte` at the stroke
      weight the rest of the app uses, not a bespoke or filled glyph.
- [ ] **No wrapped pill/chip row as a primary selector** — single-value pickers
      are a native `<select>` or the trigger-button listbox; only the
      `[ List | Board ]` segmented control and multi-select filter chips may sit
      in a row. (See the UX rules in `AGENTS.md`.)
- [ ] **Mobile** — checked the narrowest width (down to 320px). Board view is a
      single-column switcher or a `snap-x snap-mandatory` track, never a squished
      desktop board.
- [ ] **Detail editing** goes through `TaskSheet.svelte`; no second modal
      primitive was introduced.

## Private vs. Family visibility

If this touches any route, query, join, count, search, or bulk-export path:

- [ ] Every read carries the visibility predicate
      (`visibilityClause(userId)` — do not hand-roll it).
- [ ] A `private` row this caller does not own cannot leak through a join, a
      count, a search, or an export.
- [ ] Mutating a `private` row the caller does not own is rejected.
- [ ] Tests cover the **Private** and **Family** cases explicitly (not just the
      happy path for the owner).

## Data, security & format

Call out anything that touches these, so a reviewer knows to look hard:

- [ ] Does this change the database schema or a migration? **If so, say so here
      — self-hosters must not read a migration as a feature.**
- [ ] Does this touch key derivation (`deriveKey()` / `'criblist:db'` /
      `'criblist:registry'`), the tenant boundary, or `getFamilyClient()`?
- [ ] Does this add or change a mutating route body? (It must be validated with
      `zod`, with `owner_user_id` derived server-side.)

## Sign-off

CribList uses the [Developer Certificate of Origin](https://developercertificate.org/).
Every commit needs a `Signed-off-by:` trailer, and a git hook (armed by
`npm install`) enforces it locally.

- [ ] My commits are signed off — `git commit -s` (or `git rebase --signoff <base>`
      to fix a branch at once).

> Missing sign-off will block the merge; the DCO check is strict.

## Anything else?

<!-- Screenshots for UI changes are very welcome — one light and one dark theme
     screenshot is ideal. Note any follow-up work you deliberately left out. -->
