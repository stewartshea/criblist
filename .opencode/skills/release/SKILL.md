---
name: Release
description: Release CribList by dispatching the Release GitHub Action on main — it tags the current main commit, publishes images, and rolls my.criblist.ca. Use when asked to release, cut a release, ship, or deploy CribList to the hosted instance.
---

# Release CribList

CribList has exactly one release path: the **Release** GitHub Action
(`.github/workflows/release.yml`). Dispatching it is the whole process.

## Do this

```bash
gh workflow run release.yml --ref main
```

That is a release. It always releases whatever is on `main` at that moment —
there is no commit or branch to choose, and nothing else in this repo creates a
tag or a release. Wait for the run to finish and confirm it went green.

## What the run does

1. **Tag** — cuts a date-based CalVer tag (`v2026.12.12`) at the tip of `main`.
   A second release on the same day gets a `.2` suffix. The tag *is* the version.
2. **GitHub Release** — creates it with notes generated from the merged PRs
   since the previous tag, so there is no changelog file to keep in step.
3. **Images** — dispatches `build-containers.yml` at the new tag, publishing
   `ghcr.io/stewartshea/criblist/{api,web}:<tag>`.
4. **Deploy** — waits for those images to exist, pins the `ovh-flux` cluster
   manifests (`clusters/prod-saz/criblist`) to the tag, and pushes. Flux then
   reconciles, which is what actually updates the **my.criblist.ca** public
   instance.
5. **Announce** — posts the release (tag + generated notes) to the Discord
   releases channel.

## Before you dispatch

- Make sure `main` is green: CI passing, the work you intend to ship merged. A
  release is a statement that this commit is safe to run against family data,
  which is why it is a deliberate manual action and not on a schedule.
- `main` is the only supported ref. Do not dispatch from a feature branch.

## Optional inputs

Only when you actually need them:

- **Override the tag** — `gh workflow run release.yml --ref main -f version=v2026.12.12`
- **Dry run** (work out the tag, then stop without tagging or releasing) —
  `gh workflow run release.yml --ref main -f dry_run=true`

## If it fails

- If the `deploy` job fails *after* the release is tagged, use **Re-run failed
  jobs** on that run. The tag, release, and images already exist; re-running
  re-pins the cluster without minting a duplicate `v<date>.2` tag.
- Verify what production is running with
  `kubectl --context kubernetes-admin@prod-saz -n criblist get deployment` —
  the image tag shown is the release.
