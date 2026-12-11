#!/usr/bin/env node
// Announce a published release in the releases Discord channel.
//
// scripts/notify-discord.mjs reports the CI *result* of a workflow run; this
// posts the release *itself* — its tag and the notes GitHub generated from the
// merged PRs since the previous tag — so the channel reads as a changelog
// rather than a run log. The release pipeline calls it once the tag and the
// GitHub Release exist.
//
// The webhook URL is the DISCORD_RELEASES_WEBHOOK repository secret, passed in
// as DISCORD_WEBHOOK_URL; when it is not configured (a fork, a local run) the
// script is a no-op instead of a failing step.
//
// Inputs come from the GitHub Actions environment:
//
//   RELEASE_TAG   the tag to announce (defaults to GITHUB_REF_NAME)
//
// The release is read back with `gh` (GH_TOKEN is already in the environment),
// so the announced notes are exactly what the release page shows.
//
// A webhook failure must never turn a green run red, so every error is logged
// and swallowed.

import { execFileSync } from 'node:child_process';

const webhook = process.env.DISCORD_WEBHOOK_URL?.trim();
if (!webhook) {
  console.log('DISCORD_WEBHOOK_URL is not set; skipping Discord release announcement.');
  process.exit(0);
}

const tag = (process.env.RELEASE_TAG || process.env.GITHUB_REF_NAME || '').trim();
if (!tag) {
  console.log('No RELEASE_TAG; skipping Discord release announcement.');
  process.exit(0);
}

function readRelease() {
  const raw = execFileSync(
    'gh',
    ['release', 'view', tag, '--json', 'name,body,url,tagName,publishedAt'],
    { encoding: 'utf8', env: process.env },
  );
  return JSON.parse(raw);
}

// Discord caps an embed description at 4096 characters; generated notes can run
// long, so trim and point at the release page for the rest.
const DESCRIPTION_LIMIT = 4000;

function trimBody(body, url) {
  const text = (body || '').trim();
  if (text.length <= DESCRIPTION_LIMIT) return text;
  return `${text.slice(0, DESCRIPTION_LIMIT).trimEnd()}\n\n…[read the full notes](${url})`;
}

const repo = process.env.GITHUB_REPOSITORY || 'repository';

try {
  const info = readRelease();
  const url = info.url || `https://github.com/${repo}/releases/tag/${tag}`;
  const publishedAt = info.publishedAt ? new Date(info.publishedAt) : new Date();

  const embed = {
    title: `Release ${info.name || info.tagName || tag}`,
    url,
    description: trimBody(info.body, url) || `Released \`${tag}\`.`,
    color: 0x3498db,
    fields: [
      { name: 'Tag', value: `\`${info.tagName || tag}\``, inline: true },
      { name: 'Released', value: `<t:${Math.floor(publishedAt.getTime() / 1000)}:D>`, inline: true },
    ],
    footer: { text: `${repo} · ${tag}` },
    timestamp: publishedAt.toISOString(),
  };

  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      username: 'CribList Releases',
      embeds: [embed],
      // Release notes name contributors as @handles; never let that become a
      // Discord mention, and never an @everyone.
      allowed_mentions: { parse: [] },
    }),
  });
  if (!res.ok) {
    console.warn(`Discord webhook responded ${res.status}; ignoring.`);
  } else {
    console.log(`Announced release ${tag} to Discord.`);
  }
} catch (error) {
  console.warn(`Could not announce the release to Discord: ${error?.message ?? error}`);
}
