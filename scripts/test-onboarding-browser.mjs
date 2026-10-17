// Real app and profile/terms/tour handlers, disposable D1. Google SDK and media
// transport are simulated at their boundaries; no OAuth or production writes.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { onboardingFixture } from './lib/onboarding-fixture.mjs';
import { onRequestPost as profile } from '../functions/api/profile.js';
import { onRequestPost as google } from '../functions/api/auth/google.js';
import { onRequestPost as tour } from '../functions/api/welcome-tour.js';
import { onRequestGet as notices, onRequestPost as readNotices } from '../functions/api/notifications.js';
import { onRequestPost as saveListing, onRequestGet as getListings } from '../functions/api/listings.js';
import { onRequestGet as getArtworks } from '../functions/api/artworks.js';
import { onRequestGet as getArtists } from '../functions/api/artists.js';

const base = process.env.SMOKE_BASE || 'http://localhost:8642';
const f = await onboardingFixture();
const browser = await chromium.launch();
const output = join(tmpdir(), 'ajiwai-onboarding');
await mkdir(output, { recursive: true });
const photo = await readFile(new URL('../demo-art/vg-avatar.webp', import.meta.url));
let checks = 0;
const check = (name, ok) => { assert.ok(ok, name); checks++; console.log(`PASS ${name}`); };

async function scenario(width, role) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true,
    reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__tourAppearances = 0;
    new MutationObserver(() => {
      const tour = document.getElementById('welcome-tour');
      if (tour && !tour.hidden) window.__tourAppearances++;
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let uid = null, failName = false, failDraft = false, failRoom = false, losePublishReply = false, writes = [];
  await page.route('https://accounts.google.com/gsi/client', (route) => route.fulfill({
    contentType: 'text/javascript', body: `window.google={accounts:{id:{
      initialize(o){this.options=o},renderButton(el){const b=document.createElement('button');
      b.textContent='Continue with Google';b.style.cssText='min-width:218px;height:44px;border:1px solid #ddd;border-radius:24px;background:white;font:14px Arial';
      b.onclick=()=>this.options.callback({credential:'test-only'});el.append(b)},disableAutoSelect(){}}}};`,
  }));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url()), path = url.pathname;
    const body = route.request().method() === 'POST' && path !== '/api/media'
      ? route.request().postDataJSON() : null;
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (path === '/api/me') return json({ user: uid ? await f.user(uid) : null });
    if (path === '/api/auth/google') {
      check(`${width}: scanned code accompanies Google sign-in`, body.inviteCode === 'AJW-TEST-CARD');
      const r = await f.call(google, null, { devEmail: `phone-${width}-${role}@example.test` }, path);
      uid = r.data.user.id;
      await f.db.prepare("UPDATE users SET invite_code='AJW-TEST-CARD' WHERE id=?").bind(uid).run();
      return json(r.data, r.status);
    }
    if (path === '/api/profile') {
      writes.push(body);
      if (body.section === 'studio' && failRoom) { failRoom = false; return json({ error: 'Room save interrupted. Try again.' }, 503); }
      if (body.step === 'name' && failName) { failName = false; return json({ error: 'Connection interrupted. Try again.' }, 503); }
      const r = await f.call(profile, uid, body);
      return json(r.data, r.status);
    }
    if (path === '/api/welcome-tour') {
      const r = await f.call(tour, uid, {}); return json(r.data, r.status);
    }
    if (path === '/api/notifications') {
      const r = await f.call(body ? readNotices : notices, uid, body); return json(r.data, r.status);
    }
    if (path === '/api/media') return json({ key: await f.upload(uid, url.searchParams.get('kind') || 'display', photo,
      url.searchParams.get('w') || 100, url.searchParams.get('h') || 100) });
    if (path.startsWith('/api/media/')) return route.fulfill({ contentType: 'image/webp', body: photo });
    if (path === '/api/listings') {
      if (body) {
        writes.push(body);
        if (failDraft) { failDraft = false; return json({ error: 'Draft save interrupted. Try again.' }, 503); }
      }
      const r = await f.call(body ? saveListing : getListings, uid, body);
      if (body?.action === 'publish_first' && losePublishReply && r.status === 200) {
        losePublishReply = false; return route.abort();
      }
      return json(r.data, r.status);
    }
    if (path === '/api/connect') return json({ status: 'unconfigured', artistSharePct: 87 });
    if (path === '/api/likes') return json({ ids: [] });
    if (path === '/api/follows') return json({ followers: 0, following: 0, artists: [], users: [] });
    if (path === '/api/artworks' || path === '/api/artists') {
      const r = await f.call(path === '/api/artworks' ? getArtworks : getArtists, uid, null, path + url.search);
      return json(r.data, r.status);
    }
    if (path === '/api/orders') return json({ orders: [] });
    if (path === '/api/reviews') return json({ count: 0, average: 0, reviews: [] });
    return json({});
  });
  // Exercise both supported print formats through full signup/publication.
  await page.goto(`${base}${role === 'artist' ? '/?signin=1&invite=AJW-TEST-CARD' : '/app?invite=AJW-TEST-CARD'}`);
  await page.locator('#ii-next').waitFor();
  check(`${width}: scan opens the actual homepage before auth`, new URL(page.url()).pathname === '/'
    && await page.locator('.hero-head').isVisible() && !await page.locator('#auth-pop').isVisible());
  check(`${width}: artist invitation is explicit`, await page.locator('#ii-copy').textContent() === 'You have been invited as an artist.');
  check(`${width}: invitation is scrubbed before touring`, !page.url().includes('invite='));
  await page.screenshot({ path: join(output, `${width}-${role}-intro-home.png`) });
  check(`${width}: welcome offers a clear direct signup action`, await page.locator('#ii-skip').innerText() === 'skip to making my gallery');
  if (role === 'artist') {
    await page.locator('#ii-next').click();
    await page.locator('#invite-introduction[data-step="explore"]').waitFor();
    check(`${width}: Explore explains specific community filters`, /Black.*LGBTQ\+.*emerging.*students.*country/.test(await page.locator('#ii-copy').textContent()));
    check(`${width}: touring has not created an account`, uid === null);
    await page.screenshot({ path: join(output, `${width}-intro-explore.png`) });
    await page.reload();
    await page.locator('#invite-introduction[data-step="explore"]').waitFor();
    check(`${width}: reload retains the tour and invitation`, await page.evaluate(() => sessionStorage.getItem('ajw_invite')) === 'AJW-TEST-CARD');
    await page.locator('#ii-back').click();
    await page.locator('#invite-introduction[data-step="welcome"]').waitFor();
    await page.locator('#ii-next').click();
    await page.locator('#invite-introduction[data-step="explore"]').waitFor();
    await page.locator('#ii-next').click();
    await page.locator('#invite-introduction[data-step="match"]').waitFor();
    check(`${width}: Match My Room is a real public page`, await page.locator('#match-view').isVisible());
    await page.screenshot({ path: join(output, `${width}-intro-match.png`) });
    await page.locator('#ii-next').click();
    await page.locator('#invite-introduction[data-step="match-analysis"]').waitFor();
    await page.locator('#invite-introduction[data-step="match-results"]').waitFor();
    await page.locator('#ii-next').click();
    await page.locator('#invite-introduction[data-step="taste"]').waitFor();
    await page.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    check(`${width}: Tastemaker starts with two artwork choices before signup`,
      await page.locator('.ii-taste-choice').count() === 2 && uid === null
      && (await page.locator('#ii-copy').innerText()).includes('Tastemaker has two parts'));
    await page.locator('.ii-taste-choice').first().click();
    await page.locator('#invite-introduction[data-step="taste-room"]').waitFor();
    await page.locator('#ii-taste-showcase[data-state="ready"]').waitFor();
    check(`${width}: the second choice teaches taste in a space without creating an account`,
      await page.locator('.ii-taste-space').count() === 2 && uid === null);
    await page.locator('.ii-taste-choice').last().click();
    await page.locator('#ii-taste-showcase[data-state="complete"]').waitFor();
    await page.locator('.ii-taste-action #ii-next').click();
    await page.locator('#invite-introduction[data-step="storefront"]').waitFor();
    await page.locator('#av-feat-0 img[data-frame]').waitFor();
    check(`${width}: gallery visit never impersonates the demo artist`, await page.evaluate(() => sessionStorage.getItem('ajw_demo')) === null);
    await page.screenshot({ path: join(output, `${width}-intro-storefront.png`) });
    await page.locator('#ii-guide-toggle').click();
    await page.locator('#ii-next').click();
    await page.locator('#invite-introduction[data-step="ready"]').waitFor();
    await page.goBack();
    await page.locator('#invite-introduction[data-step="storefront"]').waitFor();
    await page.locator('#ii-guide-toggle').click();
    await page.locator('#ii-next').click();
    await page.locator('#invite-introduction[data-step="ready"]').waitFor();
    const rect = await page.locator('.ii-card').boundingBox();
    check(`${width}: ready card stays inside the phone`, rect.x >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= 844);
    await page.screenshot({ path: join(output, `${width}-intro-ready.png`) });
    await page.locator('#ii-next').click();
  } else {
    await page.locator('#ii-skip').click();
    check(`${width}: skip opens signup without losing the invite`, !await page.locator('#invite-introduction').count());
  }
  await page.locator('#auth-pop.open').waitFor();
  await page.getByRole('button', { name: 'Continue with Google', exact: true }).waitFor();
  check(`${width}: QR sign-in hides redundant code entry`, !await page.locator('#invite-input').isVisible());
  check(`${width}: invite is removed from URL`, !page.url().includes('invite='));
  check(`${width}: scanned sign-in has no demo detour`, !await page.locator('#demo-view-btn').isVisible());
  await page.screenshot({ path: join(output, `${width}-invitation.png`) });
  await page.getByRole('button', { name: 'Continue with Google', exact: true }).click();
  await page.locator(`[data-role="${role}"]`).click();
  await page.locator('#join-name').fill('Mika Test');
  failName = true;
  await page.locator('#wz-next').click();
  await page.getByText('Connection interrupted. Try again.', { exact: true }).waitFor();
  check(`${width}: failed save preserves entered name`, await page.locator('#join-name').inputValue() === 'Mika Test');
  await page.locator('#wz-next').click();
  if (role !== 'buyer') {
    check(`${width}: fresh signup suggests editable USA and New York`,
      await page.locator('#join-country').inputValue() === 'United States'
      && await page.locator('#join-city').inputValue() === 'New York, NY');
    await page.locator('#join-country').selectOption('Canada');
    await page.locator('#join-city').selectOption('Other');
    await page.locator('#join-citytext').fill('A small town');
    await page.locator('#join-country').selectOption('United States');
    check(`${width}: changing country clears stale city`, await page.locator('#join-city').inputValue() === '');
    await page.locator('#join-back').click();
    await page.locator('#wz-next').click();
    check(`${width}: Back does not reapply New York to a deliberately cleared city`, await page.locator('#join-city').inputValue() === '');
    await page.locator('#join-city').selectOption('New York, NY');
    check(`${width}: country and city are native accessible dropdowns`, await page.getByRole('combobox', { name: 'Country', exact: true }).count() === 1
      && await page.getByRole('combobox', { name: 'City', exact: true }).count() === 1);
    await page.locator('#join-dob').fill('1994-03-02');
    await page.locator('#join-back').click();
    await page.locator('#wz-next').click();
    check(`${width}: Back preserves unsaved answers`, await page.locator('#join-city').inputValue() === 'New York, NY');
    await page.screenshot({ path: join(output, `${width}-essentials.png`) });
    await page.setViewportSize({ width, height: 400 });
    await page.locator('#wz-next').click();
    await page.locator('.wz-terms').waitFor();
    check(`${width}: short viewport keeps Continue reachable`, await page.locator('.wz-terms').isVisible());
    await page.setViewportSize({ width, height: 844 });
  }
  await page.locator('.wz-terms').waitFor();
  await page.reload();
  await page.locator('.wz-terms').waitFor();
  check(`${width}: refresh resumes at the agreement`, await page.locator('.wz-terms').isVisible());
  check(`${width}: agreement starts unticked`, await page.locator('#wz-next').isDisabled());
  check(`${width}: tour has not opened before agreement`, !await page.locator('#welcome-tour').isVisible());
  const required = page.locator('.tm-row:not(.tm-optional) input');
  for (let i = 0; i < await required.count(); i++) await required.nth(i).check();
  await page.screenshot({ path: join(output, `${width}-agreement.png`) });
  await page.locator('#wz-next').click();
  await page.locator('#auth-pop').waitFor({ state: 'hidden' });
  check(`${width}: agreement completes setup and durably retires the second tour`, !!(await f.user(uid)).prefs.onboarding.completedAt
    && !!(await f.user(uid)).welcomeTourAt);
  check(`${width}: essential form has no horizontal overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (role !== 'buyer') {
    await page.locator('.us-quick-start').waitFor();
    check(`${width}: only one photo requested`, await page.locator('.us-slot').count() === 1);
    await page.locator('#us-quick-title').fill('First piece');
    await page.locator('#us-file-front').setInputFiles({ name: 'art.webp', mimeType: 'image/webp', buffer: photo });
    await page.locator('.us-slot.filled').waitFor();
    await page.locator('#us-next').click();
    await page.getByText('Add a price greater than zero in USD.', { exact: true }).waitFor();
    await page.locator('#us-quick-price').fill('250');
    if (role === 'both') {
      await page.locator('#us-back').click();
      await page.locator('.us-backdrop').waitFor({ state: 'detached' });
      const draft = await f.db.prepare("SELECT id FROM artworks WHERE artist_id=? AND status='draft'").bind(uid).first();
      check(`${width}: closing the first piece saves a private draft`, !!draft?.id);
      await page.goto(`${base}/app?tab=studio&draft=${draft.id}`);
      await page.locator('#us-quick-price').waitFor();
      check(`${width}: returning resumes one photo and price without a second tour`, await page.locator('.us-slot').count() === 1
        && await page.locator('.us-slot.filled').count() === 1 && await page.locator('#us-quick-price').inputValue() === '250'
        && !await page.locator('#welcome-tour').isVisible());
    }
    await page.locator('#us-next').click();
    await page.getByText('Please confirm this is your own, human-made work.', { exact: true }).waitFor();
    await page.locator('#us-quick-ai').check();
    await page.screenshot({ path: join(output, `${width}-first-piece.png`) });
    failDraft = true;
    await page.locator('#us-next').click();
    await page.getByText('Draft save interrupted. Try again.', { exact: true }).waitFor();
    check(`${width}: failed draft save retains photo and title`, await page.locator('.us-slot.filled').count() === 1
      && await page.locator('#us-quick-title').inputValue() === 'First piece');
    losePublishReply = true;
    await page.locator('#us-next').click();
    await page.getByRole('button', { name: 'retry publication' }).waitFor();
    const savesBeforeRetry = writes.filter((w) => w.action === 'save').length;
    check(`${width}: lost publication response freezes fields while allowing retry`, await page.locator('#us-quick-price').isDisabled());
    await page.getByRole('button', { name: 'retry publication' }).click();
    await page.getByText('Your current storefront', { exact: true }).waitFor();
    check(`${width}: gallery reveal celebrates the published work`, await page.getByText('Your gallery has begun.', { exact: true }).isVisible());
    await page.evaluate(() => { window.__shared = ''; Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: async (text) => { window.__shared = text; } } }); });
    await page.locator('#us-first-share').click();
    check(`${width}: sharing links directly to the live piece on the artist storefront`, await page.evaluate(() => {
      const url = new URL(window.__shared); return url.pathname === '/app' && url.searchParams.get('tab') === 'artist'
        && !!url.searchParams.get('artist') && !!url.searchParams.get('art') && !url.searchParams.has('invite');
    }));
    check(`${width}: retry does not save stale draft data`, writes.filter((w) => w.action === 'save').length === savesBeforeRetry);
    await page.waitForFunction(() => document.querySelector('#us-storefront-preview img')?.style.borderImageSource.includes('url'));
    await page.screenshot({ path: join(output, `${width}-saved.png`) });
    const live = await f.call(getArtworks, null, null, `/api/artworks?artist=${uid}`);
    check(`${width}: exactly one piece public with price and checkout blocked`, live.data.artworks.length === 1
      && live.data.artworks[0].priceCents === 25000 && live.data.artworks[0].checkoutReady === false);
    check(`${width}: curtain and gold frame saved as actual storefront defaults`, (await f.user(uid)).studio.wall === 'bone'
      && (await f.user(uid)).studio.featuredList[0].frame === 'u_15');
    check(`${width}: framed preview fits the phone`, await page.evaluate(() => {
      const r = document.querySelector('#us-storefront-preview img').getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth;
    }));
    check(`${width}: storefront invitation is optional`, await page.locator('#us-first-customize').isVisible() && await page.locator('#us-first-skip').isVisible());
    {
      await page.locator('#us-first-customize').click();
      await page.locator('#room-close').waitFor();
      check(`${width}: storefront invitation opens the actual customizer`, await page.locator('#room-close').isVisible());
      check(`${width}: room editor is named and focused`, await page.locator('#rw-title').innerText() === 'Your room'
        && await page.locator('#rw-title').evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Shift+Tab');
      check(`${width}: keyboard focus stays inside the editor`, await page.locator('#rw-save').evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Tab');
      check(`${width}: keyboard wraps back to close`, await page.locator('#room-close').evaluate((el) => el === document.activeElement));
      check(`${width}: expensive frame choices are deferred until requested`, await page.locator('.rw-sw').count() === 0);
      check(`${width}: named wall choices expose their selected state`, await page.locator('.rw-swatch').count() === 8
        && await page.locator('.rw-swatch[data-wall="bone"]').getAttribute('aria-pressed') === 'true');
      const bounds = await page.locator('#room-pop .room-card').boundingBox();
      check(`${width}: editor stays within phone bounds`, bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 844);
      await page.screenshot({ path: join(output, `${width}-room-editor.png`) });
      if (width === 390) {
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.screenshot({ path: join(output, 'desktop-room-editor.png') });
        await page.setViewportSize({ width, height: 844 });
      }
      const before = writes.filter((w) => w.section === 'studio').length;
      await page.locator('.rw-swatch[data-wall="viridian"]').click();
      check(`${width}: wall preview follows unsaved choices`, await page.locator('#rw-room-scene').getAttribute('data-wall') === 'viridian'
        && writes.filter((w) => w.section === 'studio').length === before);
      check(`${width}: dark walls use the shared light caption ink`, await page.locator('#rw-room-scene').evaluate((el) => getComputedStyle(el).color === 'rgb(238, 240, 233)'));
      await page.screenshot({ path: join(output, `${width}-room-green.png`) });
      await page.locator('.rw-artwork > summary').click();
      await page.locator('.rw-featrow .rw-sw[data-frame="wood-oak"]').click();
      check(`${width}: chosen frame is exposed accessibly`, await page.locator('.rw-featrow .rw-sw[data-frame="wood-oak"]').getAttribute('aria-pressed') === 'true');
      await page.locator('#rw-note').fill('An exhibition in progress');
      await page.locator('.rw-artwork > summary').click();
      await page.locator('.rw-finishing > summary').click();
      check(`${width}: banner upload is keyboard accessible`, await page.locator('#rw-banner-add').evaluate((el) => el.tagName === 'BUTTON'));
      await page.locator('#rw-listening').fill('Evening jazz');
      await page.locator('.rw-finishing > summary').click();
      await page.locator('#rw-view').click();
      await page.locator('#rw-preview-back').waitFor();
      check(`${width}: full preview remains available`, await page.locator('#room-pop').isHidden());
      await page.locator('#rw-preview-back').click();
      check(`${width}: returning from preview preserves folded field values`, await page.locator('#rw-note').inputValue() === 'An exhibition in progress'
        && await page.locator('#rw-listening').inputValue() === 'Evening jazz');
      await page.keyboard.press('Escape');
      check(`${width}: accidental close cannot discard experimentation`, await page.locator('#rw-discard').isVisible());
      await page.locator('#rw-keep').click();
      await page.setViewportSize({ width, height: 400 });
      const shortSave = await page.locator('#rw-save').boundingBox();
      check(`${width}: room save remains reachable on a short screen`, shortSave.y >= 0 && shortSave.y + shortSave.height <= 400);
      await page.setViewportSize({ width, height: 844 });
      failRoom = true;
      await page.locator('#rw-save').click();
      await page.getByText('Room save interrupted. Try again.', { exact: true }).waitFor();
      check(`${width}: failed save keeps the design editable`, await page.locator('#rw-save').isEnabled()
        && await page.locator('#rw-room-scene').getAttribute('data-wall') === 'viridian');
      await page.locator('#rw-save').click();
      await page.locator('#room-pop').waitFor({ state: 'hidden' });
      const savedRoom = (await f.user(uid)).studio;
      check(`${width}: retry saves exact wall, frame and finishing text`, savedRoom.wall === 'viridian'
        && savedRoom.featuredList[0].frame === 'wood-oak' && savedRoom.note === 'An exhibition in progress'
        && savedRoom.listening === 'Evening jazz');
      check(`${width}: saving releases the background`, await page.locator('main').evaluate((el) => !el.inert));
    }
    await page.locator('#notif-btn').click();
    await page.getByRole('button', { name: /Enable purchases for your piece/ }).click();
    await page.locator('#us-title').waitFor();
    check(`${width}: boost reminder opens the published piece`, await page.locator('#us-title').innerText() === 'Edit this listing');
    await page.locator('#us-next').click();
    await page.locator('#us-next').click();
    await page.locator('#f-w').waitFor();
    check(`${width}: one-photo live piece can reach selling details without a second photo`, await page.locator('#f-w').isVisible());
    await page.locator('#f-w').fill('12');
    await page.locator('#f-h').fill('16');
    await page.locator('#f-shipfrom-country').selectOption('United States');
    await page.locator('#f-shipfrom-state').selectOption('NY');
    await page.locator('#f-shipfrom-city').selectOption('New York');
    await page.locator('#us-next').click();
    await page.locator('#f-ai').check();
    await page.locator('#us-next').click();
    await page.locator('.us-backdrop').waitFor({ state: 'detached' });
    const updated = await f.call(getArtworks, null, null, `/api/artworks?artist=${uid}`);
    check(`${width}: selling details save without unpublishing the piece`, updated.data.artworks[0].widthCm > 0
      && updated.data.artworks[0].status === 'live' && updated.data.artworks[0].checkoutReady === false);
    await page.locator('#profile-setup-reminder').click();
    await page.locator('#wz-avatar').waitFor({ state: 'attached' });
    check(`${width}: profile reminder includes deferred photo`, await page.locator('#wz-avatar-cv').isVisible());
  } else {
    await page.waitForFunction(() => new URLSearchParams(location.search).get('tab') === 'gallery');
    check(`${width}: buyer skip leads to Explore`, !await page.locator('.us-quick-start').count());
  }
  check(`${width}: no signed-in tour appeared even briefly, whether introduction was completed or skipped`, await page.evaluate(() => window.__tourAppearances === 0));
  await page.reload();
  await page.waitForFunction(() => !!window.__artFns);
  check(`${width}: completed registration and tour do not repeat`, !await page.locator('#welcome-tour').isVisible()
    && !await page.locator('#wizard').isVisible());
  if (role !== 'buyer') {
    const live = (await f.call(getArtworks, null, null, `/api/artworks?artist=${uid}`)).data.artworks[0];
    await page.goto(`${base}/app?tab=artist&artist=${uid}&art=${live.id}`);
    await page.locator('#art-pop:not([hidden])').waitFor();
    check(`${width}: visitor artwork opens with price and no buy control`, await page.locator('.art-price').innerText() === '$250'
      && await page.locator('#art-buy').count() === 0);
    check(`${width}: visitor view keeps the customized wall and frame`, await page.locator('#artist-view').getAttribute('data-wall') === 'viridian'
      && await page.locator('#av-feat-0 img').getAttribute('data-frame') === 'wood-oak');
  }
  check(`${width}: no uncaught browser errors (${errors.join('; ')})`, errors.length === 0);
  await context.close();
}
try {
  await scenario(390, 'artist');
  await scenario(320, 'both');
  await scenario(390, 'buyer');
} finally { await browser.close(); await f.dispose(); }
console.log(`${checks} phone onboarding checks passed`);
console.log(`Screenshots: ${output}`);
