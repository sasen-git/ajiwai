// Refuse to let a credential reach a commit.
//
// Run before pushing:  npm run check:secrets
//
// By default it reads the STAGED diff rather than the working tree, because the
// working tree contains .dev.vars, which is gitignored and is exactly where the
// real values are supposed to live. Release automation may instead pass
// --commit or --range to scan the exact revision(s) about to be published.
//
// Every pattern matches the SHAPE of a value, never the name of one. The first
// version of this matched names, and it fired on docs/BEDROCK_CREDENTIALS.md,
// which exists to document the names. A check that cries wolf gets skipped, and
// a check that gets skipped is worse than no check because it is also believed.
import { execFileSync } from 'node:child_process';

const PATTERNS = [
  // AWS key ids are a fixed prefix plus sixteen uppercase alphanumerics
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/, 'an AWS access key id'],
  // a named secret followed by an actual pasted value
  [/\b(AWS_SECRET_ACCESS_KEY|AWS_BEARER_TOKEN_BEDROCK|AWS_SESSION_TOKEN)\s*[:=]\s*["']?\S{20,}/,
    'an AWS secret with a value attached'],
  // the other live credentials this project already holds
  [/\bsk_live_[A-Za-z0-9]{16,}/, 'a live Stripe secret key'],
  [/\bwhsec_[A-Za-z0-9]{16,}/, 'a Stripe webhook signing secret'],
  [/\bre_[A-Za-z0-9]{16,}/, 'a Resend API key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
];

const argv = process.argv.slice(2);
const rangeIndex = argv.indexOf('--range');
const commitIndex = argv.indexOf('--commit');
const range = rangeIndex >= 0 ? argv[rangeIndex + 1] : '';
const commit = commitIndex >= 0 ? argv[commitIndex + 1] : '';
if ((rangeIndex >= 0 && !range) || (commitIndex >= 0 && !commit) || (range && commit)) {
  console.error('usage: node scripts/check-secrets.mjs [--range A..B | --commit REV]');
  process.exit(2);
}

let diff = '';
try {
  const args = range
    ? ['diff', '--unified=0', range]
    : commit
      ? ['show', '--format=', '--unified=0', commit]
      : ['diff', '--cached', '-U0'];
  diff = execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26 });
} catch {
  console.error('could not read the requested git diff');
  process.exit(2);
}

const hits = [];
let file = '';
for (const line of diff.split('\n')) {
  if (line.startsWith('+++ b/')) { file = line.slice(6); continue; }
  if (!line.startsWith('+')) continue;              // added lines only
  for (const [re, what] of PATTERNS) {
    if (re.test(line)) hits.push({ file, what, line: line.slice(0, 90) });
  }
}

if (!hits.length) {
  const subject = range ? `range ${range}` : commit ? `commit ${commit}` : 'the staged diff';
  console.log(`nothing credential-shaped found in ${subject}`);
  process.exit(0);
}

console.log(`REFUSING: ${hits.length} staged line(s) look like a credential\n`);
for (const h of hits) {
  console.log(`  ${h.file}`);
  console.log(`    ${h.what}`);
  console.log(`    ${h.line}\n`);
}
console.log('If this is real: unstage it, and ROTATE the key before anything else.');
console.log('A committed secret stays compromised even after the commit is removed.');
console.log('If this is a false positive, widen the pattern in scripts/check-secrets.mjs.');
process.exit(1);
