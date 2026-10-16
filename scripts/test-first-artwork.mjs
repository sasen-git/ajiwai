import assert from 'node:assert/strict';
import { onboardingFixture } from './lib/onboarding-fixture.mjs';
import { onRequestPost as listings } from '../functions/api/listings.js';
import { onRequestGet as artworks } from '../functions/api/artworks.js';
import { onRequestPost as checkout } from '../functions/api/checkout.js';
import { onRequestGet as notices, onRequestPost as readNotices } from '../functions/api/notifications.js';
import { sellingDetailsReady } from '../js/listing-readiness.js';
import { firstStorefront } from '../js/first-storefront.js';

const f = await onboardingFixture();
let passed = 0;
const test = async (name, fn) => { await fn(); console.log(`PASS ${name}`); passed++; };
const artist = async (id) => {
  await f.seed(id, 'artist');
  await f.db.prepare('UPDATE users SET terms_at = 100, invite_code = ?, prefs = ? WHERE id = ?')
    .bind('AJW-TEST', JSON.stringify({ onboarding: { version: 1, completedAt: 100 }, kept: true }), id).run();
};
const photo = async (id) => ({ key: await f.upload(id), thumbKey: await f.upload(id, 'thumb'),
  origKey: await f.upload(id, 'orig'), role: 'front' });
const draft = async (id, fields = {}, photos = null) => {
  const r = await f.call(listings, id, { action: 'save', aiConfirmFresh: true,
    fields: { price: 250, aiConfirm: true, ...fields }, photos: photos || [await photo(id)] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.listing.id;
};
const publish = (user, id) => f.call(listings, user, { action: 'publish_first', id });
const publicPiece = (id) => f.call(artworks, null, null, `/api/artworks?id=${id}`);
try {
  await artist('a'); await artist('b'); await f.seed('buyer', 'buyer');
  const id = await draft('a');
  await test('autosave remains private and does not set storefront defaults', async () => {
    assert.equal((await publicPiece(id)).status, 404);
    assert.equal((await f.raw('a')).studio, '{}');
  });
  await test('one photo + price publishes publicly, without enabling checkout or fabricating dimensions', async () => {
    const r = await publish('a', id);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.listing.status, 'live');
    const a = (await publicPiece(id)).data.artwork;
    assert.equal(a.title, 'Untitled'); assert.equal(a.priceCents, 25000);
    assert.equal(a.widthCm, null); assert.equal(a.checkoutReady, false);
    assert.equal(a.media.length, 1);
    assert.equal((await f.db.prepare('SELECT COUNT(*) n FROM moderation_cases').first()).n, 0);
    assert.deepEqual(r.data.studio, firstStorefront(id));
    assert.equal(JSON.parse((await f.raw('a')).prefs).kept, true);
  });
  await test('repeat publication preserves timestamp and the artist’s later design choices', async () => {
    const at = (await publicPiece(id)).data.artwork.publishedAt;
    await f.db.prepare('UPDATE users SET studio = ? WHERE id = ?').bind('{"wall":"viridian"}', 'a').run();
    const r = await publish('a', id);
    assert.equal(r.status, 200); assert.equal(r.data.listing.published_at, at);
    assert.deepEqual(r.data.studio, { wall: 'viridian' });
  });
  await test('server blocks checkout before any payment work when selling details are absent', async () => {
    const r = await f.call(checkout, 'buyer', { artworkId: id });
    assert.equal(r.status, 409); assert.equal(r.data.error, 'selling_details_required');
    assert.equal((await f.db.prepare('SELECT COUNT(*) n FROM orders').first()).n, 0);
  });
  await test('boost reminder stays unread and links to the live listing', async () => {
    let r = await f.call(notices, 'a');
    const item = r.data.items.find((x) => x.kind === 'artwork_setup');
    assert.equal(item.title, 'Enable purchases for your piece');
    assert.match(item.body, /Extra photos and artist details can wait/);
    assert.ok(item.body.includes('is live')); assert.ok(item.href.includes(id));
    await f.call(readNotices, 'a', { read: 'all' });
    r = await f.call(notices, 'a');
    assert.equal(r.data.items.find((x) => x.kind === 'artwork_setup').read, false);
  });
  await test('selling details and payouts independently gate checkout; richer details clear reminder', async () => {
    await f.db.prepare('UPDATE artworks SET width_cm=40,height_cm=30,ship_from=?,description=?,medium=? WHERE id=?')
      .bind('Brooklyn, NY, United States', 'Oil on canvas', 'Oil', id).run();
    assert.equal((await publicPiece(id)).data.artwork.checkoutReady, false);
    const payoutNotice = (await f.call(notices, 'a')).data.items.find((x) => x.kind === 'artwork_setup');
    assert.equal(payoutNotice.title, 'Enable purchases for your piece');
    assert.equal(payoutNotice.href, '/app?tab=studio');
    f.env.STRIPE_SECRET_KEY = 'test-never-used';
    assert.equal((await f.call(checkout, 'buyer', { artworkId: id })).data.error, 'artist_not_payout_ready');
    delete f.env.STRIPE_SECRET_KEY;
    await f.db.prepare('INSERT INTO connected_accounts VALUES (?,?)').bind('a', 'active').run();
    assert.equal((await publicPiece(id)).data.artwork.checkoutReady, true);
    const optionalNotice = (await f.call(notices, 'a')).data.items.find((x) => x.kind === 'artwork_setup');
    assert.equal(optionalNotice.title, 'Help people discover your piece');
    assert.match(optionalNotice.body, /optional; your piece can already be purchased/);
    assert.equal((await f.call(notices, 'a')).data.items.some((x) => x.kind === 'artwork_setup'), true);
    await f.db.prepare(`INSERT INTO artwork_media (id,artwork_id,r2_key,role,status) VALUES ('extra',?,'test','angle','approved')`).bind(id).run();
    assert.equal((await f.call(notices, 'a')).data.items.some((x) => x.kind === 'artwork_setup'), false);
  });
  await test('publication cannot be reused for another artwork or to revive a paused piece', async () => {
    const second = await draft('a');
    assert.equal((await publish('a', second)).status, 409);
    await f.db.prepare("UPDATE artworks SET status='paused' WHERE id=?").bind(id).run();
    assert.equal((await publish('a', id)).status, 409);
    assert.equal((await publicPiece(id)).status, 404);
  });
  await test('foreign, buyer, uninvited, unfinished and non-attested requests fail closed', async () => {
    const bid = await draft('b');
    assert.equal((await publish('a', bid)).status, 403);
    assert.equal((await publish('buyer', bid)).status, 403);
    await f.db.prepare("UPDATE users SET invite_code='' WHERE id='b'").run();
    assert.equal((await publish('b', bid)).status, 403);
    await f.db.prepare("UPDATE users SET invite_code='AJW-TEST',prefs='{}' WHERE id='b'").run();
    assert.equal((await publish('b', bid)).status, 403);
    await f.db.prepare(`UPDATE users SET prefs='{"onboarding":{"version":1,"completedAt":100}}',terms_at=NULL WHERE id='b'`).run();
    assert.equal((await publish('b', bid)).data.error, 'terms_required');
    await f.db.prepare("UPDATE users SET terms_at=100 WHERE id='b'").run();
    await f.db.prepare('UPDATE artworks SET ai_confirm_at=NULL WHERE id=?').bind(bid).run();
    assert.equal((await publish('b', bid)).status, 400);
    assert.equal((await publicPiece(bid)).status, 404);
  });
  await test('missing price or missing owned photo cannot become public', async () => {
    await artist('invalid');
    const unpaid = await draft('invalid', { price: 0 });
    assert.equal((await publish('invalid', unpaid)).status, 400);
    const empty = await draft('invalid', {}, []);
    assert.equal((await publish('invalid', empty)).status, 400);
    const foreign = await draft('invalid', {}, [await photo('b')]);
    assert.equal((await publish('invalid', foreign)).status, 400);
  });
  await test('two tabs racing to publish different first pieces produce exactly one public piece', async () => {
    await artist('race');
    const ids = await Promise.all([draft('race'), draft('race')]);
    const r = await Promise.all(ids.map((x) => publish('race', x)));
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
    const feed = await f.call(artworks, null, null, '/api/artworks?artist=race');
    assert.equal(feed.data.artworks.length, 1);
    assert.equal((await publish('race', feed.data.artworks[0].id)).status, 200);
  });
  await test('zero, infinite or missing selling measurements are never ready', async () => {
    const good = { price_cents: 100, width_cm: 1, height_cm: 1, ship_from: 'New York' };
    assert.equal(sellingDetailsReady(good), true);
    for (const bad of [{ width_cm: 0 }, { height_cm: Infinity }, { ship_from: ' ' }, { price_cents: -1 }]) {
      assert.equal(sellingDetailsReady({ ...good, ...bad }), false);
    }
  });
} finally { await f.dispose(); }
console.log(`${passed} first-artwork checks passed`);
