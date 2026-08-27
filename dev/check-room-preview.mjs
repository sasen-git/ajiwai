// The room editor's preview, and the storefront's links.
//   MYID=<local user id> node dev/check-room-preview.mjs <cookie-jar> <shots-dir>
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
page.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 180)));
await page.goto(`http://localhost:8788/app?tab=artist&artist=${process.env.MYID}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

await page.locator('#av-customize').click();
await page.waitForTimeout(2600);
const up = await page.evaluate(() => {
  const drop = document.querySelector('#rw-banner-box .rw-drop');
  if (!drop) return null;
  const r = drop.getBoundingClientRect();
  const cs = getComputedStyle(drop);
  return { w: Math.round(r.width), h: Math.round(r.height), border: cs.borderStyle,
    radius: cs.borderRadius, text: drop.innerText.replace(/\s+/g, ' ').trim() };
});
console.log('  upload target: ' + JSON.stringify(up));
ok(up && up.w > 200 && up.h > 40, 'the upload target is a real target, not a link');
ok(up && up.border.includes('dashed'), 'it reads as a drop zone');
ok(up && /upload|replace/i.test(up.text), `it says what it does ("${up?.text.slice(0, 40)}")`);

// change a setting, then preview it WITHOUT saving
await page.locator('.rw-swatch[data-wall="oxblood"]').click();
await page.waitForTimeout(400);
await page.locator('#rw-view').click();
await page.waitForTimeout(2600);
const inPreview = await page.evaluate(() => ({
  editorHidden: document.getElementById('room-pop').hidden,
  editorStillMounted: !!document.getElementById('rw-view'),
  bar: !document.getElementById('rw-preview-bar')?.hidden,
  wall: document.getElementById('artist-view')?.dataset.wall,
}));
console.log('  ' + JSON.stringify(inPreview));
ok(inPreview.bar, 'a way back is offered');
ok(inPreview.editorHidden && inPreview.editorStillMounted, 'the editor is hidden but not torn down');
ok(inPreview.wall === 'oxblood', `the preview shows the UNSAVED wall (${inPreview.wall})`);
await page.screenshot({ path: process.argv[3] + '/room-preview.png' });

await page.locator('#rw-preview-back').click();
await page.waitForTimeout(900);
const back = await page.evaluate(() => ({
  editorOpen: !document.getElementById('room-pop').hidden,
  bar: !document.getElementById('rw-preview-bar')?.hidden,
  wallStillPicked: !!document.querySelector('.rw-swatch[data-wall="oxblood"].on'),
}));
console.log('  ' + JSON.stringify(back));
ok(back.editorOpen, 'leaving the preview puts the editor back');
ok(!back.bar, 'and takes the bar away');
ok(back.wallStillPicked, 'with the unsaved choice still selected');
await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
