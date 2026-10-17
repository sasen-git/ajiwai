// Release one exact, reviewable commit to production.
//
// This intentionally does not create a commit. A release command cannot know
// which files belong together or write a meaningful commit message. Instead it
// refuses a dirty tree, verifies the branch, tests the exact revision, applies
// additive migrations before code, pushes that revision, stages it in a
// detached worktree, deploys it, and proves production is serving its bundle.
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PROJECT = 'ajiwai';
export const PRODUCTION_ORIGIN = 'https://ajiw.ai';
export const RELEASE_BRANCH = 'main';

// Production predates the content-hashed migration ledger. v2-v30 are the
// verified legacy baseline; the ledger begins at v31. Release checks every
// ledger-backed file from v31 onward and applies any new tail migration.
export const LEDGER_FIRST_VERSION = 31;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WRANGLER = join(ROOT, 'node_modules', '.bin', 'wrangler');
const TESTS = [
  'test:release',
  'test:storefront-room',
  'test:analytics',
  'test:admin-notifications',
  'test:app-shell',
  'test:auth',
  'test:invite-export',
  'test:invite-list',
  'test:invite-cards',
  'test:invite-email',
  'test:room',
  'test:profile',
  'test:profile-setup',
  'test:onboarding',
  'test:introduction',
  'test:discovery',
  'test:welcome-tour',
  'test:filter',
  'test:taxonomy',
  'test:payments',
  'test:boundaries',
  'test:listing-media',
  'test:save-queue',
];

function capture(file, args, cwd = ROOT) {
  return execFileSync(file, args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
}

function run(file, args, cwd = ROOT) {
  console.log(`\n› ${basename(file)} ${args.join(' ')}`);
  execFileSync(file, args, { cwd, stdio: 'inherit', maxBuffer: 1 << 26 });
}

function git(...args) {
  return capture('git', args);
}

export function parseDivergence(value) {
  const [behind, ahead] = String(value).trim().split(/\s+/).map(Number);
  if (!Number.isInteger(behind) || !Number.isInteger(ahead)) {
    throw new Error(`could not read branch divergence: ${value}`);
  }
  return { behind, ahead };
}

export function releaseMigrationFiles(names, first = LEDGER_FIRST_VERSION) {
  return names
    .map((name) => ({ name, number: Number(name.match(/^schema_v(\d+)\.sql$/)?.[1] || 0) }))
    .filter((entry) => entry.number >= first)
    .sort((a, b) => a.number - b.number)
    .map((entry) => entry.name);
}

export function appBundleReference(html) {
  return String(html).match(/(?:^|["'])\/?js\/app\.js\?v=([a-f0-9]{8})(?:["']|$)/i)?.[0]
    ?.replace(/^["']|["']$/g, '') || '';
}

function assertCleanMain() {
  const dirty = git('status', '--porcelain=v1', '--untracked-files=all');
  if (dirty) {
    throw new Error('release refused: commit or remove every working-tree change first');
  }
  const branch = git('branch', '--show-current');
  if (branch !== RELEASE_BRANCH) {
    throw new Error(`release refused: expected branch ${RELEASE_BRANCH}, found ${branch || 'detached HEAD'}`);
  }
  if (!existsSync(WRANGLER)) {
    throw new Error('release refused: local Wrangler is missing; run npm install first');
  }
}

function scanCommitForSecrets(ahead) {
  const args = ahead > 0
    ? ['scripts/check-secrets.mjs', '--range', `origin/${RELEASE_BRANCH}..HEAD`]
    : ['scripts/check-secrets.mjs', '--commit', 'HEAD'];
  run(process.execPath, args);
}

function runTests() {
  for (const name of TESTS) run('npm', ['run', name]);
}

function applyMigrations() {
  const dir = join(ROOT, 'db', 'migrations');
  const files = releaseMigrationFiles(readdirSync(dir));
  if (!files.length) throw new Error('no ledger-backed migrations found');
  for (const file of files) {
    run(process.execPath, ['scripts/apply-schema-remote.mjs', file]);
  }
}

function stageExactCommit(sha) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'ajiwai-release-'));
  const checkout = join(tempRoot, 'checkout');
  run('git', ['worktree', 'add', '--detach', checkout, sha]);
  try {
    run(process.execPath, ['scripts/stage.mjs'], checkout);
    const stagedApp = readFileSync(join(checkout, 'dist', 'app.html'), 'utf8');
    const bundleRef = appBundleReference(stagedApp);
    if (!bundleRef) throw new Error('staged app has no content-hashed js/app.js reference');
    return { checkout, tempRoot, bundleRef };
  } catch (error) {
    try { run('git', ['worktree', 'remove', '--force', checkout]); } catch { /* preserve original failure */ }
    rmSync(tempRoot, { recursive: true, force: true });
    throw error;
  }
}

function cleanExactCommit({ checkout, tempRoot }) {
  run('git', ['worktree', 'remove', '--force', checkout]);
  rmSync(tempRoot, { recursive: true, force: true });
}

async function smokeProduction(bundleRef) {
  const checks = [
    ['/app?tab=artist&artist=demo-vangogh', (body) => body.includes(bundleRef)],
    ['/api/artworks', () => true],
    ['/assets/Vangogh_Landscape_Wheat.webp', () => true],
  ];
  for (let attempt = 1; attempt <= 8; attempt++) {
    let passed = true;
    for (const [path, accepts] of checks) {
      try {
        const joiner = path.includes('?') ? '&' : '?';
        const response = await fetch(`${PRODUCTION_ORIGIN}${path}${joiner}release=${Date.now()}`, {
          headers: { 'cache-control': 'no-cache' },
        });
        const body = path.startsWith('/app') ? await response.text() : '';
        if (!response.ok || !accepts(body)) passed = false;
      } catch { passed = false; }
    }
    if (passed) return;
    if (attempt < 8) await new Promise((resolveWait) => setTimeout(resolveWait, 1500));
  }
  throw new Error(`deployment completed, but production did not serve ${bundleRef}`);
}

export async function release({ dryRun = false } = {}) {
  assertCleanMain();
  const sha = git('rev-parse', 'HEAD');
  const message = git('show', '-s', '--format=%s', 'HEAD');
  console.log(`releasing ${sha.slice(0, 12)} — ${message}`);

  if (!dryRun) run('git', ['fetch', 'origin', RELEASE_BRANCH]);
  const { behind, ahead } = parseDivergence(git(
    'rev-list', '--left-right', '--count', `origin/${RELEASE_BRANCH}...HEAD`,
  ));
  if (behind) throw new Error(`release refused: local ${RELEASE_BRANCH} is ${behind} commit(s) behind origin`);

  scanCommitForSecrets(ahead);
  run('git', ['diff', '--check', ahead ? `origin/${RELEASE_BRANCH}..HEAD` : 'HEAD^..HEAD']);
  runTests();
  if (git('status', '--porcelain=v1', '--untracked-files=all')) {
    throw new Error('release refused: tests changed the working tree');
  }

  let staged;
  try {
    staged = stageExactCommit(sha);
    if (dryRun) {
      console.log(`\ndry run passed: exact commit staged with ${staged.bundleRef}`);
      return;
    }

    // Additive schema changes are inert until their code arrives, so they go
    // first. A code deploy before its required column is the dangerous order.
    applyMigrations();
    if (ahead) run('git', ['push', 'origin', `HEAD:${RELEASE_BRANCH}`]);
    const remote = git('rev-parse', `origin/${RELEASE_BRANCH}`);
    if (remote !== sha) throw new Error(`origin/${RELEASE_BRANCH} does not match the release commit`);

    run(WRANGLER, [
      'pages', 'deploy', 'dist',
      '--project-name', PROJECT,
      '--branch', RELEASE_BRANCH,
      '--commit-hash', sha,
      '--commit-message', message,
      '--commit-dirty=false',
    ], staged.checkout);
    await smokeProduction(staged.bundleRef);
    console.log(`\nrelease complete: ${sha.slice(0, 12)} is live at ${PRODUCTION_ORIGIN}`);
  } finally {
    if (staged) cleanExactCommit(staged);
  }
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log('usage: npm run release [-- --dry-run]');
    console.log('  --dry-run  run checks and stage HEAD without network writes or deployment');
    return;
  }
  const unknown = process.argv.slice(2).filter((arg) => arg !== '--dry-run');
  if (unknown.length) throw new Error(`unknown release option: ${unknown.join(' ')}`);
  await release({ dryRun: process.argv.includes('--dry-run') });
}

const invoked = process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invoked) main().catch((error) => {
  console.error(`\nrelease failed: ${error.message}`);
  process.exitCode = 1;
});
