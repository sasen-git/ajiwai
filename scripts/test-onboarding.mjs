import assert from 'node:assert/strict';
import { onboardingFixture } from './lib/onboarding-fixture.mjs';
import { onRequestPost as profile } from '../functions/api/profile.js';
import { onRequestPost as google } from '../functions/api/auth/google.js';
import { onRequestPost as email } from '../functions/api/auth/email.js';
import { onRequestGet as notices, onRequestPost as readNotices } from '../functions/api/notifications.js';
import { onRequestPost as tour } from '../functions/api/welcome-tour.js';
import { birthDateError, needsOnboarding, canStartFirstArtwork } from '../js/onboarding.js';
import { onRequestGet as analytics } from '../functions/api/analytics.js';
import { TERMS_VERSION, REQUIRED_KEYS, termsHash } from '../js/terms-text.js';
import { artistProfileSetupPending } from '../js/profile-setup.js';

let passed = 0;
const test = async (name, fn) => { await fn(); console.log(`PASS ${name}`); passed++; };
const f = await onboardingFixture();
const post = (id, body) => f.call(profile, id, body);
const agreement = { section: 'terms', version: TERMS_VERSION,
  clauses: Object.fromEntries(REQUIRED_KEYS.map((key) => [key, true])) };
try {
  await test('new Google accounts get resumable setup, existing accounts retain their progress', async () => {
    const a = await f.call(google, null, { devEmail: 'new@example.test' }, '/api/auth/google');
    assert.equal(a.status, 200);
    assert.ok(needsOnboarding(a.data.user));
    await f.db.prepare('UPDATE users SET prefs = ? WHERE id = ?').bind(
      '{"onboarding":{"version":1,"completedAt":100},"pins":{"works":["a"]}}', a.data.user.id).run();
    const b = await f.call(google, null, { devEmail: 'new@example.test' }, '/api/auth/google');
    assert.equal(b.data.user.id, a.data.user.id);
    assert.equal(needsOnboarding(b.data.user), false);
    assert.deepEqual(b.data.user.prefs.pins.works, ['a']);
  });
  await f.seed('artist', 'artist');
  await test('email-code signup receives the same resumable setup without inventing a display name', async () => {
    f.env.INVITE_CODE = 'AJW-TEST-EMAIL';
    const address = 'new-email@example.test';
    const sent = await f.call(email, null, { step: 'send', email: address, inviteCode: f.env.INVITE_CODE }, '/api/auth/email');
    assert.equal(sent.status, 200);
    const verified = await f.call(email, null, { step: 'verify', email: address,
      code: sent.data.devCode, inviteCode: f.env.INVITE_CODE }, '/api/auth/email');
    assert.equal(verified.status, 200);
    assert.ok(needsOnboarding(verified.data.user));
    assert.equal(verified.data.user.name, '');
  });
  await test('legacy accounts are not enrolled or falsely marked complete by the new endpoint', async () => {
    await f.seed('legacy', 'artist');
    await f.db.prepare("UPDATE users SET prefs = '{}' WHERE id = 'legacy'").run();
    assert.equal((await post('legacy', { section: 'onboarding', step: 'complete' })).status, 409);
    assert.equal((await f.raw('legacy')).prefs, '{}');
  });
  await test('short setup cannot complete with missing questions or agreement', async () => {
    assert.equal((await post('artist', { section: 'onboarding', step: 'complete' })).status, 409);
    assert.equal((await post('artist', { section: 'onboarding', step: 'name', displayName: ' ' })).status, 400);
    assert.equal((await post('artist', { section: 'onboarding', step: 'name', displayName: 'Mika' })).status, 200);
    assert.equal((await post('artist', { section: 'onboarding', step: 'complete' })).status, 409);
  });
  await test('age validation is on the server, including the actual thirteenth birthday', async () => {
    const now = new Date('2026-10-11T12:00:00Z');
    assert.equal(birthDateError('2013-10-11', now), '');
    assert.match(birthDateError('2013-10-12', now), /at least 13/);
    assert.match(birthDateError('2000-02-31', now), /Check/);
    const bad = await post('artist', { section: 'onboarding', step: 'artist', city: 'NYC', country: 'USA', dob: '2025-01-01' });
    assert.equal(bad.status, 400);
    assert.equal((await f.raw('artist')).dob, '');
  });
  await test('essential answers persist without collecting a photo or publishing private identity', async () => {
    const identity = '{"gender":{"values":["Woman"],"vis":"private"}}';
    await f.db.prepare('UPDATE users SET identity = ?, show_city = 0 WHERE id = ?').bind(identity, 'artist').run();
    const saved = await post('artist', { section: 'onboarding', step: 'artist', city: 'New York', country: 'United States', dob: '1995-03-04' });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.user.prefs.onboarding.artistSaved, true);
    const row = await f.raw('artist');
    assert.equal(row.identity, identity);
    assert.equal(row.show_age, 'private');
    assert.equal(row.show_city, 0);
    assert.equal(row.avatar, '');
    assert.equal((await post('artist', { section: 'onboarding', step: 'complete' })).status, 409);
  });
  await test('the existing agreement remains explicit, versioned and recorded with its exact hash', async () => {
    assert.equal((await post('artist', { ...agreement, clauses: {} })).status, 400);
    assert.equal((await post('artist', { ...agreement, version: 'old' })).status, 409);
    assert.equal((await post('artist', agreement)).status, 200);
    const row = await f.db.prepare('SELECT * FROM agreements WHERE user_id = ?').bind('artist').first();
    assert.equal(row.text_sha256, await termsHash());
    assert.equal((await f.raw('artist')).consent_promo, 0);
  });
  await test('completion sets a durable profile reminder and its retry preserves the original time', async () => {
    const result = await post('artist', { section: 'onboarding', step: 'complete' });
    assert.equal(result.status, 200);
    assert.equal(needsOnboarding(result.data.user), false);
    assert.ok(artistProfileSetupPending(result.data.user));
    assert.equal(result.data.user.welcomeTourAt, result.data.user.prefs.onboarding.completedAt);
    const retry = await post('artist', { section: 'onboarding', step: 'complete' });
    assert.deepEqual(retry.data.user.prefs, result.data.user.prefs);
    assert.equal(retry.data.user.welcomeTourAt, result.data.user.welcomeTourAt);
    const edit = await post('artist', { section: 'onboarding', step: 'name', displayName: 'wrong' });
    assert.equal(edit.status, 409);
  });
  await test('a buyer finishes without artist questions or artist reminders', async () => {
    await f.seed('buyer', 'buyer');
    await post('buyer', { section: 'onboarding', step: 'name', displayName: 'Alex' });
    await post('buyer', agreement);
    const done = await post('buyer', { section: 'onboarding', step: 'complete' });
    assert.equal(done.status, 200);
    assert.equal(artistProfileSetupPending(done.data.user), false);
    assert.equal(done.data.user.dob, '');
    assert.ok(done.data.user.welcomeTourAt);
  });
  await test('a buyer-only invitation still cannot acquire an artist role', async () => {
    await f.seed('restricted', 'buyer');
    await f.db.prepare("INSERT INTO invites VALUES ('BUYER-ONLY','buyer')").run();
    await f.db.prepare("UPDATE users SET invite_code = 'BUYER-ONLY' WHERE id = 'restricted'").run();
    assert.equal((await post('restricted', { section: 'roles', roles: ['buyer','artist'] })).status, 403);
  });
  await test('draft reminder stays unread until resolved and only exposes the owner’s draft', async () => {
    await f.db.prepare("INSERT INTO artworks (id,artist_id,title,status,updated_at) VALUES ('own','artist','First work','draft',100)").run();
    await f.db.prepare("INSERT INTO artworks (id,artist_id,title,status,updated_at) VALUES ('other','buyer','Other private work','draft',200)").run();
    let r = await f.call(notices, 'artist');
    assert.equal(r.data.unread, 2);
    assert.match(r.data.items[0].href, /draft=own/);
    assert.equal(r.data.items.some((x) => x.body.includes('Other private')), false);
    assert.equal((await f.call(readNotices, 'artist', { read: 'all' })).data.unread, 2);
    await f.db.prepare("UPDATE artworks SET status = 'archived' WHERE id = 'own'").run();
    r = await f.call(notices, 'artist');
    assert.equal(r.data.unread, 1);
    assert.equal(r.data.items[0].kind, 'profile_setup');
  });
  await test('the tour completion remains once per account across retries', async () => {
    const first = await f.call(tour, 'artist', {});
    const second = await f.call(tour, 'artist', {});
    assert.ok(first.data.user.welcomeTourAt);
    assert.equal(second.data.user.welcomeTourAt, first.data.user.welcomeTourAt);
  });
  await test('first-piece recovery never downgrades richer or published listings', () => {
    const user = { roles: ['artist'], prefs: { onboarding: { version: 1, completedAt: 1 } } };
    const draft = { status: 'draft', photos: [{ role: 'front' }] };
    assert.equal(canStartFirstArtwork(user, draft), true);
    for (const listing of [{ ...draft, status: 'live' }, { ...draft, published_at: 1 },
      { ...draft, photos: [{ role: 'front' }, { role: 'angle' }] }]) {
      assert.equal(canStartFirstArtwork(user, listing), false);
    }
    assert.equal(canStartFirstArtwork({ ...user, demo: true }, draft), false);
    assert.equal(canStartFirstArtwork({ ...user, roles: ['buyer'] }, draft), false);
    assert.equal(canStartFirstArtwork({ ...user, prefs: {} }, draft), false);
  });
  await test('journey counts are admin-only, distinct by browser, and respect time/bot/owner filters', async () => {
    await f.db.prepare(`CREATE TABLE analytics_events (ts INTEGER, ct INTEGER, visitor TEXT, session TEXT,
      type TEXT, name TEXT, frm TEXT, path TEXT, ref TEXT, city TEXT, region TEXT, country TEXT,
      dur INTEGER, newv INTEGER DEFAULT 0, device TEXT, ua TEXT, asn TEXT, bot INTEGER DEFAULT 0, user_id TEXT)`).run();
    await f.db.prepare('CREATE TABLE hidden_visitors (visitor TEXT)').run();
    await f.db.prepare('CREATE TABLE own_visitors (visitor TEXT)').run();
    await f.db.prepare("INSERT INTO own_visitors VALUES ('owner')").run();
    const now = Date.now();
    for (const [visitor, bot, ts] of [['visitor', 0, now], ['visitor', 0, now], ['owner', 0, now],
      ['bot', 1, now], ['old', 0, now - 864e5 * 40]]) {
      await f.db.prepare('INSERT INTO analytics_events (visitor,session,type,name,ts,ct,bot) VALUES (?,?,?,?,?,?,?)')
        .bind(visitor, visitor, 'onboarding', 'First artwork published', ts, ts, bot).run();
    }
    assert.equal((await f.call(analytics, 'artist')).status, 403);
    f.env.ADMIN_EMAILS = 'artist@example.test';
    const read = (suffix = '') => f.call(analytics, 'artist', null, '/api/analytics?window=7d' + suffix);
    const normal = await read();
    assert.equal(normal.status, 200);
    assert.equal(normal.data.onboarding[0].visitors, 1);
    assert.equal((await read('&own=show')).data.onboarding[0].visitors, 2);
    assert.equal((await read('&bots=show')).data.onboarding[0].visitors, 2);
    assert.equal((await read('&own=show&bots=show')).data.onboarding[0].visitors, 3);
    delete f.env.ADMIN_EMAILS;
  });
} finally { await f.dispose(); }
console.log(`${passed} onboarding checks passed`);
