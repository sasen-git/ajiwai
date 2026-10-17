// Real auth/listing handlers and notification reads against disposable D1/R2.
// No live accounts, invitations, email, Google tokens or production writes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { onboardingFixture } from './lib/onboarding-fixture.mjs';
import { makeSession } from '../functions/lib/session.js';
import { notifyAdminsOfSignup, notifyAdminsOfArtwork, notifyAdminsOfReport } from '../functions/lib/notify.js';
import { onRequestPost as google } from '../functions/api/auth/google.js';
import { onRequestPost as email } from '../functions/api/auth/email.js';
import { onRequestPost as listings } from '../functions/api/listings.js';
import { onRequestGet as notices, onRequestPost as readNotices } from '../functions/api/notifications.js';

const f = await onboardingFixture();
let passed = 0;
const test = async (name, fn) => { await fn(); console.log(`PASS ${name}`); passed++; };
const nativeFetch = globalThis.fetch;
const googleCalls = [];
const mails = [];
globalThis.fetch = async (url, ...args) => {
  if (String(url) === 'https://api.resend.com/emails') {
    mails.push(JSON.parse(args[0].body));
    return Response.json({ id: 'test-mail-only' });
  }
  if (!String(url).startsWith('https://oauth2.googleapis.com/tokeninfo?')) return nativeFetch(url, ...args);
  googleCalls.push(String(url));
  const address = new URL(url).searchParams.get('id_token');
  if (address === 'invalid') return new Response('{}', { status: 401 });
  return Response.json({ sub: `google-${address}`, email: address, name: 'New Artist',
    aud: 'test-client', iss: 'https://accounts.google.com', email_verified: true });
};
const call = async (handler, id, body = null, env = f.env) => {
  const pending = [];
  const cookie = id ? `ajw_sess=${await makeSession(id, env.SESSION_SECRET)}` : '';
  const response = await handler({ env, waitUntil: (p) => pending.push(p),
    request: new Request('https://example.test/api', { method: body ? 'POST' : 'GET',
      headers: { cookie, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }) });
  await Promise.all(pending);
  return { status: response.status, data: await response.json(), scheduled: pending.length };
};
const rows = async (kind, subject) => (await f.db.prepare(
  'SELECT * FROM notifications WHERE kind = ? AND subject_id = ? ORDER BY user_id')
  .bind(kind, subject).all()).results;
const total = async () => (await f.db.prepare('SELECT COUNT(*) n FROM notifications').first()).n;
const assertAdmins = (items) => assert.deepEqual(items.map((n) => n.user_id), ['admin-a', 'admin-b']);
const save = async (owner, id = null) => {
  const photo = { key: await f.upload(owner), origKey: await f.upload(owner, 'orig'), role: 'front' };
  const result = await call(listings, owner, { action: 'save', ...(id ? { id } : {}), aiConfirmFresh: true,
    fields: { title: 'Blue study', price: 120, widthCm: 20, heightCm: 30, aiConfirm: true }, photos: [photo] });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data.listing;
};
const artist = async (id) => {
  await f.seed(id, 'artist');
  await f.db.prepare('UPDATE users SET name=?, terms_at=100, invite_code=?, prefs=? WHERE id=?')
    .bind('Mika', 'CARD', '{"onboarding":{"version":1,"completedAt":100}}', id).run();
};
try {
  // Match the production invitation consumption contract, including rollback
  // when a competing redemption wins after the initial invite check.
  for (const sql of [
    "ALTER TABLE invites ADD COLUMN email TEXT DEFAULT ''",
    'ALTER TABLE invites ADD COLUMN max_uses INTEGER DEFAULT 100',
    'ALTER TABLE invites ADD COLUMN uses INTEGER DEFAULT 0',
    'ALTER TABLE invites ADD COLUMN expires_at INTEGER',
    'ALTER TABLE invites ADD COLUMN revoked_at INTEGER',
    'CREATE TABLE invite_redemptions (code TEXT, user_id TEXT UNIQUE, email TEXT, country TEXT, at INTEGER)',
    readFileSync(new URL('../db/migrations/schema_v33.sql', import.meta.url), 'utf8'),
    `CREATE TRIGGER refuse_test_redemption BEFORE INSERT ON invite_redemptions
      WHEN NEW.code = 'RACE' BEGIN SELECT RAISE(IGNORE); END`,
    "INSERT INTO invites(code,role) VALUES ('CARD','artist'),('RACE','artist')",
  ]) await f.db.prepare(sql).run();
  await f.seed('admin-a'); await f.seed('admin-b'); await f.seed('ordinary', 'buyer');
  f.env.ADMIN_EMAILS = ' ADMIN-A@example.test,admin-b@example.test,admin-a@example.test ';
  f.env.OWN_EMAILS = 'ordinary@example.test'; // analytics ownership is NOT admin authority
  f.env.GOOGLE_CLIENT_ID = 'test-client';
  let joined;
  await test('Google signup alerts each configured admin only after successful invite redemption', async () => {
    const r = await call(google, null, { credential: 'google-new@example.test', inviteCode: 'CARD' });
    assert.equal(r.status, 200); assert.equal(r.scheduled, 1);
    joined = r.data.user;
    assert.equal(joined.isAdmin, false);
    assert.equal((await f.raw(joined.id)).invite_code, 'CARD');
    const items = await rows('admin_signup', joined.id);
    assertAdmins(items);
    assert.ok(items.every((n) => n.read_at === null && n.body.includes(joined.email)));
    assert.ok(items.every((n) => n.href === '/app?tab=admin'));
    assert.equal(googleCalls.length, 1, 'exercise verified Google path, not dev bypass');
  });
  await test('repeat Google sign-in and linking Google to an existing email do not alert', async () => {
    const before = await total();
    assert.equal((await call(google, null, { credential: joined.email })).status, 200);
    assert.equal((await call(google, null, { credential: 'ordinary@example.test' })).status, 200);
    assert.equal(await total(), before);
  });
  await test('invalid tokens, invalid invites and lost redemptions create no signup alerts', async () => {
    const before = await total();
    assert.equal((await call(google, null, { credential: 'invalid', inviteCode: 'CARD' })).status, 401);
    assert.equal((await call(google, null, { credential: 'no-invite@example.test', inviteCode: 'bad' })).status, 403);
    assert.equal((await call(google, null, { credential: 'lost-google@example.test', inviteCode: 'RACE' })).status, 409);
    assert.equal(await f.db.prepare('SELECT id FROM users WHERE email=?').bind('lost-google@example.test').first(), null);
    assert.equal(await total(), before);
  });
  await test('email sends and wrong codes are quiet; verified new account raises the bell once', async () => {
    const address = 'email-new@example.test', before = await total();
    const sent = await call(email, null, { step: 'send', email: address, inviteCode: 'CARD' });
    assert.equal(sent.status, 200); assert.equal(await total(), before);
    assert.equal((await call(email, null, { step: 'verify', email: address, code: 'wrong' })).status, 400);
    assert.equal(await total(), before);
    const body = { step: 'verify', email: address, code: sent.data.devCode };
    const r = await call(email, null, body);
    assert.equal(r.status, 200); assert.equal(r.scheduled, 1);
    assert.equal(r.data.user.name, '');
    assertAdmins(await rows('admin_signup', r.data.user.id));
    assert.equal((await call(email, null, body)).status, 400);
    const again = await call(email, null, { step: 'send', email: address });
    assert.equal((await call(email, null, { ...body, code: again.data.devCode })).status, 200);
    assert.equal(await total(), before + 2);
  });
  await test('email invitation lost during redemption leaves no account or notification', async () => {
    const address = 'lost-email@example.test', before = await total();
    const sent = await call(email, null, { step: 'send', email: address, inviteCode: 'RACE' });
    assert.equal(sent.status, 200);
    assert.equal((await call(email, null, { step: 'verify', email: address, code: sent.data.devCode })).status, 409);
    assert.equal(await f.db.prepare('SELECT id FROM users WHERE email=?').bind(address).first(), null);
    assert.equal(await total(), before);
  });
  // From here on, give mail a configured transport and trap it. Bell-only
  // assertions must not pass just because this test forgot an email API key.
  f.env.RESEND_API_KEY = 'notification-test-only';
  await artist('uploader');
  let draft;
  await test('private photo saves, autosaves and invalid submissions do not claim new public artwork', async () => {
    const before = await total();
    draft = await save('uploader');
    await save('uploader', draft.id);
    const bad = await call(listings, 'uploader', { action: 'save', fields: { title: 'Empty' } });
    assert.equal(bad.status, 200);
    assert.equal((await call(listings, 'uploader', { action: 'submit', id: bad.data.listing.id })).status, 400);
    assert.equal(await total(), before);
  });
  await test('submission alerts admins and links to moderation without publishing the work', async () => {
    const result = await call(listings, 'uploader', { action: 'submit', id: draft.id });
    assert.equal(result.status, 200); assert.equal(result.scheduled, 1);
    assert.equal((await f.db.prepare('SELECT status FROM artworks WHERE id=?').bind(draft.id).first()).status, 'submitted');
    const items = await rows('admin_artwork', draft.id);
    assertAdmins(items);
    assert.ok(items.every((n) => n.title.includes('Mika') && n.body.includes('Ready for review')));
    assert.ok(items.every((n) => n.href === '/app?tab=admin&admin=moderation'));
  });
  await test('re-submission does not duplicate an alert or make a read alert unread again', async () => {
    const items = await rows('admin_artwork', draft.id);
    await call(readNotices, 'admin-a', { ids: [items[0].id] });
    await f.db.prepare("UPDATE artworks SET status='changes_requested' WHERE id=?").bind(draft.id).run();
    assert.equal((await call(listings, 'uploader', { action: 'submit', id: draft.id })).status, 200);
    const after = await rows('admin_artwork', draft.id);
    assert.equal(after.length, 2); assert.ok(after[0].read_at);
  });
  await artist('first-piece');
  let live;
  await test('immediate first-piece publication alerts once and links to that exact storefront piece', async () => {
    live = await save('first-piece');
    const body = { action: 'publish_first', id: live.id };
    assert.equal((await call(listings, 'first-piece', body)).status, 200);
    const replies = await Promise.all([call(listings, 'first-piece', body), call(listings, 'first-piece', body)]);
    assert.ok(replies.every((r) => r.status === 200));
    const items = await rows('admin_artwork', live.id);
    assertAdmins(items);
    assert.ok(items.every((n) => n.body.includes('Published')));
    const target = new URL(items[0].href, 'https://example.test');
    assert.equal(target.searchParams.get('artist'), 'first-piece');
    assert.equal(target.searchParams.get('art'), live.id);
    const fail = await save('first-piece');
    assert.equal((await call(listings, 'first-piece', { action: 'publish_first', id: fail.id })).status, 409);
    assert.equal((await rows('admin_artwork', fail.id)).length, 0);
  });
  await test('concurrent delivery is atomically deduped with or without the actor column', async () => {
    const before = await rows('admin_signup', joined.id);
    await call(readNotices, 'admin-a', { ids: [before[0].id] });
    const readAt = (await rows('admin_signup', joined.id))[0].read_at;
    await Promise.all(Array.from({ length: 4 }, () => notifyAdminsOfSignup(f.env, f.db, joined)));
    assert.equal((await rows('admin_signup', joined.id)).length, 2);
    await f.db.prepare('ALTER TABLE notifications ADD COLUMN actor_id TEXT').run();
    const user = { id: 'new-actor-event', name: 'Artist' };
    await Promise.all(Array.from({ length: 4 }, () => notifyAdminsOfSignup(f.env, f.db, user)));
    assertAdmins(await rows('admin_signup', user.id));
    assert.ok((await rows('admin_signup', user.id)).every((n) => n.actor_id === user.id));
    const after = await rows('admin_signup', joined.id);
    assert.equal(after[0].read_at, readAt);
    assert.ok(after[0].read_at);
  });
  await test('bell counts/read state are account-scoped and ordinary users cannot read admin alerts', async () => {
    const own = await call(notices, 'admin-a');
    assert.ok(own.data.unread > 0);
    assert.ok(own.data.items.some((n) => n.kind === 'admin_signup'));
    const stranger = await call(notices, 'ordinary');
    assert.equal(stranger.data.unread, 0); assert.deepEqual(stranger.data.items, []);
    await call(readNotices, 'ordinary', { ids: own.data.items.map((n) => n.id) });
    assert.equal((await call(notices, 'admin-a')).data.unread, own.data.unread);
    assert.equal((await call(readNotices, 'admin-a', { read: 'all' })).data.unread, 0);
    assert.ok((await call(notices, 'admin-b')).data.unread > 0);
    assert.equal((await call(notices, null)).data.unread, 0);
  });
  await test('no configured admins means no notification recipients, including OWN_EMAILS', async () => {
    const before = await total();
    await notifyAdminsOfSignup({ ...f.env, ADMIN_EMAILS: '' }, f.db, { id: 'nobody' });
    assert.equal(await total(), before);
  });
  await test('notification storage failure never prevents successful signup or publication', async () => {
    const broken = { ...f.env, DB: {
      prepare(sql) {
        if (sql.includes('INSERT INTO notifications')) throw new Error('test notification storage unavailable');
        return f.db.prepare(sql);
      },
      batch: (statements) => f.db.batch(statements),
    } };
    const r = await call(google, null, { credential: 'survives@example.test', inviteCode: 'CARD' }, broken);
    assert.equal(r.status, 200); assert.ok(await f.raw(r.data.user.id));
    await artist('survives-art');
    const a = await save('survives-art');
    assert.equal((await call(listings, 'survives-art', { action: 'publish_first', id: a.id }, broken)).status, 200);
    assert.equal((await f.db.prepare('SELECT status FROM artworks WHERE id=?').bind(a.id).first()).status, 'live');
  });
  await test('existing report notifications still use the same admin allowlist', async () => {
    await notifyAdminsOfReport(f.env, f.db, { id: 'report-1', kind: 'idea', who: 'Mika', note: 'A thought' });
    assertAdmins(await rows('report', 'report-1'));
  });
  await test('artwork helper refuses private, paused and incomplete event shapes', async () => {
    const before = await total();
    for (const status of ['draft', 'paused', 'archived']) {
      await notifyAdminsOfArtwork(f.env, f.db, { artist: { id: 'uploader' }, artwork: { id: 'hidden', status } });
    }
    assert.equal(await total(), before);
  });
  await test('signup and artwork activity are bell-only even when email is configured', async () => {
    await notifyAdminsOfSignup(f.env, f.db, { id: 'bell-only', name: 'New user', email: 'new@example.test' });
    await notifyAdminsOfArtwork(f.env, f.db, {
      artist: { id: 'bell-only', name: 'New user' }, artwork: { id: 'bell-only-piece', title: 'A work', status: 'live' },
    });
    assert.deepEqual(mails, []);
  });
  await test('clicking an artwork bell item opens the exact visitor storefront, not stale Explore data', () => {
    const source = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
    const fn = source.slice(source.indexOf('function openNotification(n)'), source.indexOf('\nasync function openDraftFromNotice'));
    assert.ok(fn.includes('closeNotifPop'), 'real notification handler must be found');
    const opened = [], read = [];
    const event = { id: 'notice', kind: 'admin_artwork', read: false,
      href: '/app?tab=artist&artist=artist%20id&art=work%2Fid' };
    runInNewContext(`${fn}\nopenNotification(event);`, {
      event, URL, location: { origin: 'https://example.test' },
      markRead: (ids) => read.push(...ids), renderNotifList() {}, closeNotifPop() {},
      openArtistView: (id, options) => opened.push({ id, ...options }),
      switchTab() { throw new Error('must delegate route ownership to storefront'); },
    });
    assert.deepEqual(opened, [{ id: 'artist id', asVisitor: true, artworkId: 'work/id' }]);
    assert.deepEqual(read, ['notice']);
  });
} finally {
  globalThis.fetch = nativeFetch;
  await f.dispose();
}
console.log(`${passed} admin notification checks passed`);
