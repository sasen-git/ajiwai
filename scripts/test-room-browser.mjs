// Match My Room load-ordering regressions that only a real browser can show.
//
// These cover the two findings whose behaviour lives in the DOM wiring rather
// than in a rule: the demo photo must take its load token before it fetches,
// and opening a saved project must obey newest-wins. Both were verified to FAIL
// against the tree as it stood before the fix, and to pass after it.
//
// Not part of `npm run release`: it needs a server and a browser. Run it with
// the dev server up:
//
//   npm run serve            # http://localhost:8642, in another terminal
//   npm run test:room-browser
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.ROOM_TEST_BASE || 'http://localhost:8642';
const ROOT = new URL('..', import.meta.url).pathname;
const SLOW_ROOM_BYTES = readFileSync(`${ROOT}livingroom_angle.png`);
const UPLOAD = `${ROOT}livingroom_angle.png`;      // 1801x2400 once fitted
const DEMO_SIZE = [1453, 1082];                    // brown_example_livingroom.png

const VIEWPORTS = [
  ['desktop-1280x720', { width: 1280, height: 720 }],
  ['iphone-390x844', { width: 390, height: 844 }],
];

let failures = 0;
const check = (name, ok, detail) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures += 1;
};

try {
  await fetch(`${BASE}/app.html`);
} catch {
  console.error(`no dev server at ${BASE} — start one with: npm run serve`);
  process.exit(2);
}

const browser = await chromium.launch();
const noise = (t) => /\/api\/|Failed to load resource|GSI_LOGGER|gsi\/client|accounts\.google|favicon/.test(t);

async function boot(viewport, { delayDemo = 0, slowRoom = 0 } = {}) {
  const ctx = await browser.newContext({ viewport });
  const p = await ctx.newPage();
  p._errs = [];
  p.on('console', (m) => { if (m.type() === 'error' && !noise(m.text())) p._errs.push(m.text()); });
  p.on('pageerror', (e) => { if (!noise(e.message)) p._errs.push(e.message); });
  if (slowRoom) {
    // A saved record may hold a path rather than an inline data URL — the demo
    // room does exactly that — so this is a real record shape, held up on the
    // network the way a phone holds one up.
    await p.route('**/slow-room.png', async (route) => {
      await new Promise((r) => setTimeout(r, slowRoom));
      await route.fulfill({ status: 200, contentType: 'image/png', body: SLOW_ROOM_BYTES });
    });
  }
  if (delayDemo) {
    await p.route('**/brown_example_livingroom.png', async (route) => {
      await new Promise((r) => setTimeout(r, delayDemo));
      await route.continue();
    });
  }
  await p.goto(`${BASE}/app.html`, { waitUntil: 'load' });
  await p.waitForFunction(() => !!window.__artFns, null, { timeout: 20000 });
  await p.waitForTimeout(500);
  return { ctx, p };
}

for (const [vpName, viewport] of VIEWPORTS) {
  console.log(`\n${vpName}`);

  // The demo takes its token before the request goes out, so a photo chosen
  // while the demo is still downloading is the one that survives.
  {
    const { ctx, p } = await boot(viewport, { delayDemo: 3000 });
    await p.click('#demo-photo');
    await p.waitForTimeout(250);
    const busy = await p.evaluate(() => ['room-file', 'change-photo', 'demo-photo']
      .filter((id) => document.getElementById(id)?.disabled));
    await p.setInputFiles('#room-file', UPLOAD);
    await p.waitForTimeout(6000);
    const room = await p.evaluate(() => ({
      w: window.__art.room?.img?.naturalWidth ?? 0,
      isDemo: window.__art.isDemo,
    }));
    check('every upload control is busy while the demo photo downloads',
      busy.length === 3, `busy=${JSON.stringify(busy)}`);
    check('a slow demo photo cannot overwrite a photo chosen after it',
      room.w !== DEMO_SIZE[0] && room.isDemo === false, `room=${room.w}px isDemo=${room.isDemo}`);
    check('no console errors during the demo race', p._errs.length === 0, JSON.stringify(p._errs));
    await ctx.close();
  }

  // Two saved projects opened back to back, the slower one first.
  {
    const { ctx, p } = await boot(viewport, { slowRoom: 3000 });
    const out = await p.evaluate(async () => {
      const asDataUrl = async (name) => {
        const blob = await (await fetch(`/${name}`)).blob();
        return new Promise((res) => {
          const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob);
        });
      };
      const shape = {
        calib: { x1: 0.1, y1: 0.8, x2: 0.5, y2: 0.8, cm: 120 },
        target: null, walls: [], tolerance: 0.25, budget: 1500, vibe: 'auto', roomStyle: 'any',
      };
      const ids = (window.__art.catalog || []).slice(0, 3).map((e) => e.meta.id);
      const piece = (id) => ({ id, frameIndex: 13, frameFamily: 'wood', rot: 0, x: 0.5, y: 0.4,
        snapshot: { wCm: 40, hCm: 30 } });
      window.__artFns.restoreProject({
        id: 'proj-A', savedAt: 1, roomData: '/slow-room.png', maskData: null,
        data: { ...shape, placed: ids.map(piece) },
      });
      window.__artFns.restoreProject({
        id: 'proj-B', savedAt: 2, roomData: await asDataUrl('brown_example_livingroom.png'),
        maskData: null, data: { ...shape, placed: [] },
      });
      await new Promise((r) => setTimeout(r, 6000));
      return {
        projectId: window.__art.projectId,
        w: window.__art.room?.img?.naturalWidth ?? 0,
        placed: window.__art.placed?.length ?? 0,
        pieces: ids.length,
      };
    });
    check('the project opened last is the one left active',
      out.projectId === 'proj-B' && out.w === DEMO_SIZE[0], `projectId=${out.projectId} room=${out.w}px`);
    check('an overtaken restore applies none of itself, artwork included',
      out.placed === 0, `placed=${out.placed} of ${out.pieces}`);
    check('no console errors during the restore race', p._errs.length === 0, JSON.stringify(p._errs));
    await ctx.close();
  }
}

await browser.close();
console.log(failures ? `\n${failures} browser regression(s) failed` : '\nroom browser regressions OK');
process.exit(failures ? 1 : 0);
