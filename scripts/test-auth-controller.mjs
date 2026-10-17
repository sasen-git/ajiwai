// Account and authentication: construction inertness, the public surface, and
// every sign-in path's endpoint, payload, failure and UI state.
//
// The controller takes its DOM through an injected `$`, so all of this runs
// against stub elements in Node with no browser.
import assert from 'node:assert/strict';

const test = (name, fn) => {
  try { fn(); console.log(`  PASS ${name}`); }
  catch (e) { console.error(`  FAIL ${name}`); throw e; }
};
const asyncTest = async (name, fn) => {
  try { await fn(); console.log(`  PASS ${name}`); }
  catch (e) { console.error(`  FAIL ${name}`); throw e; }
};

// --- nothing may be touched by importing or constructing --------------------
const touched = [];
const GLOBALS = ['window', 'document', 'localStorage', 'sessionStorage'];
const savedGlobals = new Map();
for (const name of GLOBALS) {
  savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get() { touched.push(name); throw new Error(`auth read ${name} at import/construct time`); },
  });
}
const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  get() { touched.push('navigator'); throw new Error('auth read navigator early'); },
});
const realTimers = {
  fetch: globalThis.fetch,
  setTimeout: globalThis.setTimeout,
  setInterval: globalThis.setInterval,
  requestAnimationFrame: globalThis.requestAnimationFrame,
};
globalThis.fetch = () => { touched.push('fetch'); throw new Error('auth fetched early'); };
globalThis.setTimeout = () => { touched.push('setTimeout'); throw new Error('auth timed out early'); };
globalThis.setInterval = () => { touched.push('setInterval'); throw new Error('auth polled early'); };
globalThis.requestAnimationFrame = () => { touched.push('raf'); throw new Error('auth rAF early'); };

{ // positive control: prove the traps fire before trusting their silence
  let fired = false;
  try { void globalThis.sessionStorage; } catch { fired = true; }
  assert.equal(fired, true, 'global trap did not fire — this test cannot detect anything');
  assert.deepEqual(touched, ['sessionStorage']);
  touched.length = 0;
}

const mod = await import('../js/auth-controller.js');
const importTouched = [...touched];
const bare = mod.createAuthController();                 // no deps at all
const constructTouched = [...touched];

for (const [name, d] of savedGlobals) {
  if (d) Object.defineProperty(globalThis, name, d); else delete globalThis[name];
}
// Node 21 made `navigator` a global; on Node 20 there is no own descriptor to
// save, so `savedNavigator` is undefined and handing that to defineProperty
// throws "Property description must be an object" — the suite died on its own
// cleanup line, after every check had already passed. Same shape as the loop
// above it, which already gets this right.
if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
else delete globalThis.navigator;
Object.assign(globalThis, realTimers);

const { createAuthController, GOOGLE_CLIENT_ID, signedInLanding } = mod;

test('importing the module touches no browser global, timer or fetch', () => {
  assert.deepEqual(importTouched, []);
});

test('constructing a controller is inert, even with no dependencies at all', () => {
  assert.deepEqual(constructTouched, []);
  assert.equal(typeof bare.initAuthUi, 'function');
});

test('the controller exposes exactly its intended surface', () => {
  assert.deepEqual(Object.keys(bare).sort(), [
    'accountReady', 'closeAuthPop', 'demoAccount', 'getAccount', 'initAuthUi',
    'onAccountChange', 'openAuthPop', 'renderAccount', 'requireReal',
    'setAccount', 'showAuthPop', 'signOut',
  ]);
  assert.ok(bare.accountReady instanceof Promise, 'accountReady is a promise');
  for (const [k, v] of Object.entries(bare)) {
    if (k === 'accountReady') continue;
    assert.equal(typeof v, 'function', `${k} should be a function`);
  }
  // nothing writable leaks out
  assert.equal('account' in bare, false, 'no writable account is exposed');
  assert.equal('setAccountState' in bare, false);
});

test('the Google client id is the published browser client id', () => {
  assert.match(GOOGLE_CLIENT_ID, /\.apps\.googleusercontent\.com$/);
});

test('the signed-in home is Studio for artists and Explore for everyone else', () => {
  assert.equal(signedInLanding({ roles: ['artist'] }), 'studio');
  assert.equal(signedInLanding({ roles: ['buyer'] }), 'gallery');
  assert.equal(signedInLanding(null), 'gallery');
});

// --- a stub browser ---------------------------------------------------------

function makeDom() {
  const els = new Map();
  const make = (id) => {
    const handlers = {};
    const attributes = new Map();
    return {
      id, hidden: false, textContent: '', value: '', disabled: false, checked: false,
      style: {}, dataset: {},
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
        contains(c) { return this._s.has(c); },
        toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); },
      },
      focus() { this.focused = true; },
      setAttribute(name, value) { attributes.set(name, String(value)); },
      removeAttribute(name) { attributes.delete(name); },
      hasAttribute(name) { return attributes.has(name); },
      querySelectorAll() { return []; },
      addEventListener(type, fn) { (handlers[type] ||= []).push(fn); },
      click() { for (const fn of handlers.click || []) fn({}); },
      _fire(type, ev = {}) { return Promise.all((handlers[type] || []).map((fn) => fn(ev))); },
      _handlers: handlers,
    };
  };
  const $ = (id) => {
    if (!els.has(id)) els.set(id, make(id));
    return els.get(id);
  };
  return { $, els, make };
}

function makeEnv(options = {}) {
  const dom = makeDom();
  const session = new Map(Object.entries(options.session || {}));
  const local = new Map(Object.entries(options.local || {}));
  const env = {
    dom, fetches: [], timers: [], rafs: [], calls: [],
    session, local,
    hdrSyncs: [],
  };
  const store = (map) => ({
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  });
  env.sessionStorage = store(session);
  env.localStorage = store(local);
  env.document = {
    documentElement: dom.make('html'),
    body: { classList: dom.make('body').classList },
    querySelector: () => dom.make('sh-text'),
    querySelectorAll: () => [dom.make('t1'), dom.make('t2')],
  };
  env.window = {
    ajwHdr: options.ajwHdr === false ? undefined
      : { sync: (a, d) => env.hdrSyncs.push([a, d]) },
    google: options.google === false ? undefined : {
      accounts: { id: {
        initialize: (cfg) => { env.gsiInit = cfg; },
        renderButton: (...a) => { env.gsiRendered = a; },
      } },
    },
  };
  env.location = { search: options.search ?? '', hostname: options.hostname ?? 'ajiw.ai' };
  env.fetch = (url, init) => {
    const call = { url, init, body: init?.body ? JSON.parse(init.body) : undefined };
    env.fetches.push(call);
    const responder = options.respond || (() => ({ ok: true, json: { user: null } }));
    const r = responder(call, env);
    if (r instanceof Error) return Promise.reject(r);
    return Promise.resolve({
      ok: r.ok ?? true, status: r.status ?? (r.ok === false ? 500 : 200),
      json: async () => (typeof r.json === 'function' ? r.json() : r.json),
    });
  };
  env.setTimeout = (fn, ms) => { env.timers.push({ fn, ms, live: true }); return env.timers.length; };
  env.clearTimeout = (id) => { if (env.timers[id - 1]) env.timers[id - 1].live = false; };
  env.requestAnimationFrame = (fn) => { env.rafs.push(fn); return env.rafs.length; };
  env.runTimers = () => { for (const t of env.timers) if (t.live) { t.live = false; t.fn(); } };
  env.runRafs = () => { const q = env.rafs.splice(0); for (const fn of q) fn(); };
  return env;
}

const ENV_NAMES = ['window', 'document', 'localStorage', 'sessionStorage', 'location',
  'fetch', 'setTimeout', 'clearTimeout', 'requestAnimationFrame'];

async function withEnv(options, fn) {
  const env = makeEnv(options);
  const prior = new Map(ENV_NAMES.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)]));
  for (const n of ENV_NAMES) {
    Object.defineProperty(globalThis, n, { configurable: true, writable: true, value: env[n] });
  }
  try { return await fn(env); }
  finally {
    for (const n of ENV_NAMES) {
      const d = prior.get(n);
      if (d) Object.defineProperty(globalThis, n, d); else delete globalThis[n];
    }
  }
}

// deps: every injected dependency records that it was called
function makeDeps(env) {
  const calls = env.calls;
  const spy = (name) => (...args) => { calls.push([name, ...args]); };
  return {
    $: env.dom.$,
    switchTab: spy('switchTab'),
    startWizard: spy('startWizard'),
    maybeStartWelcomeTour: spy('maybeStartWelcomeTour'),
    likedSet: new Set(),
    loadLikes: async () => { calls.push(['loadLikes']); },
    adoptMediumSel: () => { calls.push(['adoptMediumSel']); return false; },
    renderExplore: spy('renderExplore'),
    renderGallery: spy('renderGallery'),
    adoptPins: spy('adoptPins'),
    loadNotifications: spy('loadNotifications'),
    renderSavedRooms: spy('renderSavedRooms'),
    loadConnect: spy('loadConnect'),
    openArtistView: spy('openArtistView'),
    onAdminSession: spy('onAdminSession'),
    state: { catalog: [] },
    pendingReturns: { studio: false, orders: false },
  };
}
const named = (env, name) => env.calls.filter((c) => c[0] === name);
const settle = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

const ARTIST = { id: 'u1', name: 'Real Artist', email: 'a@b.c', roles: ['artist'], termsAt: 1, isAdmin: false };
const NEWBIE = { id: 'u2', name: 'New', email: 'n@b.c', roles: [], termsAt: 1 };
const ADMIN = { ...ARTIST, id: 'admin-1', email: 'admin@ajiw.ai', isAdmin: true };

await asyncTest('a public invitation waits for the introduction without losing its code', () => withEnv({
  search: '?invite=ajw-intro',
}, async (env) => {
  env.dom.$('auth-pop').hidden = true;
  let openings = 0;
  const auth = createAuthController({ ...makeDeps(env), deferLinkedInvite: true,
    beforeAuthOpen: () => { openings++; } });
  auth.initAuthUi();
  await auth.accountReady;
  assert.equal(env.dom.$('auth-pop').hidden, true);
  assert.equal(openings, 0);
  assert.equal(env.session.get('ajw_invite'), 'AJW-INTRO');
  auth.openAuthPop();
  assert.equal(openings, 1);
  assert.equal(env.dom.$('auth-pop').hidden, false);
  assert.equal(env.dom.$('invite-input').value, 'AJW-INTRO');
}));

await asyncTest('memory-only arrival resolves account readiness when storage is blocked', () => withEnv({}, async (env) => {
  env.window.ajwInviteArrival = { code: 'AJW-MEMORY' };
  for (const key of ['getItem', 'setItem', 'removeItem']) {
    env.sessionStorage[key] = () => { throw new Error('Storage blocked'); };
  }
  const auth = createAuthController({ ...makeDeps(env), deferLinkedInvite: true });
  auth.initAuthUi();
  await auth.accountReady;
  assert.equal(auth.getAccount(), null);
  auth.openAuthPop();
  assert.equal(env.dom.$('invite-input').value, 'AJW-MEMORY');
}));

await asyncTest('an authenticated admin session is identified immediately', () => withEnv({
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: ADMIN } } : { ok: true, json: {} }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  assert.deepEqual(named(env, 'onAdminSession'), [['onAdminSession', ADMIN]]);
}));

// --- readiness and subscriptions -------------------------------------------

await asyncTest('account readiness resolves and subscribers get a consistent snapshot', () => withEnv({
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: ARTIST } } : { ok: true, json: {} }),
}, async (env) => {
  const deps = makeDeps(env);
  const auth = createAuthController(deps);
  const seen = [];
  auth.onAccountChange((a) => seen.push({ pushed: a, pulled: auth.getAccount() }));
  assert.equal(auth.getAccount(), null, 'no account before init');
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.equal(env.fetches[0].url, '/api/me');
  assert.equal(auth.getAccount().id, 'u1');
  assert.ok(seen.length >= 1, 'subscribers were notified');
  for (const s of seen) {
    assert.equal(s.pushed, s.pulled, 'the pushed snapshot equals what a pull returns at that moment');
  }
  assert.equal(seen[seen.length - 1].pushed.id, 'u1');
}));

await asyncTest('readiness resolves once, and still resolves when signed out or offline', async () => {
  await withEnv({ respond: () => ({ ok: true, json: { user: null } }) }, async (env) => {
    const auth = createAuthController(makeDeps(env));
    auth.initAuthUi();
    await auth.accountReady;
    const first = await auth.accountReady;
    const second = await auth.accountReady;
    assert.equal(first, second, 'the same settled promise every time');
    assert.equal(auth.getAccount(), null);
  });
  await withEnv({ respond: () => new Error('offline') }, async (env) => {
    const auth = createAuthController(makeDeps(env));
    auth.initAuthUi();
    await auth.accountReady;              // must not hang when /api/me throws
    assert.equal(auth.getAccount(), null);
  });
  await withEnv({ respond: () => ({ ok: false, status: 500, json: {} }) }, async (env) => {
    const auth = createAuthController(makeDeps(env));
    auth.initAuthUi();
    await auth.accountReady;
    assert.equal(auth.getAccount(), null);
  });
});

await asyncTest('unsubscribing stops delivery', () => withEnv({}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  let n = 0;
  const off = auth.onAccountChange(() => { n += 1; });
  auth.setAccount(ARTIST);
  assert.equal(n, 1);
  off();
  auth.setAccount(null);
  assert.equal(n, 1, 'no delivery after unsubscribe');
}));

// --- endpoints and payloads -------------------------------------------------

await asyncTest('Google sign-in posts the credential and the invite code', () => withEnv({
  session: { ajw_invite: 'CODE1' },
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: null } }
    : { ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const deps = makeDeps(env);
  const auth = createAuthController(deps);
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.deepEqual(env.gsiInit.client_id, GOOGLE_CLIENT_ID, 'GSI initialised with the client id');
  await env.gsiInit.callback({ credential: 'TOKEN' });
  await settle();
  const google = env.fetches.find((f) => f.url === '/api/auth/google');
  assert.ok(google, 'posted to /api/auth/google');
  assert.equal(google.init.method, 'POST');
  assert.deepEqual(google.body, { credential: 'TOKEN', inviteCode: 'CODE1' });
  assert.equal(auth.getAccount().id, 'u1');
}));

await asyncTest('email sign-in sends then verifies a six-digit code', () => withEnv({
  respond: (c) => {
    if (c.url === '/api/me') return { ok: true, json: { user: null } };
    if (c.body.step === 'send') return { ok: true, json: { } };
    return { ok: true, json: { user: ARTIST } };
  },
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  $('email-input').value = ' artist@example.com ';
  await $('email-go')._fire('click');
  await settle();
  const send = env.fetches.find((f) => f.url === '/api/auth/email');
  assert.deepEqual(send.body, { step: 'send', email: 'artist@example.com', inviteCode: '' });
  assert.equal($('email-step-send').hidden, true, 'moved on to the verify step');
  assert.equal($('email-step-verify').hidden, false);
  assert.equal($('email-options').open, true, 'verification is revealed even if email was collapsed');
  assert.match($('email-sent-note').textContent, /6-digit code to artist@example\.com/);

  $('email-code').value = '123456';
  await $('email-verify')._fire('click');
  await settle();
  const verify = env.fetches.filter((f) => f.url === '/api/auth/email')[1];
  assert.deepEqual(verify.body, {
    step: 'verify', email: 'artist@example.com', code: '123456', inviteCode: '',
  });
  assert.equal(auth.getAccount().id, 'u1');
}));

await asyncTest('a dev-mode code is shown instead of a mail promise', () => withEnv({
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: null } }
    : { ok: true, json: { devCode: '424242' } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  $('email-input').value = 'dev@example.com';
  await $('email-go')._fire('click');
  await settle();
  assert.equal($('email-sent-note').textContent, 'dev mode: your code is 424242');
}));

await asyncTest('local development sign-in posts devEmail and nothing else', () => withEnv({
  hostname: 'localhost',
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: null } }
    : { ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  $('invite-input').value = 'sasen@example.com';
  await $('invite-go')._fire('click');
  await settle();
  const dev = env.fetches.find((f) => f.url === '/api/auth/google' && f.body.devEmail);
  assert.deepEqual(dev.body, { devEmail: 'sasen@example.com' }, 'no credential, no invite code');
  assert.equal(auth.getAccount().id, 'u1');
  assert.equal(env.session.has('ajw_invite'), false, 'an email is not stored as an invite code');
}));

await asyncTest('an email in the invite box on the live site is treated as an invite code', () => withEnv({
  hostname: 'ajiw.ai',
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  $('invite-input').value = 'someone@example.com';
  await $('invite-go')._fire('click');
  await settle();
  assert.equal(env.fetches.filter((f) => f.url === '/api/auth/google').length, 0,
    'no dev login off localhost');
  assert.equal(env.session.get('ajw_invite'), 'SOMEONE@EXAMPLE.COM');
}));

await asyncTest('demo entry needs no network and opens the demo storefront', () => withEnv({
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const deps = makeDeps(env);
  const auth = createAuthController(deps);
  auth.initAuthUi();
  await auth.accountReady;
  const before = env.fetches.length;
  await env.dom.$('demo-view-btn')._fire('click');
  assert.equal(env.fetches.length, before, 'entering the demo makes no request');
  const acct = auth.getAccount();
  assert.equal(acct.demo, true);
  assert.equal(acct.id, 'demo-vangogh');
  assert.equal(env.session.get('ajw_demo'), '1');
  assert.ok(deps.likedSet.size > 0, 'the demo arrives with its likes');
  assert.deepEqual(named(env, 'openArtistView')[0], ['openArtistView', 'demo-vangogh']);
}));

await asyncTest('a stored demo session is restored without reopening the storefront', () => withEnv({
  session: { ajw_demo: '1' }, search: '?tab=studio',
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.equal(auth.getAccount().demo, true);
  assert.equal(named(env, 'openArtistView').length, 0, 'a restore does not re-enter the room');
  assert.deepEqual(named(env, 'switchTab')[0], ['switchTab', 'studio'], 'the asked-for tab re-renders');
}));

await asyncTest('sign-out clears the account, notifies, and ends the server session', () => withEnv({
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: ARTIST } } : { ok: true, json: {} }),
}, async (env) => {
  const deps = makeDeps(env);
  const auth = createAuthController(deps);
  const seen = [];
  auth.onAccountChange((a) => seen.push(a));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.equal(auth.getAccount().id, 'u1');
  deps.likedSet.add('x');
  await auth.signOut();
  await settle();
  assert.equal(auth.getAccount(), null, 'account cleared');
  assert.equal(seen[seen.length - 1], null, 'consumers were told');
  assert.ok(env.fetches.some((f) => f.url === '/api/auth/logout' && f.init.method === 'POST'));
  assert.equal(deps.likedSet.size, 0, 'likes cleared');
  assert.deepEqual(named(env, 'switchTab').pop(), ['switchTab', 'match']);
}));

await asyncTest('signing out of the demo is local and tells no server', () => withEnv({
  session: { ajw_demo: '1' },
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  const before = env.fetches.length;
  await auth.signOut();
  assert.equal(auth.getAccount(), null);
  assert.equal(env.fetches.length, before, 'no logout request for a demo session');
  assert.equal(env.session.has('ajw_demo'), false, 'the demo session is forgotten');
}));

// --- failure, retry, and invite states --------------------------------------

await asyncTest('a failed Google exchange is retryable and publishes no account', () => withEnv({
  respond: (c, env2) => {
    if (c.url === '/api/me') return { ok: true, json: { user: null } };
    return env2.failNext === false
      ? { ok: true, json: { user: ARTIST } }
      : { ok: false, status: 503, json: { message: 'server having a moment' } };
  },
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  const seen = [];
  auth.onAccountChange((a) => seen.push(a));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  await env.gsiInit.callback({ credential: 'BAD' });
  await settle();
  assert.equal(auth.getAccount(), null, 'a failed sign-in must not publish an account');
  assert.equal(seen.filter(Boolean).length, 0, 'no false signed-in signal reached consumers');
  assert.equal($('invite-error').textContent, 'server having a moment');

  env.failNext = false;                     // the same button works on a retry
  await env.gsiInit.callback({ credential: 'GOOD' });
  await settle();
  assert.equal(auth.getAccount().id, 'u1', 'the retry succeeds');
  assert.equal($('invite-error').textContent, '', 'the error clears on success');
}));

await asyncTest('an unreachable server explains itself and stays retryable', () => withEnv({
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: null } } : new Error('offline')),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  await env.gsiInit.callback({ credential: 'T' });
  await settle();
  assert.match(env.dom.$('invite-error').textContent, /could not reach ajiwai/);
  assert.equal(auth.getAccount(), null);
}));

await asyncTest('invite_required clears the code, re-opens the gate, and keeps the buttons', () => withEnv({
  session: { ajw_invite: 'STALE' },
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: null } }
    : { ok: false, status: 403, json: { error: 'invite_required', message: 'that code didn’t work' } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  await env.gsiInit.callback({ credential: 'T' });
  await settle();
  assert.equal(env.session.has('ajw_invite'), false, 'the bad code is forgotten');
  assert.equal($('invite-error').textContent, 'that code didn’t work');
  assert.equal($('invite-ok').hidden, true, 'the applied-code note is withdrawn');
  assert.equal($('invite-ok').textContent, '');
  assert.equal($('gsi-button').style.display, 'flex', 'the Google button stays available');
  assert.equal($('email-alt').hidden, false, 'the email path stays available');
  assert.equal($('invite-input').focused, true, 'the cursor lands in the code field');
  assert.equal($('invite-options').open, true, 'the rejected code field is expanded before focus');
  assert.equal(auth.getAccount(), null);
}));

await asyncTest('applying an invite code confirms it without echoing the credential and keeps both sign-in paths open', () => withEnv({
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  $('invite-input').value = 'abc123';
  await $('invite-go')._fire('click');
  await settle();
  assert.equal(env.session.get('ajw_invite'), 'ABC123', 'stored upper-cased');
  assert.equal($('invite-ok').hidden, false);
  assert.equal($('invite-ok').textContent, 'Your invitation is ready. Sign in to continue.');
  assert.equal($('gsi-button').style.display, 'flex');
  assert.equal($('email-alt').hidden, false);
}));

await asyncTest('an invitation link applies its code and opens sign-in without persisting it in the URL', () => withEnv({
  search: '?tab=gallery&invite=ajw-linked',
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  assert.equal(env.session.get('ajw_invite'), 'AJW-LINKED');
  assert.equal(env.dom.$('invite-input').value, 'AJW-LINKED');
  assert.equal(env.dom.$('invite-ok').textContent, 'Your invitation is ready. Sign in to continue.');
  assert.equal(env.dom.$('auth-pop').hidden, false);
  await auth.accountReady;
}));

await asyncTest('scanning while already signed in opens Studio without another login or consuming the invitation', () => withEnv({
  search: '?invite=AJW-UNUSED',
  respond: () => ({ ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  env.runRafs();
  env.runTimers();
  assert.equal(env.dom.$('auth-pop').hidden, true);
  assert.equal(env.session.has('ajw_invite'), false);
  assert.ok(named(env, 'switchTab').some(([, tab]) => tab === 'studio'));
  assert.equal(env.fetches.filter((c) => c.url.startsWith('/api/auth/')).length, 0);
}));

await asyncTest('new-format setup resumes before terms or tour even when a role was already saved', () => withEnv({
  respond: () => ({ ok: true, json: { user: { ...ARTIST, termsAt: null,
    prefs: { onboarding: { version: 1, nameSaved: true } } } } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.deepEqual(named(env, 'startWizard'), [['startWizard', 'join']]);
}));

await asyncTest('email network failures preserve the address and restore the send control', () => withEnv({
  respond: (c) => c.url === '/api/me' ? { json: { user: null } } : new Error('offline'),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  env.dom.$('email-input').value = 'artist@example.test';
  await env.dom.$('email-go')._fire('click');
  assert.equal(env.dom.$('email-input').value, 'artist@example.test');
  assert.equal(env.dom.$('email-go').disabled, false);
  assert.match(env.dom.$('email-error').textContent, /Check your connection/);
}));

await asyncTest('a failed email code keeps the verify step open for another try', () => withEnv({
  respond: (c) => {
    if (c.url === '/api/me') return { ok: true, json: { user: null } };
    if (c.body.step === 'send') return { ok: true, json: {} };
    return { ok: false, status: 400, json: { message: 'that code didn’t work' } };
  },
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  $('email-input').value = 'a@b.c';
  await $('email-go')._fire('click');
  await settle();
  $('email-code').value = '000000';
  await $('email-verify')._fire('click');
  await settle();
  assert.equal($('email-error').textContent, 'that code didn’t work');
  assert.equal($('email-step-verify').hidden, false, 'still on the verify step');
  assert.equal($('email-verify').disabled, false, 'the button is usable again');
  assert.equal(auth.getAccount(), null);
}));

// --- the modal --------------------------------------------------------------

await asyncTest('closing and reopening during the fade cannot leave the card hidden', () => withEnv({
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;

  auth.openAuthPop();
  env.runRafs();
  assert.equal($('auth-pop').hidden, false);
  assert.equal($('auth-pop').classList.contains('open'), true);

  auth.closeAuthPop();                       // starts the 200ms fade
  auth.showAuthPop();                        // reopened before it lands
  env.runRafs();
  env.runTimers();                           // the stale hide must have been cancelled
  assert.equal($('auth-pop').hidden, false, 'the reopened card must still be visible');
  assert.equal($('auth-pop').classList.contains('open'), true);
  assert.equal(env.document.body.classList.contains('modal-open'), true);

  auth.closeAuthPop();                       // a close with no reopen still hides
  env.runTimers();
  assert.equal($('auth-pop').hidden, true);
  assert.equal($('wizard').hidden, true);
  assert.equal(env.document.body.classList.contains('modal-open'), false);
}));

await asyncTest('opening for a signed-in account with no role goes straight to onboarding', () => withEnv({
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  auth.setAccount(NEWBIE);
  auth.openAuthPop();
  assert.equal($('auth-signin').hidden, true, 'the sign-in half is put away');
  assert.deepEqual(named(env, 'startWizard').pop(), ['startWizard', 'onboard']);
}));

// --- onboarding hand-off ----------------------------------------------------

await asyncTest('a brand-new account enters onboarding instead of closing the card', () => withEnv({
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: null } }
    : { ok: true, json: { user: NEWBIE } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  auth.openAuthPop();
  env.runRafs();
  await env.gsiInit.callback({ credential: 'T' });
  await settle();
  assert.equal(auth.getAccount().id, 'u2');
  assert.equal($('auth-signin').hidden, true);
  assert.deepEqual(named(env, 'startWizard').pop(), ['startWizard', 'onboard']);
  env.runTimers();
  assert.equal($('auth-pop').hidden, false, 'the card stays up for the wizard');
}));

await asyncTest('an account that has a role closes the card and loads its likes', () => withEnv({
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: null } }
    : { ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  auth.openAuthPop();
  env.runRafs();
  await env.gsiInit.callback({ credential: 'T' });
  await settle();
  env.runTimers();
  assert.equal($('auth-pop').hidden, true, 'the card closes behind them');
  assert.equal(named(env, 'loadLikes').length >= 1, true);
  assert.deepEqual(named(env, 'startWizard'), [], 'no wizard for an established account');
  assert.deepEqual(named(env, 'maybeStartWelcomeTour').pop(),
    ['maybeStartWelcomeTour', { afterModal: true }]);
}));

await asyncTest('header sign-in reveals an established artist directly in Studio', () => withEnv({
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: null } }
    : { ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  await $('signin-btn')._fire('click');
  env.runRafs();
  await env.gsiInit.callback({ credential: 'T' });
  await settle();
  assert.deepEqual(named(env, 'switchTab'), [['switchTab', 'studio']]);
}));

await asyncTest('dismissing header sign-in does not hijack a later contextual sign-in', () => withEnv({
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: null } }
    : { ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  await $('signin-btn')._fire('click');
  auth.closeAuthPop();
  env.runTimers();
  auth.openAuthPop();
  env.runRafs();
  await env.gsiInit.callback({ credential: 'T' });
  await settle();
  assert.deepEqual(named(env, 'switchTab'), []);
}));

await asyncTest('a newly invited buyer agrees to terms before the welcome tour', () => withEnv({
  respond: (c) => (c.url === '/api/me' ? { ok: true, json: { user: null } }
    : { ok: true, json: { user: { ...ARTIST, id: 'buyer-new', roles: ['buyer'], termsAt: null } } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  auth.openAuthPop();
  env.runRafs();
  await env.gsiInit.callback({ credential: 'T' });
  await settle();
  assert.deepEqual(named(env, 'startWizard').pop(), ['startWizard', 'terms']);
  assert.deepEqual(named(env, 'maybeStartWelcomeTour'), [],
    'the tour cannot cover the required terms gate');
}));

await asyncTest('an account that never agreed to the terms is asked once at load', () => withEnv({
  respond: () => ({ ok: true, json: { user: { ...ARTIST, termsAt: null } } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.deepEqual(named(env, 'startWizard')[0], ['startWizard', 'terms']);
}));

await asyncTest('the demo is never asked to agree to anything', () => withEnv({
  session: { ajw_demo: '1' },
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.deepEqual(named(env, 'startWizard'), []);
}));

// --- deep-return hand-off ---------------------------------------------------

await asyncTest('an artist Stripe return opens Studio and consumes only that flag', () => withEnv({
  respond: () => ({ ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const deps = makeDeps(env);
  deps.pendingReturns.studio = true;
  const auth = createAuthController(deps);
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.deepEqual(named(env, 'switchTab'), [['switchTab', 'studio']]);
  assert.equal(deps.pendingReturns.studio, false, 'the handled Studio return is consumed');
  assert.equal(deps.pendingReturns.orders, false, 'the unrelated Orders flag is untouched');
}));

await asyncTest('a non-artist cannot consume a pending Studio return', () => withEnv({
  respond: () => ({
    ok: true,
    json: { user: { id: 'buyer-1', name: 'Buyer', email: 'buyer@b.c', roles: ['buyer'], termsAt: 1 } },
  }),
}, async (env) => {
  const deps = makeDeps(env);
  deps.pendingReturns.studio = true;
  const auth = createAuthController(deps);
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.deepEqual(named(env, 'switchTab'), [['switchTab', 'gallery']],
    'a buyer gets Explore rather than the artist Studio');
  assert.equal(deps.pendingReturns.studio, true, 'the unhandled return remains pending');
}));

await asyncTest('an explicit signed-in destination wins over the default home', () => withEnv({
  search: '?tab=orders',
  respond: () => ({ ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.deepEqual(named(env, 'switchTab'), []);
}));

await asyncTest('the public homepage stays home when its existing session resolves', () => withEnv({
  respond: () => ({ ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const deps = { ...makeDeps(env), landSignedInAccount: false };
  const auth = createAuthController(deps);
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.deepEqual(named(env, 'switchTab'), [],
    'resolving a session is not a request to leave the homepage');
}));

await asyncTest('a signed-in checkout return opens Orders and consumes its flag', () => withEnv({
  respond: () => ({
    ok: true,
    json: { user: { id: 'buyer-1', name: 'Buyer', email: 'buyer@b.c', roles: ['buyer'], termsAt: 1 } },
  }),
}, async (env) => {
  const deps = makeDeps(env);
  deps.pendingReturns.orders = true;
  const auth = createAuthController(deps);
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.deepEqual(named(env, 'switchTab'), [['switchTab', 'orders']]);
  assert.equal(deps.pendingReturns.orders, false, 'the handled Orders return is consumed');
  assert.equal(deps.pendingReturns.studio, false, 'the unrelated Studio flag is untouched');
}));

await asyncTest('when both returns are pending Studio runs first and Orders wins', () => withEnv({
  respond: () => ({ ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const deps = makeDeps(env);
  deps.pendingReturns.studio = true;
  deps.pendingReturns.orders = true;
  const auth = createAuthController(deps);
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.deepEqual(named(env, 'switchTab'), [
    ['switchTab', 'studio'],
    ['switchTab', 'orders'],
  ], 'the pre-extraction ordering leaves Orders as the final destination');
  assert.equal(deps.pendingReturns.studio, false);
  assert.equal(deps.pendingReturns.orders, false);
}));

// --- account rules the server owns -----------------------------------------

await asyncTest('an admin flag survives a profile response that omits it', () => withEnv({}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.setAccount({ id: 'u1', roles: ['artist'], isAdmin: true });
  assert.equal(auth.getAccount().isAdmin, true);
  auth.setAccount({ id: 'u1', roles: ['artist'] });          // a plain profile shape
  assert.equal(auth.getAccount().isAdmin, true, 'not silently demoted');
  auth.setAccount({ id: 'u2', roles: ['buyer'] });           // a different person
  assert.equal(auth.getAccount().isAdmin, undefined, 'and not inherited by someone else');
}));

await asyncTest('requireReal sends the demo to sign in and lets a real account through', () => withEnv({
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  auth.setAccount(ARTIST);
  assert.equal(auth.requireReal(), true);
  await env.dom.$('demo-view-btn')._fire('click');
  assert.equal(auth.requireReal(), false, 'the demo cannot act for real');
  env.runRafs();
  assert.equal(env.dom.$('auth-pop').hidden, false, 'and is shown the way in');
}));

await asyncTest('signing in for real forgets the demo session', () => withEnv({
  session: { ajw_demo: '1', ajw_demo_studio: '1' },
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  auth.setAccount(ARTIST);
  assert.equal(env.session.has('ajw_demo'), false);
  assert.equal(env.session.has('ajw_demo_studio'), false);
}));

await asyncTest('the header row is painted from the account, not guessed', () => withEnv({
  respond: () => ({ ok: true, json: { user: ARTIST } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  await settle();
  assert.equal($('signin-btn').hidden, true);
  assert.equal($('studio-btn').hidden, false, 'an artist gets the Studio');
  assert.equal($('admin-btn').hidden, true, 'a non-admin gets no backstage');
  assert.equal($('settings-btn').hidden, true, 'artists find settings in the Studio');
  assert.equal($('account-name').textContent, 'Real Artist');
  assert.ok(env.hdrSyncs.length >= 1, 'the pre-paint header cache is kept current');
}));

await asyncTest('deferred artist setup stays visible and opens the remaining wizard', () => withEnv({
  respond: () => ({ ok: true, json: { user: null } }),
}, async (env) => {
  const { $ } = env.dom;
  const auth = createAuthController(makeDeps(env));
  auth.initAuthUi();
  await auth.accountReady;
  auth.setAccount({
    ...ARTIST,
    prefs: { profileSetup: { deferredAt: 42, completedAt: null } },
  });
  auth.renderAccount();
  assert.equal($('profile-setup-reminder').hidden, false,
    'the strip remains visible while artist setup is deferred');
  $('profile-setup-reminder').click();
  assert.deepEqual(named(env, 'startWizard').at(-1), ['startWizard', 'finish-profile']);

  auth.setAccount({
    ...ARTIST,
    prefs: { profileSetup: { deferredAt: 42, completedAt: 84 } },
  });
  auth.renderAccount();
  assert.equal($('profile-setup-reminder').hidden, true,
    'completion removes the persistent reminder');

  auth.setAccount({ ...ARTIST, demo: true,
    prefs: { profileSetup: { deferredAt: 42, completedAt: null } } });
  auth.renderAccount();
  assert.equal($('profile-setup-reminder').hidden, true, 'the demo never receives the reminder');
}));

console.log('auth controller OK');
