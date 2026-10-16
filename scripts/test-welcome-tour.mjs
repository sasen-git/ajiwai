// One-time welcome tour: role-aware copy, eligibility, navigation and durable
// completion. Runs in Node against a small injected browser surface.
import assert from 'node:assert/strict';
import { publicUser } from '../functions/lib/session.js';

const touched = [];
const savedDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  get() { touched.push('document'); throw new Error('tour touched the DOM during import'); },
});
const mod = await import('../js/welcome-tour-controller.js');
const importedTouches = [...touched];
const bare = mod.createWelcomeTourController();
const constructedTouches = [...touched];
if (savedDocument) Object.defineProperty(globalThis, 'document', savedDocument);
else delete globalThis.document;

const { createWelcomeTourController, welcomeTourSteps } = mod;
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`  PASS ${name}`); }
  catch (error) { console.error(`  FAIL ${name}`); throw error; }
};

await test('importing and constructing touch no browser global', () => {
  assert.deepEqual(importedTouches, []);
  assert.deepEqual(constructedTouches, []);
  assert.deepEqual(Object.keys(bare).sort(), ['init', 'maybeStart', 'welcomeTourSteps']);
});

await test('artist and buyer tours describe the right destinations', () => {
  const artist = welcomeTourSteps({ name: 'Mika', roles: ['buyer', 'artist'] });
  const buyer = welcomeTourSteps({ name: 'Noor', roles: ['buyer'] });
  assert.deepEqual(artist.map((step) => step.key),
    ['welcome', 'beta', 'profile', 'studio', 'taste', 'finish']);
  assert.deepEqual(buyer.map((step) => step.key),
    ['welcome', 'beta', 'profile', 'taste', 'finish']);
  assert.match(artist.find((step) => step.key === 'profile').title, /Mika/);
  assert.equal(artist.at(-1).action, 'artist');
  assert.equal(buyer.at(-1).action, 'buyer');
  assert.match(buyer.find((step) => step.key === 'taste').copy, /still being built/);
});

await test('every signed-in account is given the Beta feedback control', () => {
  const user = publicUser({ id: 'u1', email: 'new@example.test', roles: 'artist' }, {});
  assert.equal(user.beta, true);
});

await test('legacy/manual tour can still offer two essentials', () => {
  const steps = welcomeTourSteps({ roles: ['artist'], name: 'Mika' }, { introductionSeen: true });
  assert.deepEqual(steps.map((s) => s.key), ['beta', 'finish']);
  assert.equal(steps.at(-1).action, 'artist');
});

await test('compact signup never launches a second tour, including older unstamped completions', () => {
  for (const roles of [['artist'], ['buyer'], ['artist', 'buyer']]) {
    const h = makeHarness({ account: { id: 'new', roles, termsAt: 100,
      prefs: { onboarding: { version: 1, completedAt: 200 } } } });
    assert.equal(h.controller.maybeStart(), false);
    assert.equal(h.controller.maybeStart({ afterModal: true }), false);
    assert.equal(h.$('welcome-tour').hidden, true);
    h.env.restore();
  }
});

function makeHarness({ account, post, startFirstArtwork } = {}) {
  const elements = new Map();
  let activeElement = null;
  const make = (id) => {
    const handlers = {};
    const attrs = new Map();
    const classes = new Set();
    return {
      id, hidden: id === 'welcome-tour', disabled: false, textContent: '', inert: false,
      children: [],
      classList: {
        add: (name) => classes.add(name), remove: (name) => classes.delete(name),
        contains: (name) => classes.has(name),
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
      },
      addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); },
      setAttribute: (name, value) => attrs.set(name, String(value)),
      removeAttribute: (name) => attrs.delete(name),
      getAttribute: (name) => attrs.get(name),
      replaceChildren(...children) { this.children = children; },
      getBoundingClientRect: () => id === 'wt-card'
        ? ({ left: 200, right: 700, top: 300, bottom: 600, width: 500, height: 300 })
        : ({ left: 40, right: 140, top: 20, bottom: 60, width: 100, height: 40 }),
      closest(selector) {
        if (selector === '.tabs' && ['taste-tab', 'gallery-tab'].includes(id)) return elements.get('tabs');
        return null;
      },
      focus() { activeElement = this; },
      click() { this.clicked = (this.clicked || 0) + 1; return this.fire('click'); },
      fire(type, event = {}) {
        return Promise.all((handlers[type] || []).map((fn) => fn({
          key: '', shiftKey: false, preventDefault() {}, target: this, currentTarget: this, ...event,
        })));
      },
    };
  };
  const ids = ['welcome-tour', 'wt-arrow', 'wt-arrow-line', 'wt-card', 'wt-skip',
    'wt-kicker', 'wt-title', 'wt-copy', 'wt-status', 'wt-count', 'wt-back',
    'wt-next', 'wt-next-word', 'wt-dots', 'auth-pop', 'site-logo', 'beta-chip',
    'account-name', 'studio-btn', 'new-listing', 'gallery-tab', 'taste-tab', 'tabs', 'main', 'footer'];
  for (const id of ids) elements.set(id, make(id));
  elements.get('auth-pop').hidden = true;
  elements.get('wt-arrow').setAttribute('hidden', '');
  const $ = (id) => elements.get(id) || null;
  const query = (selector) => {
    if (selector === ':focus') return activeElement;
    if (selector === '.tab[data-tab="taste"]') return $('taste-tab');
    if (selector === '.tab[data-tab="gallery"]') return $('gallery-tab');
    if (selector.startsWith('#')) return $(selector.slice(1));
    return null;
  };
  const queryAll = (selector) => {
    if (selector === 'main, .site-footer') return [$('main'), $('footer')];
    if (selector === '#wt-dots span') return $('wt-dots').children;
    if (selector === '#welcome-tour button:not([disabled])') {
      return [$('wt-skip'), $('wt-back'), $('wt-next')].filter((el) => !el.disabled);
    }
    return [];
  };
  const bodyClasses = new Set();
  const viewportHandlers = { resize: new Set(), scroll: new Set() };
  const viewport = {
    addEventListener: (type, fn) => viewportHandlers[type]?.add(fn),
    removeEventListener: (type, fn) => viewportHandlers[type]?.delete(fn),
  };
  const env = { account, calls: [], elements, bodyClasses, viewportHandlers };
  const documentStub = {
    createElement: (tag) => make(tag),
    get activeElement() { return activeElement; },
  };
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: documentStub });
  const controller = createWelcomeTourController({
    $, query, queryAll,
    body: () => ({ classList: {
      add: (name) => bodyClasses.add(name), remove: (name) => bodyClasses.delete(name),
    } }),
    getAccount: () => env.account,
    setAccount: (next) => { env.account = next; env.calls.push(['setAccount']); },
    switchTab: (name) => env.calls.push(['switchTab', name]),
    startFirstArtwork,
    post: post || (async () => ({ user: { ...env.account, welcomeTourAt: 42 } })),
    later: (fn) => { fn(); return 1; },
    frame: (fn) => fn(),
    viewport,
  });
  controller.init();
  env.restore = () => {
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument);
    else delete globalThis.document;
  };
  return { env, controller, $ };
}

const freshArtist = {
  id: 'a1', name: 'Mika', roles: ['artist'], termsAt: 1, welcomeTourAt: null,
};

await test('only a fully set-up unseen real account starts automatically', () => {
  for (const account of [
    null,
    { ...freshArtist, demo: true },
    { ...freshArtist, roles: [] },
    { ...freshArtist, prefs: { onboarding: { version: 1, completedAt: null } } },
    { ...freshArtist, termsAt: null },
    { ...freshArtist, welcomeTourAt: 9 },
  ]) {
    const h = makeHarness({ account });
    assert.equal(h.controller.maybeStart(), false);
    assert.equal(h.$('welcome-tour').hidden, true);
    h.env.restore();
  }
  const h = makeHarness({ account: freshArtist });
  assert.equal(h.controller.maybeStart(), true);
  assert.equal(h.$('welcome-tour').hidden, false);
  assert.equal(h.$('main').inert, true);
  assert.equal(h.env.bodyClasses.has('welcome-tour-open'), true);
  assert.equal(h.$('site-logo').classList.contains('wt-target'), false);
  h.env.restore();
});

await test('thin-arrow navigation moves forward and back without completing', async () => {
  let writes = 0;
  const h = makeHarness({ account: freshArtist, post: async () => { writes += 1; return {}; } });
  h.controller.maybeStart();
  assert.match(h.$('wt-title').innerHTML, /<span>ajiwai<\/span><sup>Beta<\/sup>/);
  assert.equal(h.$('wt-title').getAttribute('aria-label'), 'ajiwai Beta');
  assert.equal(h.$('wt-arrow').getAttribute('hidden'), '');
  await h.$('wt-next').click();
  assert.equal(h.$('wt-title').textContent, 'Tell us what you think');
  assert.equal(h.$('wt-arrow').getAttribute('hidden'), undefined);
  assert.match(h.$('wt-arrow-line').getAttribute('d'), /^M /);
  await h.$('wt-back').click();
  assert.match(h.$('wt-title').innerHTML, /<span>ajiwai<\/span><sup>Beta<\/sup>/);
  assert.equal(writes, 0);
  h.env.restore();
});

await test('a missing Beta chip never redirects the Feedback pointer to the logo', async () => {
  const h = makeHarness({ account: freshArtist });
  h.$('beta-chip').hidden = true;
  h.controller.maybeStart();
  await h.$('wt-next').click();
  assert.equal(h.$('site-logo').classList.contains('wt-target'), false);
  assert.equal(h.$('wt-arrow').getAttribute('hidden'), '');
  h.env.restore();
});

await test('skip persists once, closes, and releases the page', async () => {
  let writes = 0;
  const h = makeHarness({ account: freshArtist, post: async () => {
    writes += 1; return { user: { ...freshArtist, welcomeTourAt: 42 } };
  } });
  h.controller.maybeStart();
  await h.$('wt-skip').click();
  assert.equal(writes, 1);
  assert.equal(h.$('welcome-tour').hidden, true);
  assert.equal(h.$('main').inert, false);
  assert.equal(h.env.account.welcomeTourAt, 42);
  assert.equal(h.controller.maybeStart(), false);
  h.env.restore();
});

await test('a failed completion stays open with a retryable message', async () => {
  const h = makeHarness({ account: freshArtist, post: async () => {
    throw new Error('connection lost. try again');
  } });
  h.controller.maybeStart();
  await h.$('wt-skip').click();
  assert.equal(h.$('welcome-tour').hidden, false);
  assert.match(h.$('wt-status').textContent, /connection lost/);
  assert.equal(h.$('wt-skip').disabled, false);
  h.env.restore();
});

await test('a tab target temporarily releases the mobile row clipping', async () => {
  const h = makeHarness({ account: freshArtist });
  h.controller.maybeStart();
  for (let i = 0; i < 4; i += 1) await h.$('wt-next').click();
  assert.equal(h.$('taste-tab').classList.contains('wt-target'), true);
  assert.equal(h.$('tabs').classList.contains('wt-target-row'), true);
  await h.$('wt-back').click();
  assert.equal(h.$('tabs').classList.contains('wt-target-row'), false);
  h.env.restore();
});

await test('visual viewport zoom tracking is attached only while open', async () => {
  const h = makeHarness({ account: freshArtist });
  h.controller.maybeStart();
  assert.equal(h.env.viewportHandlers.resize.size, 1);
  assert.equal(h.env.viewportHandlers.scroll.size, 1);
  await h.$('wt-skip').click();
  assert.equal(h.env.viewportHandlers.resize.size, 0);
  assert.equal(h.env.viewportHandlers.scroll.size, 0);
  h.env.restore();
});

await test('the artist finish opens Studio and starts a new listing', async () => {
  const h = makeHarness({ account: freshArtist });
  h.controller.maybeStart();
  for (let i = 1; i < welcomeTourSteps(freshArtist).length; i += 1) await h.$('wt-next').click();
  await h.$('wt-next').click();
  assert.deepEqual(h.env.calls.filter((call) => call[0] === 'switchTab'), [['switchTab', 'studio']]);
  assert.equal(h.$('new-listing').clicked, 1);
  h.env.restore();
});

await test('the buyer finish opens Explore without an upload action', async () => {
  const buyer = { ...freshArtist, id: 'b1', roles: ['buyer'] };
  const h = makeHarness({ account: buyer });
  h.controller.maybeStart();
  for (let i = 1; i < welcomeTourSteps(buyer).length; i += 1) await h.$('wt-next').click();
  await h.$('wt-next').click();
  assert.deepEqual(h.env.calls.filter((call) => call[0] === 'switchTab'), [['switchTab', 'gallery']]);
  assert.equal(h.$('new-listing').clicked, undefined);
  h.env.restore();
});

await test('only compact-onboarded artists are offered immediate first-piece publication', async () => {
  for (const [record, expected] of [[null, 0], [{ completedAt: 100 }, 1], [{ completedAt: 100, firstArtworkId: 'done' }, 0]]) {
    let called = 0;
    const h = makeHarness({ account: { ...freshArtist, prefs: { onboarding: record } }, startFirstArtwork: () => called++ });
    h.controller.maybeStart();
    await h.$('wt-skip').click();
    assert.equal(called, expected);
    h.env.restore();
  }
});

console.log(`\n${passed} welcome-tour checks passed`);
