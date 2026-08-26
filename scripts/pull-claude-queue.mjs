// Pull the reports Sasen has sent to Claude into a folder Claude can read.
//
//   node scripts/pull-claude-queue.mjs [--local] [--all]
//
// WHY A PULL AND NOT A PUSH. The site runs on Cloudflare; Claude runs on this
// Mac. A Worker cannot write to this filesystem, and giving it a way to would
// mean an outbound webhook, a tunnel, or a token minted for the purpose. None
// of that is needed: `wrangler d1 execute --remote` already reads the
// production database with the login the deploy uses, so the queue can simply
// be fetched from the machine that wants it. No new endpoint, no new secret,
// nothing new that can be pointed somewhere else.
//
// Idempotent by filename. A report already written is left alone, so running
// this twice is the same as running it once, and a file edited by hand while
// working on it is not clobbered by the next pull. --all rewrites regardless.
//
// The inbox is GITIGNORED and must stay that way: these rows carry testers'
// email addresses and user agents, and this repo has a GitHub remote.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const run = promisify(execFile);
const local = process.argv.includes('--local');
const all = process.argv.includes('--all');
const DIR = 'claude-inbox';

const SQL = `SELECT id, kind, status, note, claude_note, claude_at, created_at,
       user_name, user_email, page, view, device, viewport, screen, ua,
       app_version, meta, trail
  FROM bug_reports
 WHERE claude_at IS NOT NULL
 ORDER BY claude_at`;

const { stdout } = await run('./node_modules/.bin/wrangler',
  ['d1', 'execute', 'ajiwai', local ? '--local' : '--remote', '--json', '--command', SQL],
  { maxBuffer: 32 * 1024 * 1024 });

// wrangler prints a JSON array of result sets, sometimes behind a banner line
const parsed = JSON.parse(stdout.slice(stdout.indexOf('[')));
const rows = parsed[0]?.results ?? [];

mkdirSync(DIR, { recursive: true });
const already = new Set(readdirSync(DIR));
const when = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16);

let written = 0;
let skipped = 0;
for (const r of rows) {
  const day = new Date(r.created_at).toISOString().slice(0, 10);
  const name = `${day}-${r.kind || 'bug'}-${String(r.id).slice(0, 8)}.md`;
  if (already.has(name) && !all) { skipped += 1; continue; }

  let meta = {};
  let trail = [];
  try { meta = JSON.parse(r.meta || '{}'); } catch { /* leave empty */ }
  try { trail = JSON.parse(r.trail || '[]'); } catch { /* leave empty */ }

  const lines = [
    `# ${(r.kind || 'bug').toUpperCase()}: ${String(r.note || '').split('\n')[0].slice(0, 70)}`,
    '',
    `- **id** \`${r.id}\`  ·  **status** ${r.status || 'open'}`,
    `- **from** ${r.user_name || '?'} <${r.user_email || '?'}>`,
    `- **filed** ${when(r.created_at)}  ·  **sent to Claude** ${when(r.claude_at)}`,
    `- **page** \`${r.page || '?'}\`  ·  **view** ${r.view || '?'}`,
    `- **device** ${r.device || '?'} · viewport ${r.viewport || '?'} · screen ${r.screen || '?'}`,
    `- **build** \`${r.app_version || '?'}\``,
    '',
    '## What they said', '', String(r.note || '').trim() || '(nothing)', '',
  ];
  if (String(r.claude_note || '').trim()) {
    lines.push('## What Sasen added', '', String(r.claude_note).trim(), '');
  }
  if (trail.length) {
    lines.push('## What they clicked first', '', '```');
    for (const t of trail) {
      lines.push(`${String(t.t).padStart(4)}s  ${t.at}${t.p && t.p !== r.page ? `   on ${t.p}` : ''}`);
    }
    lines.push('```', '');
  }
  lines.push('## Environment', '');
  for (const [k, v] of Object.entries(meta)) lines.push(`- ${k}: ${v}`);
  lines.push(`- agent: ${r.ua || '?'}`, '');
  lines.push('---', '',
    'Pulled by scripts/pull-claude-queue.mjs. Editing this file changes nothing',
    'on the site: to close it, use fixed or icebox in backstage.', '');

  writeFileSync(join(DIR, name), lines.join('\n'));
  written += 1;
}

// Positive counts, so "nothing happened" and "nothing to do" cannot read alike.
console.log(`queued in ${local ? 'local' : 'production'}: ${rows.length}`);
console.log(`written to ${DIR}/: ${written}${skipped ? `, already there: ${skipped}` : ''}`);
if (!rows.length) console.log('nothing has been sent to Claude yet.');
