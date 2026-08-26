// Phone-width checks for the chrome around the app: the demo nudge, the Studio
// header, and the sign-in card. Needs a local `wrangler pages dev dist`:
//
//   node dev/check-mobile-chrome.mjs <screenshot-dir> [base-url]
//
// Defaults to http://localhost:8788; pass https://ajiw.ai to check a deploy.
//
// Every assertion is about POSITION or LINE COUNT, because that is what was
// wrong in each case: a nudge sitting on top of the card it points at, a tab
// whose count broke onto a second line and made that tab taller than its
// neighbours, a tag row eight lines deep, and a reserved button slot that read
// as a hole until Google's script arrived. All of it renders either way.
//
// The sign-in section holds Google's script open with a route so the slow case
// is the one under test rather than the one that happens to be cached.
//
// Lives in dev/ and is not in scripts/stage.mjs, so it never deploys.
import { chromium } from 'playwright';
import { quietContext } from '/Users/sasenefrem/Ajiwai/dev/quiet-page.mjs';
const fail = [];
const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fail.push(m); };
const b = await chromium.launch();
const D = process.argv[2];
const BASE = process.argv[3] || 'http://localhost:8788';

// ---------- 1 & 2: the nudge ----------
console.log('\n-- demo nudge --');
{
  const ctx = await quietContext(b, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2200);
  const sp = await page.evaluate(() => {
    const h = document.getElementById('signin-hint');
    const s = [...h.querySelectorAll('.sparkle')];
    return { shown: h.classList.contains('show'),
      visible: s.map((x) => { const c = getComputedStyle(x); return { d: c.display, anim: c.animationName, fs: c.fontSize }; }),
      inside: s.every((x) => { const a = x.getBoundingClientRect(), p = h.getBoundingClientRect();
        return a.width > 0 && a.left > p.left - 20 && a.right < p.right + 20; }) };
  });
  ok(sp.visible.length === 3 && sp.visible.every((x) => x.d !== 'none'), 'three sparkles render on the pill');
  ok(sp.visible.every((x) => x.anim === 'sh-twinkle-soft'), `sparkles use the soft animation (${sp.visible[0]?.anim})`);
  ok(sp.inside, 'sparkles sit on the pill, not adrift');
  await page.screenshot({ path: D + '/nudge-sparkle.png', clip: { x: 0, y: 90, width: 390, height: 90 } });
  // tapping sign in must clear it
  ok(sp.shown, 'nudge is showing before the tap');
  await ctx.close();
}
{
  // The hero's sign-in button navigates to /app?signin=1, so the card the
  // nudge overlapped is on /app. Two ways in, both checked.
  const ctx = await quietContext(b, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(BASE + '/app?signin=1', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2600);      // past the 1100ms nudge timer
  const auto = await page.evaluate(() => {
    const h = document.getElementById('signin-hint');
    const card = document.querySelector('.auth-card');
    const a = h.getBoundingClientRect(), c = card.getBoundingClientRect();
    return { shown: h.classList.contains('show'), op: getComputedStyle(h).opacity,
      cardOpen: !document.getElementById('auth-pop').hidden,
      overlaps: !(a.right < c.left || a.left > c.right || a.bottom < c.top || a.top > c.bottom) };
  });
  ok(auto.cardOpen, 'arriving at /app?signin=1 opens the card');
  ok(!auto.shown && parseFloat(auto.op) < 0.05,
    `the nudge never appears over it (shown=${auto.shown}, opacity=${auto.op})`);
  await page.screenshot({ path: D + '/nudge-vs-card.png' });
  await ctx.close();
}
{
  // and tapping sign in from inside /app dismisses a nudge already on screen
  const ctx = await quietContext(b, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(BASE + '/app', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2200);
  ok(await page.evaluate(() => document.getElementById('signin-hint').classList.contains('show')),
    'nudge is on screen on /app before the tap');
  await page.locator('#signin-btn').click();
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => {
    const h = document.getElementById('signin-hint');
    return { shown: h.classList.contains('show'), op: getComputedStyle(h).opacity };
  });
  ok(!after.shown && parseFloat(after.op) < 0.05, `nudge is gone once the card opens (opacity ${after.op})`);
  await page.screenshot({ path: D + '/nudge-after-tap.png' });
  await ctx.close();
}

// ---------- 3 & 4: the studio on a phone ----------
console.log('\n-- studio on a phone --');
{
  const ctx = await quietContext(b, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { try { sessionStorage.setItem('ajw_demo', '1'); } catch {} });
  const page = await ctx.newPage();
  await page.goto(BASE + '/app', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1800);
  await page.locator('#studio-btn').click();
  await page.waitForTimeout(2000);
  const t = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('#studio-tabs .stab')];
    const lh = parseFloat(getComputedStyle(tabs[0]).lineHeight) || 20;
    return { heights: tabs.map((x) => Math.round(x.getBoundingClientRect().height)),
      labels: tabs.map((x) => x.innerText.replace(/\s+/g, ' ')),
      lineHeight: Math.round(lh),
      count: (() => { const c = document.querySelector('.stab-count');
        if (!c) return null; const cr = c.getBoundingClientRect(), pr = c.parentElement.getBoundingClientRect();
        return { raised: cr.top < pr.top + pr.height / 2, clipped: cr.top < document.querySelector('#studio-tabs').getBoundingClientRect().top }; })() };
  });
  const uniform = new Set(t.heights).size === 1;
  ok(uniform, `every tab is the same height (${t.heights.join(', ')})`);
  ok(t.heights[0] < t.lineHeight * 2, `tabs are one line tall (${t.heights[0]}px vs line-height ${t.lineHeight})`);
  ok(t.count && t.count.raised, 'the count sits raised on its tab');
  ok(t.count && !t.count.clipped, 'the raised count is not clipped by the row above');

  const g = await page.evaluate(() => {
    const row = document.querySelector('#storefront .ac-tags');
    const btn = document.querySelector('#storefront .pf-tags-more');
    if (!row) return null;
    const chips = [...row.children].filter((c) => !c.classList.contains('pf-tags-more'));
    const top = chips[0]?.offsetTop;
    return { chips: chips.length, rowH: Math.round(row.getBoundingClientRect().height),
      chipH: chips[0] ? Math.round(chips[0].offsetHeight) : 0,
      visibleChips: chips.filter((c) => c.offsetTop === top && getComputedStyle(c).display !== 'none').length,
      rows: new Set(chips.filter((c) => getComputedStyle(c).display !== 'none').map((c) => c.offsetTop)).size,
      btnOnRow1: (() => { const b = document.querySelector('#storefront .pf-tags-more'); return b && !b.hidden && b.offsetTop < chips[0].offsetTop + chips[0].offsetHeight; })(),
      btnHidden: btn ? btn.hidden : null, btnText: btn ? btn.textContent : null,
      clipped: row.classList.contains('pf-tags-clip') };
  });
  console.log('    tags:', JSON.stringify(g));
  ok(g && g.rows === 1, `visible tags occupy exactly one row (${g?.rows})`);
  ok(g && g.rowH <= g.chipH + 4, `the row is one chip tall (${g?.rowH} vs ${g?.chipH})`);
  ok(g && g.btnOnRow1, 'the count shares that row rather than taking its own line');
  ok(g && !g.btnHidden && /^\+\d+ more$/.test(g.btnText || ''), `the rest are behind a count ("${g?.btnText}")`);
  await page.screenshot({ path: D + '/studio-collapsed.png' });
  // and it expands
  await page.locator('#storefront .pf-tags-more').click();
  await page.waitForTimeout(300);
  const open = await page.evaluate(() => {
    const row = document.querySelector('#storefront .ac-tags');
    const chips = [...row.children].filter((c) => !c.classList.contains('pf-tags-more'));
    return { rows: new Set(chips.map((c) => c.offsetTop)).size, btn: document.querySelector('#storefront .pf-tags-more').textContent,
      all: chips.every((c) => c.getBoundingClientRect().height > 0) };
  });
  ok(open.rows > 1 && open.all, `expanding shows every tag (${open.rows} rows)`);
  ok(open.btn === 'fewer', `the toggle offers to collapse again ("${open.btn}")`);
  await page.screenshot({ path: D + '/studio-expanded.png' });
  await ctx.close();
}

// ---------- 5: the sign-in card ----------
console.log('\n-- sign-in card --');
{
  const ctx = await quietContext(b, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  let held = true;
  await page.route(/gsi\/client/, async (route) => {
    while (held) await new Promise((r) => setTimeout(r, 50));
    await route.continue();
  });
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await page.locator('#signin-btn').click();
  await page.waitForTimeout(700);
  const holeCheck = await page.evaluate(() => {
    const g = document.getElementById('gsi-button');
    const before = getComputedStyle(g, '::before');
    return { kids: g.children.length, slotH: Math.round(g.getBoundingClientRect().height),
      placeholderW: before.width, placeholderH: before.height, anim: before.animationName,
      cardH: Math.round(document.querySelector('.auth-card').getBoundingClientRect().height) };
  });
  console.log('    while Google is still in flight:', JSON.stringify(holeCheck));
  ok(holeCheck.kids === 0, 'Google has genuinely not landed yet (the case being tested)');
  ok(parseFloat(holeCheck.placeholderW) > 100, `the slot shows a resting pill, not a hole (${holeCheck.placeholderW})`);
  await page.screenshot({ path: D + '/signin-waiting.png' });
  const cardBefore = holeCheck.cardH;
  held = false;                      // let Google through
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => {
    const g = document.getElementById('gsi-button');
    return { kids: g.children.length, placeholder: getComputedStyle(g, '::before').content,
      cardH: Math.round(document.querySelector('.auth-card').getBoundingClientRect().height) };
  });
  ok(after.kids === 1, 'Google button lands');
  ok(after.placeholder === 'none', 'the resting pill disappears when it does');
  ok(after.cardH === cardBefore, `the card does not resize when it lands (${cardBefore} -> ${after.cardH})`);
  await page.screenshot({ path: D + '/signin-landed.png' });
  await ctx.close();
}
await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
