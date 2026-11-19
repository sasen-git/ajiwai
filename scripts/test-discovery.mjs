import assert from 'node:assert/strict';
import { onboardingFixture } from './lib/onboarding-fixture.mjs';
import { onRequestGet as artworks } from '../functions/api/artworks.js';
import { onRequestGet as artists } from '../functions/api/artists.js';

const f = await onboardingFixture();
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`PASS ${name}`); };
const shown = (value, vis = 'show') => ({ values: [value], vis });
const black = { ethnicity: shown('Black or African descent') };
const get = async (kind, params) => f.call(kind === 'artists' ? artists : artworks, null, null, `/api/${kind}?discovery=1&${params}`);
const ids = (response, kind = 'artworks') => response.data[kind].map((row) => row.id);
async function seed(id, { identity = black, practice = { stage: 'Emerging' }, pub = {}, country = 'United States', city = '', showCity = 1, visible = 1, at = 1 } = {}) {
  await f.seed(id, 'artist');
  await f.db.prepare(`UPDATE users SET name=?,identity=?,practice=?,pub_sections=?,country=?,city=?,show_city=?,public_profile=?,created_at=? WHERE id=?`)
    .bind(id, typeof identity === 'string' ? identity : JSON.stringify(identity), JSON.stringify(practice), JSON.stringify(pub), country, city, showCity, visible, at, id).run();
  await f.db.prepare(`INSERT INTO artworks (id,artist_id,title,description,medium,styles,tags,price_cents,status,published_at)
    VALUES (?,?,?,'blue wheatfield','Oil','["Landscape"]','["sky"]',25000,'live',?)`).bind(id, id, `${id} painting`, at).run();
}
try {
  await seed('public');
  await test('public self-identification works without an avatar or completed long profile', async () => {
    for (const kind of ['artists', 'artworks']) {
      const r = await get(kind, 'community=black');
      assert.equal(r.status, 200); assert.deepEqual(ids(r, kind), ['public']);
    }
  });
  for (const vis of ['match', 'private', '', 'hidden']) await seed(`hidden-${vis}`, { identity: { ethnicity: shown('Black or African descent', vis) } });
  await seed('private-profile', { visible: 0 });
  await seed('no-consent', { identity: { ethnicity: { values: ['Black or African descent'] } } });
  await seed('inference-trap', { identity: { communities: shown('Black or African descent') } });
  await seed('invalid-json', { identity: '{bad json' });
  await seed('scalar', { identity: { ethnicity: { values: 'Black or African descent', vis: 'show' } } });
  await test('private, matching-only, malformed and unrelated fields cannot reveal identity through filtering', async () => {
    for (const kind of ['artists', 'artworks']) assert.deepEqual(ids(await get(kind, 'community=black'), kind), ['public']);
  });
  await test('communities are exact self-declared values, never substrings or biography inference', async () => {
    await f.db.prepare("UPDATE users SET bio='LGBTQ+ Black artist', city='Canada' WHERE id='inference-trap'").run();
    assert.deepEqual(ids(await get('artworks', 'community=lgbtq')), []);
    assert.deepEqual(ids(await get('artworks', 'country=CA')), []);
  });
  await seed('private-practice', { pub: { practice: false } });
  await seed('null-practice', { pub: { practice: null } });
  await test('career stage honors public practice visibility, including explicit null', async () => {
    for (const kind of ['artists', 'artworks']) assert.deepEqual(ids(await get(kind, 'community=black&stage=Emerging'), kind), ['public']);
  });
  await seed('canadian', { country: 'Canada' });
  await seed('legacy-us', { country: 'USA', practice: { stage: 'Student' } });
  await test('country, stage and community intersect; legacy country codes still work', async () => {
    assert.deepEqual(ids(await get('artworks', 'country=CA&stage=Emerging&community=black')), ['canadian']);
    assert.deepEqual(ids(await get('artists', 'country=US&stage=Student&community=black'), 'artists'), ['legacy-us']);
  });
  await test('public output still omits matching-only identity and hidden practice', async () => {
    const r = await get('artists', 'country=US');
    const hidden = r.data.artists.find((row) => row.id === 'hidden-match');
    assert.deepEqual(hidden.identity, []);
    assert.deepEqual(r.data.artists.find((row) => row.id === 'private-practice').practice, {});
  });
  // More recent nonmatches than BOTH legacy limits (48 artists / 60 pieces).
  for (let i = 0; i < 65; i++) await seed(`newer-${i}`, { identity: {}, at: 1000 + i });
  await test('filters run before legacy feed limits, so an older match is not lost', async () => {
    for (const kind of ['artists', 'artworks']) assert.deepEqual(ids(await get(kind, 'country=CA&community=black'), kind), ['canadian']);
  });
  for (let i = 0; i < 26; i++) await seed(`queer-${String(i).padStart(2, '0')}`, { identity: { communities: shown('LGBTQ+') }, at: 2000 });
  await test('pagination has a stable tie-breaker, no duplicates, and an honest end', async () => {
    for (const kind of ['artists', 'artworks']) {
      const a = await get(kind, 'community=lgbtq'), b = await get(kind, 'community=lgbtq&page=1');
      assert.equal(ids(a, kind).length, 24); assert.equal(a.data.hasMore, true);
      assert.equal(ids(b, kind).length, 2); assert.equal(b.data.hasMore, false);
      assert.equal(new Set([...ids(a, kind), ...ids(b, kind)]).size, 26);
    }
  });
  await test('several ticked values in one control are alternatives; controls still intersect', async () => {
    for (const kind of ['artists', 'artworks']) {
      assert.deepEqual(ids(await get(kind, 'community=black&country=CA&country=ER'), kind), ['canadian']);
      assert.deepEqual(ids(await get(kind, 'community=black&country=CA&country=US&stage=Student'), kind), ['legacy-us']);
      assert.deepEqual(ids(await get(kind, 'community=black&country=CA&stage=Student&stage=Emerging'), kind), ['canadian']);
      assert.deepEqual(ids(await get(kind, 'community=lgbtq&community=black&country=CA'), kind), ['canadian']);
      assert.deepEqual(ids(await get(kind, 'community=lgbtq&community=indigenous&country=CA'), kind), []);
    }
    assert.deepEqual(ids(await get('artworks', 'country=CA&price=0-100&price=100-500')), ['canadian']);
    assert.deepEqual(ids(await get('artworks', 'country=CA&price=0-100&price=500-2000')), []);
    assert.equal((await get('artworks', 'country=CA&country=ZZ')).status, 400);
    assert.equal((await get('artworks', 'stage=Emerging&stage=Secret')).status, 400);
    assert.equal((await get('artworks', 'price=0-100&price=bad')).status, 400);
  });
  await test('medium, price, tag and search compose with communities on the server', async () => {
    const params = new URLSearchParams({ community: 'black', country: 'CA', medium: 'g:Painting', price: '100-500', search: 'wheatfield blue', tag: 'sky' });
    assert.deepEqual(ids(await get('artworks', params)), ['canadian']);
    params.set('price', '0-100'); assert.deepEqual(ids(await get('artworks', params)), []);
    params.set('price', '100-500'); params.set('search', '%'); assert.deepEqual(ids(await get('artworks', params)), []);
  });
  await test('saved/picked ID subsets cannot broaden identity or publication gates', async () => {
    const params = new URLSearchParams({ community: 'black', ids: JSON.stringify(['public', 'private-profile', 'hidden-match']) });
    assert.deepEqual(ids(await get('artworks', params)), ['public']);
    params.set('ids', '[]'); assert.deepEqual(ids(await get('artworks', params)), []);
  });
  await test('discovery never lists drafts, sold pieces, museum fixtures or pending photos', async () => {
    for (const [id, status, provenance] of [['draft', 'draft', 'artist'], ['sold', 'sold', 'artist'], ['museum', 'live', 'met']]) {
      await f.db.prepare('INSERT INTO artworks (id,artist_id,status,provenance) VALUES (?,\'canadian\',?,?)').bind(id, status, provenance).run();
    }
    await f.db.prepare("INSERT INTO artwork_media (id,artwork_id,r2_key,status) VALUES ('pending','canadian','secret','pending')").run();
    const result = await get('artworks', 'country=CA');
    assert.deepEqual(ids(result), ['canadian']); assert.deepEqual(result.data.artworks[0].media, []);
  });
  await test('invalid selections fail closed instead of silently showing every artist', async () => {
    for (const bad of ['community=unknown', 'community=black%27%20OR%201=1', 'stage=Secret', 'country=ZZ', 'page=-1', 'page=1.5']) {
      for (const kind of ['artists', 'artworks']) assert.equal((await get(kind, bad)).status, 400, bad);
    }
    for (const bad of ['medium=unknown', 'price=bad', 'ids=not-json']) assert.equal((await get('artworks', bad)).status, 400);
  });
  await test('filtered artist name search does not search hidden bio or identity', async () => {
    assert.deepEqual(ids(await get('artists', 'country=CA&search=canadian'), 'artists'), ['canadian']);
    assert.deepEqual(ids(await get('artists', 'search=LGBTQ'), 'artists'), []);
  });
  await test('legacy mention, detail and unfiltered feeds retain their response shapes', async () => {
    const mentions = await f.call(artists, null, null, '/api/artists?q=public');
    assert.equal(mentions.status, 200); assert.equal(mentions.data.artists[0].id, 'public');
    assert.equal('identity' in mentions.data.artists[0], false);
    const detail = await f.call(artworks, null, null, '/api/artworks?id=public');
    assert.equal(detail.data.artwork.id, 'public');
    const legacy = await f.call(artworks, null, null, '/api/artworks');
    assert.equal(legacy.data.artworks.length, 60); assert.equal('hasMore' in legacy.data, false);
  });
  const nyc = [
    ['nyc-default', 'New York, NY', 'United States'],
    ['nyc-bare', 'New York', 'US'],
    ['nyc-short', 'NYC', 'USA'],
    ['nyc-long', 'New York City', 'United States'],
    ['nyc-manhattan', 'Manhattan', 'United States of America'],
    ['nyc-brooklyn', 'Brooklyn, New York', 'USA'],
    ['nyc-queens', ' queens,ny ', ' us '],
    ['nyc-bronx', 'The Bronx, NY', 'United States'],
    ['nyc-staten', 'Staten Island, NY', 'United States'],
  ];
  for (const [id, city, country] of nyc) await seed(id, { city, country, identity: {} });
  const nycIds = nyc.map(([id]) => id).sort();
  await test('New York community includes public NYC and borough locations, including legacy country/city forms', async () => {
    for (const kind of ['artists', 'artworks']) {
      const response = await get(kind, 'community=new-york');
      assert.equal(response.status, 200);
      assert.deepEqual(ids(response, kind).sort(), nycIds);
    }
  });
  for (const [id, options] of [
    ['ny-hidden', { city: 'New York, NY', showCity: 0 }],
    ['ny-private', { city: 'Brooklyn, NY', visible: 0 }],
    ['ny-country-only', {}],
    ['ny-other-country', { city: 'New York', country: 'Canada' }],
    ['ny-unknown-country', { city: 'NYC', country: '' }],
    ['ny-upstate', { city: 'Albany, NY' }],
    ['ny-substring', { city: 'New York Mills, NY' }],
    ['ny-other-state', { city: 'New York, NJ' }],
    ['ny-bio-only', { city: 'Boston, MA' }],
  ]) await seed(id, { identity: {}, ...options });
  await f.db.prepare("UPDATE users SET bio='New York artist based in Brooklyn' WHERE id='ny-bio-only'").run();
  await test('New York filtering cannot reveal hidden cities or infer residence from bios, state or partial names', async () => {
    for (const kind of ['artists', 'artworks']) assert.deepEqual(ids(await get(kind, 'community=new-york'), kind).sort(), nycIds);
  });
  await test('New York community intersects with country, career and artwork filters', async () => {
    await f.db.prepare('UPDATE users SET practice=? WHERE id=?').bind(JSON.stringify({ stage: 'Student' }), 'nyc-bronx').run();
    for (const kind of ['artists', 'artworks']) {
      assert.deepEqual(ids(await get(kind, 'community=new-york&country=CA'), kind), []);
      assert.deepEqual(ids(await get(kind, 'community=new-york&country=US&stage=Student'), kind), ['nyc-bronx']);
    }
    assert.deepEqual(ids(await get('artworks', 'community=new-york&price=100-500&tag=sky')).sort(), nycIds);
    assert.deepEqual(ids(await get('artworks', 'community=new-york&price=0-100')), []);
  });
  for (let i = 0; i < 26; i++) await seed(`ny-page-${i}`, { city: 'Brooklyn, NY', identity: {}, at: 4000 });
  await test('New York location filtering runs before pagination on both discovery endpoints', async () => {
    for (const kind of ['artists', 'artworks']) {
      const first = await get(kind, 'community=new-york'), second = await get(kind, 'community=new-york&page=1');
      assert.equal(ids(first, kind).length, 24); assert.equal(first.data.hasMore, true);
      assert.equal(ids(second, kind).length, 11); assert.equal(second.data.hasMore, false);
      assert.equal(new Set([...ids(first, kind), ...ids(second, kind)]).size, 35);
    }
  });
} finally { await f.dispose(); }
console.log(`${passed} discovery checks passed`);
