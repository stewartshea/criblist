#!/usr/bin/env node
//
// Rewrites the CribList image references in the ovh-flux repo to a release tag.
//
//   node scripts/update-flux-images.mjs --dir <ovh-flux>/clusters/prod-saz/criblist --tag v2026.10.24
//
// The release workflow runs this after the images for a tag are in the
// registry, then commits the result: the ovh-flux repo is the deployment's
// source of truth, so a release rolling production IS a git commit Flux sees
// — the same rule everything else in that repo lives by.
//
// Plain string replacement, deliberately: the image lines are one-liners, a
// YAML rewrite library is a dependency for nothing, and the failure mode of a
// regex that matches too little is a visible diff where nothing changed.
//
// Covers every image the CribList kustomization runs:
//   - api and web Deployments, which carry a `:tag`
//   - the backup Deployment, which ran a manually-pinned `@sha256:` digest
//     from before releases were tagged — pinned to the release tag it stays
//     in lockstep with the API it backs up, instead of silently drifting.
//
// Idempotent: already-at-tag is success, so re-running a release job cannot
// double-commit. Exits non-zero when nothing matched (wrong directory), when
// the tag is missing or a floating tag such as `latest` (the whole point is an
// immutable ref), or when a file that should hold an image line does not.
//
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fail(message) {
  console.error(`\nupdate-flux-images: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

const { dir: dirArg, tag, help } = parseArgs(process.argv.slice(2));

if (help) {
  console.log(
    [
      'usage: node scripts/update-flux-images.mjs --dir <kustomization> --tag <vYYYY.MM.DD>',
      '',
      'Pins ghcr.io/<repo>/{api,web} to --tag in api-deployment.yaml,',
      'web-deployment.yaml and backup-deployment.yaml under --dir.',
    ].join('\n'),
  );
  process.exit(0);
}

// Any CribList image reference — :tag or @sha256:digest — on one `image:` line.
// The repo owner comes from GITHUB_REPOSITORY in the release workflow so a
// fork's manifests would match too; the default is the canonical repo.
const TARGET_REPO = (process.env.GITHUB_REPOSITORY || 'stewartshea/criblist').toLowerCase();
const ESCAPED_REPO = TARGET_REPO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const IMAGE_LINE = new RegExp(
  `^(\\s*image:\\s*)ghcr\\.io/${ESCAPED_REPO}/(api|web)(?::[\\w.-]+|@sha256:[0-9a-f]+)(\\s*)$`,
);

if (!dirArg) fail('needs --dir <path to the ovh-flux criblist kustomization>');
if (!tag) fail('needs --tag <release tag, e.g. v2026.10.24>');
if (tag === 'latest' || tag === 'main' || tag === 'dev') {
  fail(
    `--tag must be an immutable release tag; "${tag}" is a floating tag. The deployment must name a release, or "what is prod running?" has no answer.`,
  );
}

// Absolute, or relative to the current directory when it exists there (running
// by hand from an ovh-flux checkout), otherwise relative to this repo's root
// (the release workflow, where ovh-flux is checked out under ./ovh-flux).
const dir = isAbsolute(dirArg)
  ? dirArg
  : existsSync(dirArg)
    ? resolve(dirArg)
    : resolve(REPO_ROOT, dirArg);
const files = ['api-deployment.yaml', 'web-deployment.yaml', 'backup-deployment.yaml'];
const changed = [];
let matched = 0;
for (const name of files) {
  const path = join(dir, name);
  let content;
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    fail(`could not read ${path} — is --dir the criblist kustomization in the ovh-flux repo?`);
  }
  const lines = content.split('\n');
  let touched = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const match = IMAGE_LINE.exec(lines[i]);
    if (!match) continue;
    lines[i] = `${match[1]}ghcr.io/${TARGET_REPO}/${match[2]}:${tag}${match[3]}`;
    touched += 1;
  }
  if (touched === 0) {
    fail(
      `no CribList image line found in ${name} — the deployment shape changed; update this script's files or pattern.`,
    );
  }
  matched += touched;
  const next = lines.join('\n');
  if (next !== content) {
    writeFileSync(path, next, 'utf8');
    changed.push(name);
  }
}

if (changed.length === 0) {
  console.log(`update-flux-images: ${dir} is already at ${tag} — nothing to do (${matched} image lines checked).`);
  process.exit(0);
}
console.log(
  `update-flux-images: pinned ${changed.join(', ')} to ${tag} (${matched} image lines checked).\n` +
    `  repo: ${TARGET_REPO}\n  dir:  ${dir}`,
);