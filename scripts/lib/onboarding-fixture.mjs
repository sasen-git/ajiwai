import { Miniflare } from 'miniflare';
import { makeSession, publicUser } from '../../functions/lib/session.js';
import { NEW_ONBOARDING } from '../../js/onboarding.js';

// Disposable D1, shared by handler tests and the phone browser exercise.
// Never opens the project's local or remote database.
export async function onboardingFixture() {
  const mf = new Miniflare({ modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    compatibilityDate: '2026-05-03', d1Databases: { DB: `join-${crypto.randomUUID()}` },
    r2Buckets: { MEDIA: `join-media-${crypto.randomUUID()}` } });
  const db = await mf.getD1Database('DB');
  const media = await mf.getR2Bucket('MEDIA');
  const env = { DB: db, MEDIA: media, SESSION_SECRET: 'onboarding-test-only', DEV_FAKE_AUTH: '1' };
  for (const sql of [
    `CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, google_sub TEXT,
      name TEXT DEFAULT '', roles TEXT DEFAULT '', artist_display TEXT DEFAULT '',
      avatar TEXT DEFAULT '', city TEXT DEFAULT '', country TEXT DEFAULT '', dob TEXT DEFAULT '',
      show_age TEXT DEFAULT 'private', show_city INTEGER DEFAULT 1,
      bio TEXT DEFAULT '', identity TEXT DEFAULT '{}', practice TEXT DEFAULT '{}',
      full_name TEXT DEFAULT '', show_full_name INTEGER DEFAULT 0, pronouns TEXT DEFAULT '',
      links TEXT DEFAULT '', languages TEXT DEFAULT '', public_profile INTEGER DEFAULT 1,
      prefs TEXT DEFAULT '{}', studio TEXT DEFAULT '{}', pub_sections TEXT DEFAULT '{}', terms_at INTEGER, terms_version TEXT DEFAULT '',
      consent_match INTEGER DEFAULT 0, consent_promo INTEGER DEFAULT 0,
      welcome_tour_at INTEGER, invite_code TEXT DEFAULT '', created_at INTEGER)`,
    `CREATE TABLE agreements (id TEXT PRIMARY KEY, user_id TEXT, user_email TEXT,
      version TEXT, text_sha256 TEXT, clauses TEXT, ip TEXT, user_agent TEXT, created_at INTEGER)`,
    `CREATE TABLE notifications (id TEXT PRIMARY KEY, user_id TEXT, kind TEXT, subject_id TEXT,
      title TEXT, body TEXT, href TEXT, read_at INTEGER, created_at INTEGER)`,
    `CREATE TABLE artworks (id TEXT PRIMARY KEY, artist_id TEXT NOT NULL, title TEXT DEFAULT '',
      description TEXT DEFAULT '', status TEXT DEFAULT 'draft', year TEXT DEFAULT '',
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
      created_at INTEGER DEFAULT 0, updated_at INTEGER, published_at INTEGER)`,
    `CREATE TABLE artwork_media (id TEXT PRIMARY KEY, artwork_id TEXT, r2_key TEXT,
      sort INTEGER DEFAULT 0, px_w INTEGER, px_h INTEGER, content_type TEXT DEFAULT '',
      role TEXT DEFAULT 'front', orig_key TEXT DEFAULT '', thumb_key TEXT DEFAULT '', crop TEXT DEFAULT '',
      status TEXT DEFAULT 'approved', replaces_id TEXT DEFAULT '', created_at INTEGER)`,
    `CREATE TABLE media_uploads (r2_key TEXT PRIMARY KEY, user_id TEXT, artwork_id TEXT,
      px_w INTEGER, px_h INTEGER, created_at INTEGER)`,
    `CREATE TABLE moderation_cases (id TEXT PRIMARY KEY, kind TEXT, subject_id TEXT, status TEXT,
      note TEXT DEFAULT '', actor TEXT DEFAULT '', created_at INTEGER, resolved_at INTEGER)`,
    `CREATE TABLE likes (user_id TEXT, work_id TEXT, created_at INTEGER)`,
    `CREATE TABLE comments (id TEXT PRIMARY KEY, work_id TEXT, status TEXT DEFAULT 'live')`,
    `CREATE TABLE orders (id TEXT PRIMARY KEY, artwork_id TEXT, artist_id TEXT, buyer_id TEXT,
      payment_status TEXT DEFAULT '', order_status TEXT DEFAULT '', total_cents INTEGER, created_at INTEGER)`,
    `CREATE TABLE connected_accounts (user_id TEXT PRIMARY KEY, transfers_status TEXT DEFAULT '')`,
    `CREATE TABLE follows (artist_id TEXT, follower_id TEXT)`,
    `CREATE TABLE invites (code TEXT PRIMARY KEY, role TEXT)`,
    `CREATE TABLE email_codes (email TEXT PRIMARY KEY, code_hash TEXT, invite_code TEXT,
      expires_at INTEGER, tries INTEGER, sent_at INTEGER)`,
    `CREATE TABLE rate_limits (bucket TEXT PRIMARY KEY, count INTEGER, window_start INTEGER)`,
  ]) await db.prepare(sql).run();
  const seed = async (id, roles = '') => {
    await db.prepare('INSERT INTO users (id, email, roles, prefs) VALUES (?,?,?,?)')
      .bind(id, `${id}@example.test`, roles, JSON.stringify({ onboarding: NEW_ONBOARDING })).run();
    return id;
  };
  const raw = (id) => db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
  const user = async (id) => publicUser(await raw(id), env);
  const call = async (handler, id, body, path = '/api/profile') => {
    const cookie = id ? `ajw_sess=${await makeSession(id, env.SESSION_SECRET)}` : '';
    const response = await handler({ env, request: new Request(`http://localhost${path}`, {
      method: body ? 'POST' : 'GET', headers: { cookie, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }) });
    return { status: response.status, data: await response.json() };
  };
  const upload = async (id, kind = 'display', bytes = new Uint8Array([1, 2, 3]), w = 100, h = 100) => {
    const key = `${kind[0]}_${crypto.randomUUID()}`;
    await media.put(key, new Uint8Array(bytes));
    await db.prepare('INSERT INTO media_uploads (r2_key,user_id,px_w,px_h,created_at) VALUES (?,?,?,?,?)')
      .bind(key, id, Number(w), Number(h), Date.now()).run();
    return key;
  };
  return { db, env, seed, raw, user, call, upload, dispose: () => mf.dispose() };
}
