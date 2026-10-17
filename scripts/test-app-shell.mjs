// Pure application-shell rules: the view inventory, the desktop gate, the
// initial route, the URL a view switch leaves behind, and room-full mode.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const test = (name, fn) => {
  try {
    fn();
    console.log(`  PASS ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}`);
    throw error;
  }
};

// --- the module must be importable with no browser at all -------------------
// Installed before the import, and proven to fire, so this cannot pass by
// quietly failing to watch anything.
const touched = [];
const saved = new Map();
for (const name of ['window', 'document', 'localStorage']) {
  saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get() { touched.push(name); throw new Error(`app-shell read ${name} at import time`); },
  });
}
{ // positive control: a trap that does not fire would make this file vacuous
  let fired = false;
  try { void globalThis.window; } catch { fired = true; }
  assert.equal(fired, true, 'global trap did not fire — this test cannot detect anything');
  assert.deepEqual(touched, ['window']);
  touched.length = 0;
}

const shell = await import('../js/app-shell.js');

for (const [name, descriptor] of saved) {
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else delete globalThis[name];
}

const {
  VIEWS, DESKTOP_ONLY, NARROW_MAX_WIDTH,
  desktopOnlyMessage, initialRoute, isDesktopOnly, isNarrowWidth,
  isRoomFull, nextRouteUrl,
} = shell;

test('importing the module touches no browser global', () => {
  assert.deepEqual(touched, []);
});

// --- the canonical view list ------------------------------------------------

test('every switchable section in app.html is in the canonical view list', () => {
  const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
  const inMarkup = [...html.matchAll(/<section id="([a-z-]+)-view"/g)].map((m) => m[1]);
  assert.ok(inMarkup.length >= 11, `app.html parse found only ${inMarkup.length} views`);
  assert.deepEqual([...inMarkup].sort(), [...VIEWS].sort());
});

test('the view list names the eleven current views and nothing else', () => {
  assert.deepEqual([...VIEWS].sort(), [
    'admin', 'artist', 'gallery', 'match', 'orders',
    'profile', 'rooms', 'saved', 'settings', 'studio', 'taste',
  ]);
});

// --- the desktop gate -------------------------------------------------------

test('no view is desktop-gated — every view runs at every width', () => {
  assert.equal(NARROW_MAX_WIDTH, 820);
  assert.deepEqual(Object.keys(DESKTOP_ONLY), [],
    'a gated view needs an authored message AND a mobile layout; add both or neither');
  for (const view of VIEWS) {
    for (const width of [320, 375, 390, 430, 819, 820, 1280]) {
      assert.equal(isDesktopOnly(view, width), false, `${view} must run at ${width}px`);
      assert.equal(desktopOnlyMessage(view, width), '', `${view} must not show a notice at ${width}px`);
    }
  }
});

test('Match My Room and saved rooms in particular are reachable on a phone', () => {
  // These two were gated until the mobile pass. Named explicitly so a
  // re-gating has to argue with a test rather than slip through the loop above.
  for (const view of ['match', 'rooms']) {
    assert.equal(isDesktopOnly(view, 390), false, `${view} must work on a phone`);
  }
});

test('the gate mechanism still works if a view is ever added back', () => {
  // DESKTOP_ONLY is empty, so exercise the predicate through a stand-in rather
  // than letting the emptiness make the gate untested and quietly rot.
  const gated = { wide: 'too wide for a phone' };
  const gateFor = (v) => (Object.prototype.hasOwnProperty.call(gated, v) ? gated[v] : '');
  assert.equal(Boolean(gateFor('wide')) && isNarrowWidth(390), true);
  assert.equal(Boolean(gateFor('wide')) && isNarrowWidth(1280), false);
  assert.equal(Boolean(gateFor('constructor')) && isNarrowWidth(390), false);
});

test('an inherited property name is not a gated view', () => {
  for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    assert.equal(isDesktopOnly(name, 390), false, `${name} must not resolve to a gate`);
    assert.equal(desktopOnlyMessage(name, 390), '', `${name} must not resolve to a message`);
  }
});

test('the breakpoint predicate is exclusive at 820', () => {
  assert.equal(isNarrowWidth(819), true);
  assert.equal(isNarrowWidth(820), false);
  assert.equal(isNarrowWidth(1280), false);
});

// --- the initial route ------------------------------------------------------

test('an artist share URL resolves directly to the artist view and keeps the id', () => {
  assert.deepEqual(initialRoute('?tab=artist&artist=demo-vangogh'), {
    view: 'artist', artist: 'demo-vangogh', artwork: '', openArtist: true,
  });
  // and on a phone too: the room is not desktop-only
  assert.deepEqual(initialRoute('?tab=artist&artist=demo-vangogh', { narrow: true }), {
    view: 'artist', artist: 'demo-vangogh', artwork: '', openArtist: true,
  });
});

test('an artwork share URL keeps the exact piece beside its artist', () => {
  assert.deepEqual(initialRoute('?tab=artist&artist=artist-1&art=work-9'), {
    view: 'artist', artist: 'artist-1', artwork: 'work-9', openArtist: true,
  });
});

test('an artist id survives encoding', () => {
  assert.equal(initialRoute('?tab=artist&artist=a%20b%2Fc').artist, 'a b/c');
});

test('the artist view without an id is an ordinary view switch, not a room open', () => {
  assert.deepEqual(initialRoute('?tab=artist'), {
    view: 'artist', artist: null, artwork: '', openArtist: false,
  });
});

test('an explicit tab wins on a narrow screen', () => {
  for (const view of ['studio', 'admin', 'settings', 'orders']) {
    assert.deepEqual(initialRoute(`?tab=${view}`, { narrow: true }), {
      view, artist: null, artwork: '', openArtist: false,
    });
  }
});

test('no tab keeps the markup default, while direct sign-in opens over Explore', () => {
  // Match My Room is app.html's active section. A phone used to be diverted to
  // Explore because that view was gated off; it is not any more, so the phone
  // and the laptop land in the same place.
  assert.deepEqual(initialRoute('', { narrow: true }), {
    view: null, artist: null, artwork: '', openArtist: false,
  });
  assert.equal(initialRoute('?signin=1', { narrow: true }).view, 'gallery');
  assert.deepEqual(initialRoute(''), {
    view: null, artist: null, artwork: '', openArtist: false,
  });
  assert.equal(initialRoute('?signin=1').view, 'gallery');
});

// --- the URL a switch leaves behind ----------------------------------------

test('leaving the artist view removes the artist query parameter', () => {
  const next = nextRouteUrl('https://ajiw.ai/app?tab=artist&artist=demo-vangogh', 'gallery');
  const url = new URL(next);
  assert.equal(url.searchParams.get('tab'), 'gallery');
  assert.equal(url.searchParams.has('artist'), false);
  assert.equal(url.searchParams.has('art'), false);
});

test('staying on the artist view changes nothing, id included', () => {
  assert.equal(nextRouteUrl('https://ajiw.ai/app?tab=artist&artist=demo-vangogh', 'artist'), null);
});

test('a switch records the view, and an unchanged view rewrites nothing', () => {
  assert.equal(new URL(nextRouteUrl('https://ajiw.ai/app', 'studio')).searchParams.get('tab'), 'studio');
  assert.equal(nextRouteUrl('https://ajiw.ai/app?tab=studio', 'studio'), null);
});

test('unrelated query parameters survive a view switch', () => {
  const next = nextRouteUrl('https://ajiw.ai/app?tab=gallery&work=abc', 'studio');
  const url = new URL(next);
  assert.equal(url.searchParams.get('work'), 'abc');
  assert.equal(url.searchParams.get('tab'), 'studio');
});

// --- room-full mode ---------------------------------------------------------

test('only a visible visitor-facing artist view enters room-full mode', () => {
  assert.equal(isRoomFull('artist', false, 'visitor'), true);
  assert.equal(isRoomFull('artist', false, 'studio'), false,
    'the artist management view keeps the standard application shell');
  assert.equal(isRoomFull('artist', true), false, 'a gated or hidden artist view must not own the page');
  for (const view of VIEWS.filter((v) => v !== 'artist')) {
    assert.equal(isRoomFull(view, false), false, `${view} must not enter room-full mode`);
  }
});

// Exercise the real Backstage disclosure wiring without booting the full app.
const appSource = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const foldSource = appSource.slice(appSource.indexOf('function wireAnalyticsFolds()'), appSource.indexOf('\nfunction renderAdmin()'));
assert.ok(foldSource.includes('querySelectorAll'), 'analytics disclosure function must be found');
const panelIds = ['an-cities', 'an-pages', 'an-clicks', 'an-onboarding', 'an-trans'];
function analyticsPanels(width) {
  const panels = panelIds.map((id) => {
    const classes = new Set();
    const head = {
      attrs: {}, events: {},
      setAttribute(name, value) { this.attrs[name] = value; },
      addEventListener(name, fn) { this.events[name] = fn; },
    };
    return {
      head,
      querySelector: (selector) => selector === 'h3' ? head : { id },
      classList: {
        add: (name) => classes.add(name),
        contains: (name) => classes.has(name),
        toggle(name, force = !classes.has(name)) {
          if (force) classes.add(name); else classes.delete(name);
          return force;
        },
      },
    };
  });
  runInNewContext(`${foldSource}\nwireAnalyticsFolds();`, {
    document: { querySelectorAll: () => panels },
    window: { innerWidth: width },
    // A returning admin's old expanded preferences must not override the default.
    localStorage: {
      getItem: () => JSON.stringify(Object.fromEntries(panelIds.map((id) => [id, false]))),
      setItem() { throw new Error('fold preferences must not persist across page loads'); },
    },
    AN_FOLD_KEY: 'aj_anfold',
  });
  return panels;
}

test('all five analytics breakdowns are collapsed in the initial HTML', () => {
  const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
  const panels = [...html.matchAll(/<div class="an-panel([^"]*)">/g)];
  assert.equal(panels.length, 5);
  assert.ok(panels.every((p) => p[1].trim() === 'folded'));
});

test('desktop and phone analytics start collapsed even with saved expanded preferences', () => {
  for (const width of [320, 390, 1280]) {
    for (const panel of analyticsPanels(width)) {
      assert.equal(panel.classList.contains('folded'), true);
      assert.equal(panel.head.attrs['aria-expanded'], 'false');
      assert.equal(panel.head.attrs.role, 'button');
      assert.equal(panel.head.attrs.tabindex, '0');
    }
  }
});

test('analytics panels still expand independently by click, Enter and Space', () => {
  const [panel, other] = analyticsPanels(1280);
  panel.head.events.click();
  assert.equal(panel.classList.contains('folded'), false);
  assert.equal(panel.head.attrs['aria-expanded'], 'true');
  let prevented = 0;
  panel.head.events.keydown({ key: 'Enter', preventDefault() { prevented += 1; } });
  assert.equal(panel.classList.contains('folded'), true);
  assert.equal(panel.head.attrs['aria-expanded'], 'false');
  panel.head.events.keydown({ key: ' ', preventDefault() { prevented += 1; } });
  assert.equal(prevented, 2);
  assert.equal(panel.classList.contains('folded'), false);
  assert.equal(panel.head.attrs['aria-expanded'], 'true');
  assert.equal(other.classList.contains('folded'), true);
  panel.head.events.click();
  assert.equal(panel.head.attrs['aria-expanded'], 'false');
});

console.log('app-shell rules OK');
