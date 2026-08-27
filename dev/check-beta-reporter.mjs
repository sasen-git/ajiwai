// IF THIS SUITE FAILS WITH 429, it is the reporter's own rate limit, not a
// regression: /api/bug allows 20 per hour per IP, and running these suites a
// few times in an afternoon reaches that. Clear the LOCAL bucket and re-run:
//   wrangler d1 execute ajiwai --local --command \
//     "DELETE FROM rate_limits WHERE bucket LIKE 'bug:%'"
// End-to-end check for the Beta chip, its bug reporter, and the mobile demo
// nudge. Run against a local `wrangler pages dev dist` with a signed-in cookie
// jar, since every assertion here depends on a real session:
//
//   node dev/check-beta-reporter.mjs <cookie-jar> <screenshot-dir>
//
// It asserts positions rather than presence. The three bugs this caught were
// all "renders, but in the wrong place": the chip wrapping onto its own line as
// a flex item of the header, the nudge landing on top of the page headline, and
// the pill stretched across the screen by two positioners writing opposite
// edges of the same fixed box. A test that only asked "is it in the DOM" would
// have passed all three.
//
// Lives in dev/ and is not in scripts/stage.mjs, so it never deploys.
import { chromium } from 'playwright';
import { quietContext } from '/Users/sasenefrem/Ajiwai/dev/quiet-page.mjs';
import fs from 'fs';

const BASE = 'http://localhost:8788';
const jar = process.argv[2];
const cookies = [];
for (const line of fs.readFileSync(jar, 'utf8').split('\n')) {
  // curl marks HttpOnly rows with a #HttpOnly_ prefix on the domain, so a
  // naive "skip lines starting with #" drops the session cookie itself and the
  // run silently tests a signed-out browser
  if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
  const p = line.replace(/^#HttpOnly_/, '').split('\t');
  if (p.length < 7) continue;
  cookies.push({ name: p[5], value: p[6], domain: 'localhost', path: '/' });
}
const fail = [];
const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fail.push(m); };

const b = await chromium.launch();

// ---- desktop, signed in: the chip and its dropdown ----
const ctx = await quietContext(b, { viewport: { width: 1280, height: 900 } });
await ctx.addCookies(cookies);
const page = await ctx.newPage();
await page.goto(BASE + '/app', { waitUntil: 'networkidle' });
await page.waitForTimeout(600);

const chip = page.locator('#beta-chip');
ok(await chip.count() === 1, 'beta chip renders for a signed-in user');
if (await chip.count()) {
  const s = await chip.evaluate((el) => {
    const c = getComputedStyle(el);
    return { text: el.textContent.trim(), color: c.color, va: c.verticalAlign,
             size: c.fontSize, family: c.fontFamily.split(',')[0] };
  });
  console.log('    chip:', JSON.stringify(s));
  ok(s.text.toLowerCase() === 'beta', 'chip reads "Beta"');
  ok(s.va === 'super', 'chip is superscript');
  const logo = await page.locator('.brand, #brand, .logo').first()
    .evaluate((el) => getComputedStyle(el).color).catch(() => null);
  console.log('    logo colour:', logo, '| chip colour:', s.color);
}

// dropdown opens
await chip.click();
await page.waitForTimeout(350);
const pop = page.locator('#beta-pop');
ok(await pop.isVisible(), 'dropdown opens on click');
const ta = pop.locator('textarea');
ok(await ta.count() === 1, 'dropdown has a note field');

// file a report
await ta.fill('Playwright check: the frame picker scrolls past the last frame.');
const [resp] = await Promise.all([
  page.waitForResponse((r) => r.url().includes('/api/bug') && r.request().method() === 'POST'),
  pop.locator('button[type=submit], .bp-send').first().click(),
]);
ok(resp.status() === 200, `POST /api/bug -> ${resp.status()}`);
console.log('    body:', JSON.stringify(await resp.json()).slice(0, 120));
await page.waitForTimeout(300);
ok(/thank you/i.test(await pop.locator('#bp-msg').textContent()), 'dropdown confirms in place');
await page.waitForTimeout(1400);   // the confirmation is held on purpose
ok(!(await pop.isVisible()), 'dropdown closes after the confirmation');
ok((await ta.inputValue()) === '', 'the note field is cleared for the next report');

// signed out: no chip
const anon = await quietContext(b, { viewport: { width: 1280, height: 900 } });
const ap = await anon.newPage();
await ap.goto(BASE + '/', { waitUntil: 'networkidle' });
await ap.waitForTimeout(500);
ok(await ap.locator('#beta-chip').count() === 0, 'no chip when signed out');

// ---- mobile, signed out: the demo nudge ----
const m = await quietContext(b, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const mp = await m.newPage();
await mp.goto(BASE + '/', { waitUntil: 'networkidle' });
await mp.waitForTimeout(700);
const hint = mp.locator('#signin-hint');
ok(await hint.count() === 1, 'hint element exists on mobile');
if (await hint.count()) {
  const vis = await hint.isVisible();
  ok(vis, 'hint is visible at 390px');
  const g = await mp.evaluate(() => {
    const h = document.getElementById('signin-hint');
    const s = document.getElementById('signin-btn');
    if (!h || !s) return null;
    const a = h.getBoundingClientRect(), c = s.getBoundingClientRect();
    return { hint: [Math.round(a.left), Math.round(a.top), Math.round(a.width)],
             btn: [Math.round(c.left), Math.round(c.top), Math.round(c.width)],
             text: h.innerText.trim().replace(/\s+/g, ' '),
             mobileClass: h.classList.contains('sh-mobile'),
             pe: getComputedStyle(h).pointerEvents,
             overflowsRight: a.right > window.innerWidth, offLeft: a.left < 0,
             side: ['sh-at-left','sh-at-right','sh-at-below'].find((k) => h.classList.contains(k)) || 'none',
             coversHeadline: (() => {
               const t = document.querySelector('.hero-head h1, h1:not(#site-logo), .view-title');
               if (!t) return false;
               const b = t.getBoundingClientRect();
               return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
             })() };
  });
  console.log('    geom:', JSON.stringify(g));
  if (g) {
    ok(g.mobileClass, 'hint has sh-mobile');
    ok(/try the demo view/i.test(g.text), 'hint reads "try the demo view"');
    ok(g.side !== 'none', `hint picked a side: ${g.side}`);
    if (g.side === 'sh-at-left') ok(g.hint[0] + g.hint[2] <= g.btn[0], 'pill sits left of the button, not over it');
    if (g.side === 'sh-at-right') ok(g.hint[0] >= g.btn[0] + g.btn[2], 'pill sits right of the button');
    if (g.side === 'sh-at-below') ok(g.hint[1] > g.btn[1], 'pill sits below the button');
    ok(!g.coversHeadline, 'pill does not cover the page headline');
    ok(!g.overflowsRight && !g.offLeft, 'hint stays on screen');
    ok(g.pe === 'none', 'hint does not swallow taps on the button');
  }
  // the button underneath must still be tappable
  const clicked = await mp.evaluate(() => {
    const s = document.getElementById('signin-btn');
    const r = s.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { hit: top?.id || top?.className || top?.tagName, isBtn: s.contains(top) || top === s };
  });
  ok(clicked.isBtn, `sign-in button is the topmost element at its own centre (got ${clicked.hit})`);
}
await mp.screenshot({ path: process.argv[3] + '/mobile-hint.png' });

// signed in on mobile: no hint (there is nothing to sign in to)
const m2 = await quietContext(b, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await m2.addCookies(cookies);
const mp2 = await m2.newPage();
await mp2.goto(BASE + '/app', { waitUntil: 'networkidle' });
await mp2.waitForTimeout(700);
const h2 = mp2.locator('#signin-hint');
ok(!(await h2.count()) || !(await h2.isVisible()), 'no demo hint when already signed in');
ok(await mp2.locator('#beta-chip').isVisible(), 'chip visible on mobile too');
await mp2.screenshot({ path: process.argv[3] + '/mobile-chip.png' });

await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
