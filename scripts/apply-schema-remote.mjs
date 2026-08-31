// Apply additive D1 migrations with a content-hashed ledger.
//
// Each statement still uses Wrangler's ordinary query API (the import API does
// not accept the OAuth token used here), but failures now stop immediately and
// a migration is recorded only after every statement completed or was already
// present. Reusing a version with different bytes is rejected.
//
// Usage:
//   node scripts/apply-schema-remote.mjs schema_v34.sql --local
//   node scripts/apply-schema-remote.mjs schema_v34.sql
//   node scripts/apply-schema-remote.mjs --all --local
//   node scripts/apply-schema-remote.mjs --baseline-through 30 --local
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const argv = process.argv.slice(2);
const target = argv.includes('--local') ? '--local' : '--remote';
const migrationDir = 'db/migrations';
const ALREADY = /already exists|duplicate column/i;

function migrationNumber(file) {
  return Number(basename(file).match(/^schema_v(\d+)\.sql$/)?.[1] || 0);
}

function migrationFiles() {
  return readdirSync(migrationDir)
    .filter((name) => /^schema_v\d+\.sql$/.test(name))
    .sort((a, b) => migrationNumber(a) - migrationNumber(b))
    .map((name) => join(migrationDir, name));
}

function resolveFile(arg) {
  if (!arg) return null;
  if (existsSync(arg)) return arg;
  const nested = join(migrationDir, arg);
  return existsSync(nested) ? nested : null;
}

// Comments are discarded outside quoted strings. A trigger body legitimately
// contains internal semicolons, so CREATE TRIGGER is emitted only at its END;.
export function splitSql(source) {
  let clean = '';
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (c === '\n') { lineComment = false; clean += '\n'; }
      continue;
    }
    if (blockComment) {
      if (c === '*' && next === '/') { blockComment = false; i++; }
      continue;
    }
    if (!quote && c === '-' && next === '-') { lineComment = true; i++; continue; }
    if (!quote && c === '/' && next === '*') { blockComment = true; i++; continue; }
    if (quote) {
      clean += c;
      if (c === quote) {
        if (next === quote) { clean += next; i++; }
        else quote = null;
      }
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    clean += c;
  }

  const statements = [];
  let buf = '';
  quote = null;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    const next = clean[i + 1];
    if (quote) {
      buf += c;
      if (c === quote) {
        if (next === quote) { buf += next; i++; }
        else quote = null;
      }
      continue;
    }
    if (c === "'" || c === '"') { quote = c; buf += c; continue; }
    if (c !== ';') { buf += c; continue; }

    const trimmed = buf.trim();
    const trigger = /^CREATE\s+TRIGGER\b/i.test(trimmed);
    if (trigger && !/\bEND\s*$/i.test(trimmed)) {
      buf += c;
      continue;
    }
    if (trimmed) statements.push(trimmed);
    buf = '';
  }
  if (buf.trim()) statements.push(buf.trim());
  return statements;
}

async function wrangler(sql) {
  return run('npx', ['wrangler', 'd1', 'execute', 'ajiwai', target,
    '--command', sql, '--json'], { maxBuffer: 1 << 24 });
}

const sqlString = (value) => `'${String(value).replaceAll("'", "''")}'`;

async function queryRows(sql) {
  const result = await wrangler(sql);
  const parsed = JSON.parse(result.stdout || '[]');
  return parsed?.[0]?.results || [];
}

async function ensureLedger() {
  await wrangler(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  )`);
}

async function recorded(version) {
  const rows = await queryRows(
    `SELECT version, sha256, applied_at FROM schema_migrations WHERE version = ${sqlString(version)}`);
  return rows[0] || null;
}

async function record(version, hash) {
  await wrangler(
    `INSERT INTO schema_migrations (version, sha256, applied_at)
     VALUES (${sqlString(version)}, ${sqlString(hash)}, ${Date.now()})`);
}

async function applyFile(file) {
  const raw = readFileSync(file, 'utf8');
  const hash = createHash('sha256').update(raw).digest('hex');
  const version = basename(file, '.sql');
  const prior = await recorded(version);
  if (prior) {
    if (prior.sha256 !== hash) {
      throw new Error(`${version} was already applied with sha256 ${prior.sha256}; current file is ${hash}`);
    }
    console.log(`done ${version} (already recorded, hash matches)`);
    return;
  }

  const statements = splitSql(raw);
  console.log(`${statements.length} statements from ${file} -> ${target}`);
  let applied = 0;
  let skipped = 0;
  for (const [index, statement] of statements.entries()) {
    const label = statement.replace(/\s+/g, ' ').slice(0, 68);
    try {
      await wrangler(statement);
      console.log(`  ok   [${index + 1}/${statements.length}] ${label}`);
      applied++;
    } catch (error) {
      const output = `${error.stdout || ''}${error.stderr || ''}`;
      if (ALREADY.test(output)) {
        console.log(`  skip [${index + 1}/${statements.length}] ${label}  (already present)`);
        skipped++;
        continue;
      }
      console.error(`  FAIL [${index + 1}/${statements.length}] ${label}`);
      console.error(output.split('\n').filter((line) => /error/i.test(line)).slice(0, 3).join(' | '));
      throw new Error(`${version} stopped at statement ${index + 1}; migration was not recorded`);
    }
  }
  await record(version, hash);
  console.log(`recorded ${version} ${hash} (${applied} applied, ${skipped} already present)`);
}

async function baselineThrough(n) {
  for (const file of migrationFiles().filter((entry) => migrationNumber(entry) <= n)) {
    const raw = readFileSync(file, 'utf8');
    const version = basename(file, '.sql');
    const hash = createHash('sha256').update(raw).digest('hex');
    const prior = await recorded(version);
    if (prior && prior.sha256 !== hash) throw new Error(`${version} hash does not match its ledger row`);
    if (!prior) await record(version, hash);
    console.log(`baselined ${version} ${hash}`);
  }
}

const baselineIndex = argv.indexOf('--baseline-through');
const baselineN = baselineIndex >= 0 ? Number(argv[baselineIndex + 1]) : null;
const requested = argv.find((arg) => !arg.startsWith('--')
  && (baselineIndex < 0 || arg !== argv[baselineIndex + 1]));

if (!argv.includes('--all') && baselineIndex < 0 && !requested) {
  console.error('usage: node scripts/apply-schema-remote.mjs <schema.sql>|--all|--baseline-through N [--local]');
  process.exit(1);
}

try {
  await ensureLedger();
  if (baselineIndex >= 0) {
    if (!Number.isInteger(baselineN) || baselineN < 1) throw new Error('baseline version must be a positive integer');
    await baselineThrough(baselineN);
  } else if (argv.includes('--all')) {
    for (const file of migrationFiles()) await applyFile(file);
  } else {
    const file = resolveFile(requested);
    if (!file) throw new Error(`migration file not found: ${requested}`);
    await applyFile(file);
  }
} catch (error) {
  // execFile's own message is only "Command failed: <the whole command>", which
  // for a --command containing SQL reads as though the SQL were the complaint.
  // Wrangler's diagnosis is in stderr, and dropping it turned "you are not
  // logged in" into an unreadable wall of CREATE TABLE.
  console.error(`migration failed: ${error.message.split('\n')[0]}`);
  const detail = `${error.stderr || ''}${error.stdout || ''}`.trim();
  if (detail) {
    console.error('--- wrangler said ---');
    console.error(detail.split('\n').slice(-25).join('\n'));
  }
  process.exit(1);
}
