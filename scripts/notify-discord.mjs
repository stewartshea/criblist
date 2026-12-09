#!/usr/bin/env node
// Post a CI result to the project's Discord webhook.
//
// Every workflow calls this from a `notify` job with `if: always()`, so a failed
// build, a cancelled run, or a successful deploy all reach the same channel.
// The webhook URL is the DISCORD_WEBHOOK repository secret, passed in as
// DISCORD_WEBHOOK_URL; when it is not configured (fork pull requests, a fresh
// clone, local runs) the script is a no-op instead of a failing step.
//
// Inputs come from the standard GitHub Actions environment plus a few optional
// overrides:
//
//   DISCORD_STATUS       success | failure | cancelled | warning | info
//   DISCORD_TITLE        headline; defaults to the workflow name
//   DISCORD_DESCRIPTION  extra sentence above the automatic details
//   DISCORD_URL          target for the headline; defaults to the run URL
//   DISCORD_FIELDS       JSON array of { name, value, inline? } fields
//
// A webhook failure must never turn a green run red, so every error is logged
// and swallowed.

import { readFileSync } from 'node:fs';

const webhook = process.env.DISCORD_WEBHOOK_URL?.trim();
if (!webhook) {
  console.log('DISCORD_WEBHOOK_URL is not set; skipping Discord notification.');
  process.exit(0);
}

const COLORS = {
  success: 0x2ecc71,
  failure: 0xe74c3c,
  cancelled: 0x95a5a6,
  warning: 0xf1c40f,
  info: 0x3498db,
};

const STATUS_LABELS = {
  success: 'Passed',
  failure: 'Failed',
  cancelled: 'Cancelled',
  warning: 'Warning',
  info: 'Update',
};

function eventPayload() {
  const file = process.env.GITHUB_EVENT_PATH;
  if (!file) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function parseFields(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 20) : [];
  } catch {
    return [];
  }
}

const status = (process.env.DISCORD_STATUS || 'info').toLowerCase();
const color = COLORS[status] ?? COLORS.info;
const statusLabel = STATUS_LABELS[status] ?? STATUS_LABELS.info;
const event = eventPayload();
const pr = event.pull_request;
const repo = process.env.GITHUB_REPOSITORY || 'repository';
const workflow = process.env.GITHUB_WORKFLOW || 'Workflow';
const runUrl =
  process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : '';

const lines = [];
if (process.env.DISCORD_DESCRIPTION) lines.push(process.env.DISCORD_DESCRIPTION);

if (pr) {
  lines.push(`**Pull request:** [#${pr.number} — ${pr.title}](${pr.html_url})`);
  lines.push(`**Branch:** \`${pr.head?.ref ?? process.env.GITHUB_REF_NAME ?? 'unknown'}\``);
} else {
  lines.push(`**Ref:** \`${process.env.GITHUB_REF_NAME ?? 'unknown'}\``);
}
if (process.env.GITHUB_SHA) {
  lines.push(`**Commit:** \`${process.env.GITHUB_SHA.slice(0, 7)}\``);
}

const fields = parseFields(process.env.DISCORD_FIELDS);

const embed = {
  title: `${process.env.DISCORD_TITLE || workflow} — ${statusLabel}`,
  url: process.env.DISCORD_URL || runUrl || undefined,
  description: lines.join('\n').slice(0, 4000),
  color,
  fields,
  footer: { text: `${repo} · ${workflow}` },
  timestamp: new Date().toISOString(),
};

try {
  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'CribList CI', embeds: [embed] }),
  });
  if (!res.ok) {
    console.warn(`Discord webhook responded ${res.status}; ignoring.`);
  } else {
    console.log(`Posted ${statusLabel.toLowerCase()} ${workflow} notification to Discord.`);
  }
} catch (error) {
  console.warn(`Could not post to Discord: ${error?.message ?? error}`);
}
