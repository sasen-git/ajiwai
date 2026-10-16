// Profile and onboarding wizard: construction inertness, the public surface,
// and the exact request each step sends.
//
// The controller takes its DOM handle, its account operations and the form
// helpers shared with the listing wizard as injected dependencies, so all of
// this runs against stubs in Node with no browser.
import assert from 'node:assert/strict';

const test = (name, fn) => {
  try { fn(); console.log(`  PASS ${name}`); }
  catch (e) { console.error(`  FAIL ${name}`); throw e; }
};
const asyncTest = async (name, fn) => {
  try { await fn(); console.log(`  PASS ${name}`); }
  catch (e) { console.error(`  FAIL ${name}`); throw e; }
};

// --- importing and constructing must touch nothing --------------------------
const touched = [];
const GLOBALS = ['window', 'document', 'localStorage', 'sessionStorage'];
const saved = new Map();
for (const n of GLOBALS) {
  saved.set(n, Object.getOwnPropertyDescriptor(globalThis, n));
  Object.defineProperty(globalThis, n, {
    configurable: true,
    get() { touched.push(n); throw new Error(`profile controller read ${n} early`); },
  });
}
const realTimers = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
globalThis.fetch = () => { touched.push('fetch'); throw new Error('profile controller fetched early'); };
globalThis.setTimeout = () => { touched.push('setTimeout'); throw new Error('profile controller timed out early'); };
globalThis.setInterval = () => { touched.push('setInterval'); throw new Error('profile controller polled early'); };
{ // positive control
  let fired = false;
  try { void globalThis.document; } catch { fired = true; }
  assert.equal(fired, true, 'global trap did not fire — this test cannot detect anything');
  assert.deepEqual(touched, ['document']);
  touched.length = 0;
}
const mod = await import('../js/profile-controller.js');
const importTouched = [...touched];
const bare = mod.createProfileController();
const constructTouched = [...touched];
for (const [n, d] of saved) { if (d) Object.defineProperty(globalThis, n, d); else delete globalThis[n]; }
Object.assign(globalThis, realTimers);

const { createProfileController } = mod;

test('importing the module touches no browser global, timer or fetch', () => {
  assert.deepEqual(importTouched, []);
});

test('constructing is inert, even with no dependencies at all', () => {
  assert.deepEqual(constructTouched, []);
  assert.equal(typeof bare.startWizard, 'function');
});

test('the controller exposes exactly the three intended methods', () => {
  assert.deepEqual(Object.keys(bare).sort(), ['editButtons', 'startWizard', 'wireAvatarClick']);
  for (const [k, v] of Object.entries(bare)) assert.equal(typeof v, 'function', k);
});

// --- a stub browser ---------------------------------------------------------

const PERSISTENT = new Set(['wizard', 'auth-pop', 'auth-close', 'auth-signin', 'profile-view', 'studio-view']);

const ctx2d = () => ({
  clearRect() {}, save() {}, beginPath() {}, arc() {}, clip() {}, drawImage() {},
  fillRect() {}, restore() {}, set fillStyle(v) {}, get fillStyle() { return ''; },
});

function makeDom() {
  const els = new Map();
  const registry = new Map();          // selector -> stub list
  const make = (id = '') => {
    const handlers = {};
    const el = {
      id, value: '', checked: false, textContent: '', hidden: false, disabled: false,
      scrollTop: 0, dataset: {}, files: [], className: '', type: '',
      attrs: new Map(),
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
        contains(c) { return this._s.has(c); },
        toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); },
      },
      addEventListener(t, fn) { (handlers[t] ||= []).push(fn); },
      toggleAttribute(name, on) { if (on) el.attrs.set(name, ''); else el.attrs.delete(name); return !!on; },
      hasAttribute(n) { return el.attrs.has(n); },
      setAttribute(n, v) { el.attrs.set(n, v); },
      getAttribute(n) { return el.attrs.has(n) ? el.attrs.get(n) : null; },
      // an element's own markup contains the parts the wizard wires up
      querySelector(sel) {
        const key = `${el.id}>${sel}`;
        if (registry.has(key)) return registry.get(key)[0] ?? null;
        if (!els.has(key)) els.set(key, make(''));
        return els.get(key);
      },
      querySelectorAll(sel) { return registry.get(`${el.id}>${sel}`) ?? registry.get(sel) ?? []; },
      appendChild(c) { return c; },
      focus() {}, remove() {},
      getContext: () => ctx2d(),
      toDataURL: () => 'data:image/jpeg;base64,CROPPED',
      click() { return el._fire('click'); },
      _fire(t, ev = {}) {
        return Promise.all((handlers[t] || []).map((fn) => fn({ target: el, currentTarget: el, ...ev })));
      },
      _handlers: handlers,
      get innerHTML() { return el._html ?? ''; },
      set innerHTML(v) {
        el._html = v;
        // a real innerHTML assignment destroys the old nodes and their handlers
        // A real innerHTML assignment destroys the old nodes, so their
        // handlers go with them. The selector registry is the test's stand-in
        // for what the new markup contains, so it deliberately survives.
        if (el.id === 'wizard') {
          for (const key of [...els.keys()]) if (!PERSISTENT.has(key)) els.delete(key);
        }
      },
    };
    return el;
  };
  // getElementById answers for what the markup actually contains. Auto-vivifying
  // every id would have made `$('wz-skip')` truthy on a step that renders no
  // Skip control, which is precisely the distinction several of these tests
  // depend on.
  const $ = (id) => {
    if (els.has(id)) return els.get(id);
    const html = els.get('wizard')?.innerHTML ?? '';
    if (!PERSISTENT.has(id) && !html.includes(`id="${id}"`)) return null;
    els.set(id, make(id));
    return els.get(id);
  };
  return { $, els, make, registry };
}

const ARTIST = { id: 'u1', name: 'Vera', email: 'v@x.c', roles: ['artist'], termsAt: 1700000000 };
const BUYER = { id: 'u2', name: 'Bo', email: 'b@x.c', roles: ['buyer'], termsAt: 1700000000 };
const BOTH = { id: 'u3', name: 'Cy', email: 'c@x.c', roles: ['buyer', 'artist'], termsAt: 1700000000 };
const FRESH = { id: 'u4', name: '', email: 'n@x.c', roles: [], termsAt: null };

function harness({ account = ARTIST, respond = null } = {}) {
  const dom = makeDom();
  const env = { dom, fetches: [], rendered: [], account, created: [] };
  const deps = {
    $: dom.$,
    showAuthPop: () => { env.rendered.push('showAuthPop'); dom.$('auth-pop').hidden = false; },
    closeAuthPop: () => { env.rendered.push('closeAuthPop'); dom.$('auth-pop').hidden = true; },
    getAccount: () => env.account,
    setAccount: (u) => { env.account = u; env.rendered.push('setAccount'); return u; },
    renderAccount: () => env.rendered.push('renderAccount'),
    renderProfile: () => env.rendered.push('renderProfile'),
    renderStudio: () => env.rendered.push('renderStudio'),
    onOnboardingComplete: () => env.rendered.push('onOnboardingComplete'),
    // shared with the listing wizard; app.js still owns them
    OPTS: { pronouns: ['', 'She/her'], years: ['', '1-3 years'], types: ['Painting'],
      subjects: ['Landscape'], mediums: ['Oil'], languages: ['English', 'French'],
      styles: ['Impressionist'], ethnicity: ['黒人'], gender: ['Woman'], communities: ['Deaf'],
      priceBands: ['under $500'], rooms: ['living room'] },
    chipRow: (id) => `<div class="chips" id="${id}"></div>`,
    readChips: (id) => env.chips?.[id] ?? { values: [], custom: '' },
    selectRow: (id) => `<select id="${id}"></select>`,
    wireChips: () => {},
    esc: (s) => String(s ?? ''),
    splitList: (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean),
    normaliseLink: (raw) => {
      const v = String(raw ?? '').trim();
      if (!v) return {};
      if (v.includes(' ') || !v.includes('.')) return { error: 'that does not look like a link' };
      return { url: v.startsWith('http') ? v : `https://${v}`, host: v };
    },
    LINK_MAX: 6,
  };
  globalThis.document = {
    createElement: (tag) => { const el = dom.make(''); el.tag = tag; env.created.push(el); return el; },
    // $ is document.getElementById in app.js, so the real art-taxonomy helpers
    // the controller imports resolve against the same elements the wizard does
    getElementById: (id) => dom.$(id),
    querySelectorAll: (sel) => dom.registry.get(sel) ?? [],
    // The wizard's own markup contains these, so a query for one finds it. The
    // same stub comes back each time, which is what a real node does.
    querySelector: (sel) => {
      const hit = dom.registry.get(sel);
      if (hit) return hit[0] ?? null;
      if (!dom.els.has(`sel:${sel}`)) dom.els.set(`sel:${sel}`, dom.make(''));
      return dom.els.get(`sel:${sel}`);
    },
  };
  globalThis.Image = class { set src(v) { this._src = v; setTimeout(() => this.onload?.(), 0); } };
  globalThis.URL = { createObjectURL: () => 'blob:fake', revokeObjectURL() {} };
  globalThis.location = { href: '/' };
  globalThis.fetch = (url, init) => {
    const call = { url, method: init?.method, body: init?.body ? JSON.parse(init.body) : undefined };
    env.fetches.push(call);
    const r = respond ? respond(call, env) : { ok: true, user: { ...env.account, saved: true } };
    if (r instanceof Error) return Promise.reject(r);
    return Promise.resolve({
      ok: r.ok !== false,
      json: async () => (r.json ?? { user: r.user ?? env.account }),
    });
  };
  env.deps = deps;
  env.controller = createProfileController(deps);
  return env;
}

const settle = async () => { for (let i = 0; i < 15; i += 1) await Promise.resolve(); };
const posts = (env) => env.fetches.filter((f) => f.method === 'POST');
const sections = (env) => posts(env).map((f) => f.body?.section);
// the step on screen, read from the title the wizard rendered
const stepTitle = (env) => (env.dom.$('wizard').innerHTML.match(/auth-title">([^<]*)</) ?? [])[1] ?? '';

// --- role selection ---------------------------------------------------------

async function chooseRole(env, role) {
  const buttons = ['buyer', 'artist', 'both'].map((r) => {
    const b = env.dom.make('');
    b.dataset.role = r;
    return b;
  });
  env.dom.registry.set('.role-cards button', buttons);
  env.controller.startWizard('onboard');
  await buttons.find((b) => b.dataset.role === role)._fire('click');
  await settle();
}

await asyncTest('choosing buyer posts the roles payload and builds the buyer sequence', async () => {
  const env = harness({ account: FRESH, respond: () => ({ ok: true, user: { ...FRESH, roles: ['buyer'] } }) });
  await chooseRole(env, 'buyer');
  assert.deepEqual(posts(env)[0], {
    url: '/api/profile', method: 'POST', body: { section: 'roles', roles: ['buyer'] },
  });
  assert.equal(env.rendered.includes('setAccount'), true);
  assert.equal(env.rendered.includes('renderAccount'), true);
});

await asyncTest('choosing artist posts a single-role payload', async () => {
  const env = harness({ account: FRESH, respond: () => ({ ok: true, user: { ...FRESH, roles: ['artist'] } }) });
  await chooseRole(env, 'artist');
  assert.deepEqual(posts(env)[0].body, { section: 'roles', roles: ['artist'] });
});

await asyncTest('choosing both posts buyer and artist, in that order', async () => {
  const env = harness({ account: FRESH, respond: () => ({ ok: true, user: { ...FRESH, roles: ['buyer', 'artist'] } }) });
  await chooseRole(env, 'both');
  assert.deepEqual(posts(env)[0].body, { section: 'roles', roles: ['buyer', 'artist'] },
    'both is buyer AND artist, not a role of its own');
});

// --- the step sequence each role gets --------------------------------------

// Walk a wizard to the end, answering nothing, recording the step keys it
// asked for. Skipping never posts, so the sequence is read from the titles.
async function walkSequence(env) {
  const seen = [];
  for (let guard = 0; guard < 12; guard += 1) {
    const title = stepTitle(env);
    if (!title) break;
    seen.push(title);
    const skip = env.dom.els.get('wz-skip');
    const next = env.dom.els.get('wz-next');
    if (skip && skip._handlers.click) { await skip._fire('click'); }
    else if (next) { await next._fire('click'); }
    else break;
    await settle();
  }
  return seen;
}

await asyncTest('an artist is asked the artist steps; a buyer is asked the buyer step', async () => {
  const artist = harness({ account: { ...ARTIST, roles: ['artist'] } });
  artist.controller.startWizard('practice');
  assert.match(stepTitle(artist), /practice/i, 'the artist has a practice step');

  const buyer = harness({ account: BUYER });
  buyer.controller.startWizard('prefs');
  assert.ok(stepTitle(buyer), 'the buyer has a preferences step');

  // and the step a role does not have yields an empty wizard that closes itself
  const noPractice = harness({ account: BUYER });
  noPractice.controller.startWizard('practice');
  await settle();
  assert.equal(noPractice.rendered.includes('closeAuthPop'), true,
    'a step this role does not have closes rather than rendering blank');
});

await asyncTest('both gets the artist steps AND the preferences step', async () => {
  const both = harness({ account: BOTH });
  both.controller.startWizard('prefs');
  assert.ok(stepTitle(both), 'someone who chose both still gets preferences');
  const asArtist = harness({ account: BOTH });
  asArtist.controller.startWizard('tags');
  assert.ok(stepTitle(asArtist), 'and still gets the artist steps');
});

await asyncTest('identity visibility defaults to show only during account creation', async () => {
  const onboarding = harness({
    account: {
      ...FRESH,
      termsAt: 1700000000,
      avatar: 'data:image/jpeg;base64,PROFILE',
    },
    respond: (c, e) => ({
      ok: true,
      user: { ...e.account, roles: c.body.roles ?? e.account.roles },
    }),
  });
  await chooseRole(onboarding, 'artist');
  fillBasics(onboarding, { 'wz-name': 'New Artist' });
  await onboarding.dom.$('wz-next')._fire('click');
  await settle();

  onboarding.chips = {
    'wz-types': { values: ['Painting'], custom: '' },
    'wz-styles': { values: ['Impressionist'], custom: '' },
  };
  fill(onboarding, {
    'wz-materials': 'oil paint',
    'wz-themes': 'night skies',
    'wz-training': 'self-taught',
    'wz-stage': 'emerging',
  });
  await onboarding.dom.$('wz-next')._fire('click');
  await settle();
  assert.equal(stepTitle(onboarding), 'Identity & background');
  const creationHtml = onboarding.dom.$('wizard').innerHTML;
  for (const id of ['wz-eth-vis', 'wz-gen-vis', 'wz-com-vis']) {
    const select = creationHtml.match(new RegExp(`<select class="vis-pick" id="${id}">([\\s\\S]*?)<\\/select>`))?.[1] ?? '';
    assert.match(select, /<option value="show" selected>/, `${id} starts shown during onboarding`);
  }

  const editing = harness({
    account: {
      ...ARTIST,
      identity: { gender: { values: ['Woman'], custom: '', vis: 'discover' } },
    },
  });
  editing.controller.startWizard('identity');
  const editHtml = editing.dom.$('wizard').innerHTML;
  for (const id of ['wz-eth-vis', 'wz-com-vis']) {
    const select = editHtml.match(new RegExp(`<select class="vis-pick" id="${id}">([\\s\\S]*?)<\\/select>`))?.[1] ?? '';
    assert.match(select, /<option value="private" selected>/, `${id} stays private when an existing choice is unset`);
  }
  const gender = editHtml.match(/<select class="vis-pick" id="wz-gen-vis">([\s\S]*?)<\/select>/)?.[1] ?? '';
  assert.match(gender, /<option value="discover" selected>/, 'an existing explicit choice is preserved');
});

// --- exact payloads ---------------------------------------------------------

// Basics is the one step with several required answers; this fills a valid set.
function fillBasics(env, values = {}) {
  fill(env, {
    'wz-name': 'Vera Rubin',
    'wz-dob': '1948-07-23',
    'wz-loc-country': 'CA',
    'wz-loc-city': 'Toronto',
    ...values,
  });
}

// Fills the fields this step actually rendered; a field the step does not have
// is not an error, it simply is not there.
function fill(env, values) {
  for (const [id, v] of Object.entries(values)) {
    const el = env.dom.$(id);
    if (!el) continue;
    if (typeof v === 'boolean') el.checked = v; else el.value = v;
  }
}

await asyncTest('the basics step sends its exact payload', async () => {
  const env = harness({ account: { ...ARTIST, avatar: 'data:image/jpeg;base64,OLD' } });
  env.controller.startWizard('basics');
  await settle();
  fillBasics(env, {
    'wz-name': '  Vera Rubin  ', 'wz-pronouns': 'She/her', 'wz-bio': 'I paint at night.',
    'wz-fullname': 'Vera Cooper Rubin', 'wz-showfull': true, 'wz-showage': 'decade',
  });
  env.dom.registry.set('#wz-links .lf-input', [{ value: 'vera.example' }]);
  env.dom.registry.set('#wz-langs .ma-pill', [{ dataset: { v: 'English' } }, { dataset: { v: 'French' } }]);
  await env.dom.$('wz-next')._fire('click');
  await settle();

  const sent = posts(env)[0];
  assert.equal(sent.url, '/api/profile');
  assert.equal(sent.method, 'POST');
  assert.deepEqual(sent.body, {
    section: 'basics',
    avatar: 'data:image/jpeg;base64,OLD',
    // sent exactly as typed: the trim is the validator's, not the payload's
    displayName: '  Vera Rubin  ',
    fullName: 'Vera Cooper Rubin',
    showFullName: true,
    pronouns: 'She/her',
    dob: '1948-07-23',
    showAge: 'decade',
    city: 'Toronto',
    showCity: true,
    country: 'CA',
    bio: 'I paint at night.',
    links: 'https://vera.example',
    languages: 'English, French',
    publicProfile: true,
  });
});

// A buyer-only account is never shown a date of birth, and validation no longer
// reads one. Before this, validate() read the artist-gated field regardless of
// role, threw, and left a buyer stuck on Basics with nothing on screen to
// explain it — so a buyer could not finish onboarding at all.
await asyncTest('a buyer-only account completes Basics and moves to the next step', async () => {
  const env = harness({
    // terms already accepted, so the sequence starts at Basics
    account: { ...FRESH, termsAt: 1700000000, avatar: 'data:image/jpeg;base64,B' },
    respond: (c, e) => ({ ok: true, user: { ...e.account, roles: c.body.roles ?? e.account.roles } }),
  });
  env.dom.registry.set('.role-cards button', [Object.assign(env.dom.make(''), { dataset: { role: 'buyer' } })]);
  env.controller.startWizard('onboard');
  await env.dom.registry.get('.role-cards button')[0]._fire('click');
  await settle();
  assert.equal(stepTitle(env), 'Basics', 'a buyer lands on Basics');

  assert.equal(env.dom.$('wz-dob'), null, 'no date of birth is asked for');
  assert.equal(env.dom.$('wz-showage'), null, 'nor how to show an age');
  assert.equal(env.dom.$('wz-fullname'), null, 'nor a legal name');

  fill(env, { 'wz-name': 'Bo', 'wz-loc-country': 'CA', 'wz-loc-city': 'Toronto', 'wz-public': true });
  await env.dom.$('wz-next')._fire('click');    // must not throw
  await settle();

  const sent = posts(env).at(-1);
  assert.ok(sent, 'the Basics request was sent');
  assert.equal(sent.url, '/api/profile');
  assert.equal(sent.method, 'POST');
  assert.equal(sent.body.section, 'basics');
  assert.equal(sent.body.dob, '', 'the payload keeps its shape, with an empty date of birth');
  assert.equal(sent.body.showAge, 'private');
  assert.equal(sent.body.fullName, '');
  assert.equal(sent.body.showFullName, false);
  assert.equal(env.dom.$('wz-error')?.textContent ?? '', '', 'no error was raised');
  assert.equal(stepTitle(env), 'Your taste', 'and the buyer moves on to preferences');
});

await asyncTest('an artist still cannot continue without a usable date of birth', async () => {
  const cases = [
    ['missing', '', 'a date of birth is required'],
    ['underage', new Date(Date.now() - 8 * 31557600000).toISOString().slice(0, 10), 'you must be at least 13'],
    ['implausible', '1500-01-01', 'please check that date of birth'],
  ];
  for (const [label, dob, expected] of cases) {
    const env = harness({ account: { ...ARTIST, avatar: 'data:image/jpeg;base64,A' } });
    env.controller.startWizard('basics');
    await settle();
    assert.ok(env.dom.$('wz-dob'), 'an artist IS asked for a date of birth');
    fill(env, { 'wz-name': 'Vera', 'wz-dob': dob, 'wz-loc-country': 'CA', 'wz-loc-city': 'Toronto' });
    await env.dom.$('wz-next')._fire('click');
    await settle();
    assert.deepEqual(posts(env), [], `${label}: nothing was sent`);
    assert.match(env.dom.$('wz-error').textContent, new RegExp(expected), `${label}: the reason is shown`);
    assert.equal(stepTitle(env), 'Basics', `${label}: still on the step`);
  }
});

await asyncTest('an artist with a valid date of birth still saves it', async () => {
  const env = harness({ account: { ...ARTIST, avatar: 'data:image/jpeg;base64,A' } });
  env.controller.startWizard('basics');
  await settle();
  fill(env, { 'wz-name': 'Vera', 'wz-dob': '1948-07-23', 'wz-showage': 'year',
    'wz-loc-country': 'CA', 'wz-loc-city': 'Toronto' });
  await env.dom.$('wz-next')._fire('click');
  await settle();
  const body = posts(env)[0].body;
  assert.equal(body.dob, '1948-07-23', 'the artist path is unchanged');
  assert.equal(body.showAge, 'year');
});

await asyncTest('practice, identity, tags and preferences send their exact payloads', async () => {
  // practice
  {
    const env = harness({ account: ARTIST });
    env.chips = { 'wz-types': { values: ['Painting'], custom: '' }, 'wz-styles': { values: ['Impressionist'], custom: '' } };
    env.controller.startWizard('practice');
    await settle();
    fill(env, { 'wz-years': '1-3 years', 'wz-materials': 'oil on linen', 'wz-themes': 'night',
      'wz-inspo': 'Rubin', 'wz-training': 'self-taught', 'wz-stage': 'emerging', 'wz-price': '500-1000' });
    await env.dom.$('wz-next')._fire('click');
    await settle();
    assert.deepEqual(posts(env)[0].body, {
      section: 'practice', years: '1-3 years', types: ['Painting'], materials: 'oil on linen',
      styles: ['Impressionist'], themes: 'night', inspiration: 'Rubin', training: 'self-taught',
      stage: 'emerging', priceRange: '500-1000', aiConfirm: false,
    });
  }
  // identity, with its per-field visibility
  {
    const env = harness({ account: ARTIST });
    env.chips = {
      'wz-eth': { values: ['黒人'], custom: '' },
      'wz-gen': { values: ['Woman'], custom: 'genderqueer' },
      'wz-com': { values: [], custom: '' },
    };
    env.controller.startWizard('identity');
    await settle();
    fill(env, { 'wz-eth-vis': 'show', 'wz-gen-vis': 'discover', 'wz-com-vis': 'private' });
    await env.dom.$('wz-next')._fire('click');
    await settle();
    assert.deepEqual(posts(env)[0].body, {
      section: 'identity',
      ethnicity: { values: ['黒人'], custom: '', vis: 'show' },
      gender: { values: ['Woman'], custom: 'genderqueer', vis: 'discover' },
      communities: { values: [], custom: '', vis: 'private' },
    }, 'every identity field keeps its own visibility');
  }
  // tags
  {
    const env = harness({ account: ARTIST });
    env.controller.startWizard('tags');
    await settle();
    await env.dom.$('wz-next')._fire('click');
    await settle();
    const body = posts(env)[0].body;
    assert.equal(body.section, 'tags');
    assert.ok('tags' in body, 'tags travel under their own key');
  }
  // preferences
  {
    const env = harness({ account: BUYER });
    env.chips = { 'wz-ptypes': { values: ['Painting'], custom: '' }, 'wz-pstyles': { values: [], custom: '' } };
    env.controller.startWizard('prefs');
    await settle();
    fill(env, { 'wz-pcolors': 'blue', 'wz-pprice': 'under $500', 'wz-pcomm': true, 'wz-psupport': 'local' });
    await env.dom.$('wz-next')._fire('click');
    await settle();
    assert.deepEqual(posts(env)[0].body, {
      section: 'prefs', types: ['Painting'], styles: [], colors: 'blue',
      priceRange: 'under $500', commissions: true, support: 'local',
    });
  }
});

// --- the terms gate ---------------------------------------------------------

await asyncTest('terms cannot be dismissed and sends the exact clause payload', async () => {
  const env = harness({ account: { ...FRESH, roles: ['buyer'], termsAt: null } });
  env.controller.startWizard('terms');
  await settle();
  assert.match(stepTitle(env), /Before you start/i);
  assert.equal(env.dom.$('auth-close').hidden, true, 'the close control is hidden on terms');
  assert.equal(env.dom.$('auth-pop').hasAttribute('data-nodismiss'), true,
    'and the same expression marks the card non-dismissible, so Escape cannot close it either');

  // the required boxes gate the button
  const clause = [...env.dom.els.keys()].filter((k) => k.startsWith('tm-') && k !== 'tm-signout');
  assert.ok(clause.length >= 1, 'the clauses rendered');
  for (const id of clause) env.dom.$(id).checked = true;
  await env.dom.$('wz-next')._fire('click');
  await settle();
  const body = posts(env)[0].body;
  assert.equal(body.section, 'terms');
  assert.ok(body.version, 'the payload carries the terms version');
  assert.equal(typeof body.clauses, 'object', 'and a clause map');
  for (const id of clause) {
    assert.equal(body.clauses[id.slice(3)], true, `${id} recorded`);
  }
  assert.equal(env.rendered.includes('onOnboardingComplete'), true,
    'the required terms gate hands off to the first-visit tour');
});

await asyncTest('leaving terms puts the close control back', async () => {
  const env = harness({ account: ARTIST });
  env.controller.startWizard('basics');
  await settle();
  assert.equal(env.dom.$('auth-close').hidden, false, 'an ordinary step is dismissible');
  assert.equal(env.dom.$('auth-pop').hasAttribute('data-nodismiss'), false);
});

// --- validation -------------------------------------------------------------

await asyncTest('a missing required field blocks the request and stays on the step', async () => {
  const env = harness({ account: { ...ARTIST, name: '', avatar: '' } });
  env.controller.startWizard('basics');
  await settle();
  fill(env, { 'wz-name': '' });
  const before = stepTitle(env);
  await env.dom.$('wz-next')._fire('click');
  await settle();
  assert.deepEqual(posts(env), [], 'nothing was sent');
  assert.ok(env.dom.$('wz-error').textContent, 'the reason is on screen');
  assert.equal(stepTitle(env), before, 'and they are still standing on the step');
});

await asyncTest('an invalid link blocks the request', async () => {
  const env = harness({ account: { ...ARTIST, avatar: 'data:image/jpeg;base64,X' } });
  env.controller.startWizard('basics');
  await settle();
  fillBasics(env, { 'wz-name': 'Vera' });
  env.dom.registry.set('#wz-links .lf-input', [{ value: 'not a link at all' }]);
  await env.dom.$('wz-next')._fire('click');
  await settle();
  assert.deepEqual(posts(env), [], 'a bad link is refused before anything is sent');
  assert.match(env.dom.$('wz-error').textContent, /does not look like a link/);
});

// --- navigation -------------------------------------------------------------

await asyncTest('a buyer can skip the optional taste step without saving it', async () => {
  const env = harness({
    account: { ...BUYER, avatar: 'data:image/jpeg;base64,X', name: 'V' },
    respond: (c, e) => ({ ok: true, user: { ...e.account, roles: ['buyer'] } }),
  });
  await chooseRole(env, 'buyer');
  await settle();
  fillBasics(env, { 'wz-name': 'Vera' });
  await env.dom.$('wz-next')._fire('click');
  await settle();
  assert.equal(stepTitle(env), 'Your taste');
  const skip = env.dom.els.get('wz-skip');
  assert.ok(skip, 'the optional buyer step offers Skip');
  assert.ok(skip._handlers.click, 'the Skip control is wired');
  const before = posts(env).length;
  await skip._fire('click');
  await settle();
  assert.equal(posts(env).length, before, 'skipping sent nothing for the skipped section');
  assert.equal(env.rendered.includes('closeAuthPop'), true, 'and finishes the buyer onboarding');
});

await asyncTest('an artist can defer every page after Basics and enter the app', async () => {
  const env = harness({
    account: { ...FRESH, termsAt: 1700000000, avatar: 'data:image/jpeg;base64,X' },
    respond: (c, e) => ({ ok: true, user: {
      ...e.account, roles: c.body.roles ?? e.account.roles,
      prefs: c.body.section === 'profileSetup'
        ? { profileSetup: { deferredAt: 42, completedAt: null } } : e.account.prefs,
    } }),
  });
  await chooseRole(env, 'artist');
  assert.equal(env.dom.$('auth-close').hidden, true, 'the minimum Basics page cannot be dismissed');
  assert.equal(env.dom.$('auth-pop').hasAttribute('data-nodismiss'), true);
  fillBasics(env, { 'wz-name': 'Vera' });
  await env.dom.$('wz-next')._fire('click');
  await settle();
  assert.equal(stepTitle(env), 'About your practice');
  assert.deepEqual(posts(env).slice(-2).map((call) => call.body.section), ['basics', 'profileSetup'],
    'saving Basics establishes the persistent deferred-profile reminder immediately');
  assert.equal(env.dom.$('auth-close').hidden, false, 'everything after Basics can be left for later');
  assert.equal(env.dom.$('wz-skip'), null, 'the required practice page is not silently skipped alone');
  const defer = env.dom.$('wz-defer');
  assert.ok(defer?._handlers.click, 'the rest-of-setup choice is explicit');
  const before = posts(env).length;
  await defer._fire('click');
  await settle();
  assert.equal(posts(env).length, before,
    'the reminder was already saved with Basics, so leaving needs no second request');
  assert.equal(env.rendered.includes('closeAuthPop'), true);
  assert.equal(env.rendered.includes('onOnboardingComplete'), true,
    'deferring hands off to the ordinary first-visit tour');
});

await asyncTest('the profile reminder reopens every deferred artist page and completes once', async () => {
  const env = harness({
    account: { ...ARTIST, avatar: 'data:image/jpeg;base64,X', dob: '1995-01-01', city: 'New York', country: 'US', prefs: {
      profileSetup: { deferredAt: 42, completedAt: null },
    } },
  });
  env.chips = {
    'wz-types': { values: ['Painting'], custom: '' },
    'wz-styles': { values: ['Impressionist'], custom: '' },
    'wz-eth': { values: [], custom: '' },
    'wz-gen': { values: [], custom: '' },
    'wz-com': { values: [], custom: '' },
    'wz-tags': { values: [], custom: '' },
  };
  env.controller.startWizard('finish-profile');
  assert.equal(stepTitle(env), 'About your practice');
  fill(env, {
    'wz-materials': 'oil on linen', 'wz-themes': 'night skies',
    'wz-training': 'self-taught', 'wz-stage': 'emerging',
  });
  await env.dom.$('wz-next')._fire('click');
  await settle();
  assert.equal(stepTitle(env), 'Identity & background');
  await env.dom.$('wz-next')._fire('click');
  await settle();
  assert.equal(stepTitle(env), 'Featured tags');
  await env.dom.$('wz-next')._fire('click');
  await settle();
  assert.deepEqual(sections(env), ['practice', 'identity', 'tags', 'profileSetup']);
  assert.deepEqual(posts(env).at(-1).body, { section: 'profileSetup', state: 'complete' });
  assert.equal(env.rendered.filter((entry) => entry === 'closeAuthPop').length, 1);
});

await asyncTest('back saves the partial step first, then goes back', async () => {
  const env = harness({ account: { ...ARTIST, avatar: 'data:image/jpeg;base64,X', name: 'V' } });
  env.dom.registry.set('.role-cards button', [Object.assign(env.dom.make(''), { dataset: { role: 'artist' } })]);
  env.controller.startWizard('onboard');
  await env.dom.registry.get('.role-cards button')[0]._fire('click');
  await settle();
  fillBasics(env, { 'wz-name': 'Vera' });
  await env.dom.$('wz-next')._fire('click');       // onto step 2
  await settle();
  const beforeBack = posts(env).length;
  const back = env.dom.els.get('wz-back');
  assert.ok(back && back._handlers.click, 'a back control exists past the first step');
  await back._fire('click');
  await settle();
  assert.equal(posts(env).length, beforeBack + 1, 'back saved the half-finished step on its way');
  assert.equal(posts(env).at(-1).url, '/api/profile');
});

await asyncTest('back still goes back when its save fails', async () => {
  let calls = 0;
  const env = harness({
    account: { ...ARTIST, avatar: 'data:image/jpeg;base64,X', name: 'V' },
    respond: (c, env) => {
      calls += 1;
      // let roles, Basics and the durable defer marker through, then refuse the
      // partial save made while going back.
      // The saved account keeps what it had: a response that dropped the avatar
      // would fail the next step's validation for the wrong reason.
      return calls >= 4
        ? new Error('offline')
        : { ok: true, user: { ...env.account, roles: ['artist'] } };
    },
  });
  env.dom.registry.set('.role-cards button', [Object.assign(env.dom.make(''), { dataset: { role: 'artist' } })]);
  env.controller.startWizard('onboard');
  await env.dom.registry.get('.role-cards button')[0]._fire('click');
  await settle();
  fillBasics(env, { 'wz-name': 'Vera' });
  await env.dom.$('wz-next')._fire('click');
  await settle();
  const second = stepTitle(env);
  const back = env.dom.els.get('wz-back');
  await back._fire('click');
  await settle();
  assert.notEqual(stepTitle(env), second, 'a failed save must not trap them on the step');
  assert.ok(stepTitle(env), 'they landed on the previous step');
});

// --- finishing --------------------------------------------------------------

await asyncTest('finishing closes the card and repaints only the views on screen', async () => {
  for (const [visible, expected] of [
    [{ profile: false, studio: true }, ['renderProfile']],
    [{ profile: true, studio: false }, ['renderStudio']],
    [{ profile: true, studio: true }, []],
    [{ profile: false, studio: false }, ['renderProfile', 'renderStudio']],
  ]) {
    const env = harness({ account: { ...ARTIST, avatar: 'data:image/jpeg;base64,X', name: 'V' } });
    env.dom.$('profile-view').hidden = visible.profile;
    env.dom.$('studio-view').hidden = visible.studio;
    env.controller.startWizard('basics');
    await settle();
    fillBasics(env, { 'wz-name': 'Vera' });
    await env.dom.$('wz-next')._fire('click');
    await settle();
    assert.equal(env.rendered.includes('closeAuthPop'), true, 'the card closed');
    for (const name of ['renderProfile', 'renderStudio']) {
      assert.equal(env.rendered.includes(name), expected.includes(name),
        `${name} with profileHidden=${visible.profile} studioHidden=${visible.studio}`);
    }
  }
});

// --- the edit controls ------------------------------------------------------

test('edit buttons offer the right steps for each kind of account', () => {
  const cases = [
    [BUYER, ['edit basics', 'preferences']],
    [{ ...ARTIST, roles: ['artist'] }, ['edit basics', 'your practice', 'identity & background', 'tags']],
    [BOTH, ['edit basics', 'your practice', 'identity & background', 'tags', 'preferences']],
  ];
  for (const [account, labels] of cases) {
    const env = harness({ account });
    const buttons = env.controller.editButtons(account);
    assert.deepEqual(buttons.map((b) => b.textContent), labels,
      `for roles ${JSON.stringify(account.roles)}`);
    for (const b of buttons) assert.equal(b.className, 'ghost-btn');
  }
});

await asyncTest('an edit button opens its own step', async () => {
  const env = harness({ account: { ...ARTIST, roles: ['artist'] } });
  const buttons = env.controller.editButtons(env.account);
  const practice = buttons.find((b) => b.textContent === 'your practice');
  await practice._fire('click');
  await settle();
  assert.match(stepTitle(env), /practice/i, 'the practice step opened, not the whole wizard');
});

test('the demo account cannot edit its photo', () => {
  const demo = harness({ account: { ...ARTIST, demo: true } });
  const el = demo.dom.make('');
  demo.controller.wireAvatarClick(el);
  assert.equal(el.classList.contains('avatar-editable'), false, 'no editable affordance');
  assert.equal(el._handlers.click, undefined, 'and no click handler at all');

  const real = harness({ account: ARTIST });
  const el2 = real.dom.make('');
  real.controller.wireAvatarClick(el2);
  assert.equal(el2.classList.contains('avatar-editable'), true);
  assert.equal(el2.title, 'Change your photo');
  assert.ok(el2._handlers.click, 'a real account can click through to basics');
});

test('wireAvatarClick tolerates a missing element', () => {
  const env = harness({ account: ARTIST });
  assert.doesNotThrow(() => env.controller.wireAvatarClick(null));
});

// --- the hand-off from authentication --------------------------------------

await asyncTest('auth can hand off to onboarding and to the terms gate', async () => {
  const onboard = harness({ account: FRESH });
  onboard.dom.registry.set('.role-cards button', []);
  onboard.controller.startWizard('onboard');
  assert.equal(onboard.rendered.includes('showAuthPop'), true, 'the card is opened');
  assert.equal(onboard.dom.$('auth-signin').hidden, true, 'the sign-in half is put away');
  assert.match(onboard.dom.$('wizard').innerHTML, /how will you use ajiwai/i,
    'onboarding starts at the role question');
  assert.equal(onboard.dom.$('wizard').hidden, false);

  const terms = harness({ account: { ...BUYER, termsAt: null } });
  terms.controller.startWizard('terms');
  await settle();
  assert.match(stepTitle(terms), /Before you start/i, 'and terms opens straight onto the gate');
});

console.log('profile controller OK');
