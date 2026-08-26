// The two demo nudges, and who the room is dressed for.
//
//   MYID=<local user id> node dev/check-nudges.mjs <cookie-jar> <base-url> <shots-dir>
//
// MYID is the LOCAL database's user id, not production's; the quickest source
// is `curl -s -b <jar> <base>/api/me`. The own-storefront section needs that
// user to have a dressed room, or the visitor half proves nothing: POST
// {"section":"studio","studio":{"wall":"prussian","banner":"b_testbanner1"}}
// to /api/profile with the jar. The banner id does not have to resolve. What
// is being asserted is that the request is MADE, and only for a visitor.
//
// Lives in dev/ and is not in scripts/stage.mjs, so it never deploys.
import { chromium } from 'playwright';
import { quietContext } from '/Users/sasenefrem/Ajiwai/dev/quiet-page.mjs';
import fs from 'fs';
const BASE = process.argv[3] || 'http://localhost:8788';
const cookies = [];
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
  const p = line.replace(/^#HttpOnly_/, '').split('\t');
  if (p.length >= 7) cookies.push({ name: p[5], value: p[6], domain: 'localhost', path: '/' });
}
const fail = [];
const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fail.push(m); };
const D = process.argv[4] || '/tmp';
const b = await chromium.launch();

// ---- the sign-in pill, desktop, both pages ----
console.log('\n-- sign-in nudge, desktop --');
for (const path of ['/', '/app']) {
  const ctx = await quietContext(b, { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(BASE + path, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2400);
  const g = await page.evaluate(() => {
    const pill = document.querySelector('#signin-hint .sh-text');
    if (!pill) return null;
    const c = getComputedStyle(pill);
    const sp = [...document.querySelectorAll('#signin-hint .sparkle')];
    return { tag: pill.tagName, radius: c.borderRadius, bg: c.backgroundColor,
      pe: c.pointerEvents, shadow: c.boxShadow !== 'none',
      sparkles: sp.length, sparkleAnim: sp[0] && getComputedStyle(sp[0]).animationName,
      sparkleColor: sp[0] && getComputedStyle(sp[0]).color,
      arrow: getComputedStyle(document.querySelector('#signin-hint .sh-arrow')).display,
      shown: document.getElementById('signin-hint').classList.contains('show') };
  });
  ok(g && g.tag === 'BUTTON', `${path}: the pill is a real button (${g?.tag})`);
  ok(g && parseFloat(g.radius) > 100, `${path}: it is an oval (radius ${g?.radius})`);
  ok(g && g.shadow && g.bg.includes('255'), `${path}: filled and raised`);
  ok(g && g.pe === 'auto', `${path}: it is clickable (pointer-events ${g?.pe})`);
  ok(g && g.sparkles === 3 && g.sparkleAnim === 'nudge-twinkle', `${path}: three sparkles over it`);
  ok(g && g.arrow !== 'none', `${path}: the arrow still points at the button`);
  // and it does something
  await page.locator('#signin-hint .sh-text').click();
  await page.waitForTimeout(900);
  const went = await page.evaluate(() => ({ url: location.href, card: !document.getElementById('auth-pop')?.hidden }));
  ok(went.card || went.url.includes('signin=1'), `${path}: clicking it reaches the sign-in card`);
  if (path === '/app') await page.screenshot({ path: D + '/pill-desktop.png', clip: { x: 700, y: 0, width: 580, height: 220 } });
  await ctx.close();
}

// ---- the demo photo pill ----
console.log('\n-- try demo photo --');
{
  const ctx = await quietContext(b, { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded' });
  // it should be visible well before the old 2.5s
  await page.waitForTimeout(1500);
  const g = await page.evaluate(() => {
    const el = document.getElementById('demo-photo');
    const hint = document.getElementById('demo-hint');
    const c = getComputedStyle(el);
    const hc = getComputedStyle(hint);
    return { op: parseFloat(hc.opacity), delay: hc.animationDelay, dur: hc.animationDuration,
      radius: c.borderRadius, bg: c.backgroundColor, shadow: c.boxShadow !== 'none',
      sparkles: document.querySelectorAll('#demo-hint .sparkle').length,
      arrow: !!document.querySelector('#demo-hint svg') };
  });
  console.log('    ' + JSON.stringify(g));
  ok(g.op > 0.99, `fully visible by 1.5s (opacity ${g.op}, was delay 2.5s)`);
  ok(parseFloat(g.delay) <= 1, `reveal starts sooner (delay ${g.delay})`);
  ok(parseFloat(g.radius) > 100, `it is an oval (radius ${g.radius})`);
  ok(g.shadow && g.bg.includes('255'), 'filled and raised, like the sign-in pill');
  ok(g.sparkles === 3, `three sparkles over it (${g.sparkles})`);
  ok(g.arrow, 'the little arrow still points at it');
  await page.screenshot({ path: D + '/pill-demo-photo.png', clip: { x: 340, y: 180, width: 620, height: 460 } });
  await ctx.close();
}

// ---- your own room stays undressed until you ask to be a visitor ----
console.log('\n-- own storefront --');
{
  const ctx = await quietContext(b, { viewport: { width: 1280, height: 950 } });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  const media = [];
  page.on('request', (r) => { if (r.url().includes('/api/media/')) media.push(r.url().split('/').pop()); });
  await page.goto(BASE + '/app?tab=artist&artist=' + process.env.MYID, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  const own = await page.evaluate(() => ({
    banner: !!document.querySelector('.av-banner'),
    wall: document.getElementById('artist-view')?.dataset.wall,
    ownerStrip: !!document.getElementById('av-asvisitor'),
    arriving: document.getElementById('artist-view')?.classList.contains('room-arrive'),
  }));
  console.log('    own view:', JSON.stringify(own), '| media fetched:', media.length);
  ok(own.ownerStrip, 'this is the owner view (the visitor toggle is present)');
  ok(!own.banner, 'no banner element on your own page');
  ok(own.wall === 'gesso', `the wall is undressed (${own.wall})`);
  ok(!own.arriving, 'no arrival animation for yourself');
  const before = media.length;
  await page.locator('#av-asvisitor').click();
  await page.waitForTimeout(2500);
  const vis = await page.evaluate(() => ({
    banner: !!document.querySelector('.av-banner'),
    wall: document.getElementById('artist-view')?.dataset.wall,
    exit: !!document.getElementById('av-exit-visitor'),
  }));
  console.log('    visitor view:', JSON.stringify(vis), '| media fetched after:', media.length);
  ok(vis.exit, 'view as visitor switches over');
  ok(vis.banner, 'the room is dressed for a visitor');
  ok(media.length > before, `and the banner is only fetched then (${before} -> ${media.length})`);
  await page.screenshot({ path: D + '/own-visitor.png' });
  await ctx.close();
}
await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
