import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEMO_VANGOGH_BANNER, ROOM_NARROW, ROOM_WALLS, ROOM_CHROMES, ROOM_LOGOS,
  ROOM_HANGS, ROOM_HANG_ART,
  activeCrop, bannerSource, normaliseCrop, clampCrop, applyCrop, tintChrome, applyLogoColor,
} from '../js/storefront-room.js';
import {
  createStorefrontController,
  storefrontDressing,
  storefrontPresentation,
} from '../js/storefront-controller.js';

const test = (name, fn) => {
  try {
    fn();
    console.log(`  PASS ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}`);
    throw error;
  }
};

test('the storefront controller and all of its browser imports load as one module', () => {
  assert.equal(typeof createStorefrontController, 'function');
});

test('the storefront controller exposes storefront behavior rather than shell inventory or retired routes', () => {
  const controller = createStorefrontController({});
  assert.deepEqual(Object.keys(controller).sort(), [
    'closeFollowPop', 'collapseTagRow', 'dismissRoomPreview', 'engagementLine',
    'feedbackList', 'loadFollowCounts', 'musicPlayersOff', 'openArtistView',
    'openReportPop', 'openRoomEditor', 'returnToRoomEditor',
  ]);
  assert.equal('exploreItemsAll' in controller, false);
  assert.equal('renderSaved' in controller, false);
});

test('the signed-in demo enters visitor view and can explicitly exit to the plain Studio layout', () => {
  assert.deepEqual(storefrontPresentation({
    isDemoArtist: true,
    accountIsDemo: true,
  }), { ownerView: false, studioLayout: false, visitorView: true });
  assert.deepEqual(storefrontPresentation({
    isDemoArtist: true,
    accountIsDemo: true,
    asVisitor: true,
  }), { ownerView: false, studioLayout: false, visitorView: true });
  assert.deepEqual(storefrontPresentation({
    isDemoArtist: true,
    accountIsDemo: true,
    asVisitor: false,
  }), { ownerView: false, studioLayout: true, visitorView: false });
  assert.deepEqual(storefrontPresentation({
    ownsArtist: true,
  }), { ownerView: true, studioLayout: true, visitorView: false });
  assert.deepEqual(storefrontPresentation(),
    { ownerView: false, studioLayout: false, visitorView: true });
});

test('storefront dressing is visitor-only and Studio always uses the neutral presentation', () => {
  const saved = {
    wall: 'prussian', hang: 'salon', featured: 'art-1',
    featuredList: [{ id: 'art-1', frame: 'gold-leaf' }],
    frames: { 'art-1': 'gold-leaf' }, note: 'By the window',
    listening: 'Blue in Green', listeningUrl: 'https://open.spotify.com/track/example',
    banner: 'b_banner', chrome: 'light', logoColor: 'cobalt',
    reveal: true, goldCord: true,
  };
  assert.equal(storefrontDressing(saved, true), saved,
    'visitor view and the room editor keep every saved choice');
  assert.deepEqual(storefrontDressing(saved, false), {
    wall: 'gesso', hang: 'gallery', featured: '', featuredList: [], frames: {},
    note: '', listening: '', listeningUrl: '', banner: '', chrome: 'auto',
    logoColor: 'auto', reveal: false, goldCord: false,
  });
  assert.equal(saved.wall, 'prussian', 'rendering Studio never mutates the saved room');
  assert.equal(saved.featuredList.length, 1);
});

test('customize entry points share the subtle theme treatment and the demo gets the canonical nudge', () => {
  const app = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const storefront = readFileSync(new URL('../js/storefront-controller.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  assert.match(app, /sf-room storefront-customize/);
  assert.match(storefront, /id="av-customize"[^>]*>\s*\\u2726 customize storefront/);
  assert.match(app, />try me<\/button>/);
  assert.match(app, /sparkle s1[\s\S]*sparkle s2[\s\S]*sparkle s3/);
  assert.match(app, /sf-room-arrow-mobile[\s\S]*M12 32 L12 5/);
  assert.match(app, /setTimeout\([\s\S]*classList\.add\('show'\)[\s\S]*1600/);
  assert.match(css, /\.storefront-customize\s*\{[\s\S]*var\(--logo-blue/);
  assert.match(css, /\.sf-room-nudge \.sf-room-arrow\s*\{[\s\S]*transform: scaleX\(-1\)/);
  assert.match(css, /@media \(max-width: 820px\)[\s\S]*\.sf-room-arrow-mobile\s*\{[\s\S]*display: block[\s\S]*transform: none/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.sf-room-nudge/);
});

test('the room vocabulary keeps its established keys and labels', () => {
  assert.equal(ROOM_NARROW, '(max-width: 720px)');
  assert.deepEqual(ROOM_WALLS.map(([key]) => key),
    ['gesso', 'bone', 'dove', 'slate', 'charcoal', 'viridian', 'oxblood', 'prussian']);
  assert.deepEqual(ROOM_CHROMES.map(([key]) => key), ['auto', 'light', 'dark']);
  assert.deepEqual(ROOM_LOGOS.map(([key]) => key),
    ['auto', 'cobalt', 'black', 'white', 'brown', 'green']);
  assert.deepEqual(ROOM_HANGS.map(([key]) => key), ['gallery', 'eyeline', 'salon']);
  assert.deepEqual(Object.keys(ROOM_HANG_ART), ['gallery', 'eyeline', 'salon']);
});

test('wide and narrow crops keep the saved fallback behavior', () => {
  const studio = { bannerCrop: {
    d: { x: 12, y: -8, z: 1.5 },
    m: { x: -20, y: 14, z: 2 },
  } };
  assert.deepEqual(activeCrop(studio, false), { x: 12, y: -8, z: 1.5 });
  assert.deepEqual(activeCrop(studio, true), { x: -20, y: 14, z: 2 });
  assert.deepEqual(activeCrop({ bannerCrop: { d: studio.bannerCrop.d } }, true),
    { x: 12, y: -8, z: 1.5 });
  assert.deepEqual(activeCrop({}, false), { x: 0, y: 0, z: 1 });
});

test('real banners use the media route while demo-local images stay local', () => {
  assert.equal(bannerSource(DEMO_VANGOGH_BANNER), '/assets/Vangogh_Landscape_Wheat.webp');
  assert.equal(bannerSource('b_testbanner1'), '/api/media/b_testbanner1');
  assert.equal(bannerSource('folder/banner id'), '/api/media/folder%2Fbanner%20id');
  const local = 'data:image/webp;base64,UklGRg==';
  assert.equal(bannerSource(local), local);
  assert.equal(bannerSource('data:text/html;base64,PHNjcmlwdD4='),
    '/api/media/data%3Atext%2Fhtml%3Bbase64%2CPHNjcmlwdD4%3D');
  assert.equal(bannerSource(''), '');
  assert.match(readFileSync(new URL('./stage.mjs', import.meta.url), 'utf8'),
    /'assets'/, 'the production bundle must include the demo banner directory');
});

test('crop bounds preserve cover at every zoom', () => {
  const atOne = clampCrop({ x: 40, y: -20, z: 1 });
  assert.equal(atOne.x, 0);
  assert.equal(atOne.y, 0);
  assert.equal(atOne.z, 1);
  assert.deepEqual(clampCrop({ x: 80, y: -80, z: 2 }), { x: 50, y: -50, z: 2 });
  assert.deepEqual(clampCrop({ x: 200, y: -200, z: 9 }), { x: 100, y: -100, z: 3 });
  assert.deepEqual(clampCrop({ x: 'nope', y: null, z: 0 }), { x: 0, y: 0, z: 1 });
});

test('cover overflow stays pannable before any extra zoom', () => {
  assert.deepEqual(normaliseCrop({ x: 75, y: -120, z: 1 }), { x: 75, y: -120, z: 1 });
  assert.deepEqual(
    clampCrop({ x: 80, y: -200, z: 1 }, { imageAspect: 1.25, frameAspect: 5 }),
    { x: 0, y: -150, z: 1 },
  );
  assert.deepEqual(
    clampCrop({ x: 200, y: -80, z: 1 }, { imageAspect: 5, frameAspect: 1.25 }),
    { x: 150, y: 0, z: 1 },
  );
});

test('crop CSS values keep their established precision', () => {
  const values = {};
  const img = { style: { setProperty: (key, value) => { values[key] = value; } } };
  applyCrop(img, { x: 80, y: -80, z: 2 });
  assert.deepEqual(values, {
    '--cover-w': '1.000000', '--cover-h': '1.000000',
    '--bx': '50.000%', '--by': '-50.000%', '--bz': '2.0000',
  });
  assert.doesNotThrow(() => applyCrop(null, {}));
});

test('manual chrome wins and automatic chrome follows the wall fallback', () => {
  globalThis.document = { body: { dataset: {} } };
  tintChrome('gesso', null, 'light');
  assert.equal(document.body.dataset.chrome, 'light');
  tintChrome('gesso', null, 'auto');
  assert.equal(document.body.dataset.chrome, 'dark');
  tintChrome('prussian', null, 'auto');
  assert.equal(document.body.dataset.chrome, 'light');
  tintChrome('charcoal', null, 'unexpected');
  assert.equal(document.body.dataset.chrome, 'light');
  delete globalThis.document;
});

test('the logo palette rejects unknown persisted values', () => {
  globalThis.document = { body: { dataset: {} } };
  assert.equal(applyLogoColor('green'), 'green');
  assert.equal(document.body.dataset.logoColor, 'green');
  assert.equal(applyLogoColor('neon-pink'), 'auto');
  assert.equal(document.body.dataset.logoColor, 'auto');
  delete globalThis.document;
});

console.log('\nstorefront room behavior preserved');
