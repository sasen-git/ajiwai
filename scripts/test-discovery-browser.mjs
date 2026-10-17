// Product browser regressions. All API data and accounts are fictional; no
// production requests, invite generation, OAuth, email or remote writes.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const base = process.env.SMOKE_BASE || 'http://localhost:8642';
const browser = await chromium.launch();
const output = join(tmpdir(), 'ajiwai-discovery');
await mkdir(output, { recursive: true });
let passed = 0;
const check = (name, ok) => { assert.ok(ok, name); passed++; console.log(`PASS ${name}`); };
const work = (id) => ({ id, title: id, artist: { id: 'fixture-artist', name: 'Fixture Artist' },
  media: ['/demo-art/vg-wheatfield-cypresses.webp'], priceCents: 25000,
  styles: [], tags: [], medium: 'Oil', description: '', provenance: 'artist' });
async function scene({ width = 390, height = 844, signedIn = false, respond } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  const page = await ctx.newPage(), errors = [], requests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://accounts.google.com/**', (route) => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    let data = url.pathname === '/api/me' ? { user: signedIn ? { id: 'viewer-fixture', name: 'Viewer',
      roles: ['buyer'], termsAt: 1, welcomeTourAt: 1, prefs: {} } : null }
      : url.pathname === '/api/artworks' ? { artworks: [] }
      : url.pathname === '/api/artists' ? { artists: [] }
      : url.pathname === '/api/likes' ? { likes: ['second'] } : {};
    if (url.searchParams.has('discovery')) {
      requests.push(url);
      const response = await respond?.(url);
      if (response?.status) return route.fulfill({ status: response.status, body: 'Unavailable' });
      data = response || { artworks: [work(url.searchParams.get('community') || 'country')], hasMore: false };
    }
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
  });
  await page.goto(`${base}/app?tab=gallery`);
  await page.locator('#discovery-community option[value="black"]').waitFor({ state: 'attached' });
  return { page, ctx, errors, requests };
}
async function close(s) { check('no uncaught browser errors', s.errors.length === 0); await s.ctx.close(); }
async function ready(page) { await page.waitForFunction(() => document.querySelector('#gallery-grid')?.getAttribute('aria-busy') === 'false'); }
try {
  {
    const s = await scene({ respond: (url) => {
      if (url.searchParams.get('country') === 'ER') return { artworks: [], hasMore: false };
      return { artworks: [work(Number(url.searchParams.get('page')) ? 'second' : 'first')], hasMore: !Number(url.searchParams.get('page')) };
    } });
    const p = s.page;
    check('public controls are available without exposing signed-in controls', await p.locator('#discovery-filters').isVisible() && !await p.locator('#explore-bar').isVisible());
    await p.getByLabel('Community', { exact: true }).selectOption('black'); await ready(p);
    check('selection displays actual results', await p.locator('#discovery-items figure').count() === 1);
    check('signed-out artwork retains the account privacy gate', (await p.locator('#discovery-items').innerText()).includes('create an account') && !(await p.locator('#discovery-items').innerText()).includes('$250'));
    await p.getByRole('button', { name: 'show more', exact: true }).click(); await ready(p);
    check('load more appends without duplicates', await p.locator('#discovery-items figure').count() === 2);
    check('end of results hides load more', !await p.locator('.discovery-more').isVisible());
    await p.getByLabel('Based in', { exact: true }).selectOption('ER'); await ready(p);
    check('combined filters reach the server', s.requests.at(-1).searchParams.get('community') === 'black' && s.requests.at(-1).searchParams.get('country') === 'ER');
    check('empty state is truthful and actionable', (await p.locator('#discovery-status').innerText()).includes('Try a broader selection'));
    await p.getByRole('button', { name: 'Remove Eritrea filter' }).click(); await ready(p);
    check('removing one chip preserves the other selection', await p.locator('#discovery-community').inputValue() === 'black');
    check('filter affinities are not added to the page URL', !p.url().includes('black'));
    await p.getByLabel('Career stage', { exact: true }).selectOption('Emerging'); await ready(p);
    await p.getByRole('button', { name: 'clear filters', exact: true }).click();
    check('clear restores the ordinary Explore grid', !await p.locator('#gallery-grid').evaluate((el) => el.classList.contains('discovery-mode')));
    await p.screenshot({ path: join(output, 'phone-controls.png'), fullPage: false });
    await close(s);
  }
  for (const width of [320, 390, 1280]) {
    const s = await scene({ width, signedIn: width === 1280, respond: (url) => {
      const empty = url.searchParams.get('country') === 'CA';
      return url.pathname === '/api/artists'
        ? { artists: empty ? [] : [{ id: 'nyc-fixture', name: 'NYC Fixture', location: 'Brooklyn, NY, United States', identity: [], tags: [], practice: {} }], hasMore: false }
        : { artworks: empty ? [] : [work('nyc-fixture')], hasMore: false };
    } });
    const p = s.page;
    check(`${width}px New York is the first community option`, await p.locator('#discovery-community option').nth(1).getAttribute('value') === 'new-york');
    await p.locator('#discovery-community').selectOption('new-york'); await ready(p);
    check(`${width}px New York selection reaches the shared API`, s.requests.at(-1).searchParams.get('community') === 'new-york');
    check(`${width}px New York has a clearly labelled removable chip`, await p.getByRole('button', { name: 'Remove New York–based artists filter' }).isVisible());
    check(`${width}px New York label does not overflow`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width === 1280) {
      await p.locator('#explore-scope').selectOption('artists'); await ready(p);
      check('New York selection also filters artist cards', s.requests.at(-1).pathname === '/api/artists' && s.requests.at(-1).searchParams.get('community') === 'new-york' && await p.locator('#discovery-items .artist-card').count() === 1);
    }
    await p.locator('#discovery-country').selectOption('CA'); await ready(p);
    check(`${width}px conflicting country gives an honest empty state`, (await p.locator('#discovery-status').innerText()).includes('No matches yet'));
    await p.getByRole('button', { name: 'Remove Canada filter' }).click(); await ready(p);
    check(`${width}px removing country preserves New York`, await p.locator('#discovery-community').inputValue() === 'new-york' && (await p.locator('#discovery-status').innerText()).includes('1 '));
    await p.screenshot({ path: join(output, `new-york-${width}.png`), fullPage: false });
    await p.getByRole('button', { name: 'Remove New York–based artists filter' }).click();
    check(`${width}px removing New York restores unfiltered Explore`, !await p.locator('#gallery-grid').evaluate((el) => el.classList.contains('discovery-mode')));
    await close(s);
  }
  {
    let release, started;
    const held = new Promise((resolve) => { release = resolve; });
    const waiting = new Promise((resolve) => { started = resolve; });
    const s = await scene({ respond: async (url) => {
      if (url.searchParams.get('community') === 'black') { started(); await held; }
      return { artworks: [work(url.searchParams.get('community'))], hasMore: false };
    } });
    // Force a late response even if transport cancellation is unavailable.
    await s.page.evaluate(() => {
      const original = window.fetch;
      window.fetch = (url, options) => original(url, String(url).includes('discovery=') ? { ...options, signal: undefined } : options);
    });
    await s.page.locator('#discovery-community').selectOption('black'); await waiting;
    check('pending request has a visible loading state', (await s.page.locator('#discovery-status').innerText()).includes('Finding'));
    await s.page.locator('#discovery-community').selectOption('lgbtq'); await ready(s.page);
    const late = s.page.waitForResponse((r) => r.url().includes('community=black'));
    release(); await late;
    await s.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check('late prior response cannot overwrite the new selection', (await s.page.locator('#discovery-items').innerText()).includes('lgbtq') && !(await s.page.locator('#discovery-items').innerText()).includes('black'));
    await close(s);
  }
  {
    let fail = true;
    const s = await scene({ signedIn: true, width: 1280, respond: (url) => {
      if (fail) return { status: 503 };
      return url.pathname === '/api/artists'
        ? { artists: [{ id: 'fixture', name: 'Fixture', identity: ['LGBTQ+'], tags: [], practice: {} }], hasMore: false }
        : { artworks: [work('second')], hasMore: false };
    } });
    const p = s.page;
    await p.locator('#discovery-community').selectOption('lgbtq'); await ready(p);
    check('failure preserves the selection and offers retry', (await p.locator('#discovery-status').innerText()).includes('Could not load') && await p.locator('#discovery-community').inputValue() === 'lgbtq');
    fail = false; await p.getByRole('button', { name: 'try again', exact: true }).click(); await ready(p);
    check('retry recovers the results', await p.locator('#discovery-items figure').count() === 1);
    await p.locator('#explore-price').selectOption('100-500'); await ready(p);
    check('existing price controls compose with new filters', s.requests.at(-1).searchParams.get('price') === '100-500');
    await p.locator('#explore-scope').selectOption('saves'); await ready(p);
    check('saved scope is included in the server query', JSON.parse(s.requests.at(-1).searchParams.get('ids')).includes('second'));
    await p.locator('#explore-scope').selectOption('artists'); await ready(p);
    check('artist scope uses filtered artist cards', await p.locator('#discovery-items .artist-card').count() === 1);
    check('irrelevant artwork price controls are hidden in artist search', !await p.locator('#explore-price').isVisible());
    check('artist cards link to their actual visitor storefront', (await p.locator('#discovery-items .ac-body a').getAttribute('href')).includes('artist=fixture'));
    await p.locator('#explore-q').fill('Fixture');
    await p.waitForRequest((r) => r.url().includes('search=Fixture')); await ready(p);
    check('artist search clearly names its scope', await p.locator('#explore-q').getAttribute('placeholder') === 'search artist names…');
    await p.getByRole('button', { name: 'Clear search', exact: true }).click(); await ready(p);
    check('clear search retains community and returns focus', await p.locator('#discovery-community').inputValue() === 'lgbtq' && await p.locator('#explore-q').evaluate((el) => el === document.activeElement));
    await p.screenshot({ path: join(output, 'desktop-artists.png') });
    await close(s);
  }
  for (const [width, height] of [[320, 844], [390, 844], [320, 400], [1280, 900]]) {
    const s = await scene({ width, height }); const p = s.page;
    await p.evaluate(() => sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE'));
    await p.goto(`${base}/app?tab=gallery&invitation=explore`);
    await p.locator('#ii-filters').waitFor();
    check(`${width}px tour describes available filters`, !(await p.locator('#ii-copy').innerText()).includes('Coming next'));
    check(`${width}px tour names New York artists first`, (await p.locator('#ii-copy').innerText()).startsWith('Buyers can discover New York–based artists, Black artists, LGBTQ+ artists'));
    check(`${width}px privacy note follows country without the redundant instruction`,
      (await p.locator('#ii-copy').innerText()).endsWith('country.')
      && await p.locator('#ii-detail').innerText() === 'Artists choose which details to share publicly.'
      && !(await p.locator('.ii-card').innerText()).includes('Try the filters above'));
    check(`${width}px privacy note is a separate lighter, readable grey line`, await p.locator('#ii-detail').evaluate(note => {
      const copy = document.getElementById('ii-copy');
      const channels = getComputedStyle(note).color.match(/\d+/g).map(Number).slice(0, 3);
      const linear = channels.map(c => c / 255 <= .04045 ? c / 255 / 12.92 : ((c / 255 + .055) / 1.055) ** 2.4);
      const contrastOnWhite = 1.05 / (.2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2] + .05);
      return note.previousElementSibling === copy && note.getBoundingClientRect().top >= copy.getBoundingClientRect().bottom
        && channels[0] > 26 && channels.every(c => c === channels[0]) && contrastOnWhite >= 4.5;
    }));
    check(`${width}px filters action is centred and shares the blue primary treatment`, await p.locator('#ii-filters').evaluate(button => {
      const b = button.getBoundingClientRect(), card = button.closest('.ii-card').getBoundingClientRect();
      return button.classList.contains('ii-primary-action') && Math.abs(b.x + b.width / 2 - card.x - card.width / 2) < 1
        && b.height >= 44 && getComputedStyle(button).backgroundColor === 'rgb(0, 0, 246)'
        && getComputedStyle(button).color === 'rgb(255, 255, 255)' && getComputedStyle(button).justifyContent === 'center';
    }));
    check(`${width}px reduced motion keeps the filters button still`, await p.locator('#ii-filters').evaluate(button =>
      getComputedStyle(button, '::before').animationName === 'none'));
    await p.screenshot({ path: join(output, `tour-guide-${width}-${height}.png`), fullPage: false });
    await p.emulateMedia({ reducedMotion: 'no-preference' });
    check(`${width}px filters action uses the same slow glow as Quick tour`, await p.locator('#ii-filters').evaluate(button =>
      getComputedStyle(button, '::before').animationName === 'ii-tour-pulse'
      && getComputedStyle(button, '::before').animationDuration === '3.2s'));
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.locator('#ii-filters').click();
    check(`${width}px using filters stops the glow and leaves a quiet return action`, await p.locator('#ii-filters').evaluate(button =>
      !button.classList.contains('ii-primary-action') && button.textContent === 'show the guide'
      && getComputedStyle(button, '::before').animationName === 'none'));
    check(`${width}px tour leads to the real community control`, await p.locator('#discovery-community').evaluate((el) => el === document.activeElement));
    const bounds = await p.locator('#discovery-community').boundingBox(), bubble = await p.locator('.ii-card').boundingBox();
    check(`${width}px focused filter is not covered by the tour`, bounds.y >= 0 && bounds.y + bounds.height <= bubble.y);
    // Native collapsed-select typeahead avoids the OS popup, which headless
    // macOS Chromium does not operate through synthetic arrow keys.
    await p.keyboard.press('b');
    await p.keyboard.press('Tab');
    check(`${width}px native dropdown supports keyboard selection`, !!await p.locator('#discovery-community').inputValue());
    const stageBounds = await p.locator('#discovery-stage').boundingBox();
    check(`${width}×${height} next focused control stays above the compact guide`, stageBounds.y >= 0 && stageBounds.y + stageBounds.height <= bubble.y);
    await ready(p);
    check(`${width}px no horizontal page overflow`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.screenshot({ path: join(output, `tour-${width}-${height}.png`), fullPage: false });
    await p.locator('#ii-filters').press('Enter');
    check(`${width}px full guide can be restored`, await p.locator('#ii-copy').isVisible());
    check(`${width}px restoring the guide restores the blue action`, await p.locator('#ii-filters').evaluate(button =>
      button.classList.contains('ii-primary-action') && button.textContent === 'try the community filters ↑'
      && getComputedStyle(button).color === 'rgb(255, 255, 255)'));
    await p.locator('#ii-close').click();
    check(`${width}px dismissing the tour keeps selected filters usable`, await p.locator('#discovery-filters').isVisible() && await p.locator('#discovery-community').inputValue() !== '');
    await close(s);
  }
} finally { await browser.close(); }
console.log(`${passed} discovery browser checks passed; screenshots: ${output}`);
