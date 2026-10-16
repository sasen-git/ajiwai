// First-party analytics: pure classifiers, the controller's public surface,
// batching, and the independent owner-recording preference.
import assert from 'node:assert/strict';

const test = (name, fn) => {
  try {
    fn();
    console.log(`  PASS ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}`);
    throw error;
  }
};

const asyncTest = async (name, fn) => {
  try {
    await fn();
    console.log(`  PASS ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}`);
    throw error;
  }
};

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15'
  + ' (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36'
  + ' (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const IPAD_UA = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15'
  + ' (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
  + ' (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
  + ' (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// --- no browser may be touched before init() --------------------------------
// The traps go in before the import and are proven to fire first, so this file
// cannot pass by quietly watching nothing.
const touched = [];
const BROWSER_GLOBALS = ['window', 'document', 'localStorage'];
const savedGlobals = new Map();
for (const name of BROWSER_GLOBALS) {
  savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get() { touched.push(name); throw new Error(`analytics read ${name} before init()`); },
  });
}
const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  get() { touched.push('navigator'); throw new Error('analytics read navigator before init()'); },
});
const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
const realSetInterval = globalThis.setInterval;
globalThis.fetch = (...a) => { touched.push('fetch'); throw new Error('analytics fetched before init()'); };
globalThis.setTimeout = (...a) => { touched.push('setTimeout'); throw new Error('analytics timed out before init()'); };
globalThis.setInterval = (...a) => { touched.push('setInterval'); throw new Error('analytics polled before init()'); };

{ // positive control
  let fired = false;
  try { void globalThis.navigator; } catch { fired = true; }
  assert.equal(fired, true, 'global trap did not fire — this test cannot detect anything');
  assert.deepEqual(touched, ['navigator']);
  touched.length = 0;
}

const analyticsModule = await import('../js/analytics-controller.js');
const importTouched = [...touched];
// constructing one must be inert too: only init() is allowed to reach out
const probe = analyticsModule.createAnalyticsController();
const constructTouched = [...touched];

for (const [name, descriptor] of savedGlobals) {
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else delete globalThis[name];
}
// Node 21 made `navigator` a global; on Node 20 there is no own descriptor to
// save, so `savedNavigator` is undefined and handing that to defineProperty
// throws "Property description must be an object" — the whole suite died on
// its own cleanup line, after every check had already passed. Same shape as the
// loop above it, which already gets this right.
if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
else delete globalThis.navigator;
globalThis.fetch = realFetch;
globalThis.setTimeout = realSetTimeout;
globalThis.setInterval = realSetInterval;

const {
  analyticsEventLabel, createAnalyticsController, isMobileDevice, clickLabel,
  MOBILE_QUERY, MAX_CLICK_LABEL,
} = analyticsModule;
const { analyticsVisibilityClause, orderAnalyticsVisitors } = await import('../functions/api/analytics.js');
const { shouldSkipOwnVisit } = await import('../functions/api/track.js');

test('importing the module touches no browser global, timer, or fetch', () => {
  assert.deepEqual(importTouched, []);
});

test('creating a controller touches nothing either — only init() reaches out', () => {
  assert.deepEqual(constructTouched, []);
  assert.equal(typeof probe.init, 'function');
});

// --- public surface ---------------------------------------------------------

test('the controller exposes exactly the seven shell methods', () => {
  const controller = createAnalyticsController();
  assert.deepEqual(Object.keys(controller).sort(), [
    'claimOwnSession', 'init', 'mobile', 'page', 'setTrackingOwn', 'tab', 'trackingOwn',
  ]);
  for (const [name, value] of Object.entries(controller)) {
    assert.equal(typeof value, 'function', `${name} should be a function`);
  }
});

test('opaque Google overlay ids become one readable analytics label', () => {
  const element = (id) => ({ id, getAttribute: () => '', dataset: {}, textContent: '', tagName: 'DIV' });
  assert.equal(clickLabel(element('gsi_846082_979117-overlay')), 'Google sign-in prompt');
  assert.equal(clickLabel(element('gsi_123-button')), 'Google sign-in');
  assert.equal(analyticsEventLabel('gsi_846082_979117-overlay'), 'Google sign-in prompt',
    'old events already stored get the same readable label');
});

test('a returning visitor moves to the top without splitting their sessions', () => {
  const ordered = orderAnalyticsVisitors([
    {
      visitor: 'newer-first-seen', lastSeen: 300,
      visits: [{ session: 'one', start: 300, end: 300 }],
    },
    {
      visitor: 'returned', lastSeen: 500,
      visits: [
        { session: 'older', start: 100, end: 150 },
        { session: 'latest', start: 450, end: 500 },
      ],
    },
  ]);
  assert.deepEqual(ordered.map((visitor) => visitor.visitor), ['returned', 'newer-first-seen']);
  assert.equal(ordered[0].visits.length, 2, 'both sessions remain inside one visitor card');
  assert.deepEqual(ordered[0].visits.map((visit) => visit.session), ['latest', 'older']);
});

test('bot and owner visibility are independent filters', () => {
  assert.match(analyticsVisibilityClause({ showBots: true }), /own_visitors/);
  assert.doesNotMatch(analyticsVisibilityClause({ showBots: true }), /bot = 0/);
  assert.match(analyticsVisibilityClause({ showBots: false }), /bot = 0/);
  assert.match(analyticsVisibilityClause({ showBots: false }), /own_visitors/);
  assert.doesNotMatch(analyticsVisibilityClause({ showBots: false, ownFilter: false }), /own_visitors/);
  assert.match(analyticsVisibilityClause({ showBots: false, ownFilter: false }), /bot = 0/);
  assert.equal(analyticsVisibilityClause({ showBots: true, ownFilter: false }), '');
});

test('owner collection is skipped by default and allowed only by explicit opt-in', () => {
  assert.equal(shouldSkipOwnVisit({ isOwn: true }), true);
  assert.equal(shouldSkipOwnVisit({ isOwn: true, trackOwn: true }), false);
  assert.equal(shouldSkipOwnVisit({ isOwn: false }), false);
});

// --- pure: device classification -------------------------------------------

test('phone user agents classify as mobile whatever the viewport says', () => {
  for (const userAgent of [IPHONE_UA, ANDROID_UA, IPAD_UA]) {
    assert.equal(isMobileDevice({ userAgent, innerWidth: 1440 }), true, userAgent.slice(0, 40));
  }
});

test('desktop user agents on a wide viewport classify as desktop', () => {
  for (const userAgent of [MAC_UA, WINDOWS_UA]) {
    assert.equal(isMobileDevice({
      userAgent,
      innerWidth: 1440,
      matchMedia: () => ({ matches: false }),
    }), false, userAgent.slice(0, 40));
  }
});

test('a matching media query makes a desktop browser mobile', () => {
  const asked = [];
  const matchMedia = (query) => { asked.push(query); return { matches: true }; };
  assert.equal(isMobileDevice({ userAgent: MAC_UA, matchMedia, innerWidth: 1440 }), true);
  assert.deepEqual(asked, [MOBILE_QUERY]);
  assert.equal(MOBILE_QUERY, '(max-width: 820px)');
});

test('a narrow viewport alone is enough, and 820 is the exclusive edge', () => {
  assert.equal(isMobileDevice({ userAgent: MAC_UA, innerWidth: 819 }), true);
  assert.equal(isMobileDevice({ userAgent: MAC_UA, innerWidth: 820 }), false);
});

test('with no signal at all it does not invent a phone', () => {
  assert.equal(isMobileDevice(), false);
  assert.equal(isMobileDevice({}), false);
});

// --- pure: click label normalisation ---------------------------------------

const element = ({ dataT = null, tab = null, id = '', text = '', tag = 'DIV' } = {}) => ({
  getAttribute: (name) => (name === 'data-t' ? dataT : null),
  dataset: tab ? { tab } : {},
  id,
  textContent: text,
  tagName: tag,
});

test('an explicit data-t wins over everything else', () => {
  assert.equal(clickLabel(element({
    dataT: 'buy', tab: 'gallery', id: 'buy-btn', text: 'Buy this work',
  })), 'buy');
});

test('a tab element is labelled by its tab name', () => {
  assert.equal(clickLabel(element({ tab: 'gallery', id: 'x', text: 'Explore' })), 'tab:gallery');
});

test('the id is used before the text, and the text before the tag name', () => {
  assert.equal(clickLabel(element({ id: 'save-btn', text: 'Save' })), 'save-btn');
  assert.equal(clickLabel(element({ text: 'Save' })), 'Save');
  assert.equal(clickLabel(element({ tag: 'BUTTON' })), 'button');
});

test('label text is trimmed and clipped to 40 characters', () => {
  assert.equal(MAX_CLICK_LABEL, 40);
  assert.equal(clickLabel(element({ text: '   Follow   ' })), 'Follow');
  const long = 'A very long button caption that nobody would ever want stored whole';
  const label = clickLabel(element({ text: long }));
  assert.equal(label.length, 40);
  assert.equal(label, long.slice(0, 40));
});

test('whitespace-only text falls through to the tag name', () => {
  assert.equal(clickLabel(element({ text: '   \n ', tag: 'A' })), 'a');
  assert.equal(clickLabel(null), '');
});

// --- a fake browser, so the moved behavior is actually exercised ------------

function makeEnv(options = {}) {
  const store = new Map(Object.entries(options.storage || {}));
  const listeners = { window: {}, document: {} };
  const env = {
    store, listeners, fetches: [], beacons: [], timeouts: [], intervals: [],
  };
  env.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  env.navigator = {
    userAgent: options.userAgent ?? MAC_UA,
    webdriver: options.webdriver ?? false,
  };
  if (options.sendBeacon) {
    env.navigator.sendBeacon = (...args) => { env.beacons.push(args); return true; };
  }
  env.document = {
    hidden: options.hidden ?? false,
    referrer: options.referrer ?? '',
    addEventListener: (type, handler) => { (listeners.document[type] ||= []).push(handler); },
  };
  env.window = {
    innerWidth: options.innerWidth ?? 1440,
    matchMedia: options.matchMedia ?? (() => ({ matches: false })),
    addEventListener: (type, handler) => { (listeners.window[type] ||= []).push(handler); },
  };
  env.location = { search: options.search ?? '', hash: '', pathname: options.pathname ?? '/app' };
  env.fetch = (url, init) => {
    const call = { url, init };
    env.fetches.push(call);
    return options.respond
      ? options.respond(call)
      : Promise.resolve({ ok: true, json: async () => ({ ok: 1 }) });
  };
  env.setTimeout = (fn, ms) => { env.timeouts.push({ fn, ms }); return env.timeouts.length; };
  env.setInterval = (fn, ms) => { env.intervals.push({ fn, ms }); return env.intervals.length; };
  return env;
}

const ENV_NAMES = ['window', 'document', 'navigator', 'localStorage', 'location',
  'fetch', 'setTimeout', 'setInterval'];

async function withBrowser(options, fn) {
  const env = makeEnv(options);
  const prior = new Map(ENV_NAMES.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)]));
  for (const name of ENV_NAMES) {
    Object.defineProperty(globalThis, name, {
      configurable: true, writable: true, enumerable: false, value: env[name],
    });
  }
  try {
    return await fn(env);
  } finally {
    for (const name of ENV_NAMES) {
      const descriptor = prior.get(name);
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

await asyncTest('onboarding milestones reject arbitrary or sensitive payloads', () => withBrowser({}, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  const emit = env.listeners.document['ajiwai:onboarding'][0];
  emit({ detail: 'First artwork published' });
  emit({ detail: 'AJW-PRIVATE-CODE' });
  emit({ detail: { name: 'Account setup completed', email: 'private@example.test' } });
  env.timeouts[0].fn();
  const events = JSON.parse(env.fetches[0].init.body).events.filter((event) => event.type === 'onboarding');
  assert.equal(events.length, 1);
  assert.equal(events[0].name, 'First artwork published');
  assert.equal(JSON.stringify(env.fetches).includes('private@example.test'), false);
  assert.equal(JSON.stringify(env.fetches).includes('AJW-PRIVATE-CODE'), false);
}));

await asyncTest('onboarding collection respects the existing opt-out', () => withBrowser({ storage: { aj_notrack: '1' } }, async (env) => {
  createAnalyticsController().init();
  assert.equal(env.listeners.document['ajiwai:onboarding'], undefined);
  assert.equal(env.fetches.length, 0);
}));

await asyncTest('events batch at twelve and post to the injected endpoint', () => withBrowser({}, async (env) => {
  const analytics = createAnalyticsController({ endpoint: '/test/track' });
  analytics.init();
  assert.equal(env.fetches.length, 0, 'the landing pageview alone must not flush');
  assert.equal(env.intervals.length, 1);
  assert.equal(env.intervals[0].ms, 25000, 'heartbeat timing must be unchanged');
  assert.equal(env.timeouts[0].ms, 4000, 'batch timer must be unchanged');
  for (let i = 0; i < 11; i += 1) analytics.page(`v${i}`, 'match');
  assert.equal(env.fetches.length, 1);
  assert.equal(env.fetches[0].url, '/test/track');
  assert.equal(env.fetches[0].init.method, 'POST');
  assert.equal(env.fetches[0].init.keepalive, true);
  const body = JSON.parse(env.fetches[0].init.body);
  assert.equal(body.events.length, 12);
  assert.equal(body.events[0].type, 'pageview');
  assert.equal(body.events[0].name, 'match', 'the landing view is the default tab');
  assert.equal(body.events[0].path, '/app');
  assert.equal(body.newv, 1, 'a first-seen browser is flagged new');
  assert.equal(body.device, 'desktop');
  assert.equal(body.wd, 0);
  assert.equal(body.trackOwn, 0, 'owner tracking is opt-in');
  assert.ok(body.visitor, 'a visitor id is minted');
  assert.ok(body.session, 'a session id is minted');
  assert.equal(env.store.get('aj_vid'), body.visitor, 'the visitor id persists');
}));

await asyncTest('the endpoint defaults to /api/track', () => withBrowser({}, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  for (let i = 0; i < 11; i += 1) analytics.page(`v${i}`);
  assert.equal(env.fetches[0].url, '/api/track');
}));

await asyncTest('an admin session is claimed immediately and stops recording by default', () => withBrowser({}, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  assert.equal(env.fetches.length, 0);
  analytics.claimOwnSession();
  assert.equal(env.fetches.length, 1);
  const body = JSON.parse(env.fetches[0].init.body);
  assert.equal(body.events.at(-1).type, 'identify');
  assert.equal(body.trackOwn, 0);
  assert.ok(body.visitor, 'the claim carries the stable browser id');
  assert.equal(analytics.trackingOwn(), false, 'owner tracking is off by default');
  assert.equal(env.store.get('aj_notrack'), '1', 'future activity is disabled after owner sign-in');
  for (let i = 0; i < 20; i += 1) analytics.page(`after-${i}`);
  assert.equal(env.fetches.length, 1, 'nothing after the claim is counted');
}));

await asyncTest('only the first batch of a new browser is flagged new', () => withBrowser({}, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  for (let i = 0; i < 11; i += 1) analytics.page(`v${i}`);
  for (let i = 0; i < 12; i += 1) analytics.page(`w${i}`);
  assert.equal(env.fetches.length, 2);
  assert.equal(JSON.parse(env.fetches[0].init.body).newv, 1);
  assert.equal(JSON.parse(env.fetches[1].init.body).newv, 0);
}));

await asyncTest("a server answering { skipped: 'own' } silences the page without ticking the opt-out", () => withBrowser({
  respond: () => Promise.resolve({ ok: true, json: async () => ({ skipped: 'own' }) }),
}, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  for (let i = 0; i < 11; i += 1) analytics.page(`v${i}`);
  assert.equal(env.fetches.length, 1);
  await settle();
  for (let i = 0; i < 30; i += 1) analytics.page(`w${i}`);
  assert.equal(env.fetches.length, 1, 'nothing more is sent for the rest of the page life');
  assert.equal(env.store.has('aj_notrack'), false, 'the device opt-out must not be set behind their back');
  assert.equal(analytics.trackingOwn(), false);
}));

await asyncTest('a driven browser is never tracked at all', () => withBrowser({ webdriver: true }, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  for (let i = 0; i < 30; i += 1) analytics.page(`v${i}`);
  assert.equal(env.fetches.length, 0);
  assert.equal(env.intervals.length, 0, 'no heartbeat is armed');
  assert.equal(env.store.has('aj_vid'), false, 'no visitor id is minted');
}));

await asyncTest('an opted-out device sends nothing', () => withBrowser({
  storage: { aj_notrack: '1' },
}, async (env) => {
  const analytics = createAnalyticsController();
  assert.equal(analytics.trackingOwn(), false);
  analytics.init();
  for (let i = 0; i < 30; i += 1) analytics.page(`v${i}`);
  assert.equal(env.fetches.length, 0);
}));

await asyncTest('?notrack=1 sets the opt-out and ?notrack=0 clears it', async () => {
  await withBrowser({ search: '?notrack=1' }, async (env) => {
    createAnalyticsController().init();
    assert.equal(env.store.get('aj_notrack'), '1');
    assert.equal(env.fetches.length, 0);
  });
  await withBrowser({ search: '?notrack=0', storage: { aj_notrack: '1' } }, async (env) => {
    const analytics = createAnalyticsController();
    analytics.init();
    assert.equal(env.store.has('aj_notrack'), false);
    for (let i = 0; i < 11; i += 1) analytics.page(`v${i}`);
    assert.equal(env.fetches.length, 1, 'clearing the flag resumes tracking');
  });
});

await asyncTest('Track this browser starts owner recording and can stop it immediately', () => withBrowser({
  storage: { aj_notrack: '1' },
}, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  assert.equal(env.intervals.length, 0);
  analytics.setTrackingOwn(true);
  assert.equal(env.store.get('aj_track_own'), '1');
  assert.equal(env.store.has('aj_notrack'), false);
  assert.equal(analytics.trackingOwn(), true);
  assert.equal(env.fetches.length, 1, 'opting in immediately identifies the owner browser');
  assert.equal(JSON.parse(env.fetches[0].init.body).trackOwn, 1);
  assert.equal(env.intervals.length, 1, 'tracking starts without a reload');
  analytics.setTrackingOwn(false);
  assert.equal(env.store.has('aj_track_own'), false);
  assert.equal(env.store.get('aj_notrack'), '1');
  assert.equal(analytics.trackingOwn(), false);
  for (let i = 0; i < 30; i += 1) analytics.page(`v${i}`);
  assert.equal(env.fetches.length, 1, 'turning it off stops future activity immediately');
}));

await asyncTest('an owner opt-in persists across reload and survives the ownership claim', () => withBrowser({
  storage: { aj_track_own: '1' },
}, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  analytics.claimOwnSession();
  assert.equal(env.fetches.length, 1);
  assert.equal(JSON.parse(env.fetches[0].init.body).trackOwn, 1);
  assert.equal(env.store.has('aj_notrack'), false);
  for (let i = 0; i < 12; i += 1) analytics.page(`owner-${i}`);
  assert.equal(env.fetches.length, 2, 'the claimed owner continues recording by explicit choice');
}));

await asyncTest('pagehide sends an end event with engaged time, by beacon', () => withBrowser({
  sendBeacon: true,
}, async (env) => {
  const analytics = createAnalyticsController({ endpoint: '/test/track' });
  analytics.init();
  analytics.page('gallery', 'match');
  const [pagehide] = env.listeners.window.pagehide;
  assert.equal(typeof pagehide, 'function');
  pagehide();
  assert.equal(env.beacons.length, 1, 'the last batch goes out by beacon, not fetch');
  assert.equal(env.fetches.length, 0);
  assert.equal(env.beacons[0][0], '/test/track');
  const body = JSON.parse(await env.beacons[0][1].text());
  const end = body.events.find((e) => e.type === 'end');
  assert.ok(end, 'an end event is sent');
  assert.equal(end.name, 'gallery', 'the end event names the view they left');
  assert.equal(typeof end.dur, 'number');
  assert.ok(end.dur >= 0);
}));

await asyncTest('a hidden tab accrues no heartbeats and no engaged time', () => withBrowser({}, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  const beat = env.intervals[0].fn;
  env.document.hidden = true;
  beat(); beat(); beat();
  env.document.hidden = false;
  beat(); beat();
  for (let i = 0; i < 9; i += 1) analytics.page(`v${i}`);
  assert.equal(env.fetches.length, 1);
  const body = JSON.parse(env.fetches[0].init.body);
  const beats = body.events.filter((e) => e.type === 'heartbeat');
  assert.equal(beats.length, 2, 'only the visible beats are recorded');
}));

await asyncTest('visibilitychange ends the visit and pauses engaged time', () => withBrowser({}, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  const [onVisibility] = env.listeners.document.visibilitychange;
  env.document.hidden = true;
  onVisibility();
  for (let i = 0; i < 11; i += 1) analytics.page(`v${i}`);
  const sent = env.fetches.flatMap((f) => JSON.parse(f.init.body).events);
  assert.equal(sent.filter((e) => e.type === 'end').length, 1);
}));

await asyncTest('the current tab follows page() and starts at the landing view', () => withBrowser({}, async () => {
  const analytics = createAnalyticsController();
  assert.equal(analytics.tab(), 'match');
  analytics.init();
  analytics.page('studio', 'match');
  assert.equal(analytics.tab(), 'studio');
}));

await asyncTest('the device is classified once at init and reported in the batch', async () => {
  const cases = [
    ['a phone user agent', { userAgent: IPHONE_UA }, 'mobile'],
    ['a narrow desktop window', { innerWidth: 800 }, 'mobile'],
    ['a matching media query', { matchMedia: (q) => ({ matches: q === MOBILE_QUERY }) }, 'mobile'],
    ['a wide desktop', {}, 'desktop'],
  ];
  for (const [label, options, expected] of cases) {
    await withBrowser(options, async (env) => {
      const analytics = createAnalyticsController();
      analytics.init();
      assert.equal(analytics.mobile(), expected === 'mobile', label);
      for (let i = 0; i < 11; i += 1) analytics.page(`v${i}`);
      assert.equal(JSON.parse(env.fetches[0].init.body).device, expected, label);
    });
  }
});

await asyncTest('tracking never throws the page down when the network refuses', () => withBrowser({
  respond: () => { throw new Error('offline'); },
}, async (env) => {
  const analytics = createAnalyticsController();
  analytics.init();
  for (let i = 0; i < 11; i += 1) analytics.page(`v${i}`);
  assert.equal(env.fetches.length, 1);
  analytics.page('gallery');
}));

console.log('analytics controller OK');
