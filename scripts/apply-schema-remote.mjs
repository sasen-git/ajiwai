// Apply a schema file to the REMOTE D1 database one statement at a time.
//
// `wrangler d1 execute --remote --file=…` goes through D1's import API, which an
// OAuth token from `wrangler login` is not scoped for ("Authentication error
// [code: 10000]"). The --command path uses the ordinary query API and works, so
// this splits the file and sends each statement that way.
//
// Idempotent: "table already exists" and "duplicate column" are treated as
// already-applied rather than failures, so a partial run can be repeated safely.
//
// Usage: node scripts/apply-schema-remote.mjs schema_v11.sql [--local]
import { readFileSync, existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const arg = process.argv[2];
// Migrations moved to db/migrations/. A bare filename still resolves, so the
// command in the runbook and in everyone's muscle memory keeps working.
const file = arg && !existsSync(arg) && existsSync(`db/migrations/${arg}`)
  ? `db/migrations/${arg}` : arg;
const target = process.argv.includes('--local') ? '--local' : '--remote';
if (!file) {
  console.error('usage: node scripts/apply-schema-remote.mjs <schema.sql> [--local]');
  process.exit(1);
}

// Strip comments BEFORE splitting on semicolons. Trailing "-- …" comments must
// go too, not just whole-line ones: two of them contain a semicolon, which would
// otherwise cut a CREATE TABLE in half, and a leading "--" makes wrangler read
// the statement as a command-line flag.
const sql = readFileSync(file, 'utf8')
  .split('\n')
  .map((l) => {
    const i = l.indexOf('--');
    if (i === -1) return l;
    // only strip when the -- is outside a quoted string
    const before = l.slice(0, i);
    const quotes = (before.match(/'/g) || []).length;
    return quotes % 2 === 0 ? before : l;
  })
  .join('\n');

const statements = sql.split(';').map((s) => s.trim()).filter(Boolean);
console.log(`${statements.length} statements from ${file} -> ${target}\n`);

const ALREADY = /already exists|duplicate column/i;
let applied = 0; let skipped = 0; const failed = [];

for (const [i, stmt] of statements.entries()) {
  const label = stmt.replace(/\s+/g, ' ').slice(0, 68);
  try {
    await run('npx', ['wrangler', 'd1', 'execute', 'ajiwai', target,
      '--command', stmt, '--json'], { maxBuffer: 1 << 24 });
    console.log(`  ok   [${i + 1}/${statements.length}] ${label}`);
    applied++;
  } catch (e) {
    const out = `${e.stdout || ''}${e.stderr || ''}`;
    if (ALREADY.test(out)) {
      console.log(`  skip [${i + 1}/${statements.length}] ${label}  (already applied)`);
      skipped++;
    } else {
      console.log(`  FAIL [${i + 1}/${statements.length}] ${label}`);
      console.log(`       ${out.split('\n').filter((l) => /error|ERROR/i.test(l)).slice(0, 3).join(' | ')}`);
      failed.push({ stmt: label, out });
    }
  }
}

console.log(`\napplied ${applied}, already-present ${skipped}, failed ${failed.length}`);
process.exit(failed.length ? 1 : 0);
