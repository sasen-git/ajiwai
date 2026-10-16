// Core browser smoke: the handful of rendered workflows that module tests
// cannot speak for, kept deliberately small so it stays honest and fast.
//
// It exercises the real app against the local static dev server. The only thing
// stubbed is POST /api/profile during onboarding, because that server has no
// API at all; every other fetch, every render and every click is the real one.
// Nothing here writes to D1, R2, or any network service, so there are no test
// rows to clean up.
//
// Run it with the dev server up:
//
//   npm run serve              # http://localhost:8642, in another terminal
//   npm run test:browser-smoke
import { chromium } from 'playwright';

const BASE = process.env.SMOKE_BASE || 'http://localhost:8642';
const DESKTOP = { width: 1280, height: 720 };
const PHONE = { width: 390, height: 844 };

// The static dev server serves no /api, and Google's identity script cannot
// initialise against an unregistered localhost origin. Both are properties of
// the harness, not of the app. Everything else is a failure.
const EXPECTED = [
  /\/api\//,
  /Failed to load resource/,
  /GSI_LOGGER/,
  /gsi\/client/,
  /accounts\.google/,
  /\/gsi\/button/,
  /favicon/,
];
const expected = (text) => EXPECTED.some((re) => re.test(text));

let failures = 0;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`);
  if (!ok) failures += 1;
};

try {
  const r = await fetch(`${BASE}/app.html`);
  if (!r.ok) throw new Error(String(r.status));
  // Drain the readiness probe before starting Chromium. Leaving this large
  // body unread can trip Undici's paused-parser assertion when the Python
  // HTTP/1.0 development server closes its connection (Node 22/24).
  await r.arrayBuffer();
} catch {
  console.error(`no dev server at ${BASE} — start one with: npm run serve`);
  process.exit(2);
}

const browser = await chromium.launch();

try {

// Every page fails loudly: an uncaught page error is never acceptable, and a
// console error is acceptable only if it is one of the harness's own.
async function open(viewport, { demo = false } = {}) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (!expected(m.text())) problems.push(`console: ${m.text()}`);
  });
  if (demo) await page.addInitScript(() => { try { sessionStorage.setItem('ajw_demo', '1'); } catch {} });
  return { ctx, page, problems };
}

const ready = (page) => page.waitForFunction(() => !!window.__artFns, null, { timeout: 20000 });
const settled = (page) => page.waitForFunction(
  () => document.readyState === 'complete' && !!window.__art?.catalog, null, { timeout: 20000 },
);

// --- 1. a buyer-only account can finish onboarding --------------------------
{
  const { ctx, page, problems } = await open(DESKTOP, { demo: true });
  await page.goto(`${BASE}/app.html`, { waitUntil: 'load' });
  await ready(page);
  const flow = await page.evaluate(async () => {
    // the account this browser is pretending to be: brand new, terms accepted
    let acct = { demo: false, id: 'smoke-buyer', name: '', email: 'b@example.test',
      roles: [], avatar: 'data:image/jpeg;base64,SMOKE', termsAt: 1700000000, prefs: {} };
    const sent = [];
    const real = window.fetch;
    window.fetch = (url, init) => {
      if (String(url).includes('/api/profile')) {
        const body = JSON.parse(init.body);
        sent.push(body.section);
        if (body.section === 'roles') acct = { ...acct, roles: body.roles };
        return Promise.resolve({ ok: true, json: async () => ({ user: acct }) });
      }
      return real(url, init);
    };
    const until = async (fn, ms = 5000) => {
      const stop = Date.now() + ms;
      while (Date.now() < stop) {
        if (fn()) return true;
        await new Promise((r) => requestAnimationFrame(r));
      }
      return false;
    };
    const title = () => document.querySelector('#wizard .auth-title')?.textContent ?? '';

    window.__artFns.startWizard('onboard');
    if (!await until(() => document.querySelector('.role-cards button'))) return { fail: 'no role cards' };
    [...document.querySelectorAll('.role-cards button')].find((b) => b.dataset.role === 'buyer').click();
    if (!await until(() => title() === 'Basics')) return { fail: `expected Basics, got ${title()}` };

    const dobPresent = !!document.getElementById('wz-dob');
    document.getElementById('wz-name').value = 'Smoke Buyer';
    const country = document.getElementById('wz-loc-country');
    const city = document.getElementById('wz-loc-city');
    for (const [el, v] of [[country, 'CA'], [city, 'Toronto']]) {
      if (!el) continue;
      if (!el.querySelector(`option[value="${v}"]`)) {
        const o = document.createElement('option'); o.value = v; o.textContent = v; el.appendChild(o);
      }
      el.value = v;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await until(() => document.getElementById('wz-loc-city'));
    document.getElementById('wz-next').click();
    const reachedPrefs = await until(() => title() === 'Your taste');
    const errorText = document.getElementById('wz-error')?.textContent ?? '';
    if (!reachedPrefs) return { fail: `stuck on ${title()}: ${errorText}`, dobPresent, sent };

    document.getElementById('wz-next').click();
    const closed = await until(() => document.getElementById('auth-pop').hidden === true, 4000);
    return { dobPresent, sent, reachedPrefs, closed, errorText };
  });

  check('1. buyer-only onboarding: no date-of-birth field is asked for',
    flow.dobPresent === false, `dobPresent=${flow.dobPresent}`);
  check('1. buyer-only onboarding: Basics saves and advances to preferences',
    flow.reachedPrefs === true, flow.fail ?? `sections=${JSON.stringify(flow.sent)}`);
  check('1. buyer-only onboarding: the sections posted are roles then basics',
    JSON.stringify(flow.sent?.slice(0, 2)) === JSON.stringify(['roles', 'basics']),
    `sections=${JSON.stringify(flow.sent)}`);
  check('1. buyer-only onboarding: finishing closes the card',
    flow.closed === true, `closed=${flow.closed}`);
  check('1. buyer-only onboarding: no page or console errors',
    problems.length === 0, JSON.stringify(problems));
  await ctx.close();
}

// --- 2, 3. the demo storefront, and leaving visitor view --------------------
{
  const { ctx, page, problems } = await open(DESKTOP, { demo: true });
  await page.goto(`${BASE}/app.html?tab=artist&artist=demo-vangogh`, { waitUntil: 'load' });
  await ready(page);
  await page.waitForSelector('#av-exit-visitor', { timeout: 20000 });
  const visitor = await page.evaluate(() => ({
    artistShown: !document.getElementById('artist-view').hidden,
    roomFull: document.body.classList.contains('room-full'),
    dressed: !!document.querySelector('.av-banner'),
    exitOffered: !!document.getElementById('av-exit-visitor'),
    asVisitorOffered: !!document.getElementById('av-asvisitor'),
  }));
  check('2. demo entry opens Van Gogh’s visitor storefront',
    visitor.artistShown && visitor.roomFull && visitor.exitOffered && !visitor.asVisitorOffered,
    JSON.stringify(visitor));
  check('2. the visitor room is dressed', visitor.dressed === true, `banner=${visitor.dressed}`);

  await page.click('#av-exit-visitor');
  await page.waitForSelector('#av-asvisitor', { timeout: 20000 });
  const studio = await page.evaluate(() => ({
    exitOffered: !!document.getElementById('av-exit-visitor'),
    asVisitorOffered: !!document.getElementById('av-asvisitor'),
    dressed: !!document.querySelector('.av-banner'),
  }));
  check('3. leaving visitor view returns the neutral Studio presentation',
    studio.asVisitorOffered && !studio.exitOffered && studio.dressed === false,
    JSON.stringify(studio));
  check('2/3. no page or console errors', problems.length === 0, JSON.stringify(problems));
  await ctx.close();
}

// --- 4, 5. the demo Studio's customize action, and both ways in -------------
for (const [label, selector] of [['the customize button', '.sf-room.storefront-customize'],
                                 ['the try-me cue', '.sf-room-nudge .nudge-pill']]) {
  const { ctx, page, problems } = await open(DESKTOP, { demo: true });
  await page.goto(`${BASE}/app.html?tab=studio`, { waitUntil: 'load' });
  await ready(page);
  await page.waitForSelector('.sf-room.storefront-categoryless, .sf-room.storefront-customize', { timeout: 20000 });
  if (label === 'the customize button') {
    const cues = await page.evaluate(() => ({
      customize: document.querySelector('.sf-room.storefront-customize')?.textContent.trim() ?? '',
      tryMe: document.querySelector('.sf-room-nudge .nudge-pill')?.textContent.trim() ?? '',
      arrow: !!document.querySelector('.sf-room-arrow'),
    }));
    check('4. demo Studio shows the customize action and its try-me cue',
      /customize your storefront/i.test(cues.customize) && cues.tryMe === 'try me' && cues.arrow,
      JSON.stringify(cues));
  }
  await page.click(selector);
  const opened = await page.waitForFunction(
    () => document.getElementById('room-pop')?.hidden === false, null, { timeout: 20000 },
  ).then(() => true).catch(() => false);
  check(`5. the customizer opens from ${label}`, opened);
  check(`5. no page or console errors opening from ${label}`,
    problems.length === 0, JSON.stringify(problems));
  await ctx.close();
}

// --- 6. the demo Studio on a phone ------------------------------------------
{
  const { ctx, page, problems } = await open(PHONE, { demo: true });
  await page.goto(`${BASE}/app.html?tab=studio`, { waitUntil: 'load' });
  await ready(page);
  await page.waitForSelector('.sf-room.storefront-customize', { timeout: 20000 });
  const phone = await page.evaluate(() => {
    const doc = document.documentElement;
    const cta = document.querySelector('.sf-room.storefront-customize');
    return {
      overflow: Math.max(0, doc.scrollWidth - window.innerWidth),
      ctaVisible: !!cta && cta.offsetParent !== null,
      ctaWidth: cta ? Math.round(cta.getBoundingClientRect().width) : 0,
      viewport: window.innerWidth,
    };
  });
  check('6. the demo Studio has no horizontal overflow on a phone',
    phone.overflow === 0, `overflow=${phone.overflow}px viewport=${phone.viewport}`);
  check('6. and its customize action is reachable there',
    phone.ctaVisible && phone.ctaWidth > 0 && phone.ctaWidth <= phone.viewport,
    `visible=${phone.ctaVisible} width=${phone.ctaWidth}`);
  check('6. no page or console errors', problems.length === 0, JSON.stringify(problems));
  await ctx.close();
}

// --- 7. Match My Room loads its demo room on a phone ------------------------
{
  const { ctx, page, problems } = await open(PHONE);
  await page.goto(`${BASE}/app.html`, { waitUntil: 'load' });
  await ready(page);
  await settled(page);
  await page.click('#demo-photo');
  const loaded = await page.waitForFunction(
    () => !!window.__art?.room?.img?.naturalWidth && window.__art.step === 'measure',
    null, { timeout: 30000 },
  ).then(() => true).catch(() => false);
  const room = await page.evaluate(() => ({
    w: window.__art?.room?.img?.naturalWidth ?? 0,
    step: window.__art?.step,
    overflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
  }));
  check('7. Match My Room loads its demo room on a phone', loaded, JSON.stringify(room));
  check('7. and does so without horizontal overflow', room.overflow === 0, `overflow=${room.overflow}px`);
  check('7. no page or console errors', problems.length === 0, JSON.stringify(problems));
  await ctx.close();
}

// --- 8. a new artist can defer the richer profile after Basics -------------
{
  const { ctx, page, problems } = await open(PHONE, { demo: true });
  await page.goto(`${BASE}/app.html`, { waitUntil: 'load' });
  await ready(page);
  const flow = await page.evaluate(async () => {
    let acct = { demo: false, id: 'smoke-artist', name: '', email: 'a@example.test',
      roles: [], avatar: 'data:image/jpeg;base64,SMOKE', termsAt: 1700000000, prefs: {} };
    const sent = [];
    const real = window.fetch;
    window.fetch = (url, init) => {
      if (String(url).includes('/api/profile')) {
        const body = JSON.parse(init.body);
        sent.push(body);
        if (body.section === 'roles') acct = { ...acct, roles: body.roles };
        if (body.section === 'basics') acct = {
          ...acct, name: body.displayName, artistDisplay: body.displayName,
          dob: body.dob, city: body.city, country: body.country,
        };
        if (body.section === 'profileSetup') acct = {
          ...acct, prefs: { ...acct.prefs, profileSetup: {
            deferredAt: 42, completedAt: body.state === 'complete' ? 43 : null,
          } },
        };
        return Promise.resolve({ ok: true, json: async () => ({ user: acct }) });
      }
      return real(url, init);
    };
    const until = async (fn, ms = 5000) => {
      const stop = Date.now() + ms;
      while (Date.now() < stop) {
        if (fn()) return true;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return false;
    };
    const title = () => document.querySelector('#wizard .auth-title')?.textContent ?? '';
    window.__artFns.startWizard('onboard');
    if (!await until(() => document.querySelector('.role-cards button'))) return { fail: 'no role cards' };
    [...document.querySelectorAll('.role-cards button')].find((button) => button.dataset.role === 'artist').click();
    if (!await until(() => title() === 'Basics')) return { fail: `expected Basics, got ${title()}` };
    const basicsLocked = document.getElementById('auth-close').hidden
      && document.getElementById('auth-pop').hasAttribute('data-nodismiss');
    document.getElementById('wz-name').value = 'Smoke Artist';
    document.getElementById('wz-dob').value = '1995-01-01';
    const country = document.getElementById('wz-loc-country');
    if (!country.querySelector('option[value="CA"]')) country.add(new Option('Canada', 'CA'));
    country.value = 'CA';
    country.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => document.getElementById('wz-loc-city'));
    const city = document.getElementById('wz-loc-city');
    if (!city.querySelector('option[value="Toronto"]')) city.add(new Option('Toronto', 'Toronto'));
    city.value = 'Toronto';
    document.getElementById('wz-next').click();
    if (!await until(() => title() === 'About your practice')) {
      return { fail: `expected practice, got ${title()}`, sent, basicsLocked };
    }
    const defer = document.getElementById('wz-defer');
    const deferVisible = !!defer && defer.offsetParent !== null
      && /skip the rest for now/i.test(defer.textContent);
    defer?.click();
    const closed = await until(() => document.getElementById('auth-pop').hidden, 4000);
    const reminderVisible = !document.getElementById('profile-setup-reminder').hidden;
    return { basicsLocked, deferVisible, closed, reminderVisible,
      sent: sent.map((body) => body.section) };
  });
  check('8. artist onboarding requires the minimum Basics page', flow.basicsLocked === true,
    JSON.stringify(flow));
  check('8. the remaining artist pages can be deferred together',
    flow.deferVisible === true && flow.closed === true,
    JSON.stringify(flow));
  check('8. deferral is recorded as soon as Basics is saved',
    JSON.stringify(flow.sent?.slice(-2)) === JSON.stringify(['basics', 'profileSetup']),
    JSON.stringify(flow.sent));
  check('8. deferred setup leaves an elegant persistent reminder',
    flow.reminderVisible === true, JSON.stringify(flow));
  check('8. no page or console errors', problems.length === 0, JSON.stringify(problems));
  await ctx.close();
}
} finally {
  await browser.close();
}
console.log(failures
  ? `\n${failures} of ${results.length} smoke checks failed`
  : `\nbrowser smoke OK — ${results.length} checks`);
process.exit(failures ? 1 : 0);
