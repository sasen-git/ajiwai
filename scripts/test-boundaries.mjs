import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { artistCard } from '../functions/lib/session.js';
import { redeemInvite, tooMany } from '../functions/lib/invites.js';
import { claimCheckoutReservation } from '../functions/api/checkout.js';
import { cleanupExpiredRoomPhotos } from '../functions/lib/room-pool-retention.js';

const mf = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("ok") } }',
  compatibilityDate: '2026-05-03',
  d1Databases: { DB: `boundaries-${crypto.randomUUID()}` },
  r2Buckets: { MEDIA: `boundaries-media-${crypto.randomUUID()}` },
});
const db = await mf.getD1Database('DB');
const media = await mf.getR2Bucket('MEDIA');
const env = { DB: db, MEDIA: media };

const schema = [
  `CREATE TABLE rate_limits (
    bucket TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, window_start INTEGER NOT NULL
  )`,
  `CREATE TABLE invites (
    code TEXT PRIMARY KEY, email TEXT DEFAULT '', role TEXT DEFAULT 'artist',
    max_uses INTEGER NOT NULL DEFAULT 1, uses INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER, revoked_at INTEGER, created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE invite_redemptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL, user_id TEXT NOT NULL,
    email TEXT DEFAULT '', country TEXT DEFAULT '', at INTEGER NOT NULL
  )`,
  'CREATE UNIQUE INDEX idx_redemptions_user ON invite_redemptions (user_id)',
  `CREATE TABLE users (id TEXT PRIMARY KEY, invite_code TEXT DEFAULT '')`,
  `CREATE TRIGGER invite_redemption_count AFTER INSERT ON invite_redemptions BEGIN
    UPDATE invites SET uses = uses + 1
     WHERE code = NEW.code AND uses < max_uses;
  END`,
  `CREATE TABLE checkout_reservations (
    id TEXT PRIMARY KEY, artwork_id TEXT NOT NULL, user_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active', expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL, user_slot INTEGER
  )`,
  `CREATE UNIQUE INDEX idx_res_one_active
    ON checkout_reservations (artwork_id) WHERE status = 'active'`,
  `CREATE UNIQUE INDEX idx_checkout_user_active_slot
    ON checkout_reservations (user_id, user_slot)
    WHERE status = 'active' AND user_slot IS NOT NULL`,
  `CREATE TABLE room_pool (
    id INTEGER PRIMARY KEY AUTOINCREMENT, r2_key TEXT NOT NULL,
    expires_at INTEGER, created_at INTEGER NOT NULL
  )`,
];
await db.batch(schema.map((sql) => db.prepare(sql)));

const artist = {
  id: 'artist-1', name: 'Private legal name', artist_display: 'Studio Name',
  full_name: 'Private Full Name', show_full_name: 0,
  pronouns: 'they/them', dob: '1984-01-01', show_age: 'private',
  city: 'Toronto', country: 'CA', show_city: 0,
  bio: 'Biography', avatar: '/avatar.jpg', tags: '["painting"]',
  identity: '{"gender":{"vis":"show","values":["Nonbinary"]}}',
  links: 'https://example.test', languages: 'English',
  practice: '{"years":"10"}', public_profile: 1, pub_sections: '{}',
};
const defaultCard = artistCard(artist, 7);
assert.equal(defaultCard.name, 'Studio Name');
assert.equal(defaultCard.fullName, '');
assert.equal(defaultCard.age, '');
assert.equal(defaultCard.location, 'CA');
assert.equal(defaultCard.bio, 'Biography');
assert.deepEqual(defaultCard.tags, ['painting']);
assert.equal(defaultCard.followers, 7);
assert.equal(artistCard({ ...artist, public_profile: 0 }), null);
const hiddenCard = artistCard({
  ...artist,
  pub_sections: JSON.stringify({ bio: false, tags: false, practice: false,
    languages: false, links: false }),
});
assert.equal(hiddenCard.bio, '');
assert.deepEqual(hiddenCard.tags, []);
assert.deepEqual(hiddenCard.practice, {});
assert.equal(hiddenCard.languages, '');
assert.equal(hiddenCard.links, '');
console.log('PASS  public artist serialization obeys profile and block visibility');

const throttled = await Promise.all(
  Array.from({ length: 20 }, () => tooMany(env, 'parallel-limit', 5, 60_000)),
);
assert.equal(throttled.filter(Boolean).length, 15);
assert.equal((await db.prepare('SELECT count FROM rate_limits WHERE bucket = ?')
  .bind('parallel-limit').first()).count, 20);
console.log('PASS  concurrent rate-limit increments lose no updates');

await db.prepare(
  `INSERT INTO invites (code, max_uses, uses, created_at) VALUES ('AJW-ONE',1,0,?)`,
).bind(Date.now()).run();
await db.batch(['user-a', 'user-b'].map((id) =>
  db.prepare('INSERT INTO users (id) VALUES (?)').bind(id)));
const staleInviteCheck = {
  ok: true,
  invite: await db.prepare('SELECT * FROM invites WHERE code = ?').bind('AJW-ONE').first(),
};
const redemptionResults = await Promise.all([
  redeemInvite(env, staleInviteCheck, { id: 'user-a', email: 'a@example.test' }),
  redeemInvite(env, staleInviteCheck, { id: 'user-b', email: 'b@example.test' }),
]);
assert.equal(redemptionResults.filter(Boolean).length, 1);
assert.equal((await db.prepare('SELECT uses FROM invites WHERE code = ?')
  .bind('AJW-ONE').first()).uses, 1);
assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM invite_redemptions').first()).n, 1);
console.log('PASS  concurrent invite redemption has exactly one final-slot winner');

const now = Date.now();
const claim = (userId, artworkId) => claimCheckoutReservation(db, {
  reservationId: crypto.randomUUID(), userId, artworkId, now, expiresAt: now + 900_000,
});
const buyerResults = await Promise.all(
  Array.from({ length: 10 }, (_, i) => claim('buyer-cap', `art-cap-${i}`)),
);
assert.equal(buyerResults.filter((result) => result === 'reserved').length, 3);
assert.equal(buyerResults.filter((result) => result === 'user_limit').length, 7);
const activeSlots = await db.prepare(
  `SELECT COUNT(*) AS n, COUNT(DISTINCT user_slot) AS slots
   FROM checkout_reservations WHERE user_id = ? AND status = 'active'`,
).bind('buyer-cap').first();
assert.deepEqual(activeSlots, { n: 3, slots: 3 });

const artworkResults = await Promise.all(
  Array.from({ length: 8 }, (_, i) => claim(`buyer-art-${i}`, 'art-single')),
);
assert.equal(artworkResults.filter((result) => result === 'reserved').length, 1);
assert.equal(artworkResults.filter((result) => result === 'artwork_held').length, 7);

await db.prepare(
  `INSERT INTO checkout_reservations
    (id, artwork_id, user_id, status, expires_at, created_at, user_slot)
   VALUES ('legacy','art-legacy','buyer-legacy','active',?,?,NULL)`,
).bind(now + 900_000, now).run();
const legacyResults = await Promise.all([
  claim('buyer-legacy', 'art-legacy-1'),
  claim('buyer-legacy', 'art-legacy-2'),
  claim('buyer-legacy', 'art-legacy-3'),
]);
assert.equal(legacyResults.filter((result) => result === 'reserved').length, 2);
assert.equal(legacyResults.filter((result) => result === 'user_limit').length, 1);
console.log('PASS  database constraints enforce artwork and three-hold checkout caps');

await media.put('room-expired', new Uint8Array([1, 2, 3]));
await media.put('room-current', new Uint8Array([4, 5, 6]));
await db.batch([
  db.prepare('INSERT INTO room_pool (r2_key, expires_at, created_at) VALUES (?,?,?)')
    .bind('room-expired', now - 1, now - 1000),
  db.prepare('INSERT INTO room_pool (r2_key, expires_at, created_at) VALUES (?,?,?)')
    .bind('room-current', now + 60_000, now),
]);
assert.deepEqual(await cleanupExpiredRoomPhotos(env, { now }),
  { checked: 1, deleted: 1, failed: 0 });
assert.equal(await media.get('room-expired'), null);
assert.ok(await media.get('room-current'));
assert.deepEqual((await db.prepare('SELECT r2_key FROM room_pool ORDER BY id').all()).results,
  [{ r2_key: 'room-current' }]);
console.log('PASS  room-photo retention deletes expired R2 and D1 records only');

await mf.dispose();
console.log('\nall authorization and concurrency boundary checks pass');
