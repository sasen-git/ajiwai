import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { makeSession } from '../functions/lib/session.js';
import {
  artistBasicsComplete, artistPracticeComplete, artistProfileSetupPending,
  profileSetupRecord, withProfileSetup,
} from '../js/profile-setup.js';
import { onRequestPost as profilePost } from '../functions/api/profile.js';
import {
  onRequestGet as notificationsGet, onRequestPost as notificationsPost,
} from '../functions/api/notifications.js';

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
};

const completeArtist = {
  roles: 'artist', name: 'Mika', avatar: 'data:image/jpeg;base64,PROFILE',
  dob: '1995-01-01', city: 'Toronto', country: 'CA',
  practice: JSON.stringify({
    types: ['Painting'], materials: 'oil', styles: ['Abstract'],
    themes: 'home', training: 'self-taught', stage: 'emerging',
  }),
  prefs: '{}',
};

await test('profile setup rules distinguish the required basics and practice details', () => {
  assert.equal(artistBasicsComplete(completeArtist), true);
  assert.equal(artistBasicsComplete({ ...completeArtist, avatar: '' }), false);
  assert.equal(artistPracticeComplete(completeArtist), true);
  assert.equal(artistPracticeComplete({ ...completeArtist, practice: '{}' }), false);
  const deferred = withProfileSetup('{}', 'deferred', 10);
  assert.deepEqual(deferred.profileSetup, { deferredAt: 10, completedAt: null });
  assert.equal(artistProfileSetupPending({ ...completeArtist, prefs: deferred }), true);
  const completed = withProfileSetup(deferred, 'complete', 20);
  assert.deepEqual(profileSetupRecord({ prefs: completed }), { deferredAt: 10, completedAt: 20 });
  assert.equal(artistProfileSetupPending({ ...completeArtist, prefs: completed }), false);
});

const SECRET = 'profile-setup-test-secret';
const USER_ID = 'artist-1';
const mf = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("ok") } }',
  compatibilityDate: '2026-05-03',
  d1Databases: { DB: `profile-setup-${crypto.randomUUID()}` },
});
const db = await mf.getD1Database('DB');
const env = { DB: db, SESSION_SECRET: SECRET };

await db.prepare(`CREATE TABLE users (
  id TEXT PRIMARY KEY, email TEXT, roles TEXT DEFAULT '', name TEXT DEFAULT '',
  artist_display TEXT DEFAULT '', avatar TEXT DEFAULT '', dob TEXT DEFAULT '',
  city TEXT DEFAULT '', country TEXT DEFAULT '', practice TEXT DEFAULT '{}',
  prefs TEXT DEFAULT '{}'
)`).run();
await db.prepare(`CREATE TABLE notifications (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL,
  subject_id TEXT DEFAULT '', title TEXT NOT NULL, body TEXT DEFAULT '',
  href TEXT DEFAULT '', read_at INTEGER, created_at INTEGER NOT NULL
)`).run();
await db.prepare(`INSERT INTO users
  (id,email,roles,name,artist_display,avatar,dob,city,country,practice,prefs)
  VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(
  USER_ID, 'mika@example.test', completeArtist.roles, completeArtist.name,
  completeArtist.name, completeArtist.avatar, completeArtist.dob,
  completeArtist.city, completeArtist.country, '{}', '{}',
).run();

const cookie = `ajw_sess=${await makeSession(USER_ID, SECRET)}`;
const call = async (handler, body) => {
  const response = await handler({
    request: new Request('https://ajiw.ai/api/test', {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
  });
  return { response, data: await response.json() };
};

await test('deferring setup creates a persistent unread reminder without a notification row', async () => {
  const deferred = await call(profilePost, { section: 'profileSetup', state: 'deferred' });
  assert.equal(deferred.response.status, 200, deferred.data.error);
  assert.ok(deferred.data.user.prefs.profileSetup.deferredAt);
  assert.equal(deferred.data.user.prefs.profileSetup.completedAt, null);

  let notice = await call(notificationsGet);
  assert.equal(notice.data.unread, 1);
  assert.equal(notice.data.items[0].kind, 'profile_setup');
  assert.equal(notice.data.items[0].read, false);
  assert.match(notice.data.items[0].href, /profile=finish-profile/);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM notifications').first()).n, 0,
    'the reminder is derived from incomplete setup rather than duplicated as events');

  notice = await call(notificationsPost, { read: 'all' });
  assert.equal(notice.data.unread, 1, 'mark all cannot dismiss unfinished setup');
  notice = await call(notificationsPost, { ids: [`profile-setup-${USER_ID}`] });
  assert.equal(notice.data.unread, 1, 'opening the reminder cannot dismiss it either');
});

await test('setup cannot be called complete before the required practice fields exist', async () => {
  const result = await call(profilePost, { section: 'profileSetup', state: 'complete' });
  assert.equal(result.response.status, 409);
  assert.match(result.data.error, /practice/);
  assert.equal((await call(notificationsGet)).data.unread, 1);
});

await test('finishing the practice removes the reminder on every device', async () => {
  await db.prepare('UPDATE users SET practice = ? WHERE id = ?')
    .bind(completeArtist.practice, USER_ID).run();
  const result = await call(profilePost, { section: 'profileSetup', state: 'complete' });
  assert.equal(result.response.status, 200, result.data.error);
  assert.ok(result.data.user.prefs.profileSetup.completedAt);
  const notice = await call(notificationsGet);
  assert.equal(notice.data.unread, 0);
  assert.deepEqual(notice.data.items, []);
});

await mf.dispose();
console.log(`\n${passed} profile-setup checks passed`);
