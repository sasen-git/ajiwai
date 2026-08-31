// The room editor previews onto the LIVE room behind it, and that preview is
// reached through a null check that swallows its own absence:
//
//   const live = liveBanner();     // querySelector('.av-banner')
//   if (live) { applyCrop(live, c); tintChrome(...); }
//
// So when the owner's storefront stopped rendering a banner, the preview went
// quietly inert in exactly the case it exists for, and nothing threw. This
// asserts the whole chain end to end instead: open the editor from your own
// storefront, change the framing, and watch the room behind it move.
//
//   MYID=<local user id> node dev/check-room-editor.mjs <cookie-jar> <shots-dir>
//
// PRECONDITION: the fixture user needs a banner set, or "the live room has its
// banner" fails and reads like the preview broke. Other suites in this
// directory write to the same account and can clear it. Restore with:
//   POST /api/profile {"section":"studio","studio":{"wall":"prussian",
//        "banner":"b_testbanner1","bannerAlpha":50,"reveal":true,"chrome":"auto"}}
//
// Needs that user to have a dressed room; see dev/check-nudges.mjs for the
// one-line POST that sets one up. Zoom before panning: the pan handler returns
// early at z <= 1, correctly, since a banner at full frame has nothing to pan.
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
const media = [];
page.on('request', (r) => { if (r.url().includes('/api/media/')) media.push(1); });
await page.goto(`http://localhost:8788/app?tab=artist&artist=${process.env.MYID}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

ok(!(await page.evaluate(() => !!document.querySelector('.av-banner'))), 'own page still opens plain');
ok(media.length === 0, `and still fetches no banner (${media.length})`);

// now open the editor from the storefront
await page.locator('#av-customize').click();
await page.waitForTimeout(2800);
const st = await page.evaluate(() => {
  const live = document.querySelector('.av-banner');
  return { editorOpen: !document.getElementById('room-pop')?.hidden,
    liveBanner: !!live,
    wall: document.getElementById('artist-view')?.dataset.wall,
    ownerControls: !!document.getElementById('av-customize'),
    visitorMode: !!document.getElementById('av-exit-visitor'),
    transform: live ? getComputedStyle(live).transform : null };
});
console.log('    ' + JSON.stringify(st));
ok(st.editorOpen, 'the editor opens');
ok(st.liveBanner, 'the live room behind it now has its banner (the dead preview)');
ok(st.wall !== 'gesso', `and its wall (${st.wall})`);
ok(st.ownerControls && !st.visitorMode, 'the artist keeps their own controls, not the visitor view');
ok(await page.locator('#rw-gold-cord').isChecked(), 'the existing-room default keeps the gold cord');
const appearance = await page.evaluate(() => {
  const banner = document.getElementById('rw-banner-box')?.closest('.rw-field');
  const hang = [...document.querySelectorAll('.rw-field > span')]
    .find((el) => el.textContent.trim() === 'The hang')?.parentElement;
  return {
    bannerBeforeHang: !!banner && !!hang
      && !!(banner.compareDocumentPosition(hang) & Node.DOCUMENT_POSITION_FOLLOWING),
    explainer: document.querySelector('.rw-appearance-note')?.textContent || '',
    logos: [...document.querySelectorAll('.rw-logo-choice')].map((el) => el.dataset.logoColor),
  };
});
ok(appearance.bannerBeforeHang, 'the banner upload sits directly with the header appearance controls');
ok(appearance.explainer.includes('navigation and account links'), 'header text auto/light/dark explains what it controls');
ok(appearance.logos.join(',') === 'auto,cobalt,black,white,brown,green',
  'the wordmark offers the restrained six-choice palette');

// the actual thing: changing the framing must move the room behind.
// Zoom first: the pan handler returns early at z <= 1, correctly, because a
// banner at full frame has nothing to pan.
const before = st.transform;
await page.locator('#rw-crop-zoom').evaluate((el) => {
  el.value = '190';
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.waitForTimeout(400);
const zoomed = await page.evaluate(() => {
  const live = document.querySelector('.av-banner');
  return live ? getComputedStyle(live).transform : null;
});
ok(zoomed && zoomed !== before, `zooming moves the live room (${before} -> ${zoomed})`);
const box = await page.locator('#rw-crop').boundingBox();
if (box) {
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2 - 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(500);
}
const after = await page.evaluate(() => {
  const live = document.querySelector('.av-banner');
  return live ? getComputedStyle(live).transform : null;
});
console.log('    before:', before, '\n    after: ', after);
ok(zoomed && after && zoomed !== after, `and dragging pans it (${zoomed} -> ${after})`);
await page.screenshot({ path: process.argv[3] + '/editor-live.png' });

// The cord is an ornament, not the wall. Turning it off in the editor must be
// visible in the unsaved preview, while the folds and wall remain dressed.
await page.locator('#rw-gold-cord').uncheck();
await page.locator('.rw-logo-choice[data-logo-color="green"]').click();
await page.locator('#rw-view').click();
await page.waitForTimeout(1200);
const withoutCord = await page.evaluate(() => {
  const room = document.getElementById('artist-view');
  const bg = getComputedStyle(room).backgroundImage;
  return {
    setting: room?.dataset.goldCord,
    goldLayer: bg.includes('238, 205, 122'),
    dressed: bg !== 'none',
    logoSetting: document.body.dataset.logoColor,
    logoInk: getComputedStyle(document.getElementById('site-logo')).color,
  };
});
ok(withoutCord.setting === 'off', 'the preview carries the unsaved cord choice');
ok(!withoutCord.goldLayer, 'the gold cord and knots are absent');
ok(withoutCord.dressed, 'the wall keeps its drape and folds');
ok(withoutCord.logoSetting === 'green' && withoutCord.logoInk === 'rgb(42, 127, 0)',
  'the unsaved preview applies the selected wordmark colour without recolouring navigation');
await page.screenshot({ path: process.argv[3] + '/room-no-cord.png' });
await page.locator('#rw-preview-back').click();
ok(!(await page.locator('#rw-gold-cord').isChecked()),
  'returning from preview preserves the unsaved choice');
await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
