// Stages the deployable site into dist/ — just the files the browser needs,
// no scripts, node_modules or README.
import { cpSync, rmSync, mkdirSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const dist = path.join(root, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
for (const item of ['index.html', 'app.html', 'outlook-callback.html', 'hero', 'about.html', 'faq.html', 'privacy.html', '_headers', '_redirects',
  'brown_example_livingroom.png', 'livingroom_angle.png', 'example_livingroom.jpeg',
  'favicon.ico', 'favicon-32x32.png', 'favicon-16x16.png', 'apple-touch-icon.png',
  'css', 'js', 'data', 'art', 'rooms', 'gallery', 'frames', 'demo-art', 'assets', 'viewing-room',
  'vendor', 'models']) { // onnxruntime-web + SegFormer (in-browser wall detection)
  if (!existsSync(path.join(root, item))) continue;
  cpSync(path.join(root, item), path.join(dist, item), { recursive: true });
}

// ---------------------------------------------------------------------------
// Cache-busters, derived from content rather than maintained by hand.
//
// The ?v= numbers used to be edited by hand in the HTML and in every module
// import. With several people editing js/app.js that goes wrong in two ways,
// both of which were live in this tree when this was written:
//
//   faq.html and privacy.html asked for css/style.css?v=42 while app.html
//   asked for v=48 — the same file under three different keys, so a visitor
//   could hold stale CSS on two pages indefinitely.
//
//   js/app.js imports './art-taxonomy.js?v=2'. If art-taxonomy.js gains an
//   export that app.js then imports, anyone holding the old ?v=2 in cache gets
//   "does not provide an export named ..." — a hard module error and a blank
//   page, not merely stale styling. That is the one that actually hurts.
//
// So every ?v= in the staged output is rewritten to a short hash of the file
// it points at. Change a byte and the URL changes; change nothing and it does
// not. This runs on dist/ ONLY — the source HTML keeps whatever numbers people
// have typed, which also means this never conflicts with anyone editing them.
const shortHash = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 8);

const staged = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else staged.push(full);
  }
})(dist);

const rewritable = staged.filter((f) => /\.(html|js|css)$/.test(f));

// Resolve a ?v= reference to the staged file it points at, or null if we
// cannot (an absolute URL, or a path that was not staged).
function resolveRef(fromFile, ref) {
  if (/^[a-z]+:/i.test(ref) || ref.startsWith('//')) return null;
  const base = ref.startsWith('/') ? dist : path.dirname(fromFile);
  const target = path.join(base, ref.replace(/^\//, ''));
  return existsSync(target) && target.startsWith(dist) ? target : null;
}

const REF = /(["'\s(])([^"'\s()?]+\.(?:js|css))\?v=[^"'\s)]*/g;

// Modules import other modules, so a leaf change has to propagate outward
// before the importer's own hash is taken. Repeat until nothing moves.
let pass = 0;
let changed = true;
while (changed && pass < 10) {
  changed = false;
  pass += 1;
  for (const file of rewritable) {
    const before = readFileSync(file, 'utf8');
    const after = before.replace(REF, (whole, lead, ref) => {
      const target = resolveRef(file, ref);
      if (!target) return whole;
      return `${lead}${ref}?v=${shortHash(readFileSync(target))}`;
    });
    if (after !== before) { writeFileSync(file, after); changed = true; }
  }
}

const stamped = rewritable.reduce((n, f) => n + (readFileSync(f, 'utf8').match(REF)?.length ?? 0), 0);
console.log(`staged site into dist/ — ${stamped} cache-busters content-hashed in ${pass} pass(es)`);
