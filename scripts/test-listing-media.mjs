// What happens to a live listing's photographs when the artist edits it.
//
// Every check here runs the REAL route handlers against a real (in-memory) D1,
// because the invariants are about what a buyer can see at each moment, and
// that is a property of the rows the handlers actually write.
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { makeSession } from '../functions/lib/session.js';
import { isPhotoDecision, declineFromPrompt } from '../js/photo-decision.js';
import { onRequestPost as listingsPost, onRequestGet as listingsGet } from '../functions/api/listings.js';
import { onRequestPost as adminPost } from '../functions/api/admin.js';
import { onRequestGet as artworksGet } from '../functions/api/artworks.js';
import { replacementClaim, photoIdentity } from '../js/upload-studio.js';

const SECRET = 'test-secret-not-a-real-one';
const ARTIST = 'artist-1';
const ADMIN_EMAIL = 'admin@example.test';

const mf = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("ok") } }',
  compatibilityDate: '2026-05-03',
  d1Databases: { DB: `listing-media-${crypto.randomUUID()}` },
  r2Buckets: { MEDIA: `listing-media-r2-${crypto.randomUUID()}` },
});
const db = await mf.getD1Database('DB');
const media = await mf.getR2Bucket('MEDIA');
const env = { DB: db, MEDIA: media, SESSION_SECRET: SECRET, ADMIN_EMAILS: ADMIN_EMAIL };

for (const sql of [
  `CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT DEFAULT '',
     artist_display TEXT DEFAULT '', roles TEXT DEFAULT '', invite_code TEXT DEFAULT '',
     terms_at INTEGER, country TEXT DEFAULT '')`,
  `CREATE TABLE artworks (id TEXT PRIMARY KEY, artist_id TEXT NOT NULL, title TEXT DEFAULT '',
     description TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'draft', year TEXT DEFAULT '',
     work_type TEXT DEFAULT 'original', edition_info TEXT DEFAULT '', medium TEXT DEFAULT '',
     materials TEXT DEFAULT '', styles TEXT DEFAULT '[]', tags TEXT DEFAULT '[]',
     width_cm REAL, height_cm REAL, depth_cm REAL, unit_pref TEXT DEFAULT 'in',
     substrate TEXT DEFAULT '', signed TEXT DEFAULT '', orientation TEXT DEFAULT '',
     framed TEXT DEFAULT 'unframed', price_cents INTEGER, currency TEXT DEFAULT 'USD',
     quantity INTEGER DEFAULT 1, ship_from TEXT DEFAULT '', ship_note TEXT DEFAULT '',
     lead_time TEXT DEFAULT '', ai_confirm_version TEXT DEFAULT '', ai_confirm_at INTEGER,
     moderation_note TEXT DEFAULT '', feedback_flags TEXT DEFAULT '[]',
     provenance TEXT DEFAULT 'artist', ships_to TEXT DEFAULT 'us',
     ship_us_cents INTEGER, ship_ca_cents INTEGER, sold_order_id TEXT,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, published_at INTEGER)`,
  `CREATE TABLE artwork_media (id TEXT PRIMARY KEY, artwork_id TEXT NOT NULL, r2_key TEXT NOT NULL,
     sort INTEGER DEFAULT 0, px_w INTEGER, px_h INTEGER, content_type TEXT DEFAULT '',
     role TEXT DEFAULT 'front', orig_key TEXT DEFAULT '', thumb_key TEXT DEFAULT '',
     crop TEXT DEFAULT '', status TEXT DEFAULT 'approved', replaces_id TEXT DEFAULT '',
     created_at INTEGER NOT NULL)`,
  `CREATE TABLE media_uploads (r2_key TEXT PRIMARY KEY, user_id TEXT NOT NULL,
     artwork_id TEXT, px_w INTEGER, px_h INTEGER, created_at INTEGER NOT NULL)`,
  `CREATE TABLE moderation_cases (id TEXT PRIMARY KEY, kind TEXT NOT NULL, subject_id TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'open', note TEXT DEFAULT '', actor TEXT DEFAULT '',
     created_at INTEGER NOT NULL, resolved_at INTEGER)`,
  `CREATE TABLE likes (user_id TEXT, work_id TEXT)`,
  `CREATE TABLE comments (id TEXT PRIMARY KEY, work_id TEXT, status TEXT DEFAULT 'live')`,
  `CREATE TABLE orders (id TEXT PRIMARY KEY, artwork_id TEXT, artist_id TEXT, buyer_id TEXT,
     payment_status TEXT DEFAULT '', order_status TEXT DEFAULT '', total_cents INTEGER,
     created_at INTEGER)`,
  `CREATE TABLE notifications (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL,
     subject_id TEXT DEFAULT '', title TEXT NOT NULL, body TEXT DEFAULT '', href TEXT DEFAULT '',
     read_at INTEGER, created_at INTEGER NOT NULL, actor_id TEXT DEFAULT '')`,
  `CREATE TABLE connected_accounts (user_id TEXT PRIMARY KEY, transfers_status TEXT DEFAULT '')`,
]) await db.prepare(sql).run();

const now = Date.now();
await db.prepare(
  `INSERT INTO users (id, email, name, roles, terms_at) VALUES (?,?,?,?,?)`)
  .bind(ARTIST, 'artist@example.test', 'Artist', 'artist', now).run();
await db.prepare(`INSERT INTO users (id, email, roles) VALUES (?,?,?)`)
  .bind('admin-1', ADMIN_EMAIL, '').run();

const cookies = {
  artist: `ajw_sess=${await makeSession(ARTIST, SECRET)}`,
  admin: `ajw_sess=${await makeSession('admin-1', SECRET)}`,
};

// The shape /api/listings accepts: a one-letter kind prefix and a UUID. A key
// that does not match is treated as not owned and silently dropped, which would
// make every check here pass against an empty listing.
async function upload(kind) {
  const key = `${kind[0]}_${crypto.randomUUID()}`;
  await media.put(key, new Uint8Array([1, 2, 3]));
  await db.prepare('INSERT INTO media_uploads (r2_key, user_id, created_at) VALUES (?,?,?)')
    .bind(key, ARTIST, Date.now()).run();
  return key;
}
const newPhoto = async (role) => ({
  key: await upload('display'), thumbKey: await upload('thumb'),
  origKey: await upload('orig'), role, crop: '',
});

const post = (handler, who, body) => handler({
  request: new Request('https://x/api', {
    method: 'POST', headers: { cookie: cookies[who], 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }),
  env,
});
const mine = async () => {
  const r = await listingsGet({
    request: new Request('https://x/api/listings', { headers: { cookie: cookies.artist } }), env });
  return (await r.json()).listings;
};
const publicPhotos = async (id) => {
  const r = await artworksGet({ request: new Request(`https://x/api/artworks?id=${id}`), env });
  const d = await r.json();
  const a = d.artwork || d.work || d;
  // the public shape is a list of URLs; the key is what the tests talk about
  return (a.media || []).map((m) => String(m.key || m).replace('/api/media/', ''));
};
const rows = async (id) => (await db.prepare(
  'SELECT r2_key, role, status, replaces_id FROM artwork_media WHERE artwork_id = ? ORDER BY sort, rowid')
  .bind(id).all()).results;

let ran = 0;
const test = async (name, fn) => {
  try { await fn(); ran += 1; console.log(`  PASS ${name}`); }
  catch (e) { console.error(`  FAIL ${name}`); throw e; }
};

// --- a live listing with one approved photograph -----------------------------
const front = await newPhoto('front');
const created = await (await post(listingsPost, 'artist', {
  action: 'save', aiConfirmFresh: true,
  fields: { title: 'A piece', widthCm: 40, heightCm: 30, price: 200, aiConfirm: true },
  photos: [front],
})).json();
const LID = created.listing.id;
await post(listingsPost, 'artist', { action: 'submit', id: LID });
await post(adminPost, 'admin', { action: 'approve', ids: [LID] });
assert.deepEqual(await publicPhotos(LID), [front.key], 'setup: one approved photo is public');

await test('replacing the front photograph keeps the old one public while the new one waits', async () => {
  const replacement = { ...(await newPhoto('front')), replaces: front.origKey };
  const r = await post(listingsPost, 'artist', {
    action: 'save', id: LID, aiConfirmFresh: true,
    fields: { title: 'A piece', widthCm: 40, heightCm: 30, price: 200, aiConfirm: true },
    photos: [front, replacement],          // the superseded one is sent back too
  });
  assert.equal(r.status, 200);
  assert.deepEqual(await publicPhotos(LID), [front.key],
    'buyers still see the approved photograph, not a blank listing');
  const set = await rows(LID);
  assert.equal(set.length, 2);
  const pending = set.find((m) => m.status === 'pending');
  assert.equal(pending.r2_key, replacement.key);
  assert.ok(pending.replaces_id, 'the pending row names the row it replaces');
  const listing = (await mine()).find((l) => l.id === LID);
  assert.equal(listing.status, 'live', 'the listing itself never left Explore');
  assert.equal(listing.pendingPhotos, 1);
  assert.equal(listing.approvedPhotos, 1);
  assert.equal(listing.photos.find((p) => p.status === 'approved').superseded, true,
    'the artist is told which photograph is being replaced');
});

await test('declining the replacement leaves the predecessor exactly as it was', async () => {
  const r = await post(adminPost, 'admin', { action: 'photos', id: LID, decide: 'decline', note: 'too dark' });
  assert.equal(r.status, 200);
  assert.deepEqual(await publicPhotos(LID), [front.key], 'the public photograph is untouched');
  const set = await rows(LID);
  assert.equal(set.find((m) => m.r2_key === front.key).status, 'approved');
  assert.equal(set.filter((m) => m.status === 'rejected').length, 1);
  const listing = (await mine()).find((l) => l.id === LID);
  assert.equal(listing.approvedPhotos, 1);
  assert.equal(listing.rejectedPhotos, 1);
});

await test('approving a replacement publishes it and retires the one it replaced', async () => {
  const second = { ...(await newPhoto('front')), replaces: front.origKey };
  await post(listingsPost, 'artist', {
    action: 'save', id: LID, aiConfirmFresh: true,
    fields: { title: 'A piece', widthCm: 40, heightCm: 30, price: 200, aiConfirm: true },
    photos: [front, second],
  });
  assert.deepEqual(await publicPhotos(LID), [front.key], 'still the old one while it waits');
  const r = await post(adminPost, 'admin', { action: 'photos', id: LID, decide: 'approve' });
  assert.equal(r.status, 200);
  assert.deepEqual(await publicPhotos(LID), [second.key], 'the replacement is now the picture');
  const set = await rows(LID);
  assert.equal(set.find((m) => m.r2_key === front.key).status, 'retired');
  assert.equal(set.find((m) => m.r2_key === second.key).status, 'approved');
  assert.equal(set.find((m) => m.r2_key === second.key).replaces_id, '',
    'the promoted row no longer claims to replace anything');
  // never zero, at any point in the swap
  assert.equal((await publicPhotos(LID)).length, 1);
});

await test('an optional new photograph does not disturb the approved ones', async () => {
  const live = await publicPhotos(LID);
  const listing = (await mine()).find((l) => l.id === LID);
  const carry = listing.photos.map((p) => ({
    key: p.key, thumbKey: p.thumbKey, origKey: p.origKey, role: p.role, crop: p.crop,
  }));
  const extra = await newPhoto('detail');       // an addition, with no `replaces`
  await post(listingsPost, 'artist', {
    action: 'save', id: LID, aiConfirmFresh: true,
    fields: { title: 'A piece', widthCm: 40, heightCm: 30, price: 200, aiConfirm: true },
    photos: [...carry, extra],
  });
  assert.deepEqual(await publicPhotos(LID), live, 'the public set is unchanged');
  const set = await rows(LID);
  assert.equal(set.find((m) => m.r2_key === extra.key).status, 'pending');
  assert.equal(set.find((m) => m.r2_key === extra.key).replaces_id, '',
    'an addition replaces nothing');
});

await test('a live listing cannot be left with no approved photograph', async () => {
  const listing = (await mine()).find((l) => l.id === LID);
  const keepPending = listing.photos.filter((p) => p.status !== 'approved').map((p) => ({
    key: p.key, thumbKey: p.thumbKey, origKey: p.origKey, role: p.role, crop: p.crop,
  }));
  const before = await publicPhotos(LID);
  const r = await post(listingsPost, 'artist', {
    action: 'save', id: LID,
    fields: { title: 'A piece', widthCm: 40, heightCm: 30, price: 200 },
    photos: keepPending,                        // every approved photo dropped
  });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).reason, 'last_approved_photo');
  assert.deepEqual(await publicPhotos(LID), before, 'and nothing was written');
});

await test("an invalid moderation decision changes nothing", async () => {
  // put a photograph back in the queue to be sure there is something to spoil
  const listing = (await mine()).find((l) => l.id === LID);
  const pendingBefore = (await rows(LID)).filter((m) => m.status === 'pending').length;
  assert.ok(pendingBefore > 0, 'the case needs something waiting to be meaningful');
  const snapshot = await rows(LID);
  for (const decide of ['declien', 'APPROVE', '', 'yes', undefined, null, 1, {}]) {
    const r = await post(adminPost, 'admin', { action: 'photos', id: LID, decide });
    assert.equal(r.status, 400, `"${String(decide)}" must be refused`);
    assert.equal((await r.json()).reason, 'bad_decision');
    assert.deepEqual(await rows(LID), snapshot, `"${String(decide)}" wrote to the database`);
  }
  assert.equal(isPhotoDecision('approve'), true);
  assert.equal(isPhotoDecision('decline'), true);
  assert.equal(isPhotoDecision('Approve'), false);
  assert.equal(isPhotoDecision(undefined), false);
});

await test('cancelling the decline prompt sends nothing', () => {
  assert.deepEqual(declineFromPrompt(null), { send: false, note: '' });
  assert.deepEqual(declineFromPrompt(undefined), { send: false, note: '' });
  assert.deepEqual(declineFromPrompt(''), { send: true, note: '' },
    'an empty note is a decline with nothing to add, not a cancel');
  assert.deepEqual(declineFromPrompt('too dark'), { send: true, note: 'too dark' });
});

await test('a re-crop of an approved photograph stays approved and public', async () => {
  const listing = (await mine()).find((l) => l.id === LID);
  const approved = listing.photos.find((p) => p.status === 'approved');
  const recropped = {
    key: await upload('display'), thumbKey: await upload('thumb'),
    origKey: approved.origKey,                 // same original: same photograph
    role: approved.role, crop: '{"x":0.1,"y":0.1,"w":0.8,"h":0.8}',
  };
  const others = listing.photos.filter((p) => p !== approved).map((p) => ({
    key: p.key, thumbKey: p.thumbKey, origKey: p.origKey, role: p.role, crop: p.crop,
  }));
  const r = await post(listingsPost, 'artist', {
    action: 'save', id: LID,
    fields: { title: 'A piece', widthCm: 40, heightCm: 30, price: 200 },
    photos: [recropped, ...others],
  });
  assert.equal(r.status, 200, 'no attestation needed: nothing new was introduced');
  assert.deepEqual(await publicPhotos(LID), [recropped.key],
    'the new framing is public at once');
  assert.equal((await rows(LID)).find((m) => m.r2_key === recropped.key).status, 'approved');
});

await test('replacing a replacement keeps the claim on the approved photograph', async () => {
  // The rule the studio applies when a slot already holds something. Checked
  // directly, because the sequence below depends on it and a wrong answer here
  // is invisible in the payload until the moment of approval.
  const A = { persisted: true, review: 'approved', origKey: 'o_A' };
  assert.deepEqual(replacementClaim(A, { published: true }),
    { replaces: 'o_A', supersede: true });
  const B = { persisted: false, review: 'new', origKey: 'o_B', replaces: 'o_A' };
  assert.deepEqual(replacementClaim(B, { published: true }),
    { replaces: 'o_A', supersede: false }, 'C inherits A, not B');
  const addition = { persisted: false, review: 'new', origKey: 'o_X', replaces: '' };
  assert.deepEqual(replacementClaim(addition, { published: true }),
    { replaces: '', supersede: false }, 'replacing a plain addition replaces nothing');
  assert.deepEqual(replacementClaim(A, { published: false }),
    { replaces: '', supersede: false }, 'a draft just swaps');
  assert.deepEqual(replacementClaim(null, { published: true }),
    { replaces: '', supersede: false }, 'an empty slot claims nothing');
  assert.equal(photoIdentity({ origKey: 'o_1', key: 'd_1' }), 'o_1');
  assert.equal(photoIdentity({ key: 'd_1' }), 'd_1', 'a pre-v11 photo is its display key');
});

await test('A, replaced by B, replaced again by C before anyone looks', async () => {
  // A fresh listing, so the chain is the only thing under test.
  const A = await newPhoto('front');
  const made = await (await post(listingsPost, 'artist', {
    action: 'save', aiConfirmFresh: true,
    fields: { title: 'Chain', widthCm: 40, heightCm: 30, price: 300, aiConfirm: true },
    photos: [A],
  })).json();
  const CH = made.listing.id;
  await post(listingsPost, 'artist', { action: 'submit', id: CH });
  await post(adminPost, 'admin', { action: 'approve', ids: [CH] });
  assert.deepEqual(await publicPhotos(CH), [A.key], '1. A is the public photograph');

  // 2. replace A with B
  const B = { ...(await newPhoto('front')), replaces: photoIdentity(A) };
  await post(listingsPost, 'artist', {
    action: 'save', id: CH, aiConfirmFresh: true,
    fields: { title: 'Chain', widthCm: 40, heightCm: 30, price: 300, aiConfirm: true },
    photos: [A, B],
  });
  assert.deepEqual(await publicPhotos(CH), [A.key], '2. A stays public while B waits');
  const bRow = (await rows(CH)).find((m) => m.r2_key === B.key);
  assert.equal(bRow.status, 'pending');

  // 3. replace B with C, before B has been moderated. The studio's rule says C
  //    inherits B's claim on A, and B is dropped from what is sent back.
  const claim = replacementClaim(
    { persisted: false, review: 'new', origKey: B.origKey, replaces: photoIdentity(A) },
    { published: true });
  const C = { ...(await newPhoto('front')), replaces: claim.replaces };
  assert.equal(C.replaces, photoIdentity(A), 'C claims A, not B');
  await post(listingsPost, 'artist', {
    action: 'save', id: CH, aiConfirmFresh: true,
    fields: { title: 'Chain', widthCm: 40, heightCm: 30, price: 300, aiConfirm: true },
    photos: [A, C],                       // B omitted: withdrawn
  });

  // 4. A is still the public photograph, and C is the one waiting
  assert.deepEqual(await publicPhotos(CH), [A.key], '4. A is still public while C waits');
  const set = await rows(CH);
  assert.equal(set.find((m) => m.r2_key === C.key).status, 'pending');
  assert.equal(set.find((m) => m.r2_key === A.key).status, 'approved');

  // 5. B is gone, and cannot be moderated into anything
  assert.equal(set.find((m) => m.r2_key === B.key), undefined, '5. B was withdrawn');
  assert.equal(set.filter((m) => m.status === 'pending').length, 1,
    'only C is waiting, so approving cannot resurrect B');
  assert.equal(await media.get(B.key), null, "B's files are gone too");

  // 6. approve C
  const r = await post(adminPost, 'admin', { action: 'photos', id: CH, decide: 'approve' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).photos, 1, 'one photograph was decided on, not two');

  // 7. A retired, C approved, and C alone
  const after = await rows(CH);
  assert.equal(after.find((m) => m.r2_key === A.key).status, 'retired', '7. A is retired');
  assert.equal(after.find((m) => m.r2_key === C.key).status, 'approved', '7. C is approved');
  assert.deepEqual(await publicPhotos(CH), [C.key], '7. C is the only public photograph');
  assert.deepEqual(after.filter((m) => m.status === 'approved').map((m) => m.r2_key), [C.key],
    '7. and the only approved one in the role');
  const listing = (await mine()).find((l) => l.id === CH);
  assert.equal(listing.status, 'live', 'the listing was live throughout');
  assert.equal(listing.approvedPhotos, 1);
  assert.equal(listing.pendingPhotos, 0);
});

await test('a replacement claim naming nothing approved is refused, with no media or public-state write', async () => {
  const A = await newPhoto('front');
  const made = await (await post(listingsPost, 'artist', {
    action: 'save', aiConfirmFresh: true,
    fields: { title: 'Bad claim', widthCm: 40, heightCm: 30, price: 300, aiConfirm: true },
    photos: [A],
  })).json();
  const BC = made.listing.id;
  await post(listingsPost, 'artist', { action: 'submit', id: BC });
  await post(adminPost, 'admin', { action: 'approve', ids: [BC] });
  const before = await rows(BC);
  const publicBefore = await publicPhotos(BC);

  // every way a claim can fail to resolve
  const otherListing = await newPhoto('front');   // never attached to this piece
  const claims = [
    ['a key this listing has never held', 'o_' + crypto.randomUUID()],
    ["another listing's photograph", otherListing.origKey],
    ['a display key rather than an identity', 'd_' + crypto.randomUUID()],
  ];
  for (const [why, replaces] of claims) {
    const candidate = { ...(await newPhoto('front')), replaces };
    const r = await post(listingsPost, 'artist', {
      action: 'save', id: BC, aiConfirmFresh: true,
      fields: { title: 'Bad claim', widthCm: 40, heightCm: 30, price: 300, aiConfirm: true },
      photos: [A, candidate],
    });
    assert.equal(r.status, 400, `${why} must be refused`);
    assert.equal((await r.json()).reason, 'unknown_replacement', why);
    assert.deepEqual(await rows(BC), before, `${why}: media rows were written`);
    assert.deepEqual(await publicPhotos(BC), publicBefore, `${why}: the public set moved`);
    assert.equal(await media.get(candidate.key) !== null, true,
      'the refused upload is left in R2 for the retry, not deleted underneath it');
  }
  // The refusal is about the photograph. The text fields in the same payload
  // are valid and are saved, exactly as they are on the attestation refusal
  // above it. Asserted so this is a recorded decision rather than a surprise
  // discovered later: a listing cannot end up with an unclaimed photograph, but
  // a refused save is not a full rollback of the request either.
  const r = await post(listingsPost, 'artist', {
    action: 'save', id: BC,
    fields: { title: 'Words are still saved', widthCm: 40, heightCm: 30, price: 300 },
    photos: [A, { ...(await newPhoto('front')), replaces: 'o_' + crypto.randomUUID() }],
  });
  assert.equal(r.status, 400);
  assert.equal((await mine()).find((l) => l.id === BC).title, 'Words are still saved');
  assert.deepEqual(await rows(BC), before, 'and still no media was touched');

  // and the honest claim still works, so the rule refuses only what it should
  const good = { ...(await newPhoto('front')), replaces: photoIdentity(A) };
  const ok = await post(listingsPost, 'artist', {
    action: 'save', id: BC, aiConfirmFresh: true,
    fields: { title: 'Bad claim', widthCm: 40, heightCm: 30, price: 300, aiConfirm: true },
    photos: [A, good],
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(await publicPhotos(BC), [A.key], 'A is still the public one');

  // THE CASE THIS RULE MUST NOT BREAK: the artist saves again while the
  // replacement is still pending. The client sends that pending photo back with
  // the same claim on it, and its identity is already known, so it is a
  // round-trip rather than a new claim and must not be refused.
  const listing = (await mine()).find((l) => l.id === BC);
  const roundTrip = listing.photos.map((p) => ({
    key: p.key, thumbKey: p.thumbKey, origKey: p.origKey,
    role: p.role, crop: p.crop, replaces: p.replaces,
  }));
  assert.ok(roundTrip.some((p) => p.replaces), 'the pending photo carries its claim back');
  const again = await post(listingsPost, 'artist', {
    action: 'save', id: BC,
    fields: { title: 'Bad claim, retitled', widthCm: 40, heightCm: 30, price: 320 },
    photos: roundTrip,
  });
  assert.equal(again.status, 200, 'a round-tripped claim is not a new claim');
  assert.deepEqual(await publicPhotos(BC), [A.key]);
  assert.equal((await rows(BC)).filter((m) => m.status === 'pending').length, 1);
});

await test('a draft is still replaced wholesale, as it always was', async () => {
  const a = await newPhoto('front');
  const draft = await (await post(listingsPost, 'artist', {
    action: 'save', fields: { title: '', aiConfirm: false }, photos: [a],
  })).json();
  assert.equal(draft.listing.status, 'draft', 'one photo can start a private draft without sale details');
  assert.equal((await rows(draft.listing.id)).length, 1);
  assert.deepEqual(await publicPhotos(draft.listing.id), [], 'the starter photo is never public');
  assert.equal((await post(listingsPost, 'artist', { action: 'submit', id: draft.listing.id })).status, 400,
    'quick start cannot bypass the required sale details and originality confirmation');
  const b = await newPhoto('front');
  await post(listingsPost, 'artist', {
    action: 'save', id: draft.listing.id, fields: { title: 'Draft' }, photos: [b],
  });
  const set = await rows(draft.listing.id);
  assert.equal(set.length, 1, 'nothing is preserved for a listing nobody can see');
  assert.equal(set[0].r2_key, b.key);
  assert.equal(set[0].status, 'approved');
});

await mf.dispose();
console.log(`\n${ran} of 12 live-listing photograph checks ran, all passing`);
assert.equal(ran, 12);
