// IF THIS SUITE FAILS WITH 429, it is the reporter's own rate limit, not a
// regression: /api/bug allows 20 per hour per IP, and running these suites a
// few times in an afternoon reaches that. Clear the LOCAL bucket and re-run:
//   wrangler d1 execute ajiwai --local --command \
//     "DELETE FROM rate_limits WHERE bucket LIKE 'bug:%'"
// The whole tester-report loop: file one of each kind, check the admin's bell
// rings, then triage in backstage (icebox, fixed, send to Claude with a note).
//
//   node dev/check-report-triage.mjs <cookie-jar> <shots-dir>
//
// The bell assertion is the one that caught something real. The notifier
// originally skipped telling you about your own report, which is sensible for
// a social notification and wrong for this one: the bell here is a work queue,
// and today every account that can sign in is Sasen's, so the skip meant the
// feature never fired for the only person able to test it.
//
// Lives in dev/ and is not in scripts/stage.mjs, so it never deploys.
import { chromium } from 'playwright';
import { quietContext } from '/Users/sasenefrem/Ajiwai/dev/quiet-page.mjs';
import fs from 'fs';
const cookies = [];
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
  const p = line.replace(/^#HttpOnly_/, '').split('\t');
  if (p.length >= 7) cookies.push({ name: p[5], value: p[6], domain: 'localhost', path: '/' });
}
const fail = [];
const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fail.push(m); };
const b = await chromium.launch();
const ctx = await quietContext(b, { viewport: { width: 1400, height: 980 } });
await ctx.addCookies(cookies);
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 160)));

// ---- file one of each kind ----
console.log('\n-- the reporter takes three kinds --');
await page.goto('http://localhost:8788/app', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
for (const [kind, text] of [['bug', 'TRIAGE bug: the frame picker scrolls past the end.'],
  ['idea', 'TRIAGE idea: let me reorder featured pieces by dragging.'],
  ['feedback', 'TRIAGE feedback: the studio tabs took me a moment to find.']]) {
  await page.locator('#beta-chip').click();
  await page.waitForTimeout(250);
  await page.locator(`.bp-kind[data-kind="${kind}"]`).click();
  await page.waitForTimeout(150);
  const head = await page.locator('#bp-head').textContent();
  const on = await page.locator('.bp-kind.on').getAttribute('data-kind');
  ok(on === kind, `${kind}: chip selects, heading is "${head}"`);
  await page.locator('#bp-note').fill(text);
  const [r] = await Promise.all([
    page.waitForResponse((rr) => rr.url().includes('/api/bug') && rr.request().method() === 'POST'),
    page.locator('#bp-send').click(),
  ]);
  const d = await r.json();
  ok(r.status() === 200 && d.kind === kind, `${kind}: filed (server echoed ${d.kind})`);
  await page.waitForTimeout(1700);
}
// switching kind keeps what you typed
await page.locator('#beta-chip').click();
await page.waitForTimeout(250);
await page.locator('#bp-note').fill('half a sentence');
await page.locator('.bp-kind[data-kind="idea"]').click();
await page.waitForTimeout(150);
ok((await page.locator('#bp-note').inputValue()) === 'half a sentence', 'switching kind keeps the note');
await page.keyboard.press('Escape');

// ---- the bell ----
console.log('\n-- the bell --');
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(2000);
const bell = await page.evaluate(async () => {
  const d = await fetch('/api/notifications').then((r) => r.json());
  const btn = document.getElementById('notif-btn');
  return { unread: d.unread, kinds: (d.items || []).slice(0, 4).map((n) => n.kind),
    titles: (d.items || []).slice(0, 3).map((n) => n.title),
    href: (d.items || [])[0]?.href, lit: btn?.classList.contains('has-unread') };
});
console.log('  ' + JSON.stringify(bell));
ok(bell.unread >= 3, `admin has unread notifications (${bell.unread})`);
ok(bell.kinds.includes('report'), 'they are report notifications');
ok(/sent (a bug report|an idea|feedback)/.test(bell.titles.join(' ')), 'the title names the kind');
ok(bell.lit, 'the bell is lit');

// ---- triage in backstage ----
console.log('\n-- triage --');
await page.goto('http://localhost:8788/app?tab=admin', { waitUntil: 'networkidle' });
await page.waitForTimeout(2200);
for (const sel of ['.admin-subnav a', '.admin-subnav button', '.admin-subnav *']) {
  const n = page.locator(sel, { hasText: /moderation/i }).first();
  if (await n.count()) { await n.click(); break; }
}
await page.waitForTimeout(1400);
const kinds = await page.evaluate(() => [...document.querySelectorAll('.bug-card .bug-kind')].map((x) => x.textContent.trim()));
ok(kinds.includes('idea') && kinds.includes('feedback'), `cards show their kind (${[...new Set(kinds)].join(', ')})`);

const first = page.locator('.bug-card').first();
const openBefore = await page.locator('#mod-bugs-list > .bug-card').count();
await first.locator('.ba-ice').click();
await page.waitForTimeout(1600);
const afterIce = await page.evaluate(() => ({
  open: document.querySelectorAll('#mod-bugs-list > .bug-card').length,
  folds: [...document.querySelectorAll('.bug-shelf-fold > summary')].map((s) => s.textContent.trim()),
}));
console.log('  ' + JSON.stringify(afterIce));
ok(afterIce.open === openBefore - 1, `icebox takes it out of the open list (${openBefore} -> ${afterIce.open})`);
ok(afterIce.folds.some((f) => /icebox/.test(f)), 'and into an icebox fold');

await page.locator('#mod-bugs-list > .bug-card').first().locator('.ba-fixed').click();
await page.waitForTimeout(1600);
const afterFix = await page.evaluate(() => ({
  open: document.querySelectorAll('#mod-bugs-list > .bug-card').length,
  folds: [...document.querySelectorAll('.bug-shelf-fold > summary')].map((s) => s.textContent.trim()),
}));
ok(afterFix.folds.some((f) => /fixed/.test(f)), `fixed gets its own fold (${afterFix.folds.join(' | ')})`);

// send to Claude, with a note
const target = page.locator('#mod-bugs-list > .bug-card').first();
await target.locator('.ba-claude').click();
await page.waitForTimeout(300);
ok(await target.locator('.bug-claude').isVisible(), 'send to Claude opens a note box');
await target.locator('.bc-note').fill('Probably the pager index, not the scroll container. Low urgency.');
await target.locator('.bc-send').click();
await page.waitForTimeout(1800);
const sent = await page.evaluate(() => {
  const c = document.querySelector('#mod-bugs-list > .bug-card');
  return { badge: !!c?.querySelector('.bug-sent'), note: c?.querySelector('.bug-cnote')?.textContent.trim(),
    count: document.getElementById('mod-bugs-count')?.textContent.trim() };
});
console.log('  ' + JSON.stringify(sent));
ok(sent.badge, 'the card shows it went to Claude');
ok(/Probably the pager index/.test(sent.note || ''), 'and keeps what was added');
ok(/with Claude/.test(sent.count || ''), `the header counts it (${sent.count})`);
await page.locator('#mod-bugs').scrollIntoViewIfNeeded();
await page.screenshot({ path: process.argv[3] + '/triage.png', clip: await page.locator('#mod-bugs').boundingBox() });
await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
