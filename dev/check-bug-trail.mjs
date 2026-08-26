// The click trail on a bug report, end to end: click around (including typing
// into a field), file a report, then read the card back in backstage.
//
//   node dev/check-bug-trail.mjs <cookie-jar> <shots-dir>
//
// The assertion that matters most is the negative one. This types a sentinel
// into a search field and then checks the sentinel is NOT in the payload: the
// trail records which control was pressed, never what was put into it, and
// that is a promise a test should hold rather than a comment.
//
// It also asserts the CARD's shape, because the layout bug it replaced was
// invisible to any presence check: .mod-report is a flex row, so the note, the
// facts and the user agent became three side-by-side columns and a one-word
// note wrapped into a four-character strip.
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
const ctx = await quietContext(b, { viewport: { width: 1400, height: 950 } });
await ctx.addCookies(cookies);
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 160)));
await page.goto('http://localhost:8788/app', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

// do a few things, including typing into a field, then report
// #account-name is an <a> on the link-header pages, and its text is the
// display name or, failing that, the email. Click it where it is an anchor.
{
  const p2 = await ctx.newPage();
  await p2.goto('http://localhost:8788/about', { waitUntil: 'networkidle' });
  await p2.waitForTimeout(1200);
  const label = await p2.evaluate(() => {
    const a = document.getElementById('account-name');
    return a ? { tag: a.tagName, text: a.textContent.trim() } : null;
  });
  console.log('  account link on /about:', JSON.stringify(label));
  await p2.close();
}
await page.locator('.tab[data-tab="gallery"]').first().click().catch(() => {});
await page.waitForTimeout(700);
const search = page.locator('#search, input[type=search], #explore-bar input').first();
if (await search.count()) { await search.click(); await search.fill('SECRETVALUE123'); }
await page.waitForTimeout(500);
await page.locator('.tab[data-tab="match"]').first().click().catch(() => {});
await page.waitForTimeout(700);
await page.locator('#demo-photo').click().catch(() => {});
await page.waitForTimeout(1200);

const captured = await page.evaluate(() => JSON.stringify(window.__ajwTrailPeek || null));
await page.locator('#beta-chip').click();
await page.waitForTimeout(300);
await page.locator('#bp-note').fill('The room preview went blank after I picked a demo photo.');
const [resp] = await Promise.all([
  page.waitForResponse((r) => r.url().includes('/api/bug') && r.request().method() === 'POST'),
  page.locator('#bp-send').click(),
]);
const sent = JSON.parse(resp.request().postData() || '{}');
ok(resp.status() === 200, `POST /api/bug -> ${resp.status()}`);
console.log('  trail sent:');
for (const t of sent.trail || []) console.log(`    ${t.t}s  ${t.at}   ${t.p}`);
ok((sent.trail || []).length >= 3, `the clicks were recorded (${(sent.trail || []).length})`);
ok(!JSON.stringify(sent.trail).includes('SECRETVALUE123'), 'nothing typed into a field rode along');
ok(!(sent.trail || []).some((t) => /beta-chip|bp-send|bp-note/.test(t.at)), 'filing the report is not itself in the trail');
ok(!(sent.trail || []).some((t) => /\S+@\S+\.\S/.test(t.at)), 'no entry carries an email address');
ok(!(sent.trail || []).some((t) => /account-name.*"/.test(t.at)), 'the account link records its id, never its label');
ok((sent.trail || []).some((t) => /demo-photo/.test(t.at)), 'the demo photo click is there');
ok((sent.trail || []).every((t) => typeof t.t === 'number' && t.at), 'every entry has an age and a label');

// now read it back through backstage
await page.waitForTimeout(1800);
await page.goto('http://localhost:8788/app?tab=admin', { waitUntil: 'networkidle' });
await page.waitForTimeout(2200);
for (const sel of ['.admin-subnav a', '.admin-subnav button', '.admin-subnav *']) {
  const n = page.locator(sel, { hasText: /moderation/i }).first();
  if (await n.count()) { await n.click(); break; }
}
await page.waitForTimeout(1200);
const card = await page.evaluate(() => {
  const c = document.querySelector('.bug-card');
  if (!c) return null;
  const note = c.querySelector('.bug-note');
  const folds = [...c.querySelectorAll('.bug-fold')];
  return {
    display: getComputedStyle(c).display,
    noteText: note.textContent.trim(),
    noteWidth: Math.round(note.getBoundingClientRect().width),
    cardWidth: Math.round(c.getBoundingClientRect().width),
    noteLines: Math.round(note.getBoundingClientRect().height / parseFloat(getComputedStyle(note).lineHeight)),
    visible: [...c.querySelectorAll('.bug-who, .bug-where')].map((x) => x.textContent.trim()),
    folds: folds.map((f) => ({ open: f.open, summary: f.querySelector('summary').textContent.trim() })),
    heightClosed: Math.round(c.getBoundingClientRect().height),
    envHidden: !c.querySelector('.bug-facts')?.checkVisibility?.(),
  };
});
console.log('  card:', JSON.stringify(card, null, 1));
ok(card && card.display === 'block', `the card is a block, not a flex row (${card?.display})`);
ok(card && card.noteWidth > card.cardWidth * 0.85, `the note spans the card (${card?.noteWidth} of ${card?.cardWidth})`);
ok(card && card.noteLines <= 2, `and does not wrap tightly (${card?.noteLines} line(s))`);
ok(card && card.folds.length === 2 && card.folds.every((f) => !f.open), 'both detail folds start shut');
ok(card && card.envHidden, 'the environment is hidden until asked for');
ok(card && card.heightClosed < 220, `a closed card is compact (${card?.heightClosed}px)`);
await page.locator('#mod-bugs').scrollIntoViewIfNeeded();
await page.screenshot({ path: process.argv[3] + '/bugcard-closed.png', clip: await page.locator('#mod-bugs').boundingBox() });
// only the open list: cards on the icebox and fixed shelves live inside a
// closed <details> of their own, so their summaries are not clickable
for (const f of await page.locator('#mod-bugs-list > .bug-card .bug-fold summary').all()) await f.click();
await page.waitForTimeout(400);
await page.screenshot({ path: process.argv[3] + '/bugcard-open.png', clip: await page.locator('#mod-bugs').boundingBox() });
// ---- the account link, on an account with NO display name -----------------
// The fixture user has a name, so the assertions above pass without ever
// exercising the case: #account-name only reads as an email when name is
// empty. Force that shape and click it for real, on /about where the header
// paints it as an anchor and the reporter is also present.
{
  const p3 = await ctx.newPage();
  await p3.goto('http://localhost:8788/about', { waitUntil: 'networkidle' });
  await p3.waitForTimeout(1400);
  const ready = await p3.evaluate(() => {
    const a = document.getElementById('account-name');
    if (!a || a.tagName !== 'A') return null;
    a.textContent = 'nodisplayname@example.com';        // the no-name shape
    a.addEventListener('click', (e) => e.preventDefault(), true);  // stay put
    return a.tagName;
  });
  ok(ready === 'A', `the account link is an anchor on /about (${ready})`);
  await p3.locator('#account-name').click();
  await p3.waitForTimeout(300);
  await p3.locator('#beta-chip').click();
  await p3.waitForTimeout(300);
  await p3.locator('#bp-note').fill('checking what the account link records');
  const [r3] = await Promise.all([
    p3.waitForResponse((r) => r.url().includes('/api/bug') && r.request().method() === 'POST'),
    p3.locator('#bp-send').click(),
  ]);
  const t3 = JSON.parse(r3.request().postData() || '{}').trail || [];
  console.log('  trail from /about:');
  for (const t of t3) console.log(`    ${t.t}s  ${t.at}`);
  const entry = t3.find((t) => /account-name/.test(t.at));
  ok(!!entry, 'the account link click was recorded at all');
  ok(entry && !entry.at.includes('nodisplayname@example.com'),
    `and WITHOUT the address in its label (${entry?.at})`);
  ok(!JSON.stringify(t3).includes('@example.com'), 'no address anywhere in that trail');
  await p3.close();
}

await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
