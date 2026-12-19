import { json, readSession, getCookie, ownEmails } from '../lib/session.js';
import { tooMany, clientIp } from '../lib/invites.js';

// First-party analytics ingest. Public (no auth) — it's the tracker. Accepts a
// small batch of events from one visitor and stamps each with coarse geo from
// Cloudflare's edge (request.cf). We never read or store the IP address.
//
// Body (JSON, may arrive as text/plain via navigator.sendBeacon):
//   { visitor, session, newv, ref, wd, trackOwn, events: [{ t, type, name, frm, path, dur }] }
//   wd — navigator.webdriver, i.e. the browser is being driven by a test tool
//   trackOwn — an explicit admin-browser opt-in to recording owner activity
const MAX_EVENTS = 40;
const clip = (s, n) => (s == null ? null : String(s).slice(0, n));

export function shouldSkipOwnVisit({ isOwn = false, trackOwn = false } = {}) {
  return isOwn && !trackOwn;
}

// Automated-hit signals. UA matches known bots/crawlers/preview-fetchers/tools;
// datacenter matches hosting networks (real people use residential ISPs).
const BOT_UA = /bot\b|crawl|spider|slurp|facebookexternalhit|facebookcatalog|embedly|slackbot|discordbot|telegrambot|whatsapp|redditbot|applebot|bingbot|googlebot|yandex|baidu|duckduckbot|sogou|petalbot|semrush|ahrefs|mj12|dotbot|headless|phantom|puppeteer|playwright|python-requests|python-urllib|go-http-client|curl\/|wget\/|libwww|okhttp|axios\/|node-fetch|lighthouse|pagespeed|gtmetrix|uptimerobot|pingdom|statuscake|site24x7|datadog|newrelic|prerender|monitor/i;
const DATACENTER = /amazon|aws|google|cloud|microsoft|azure|digitalocean|linode|akamai|fastly|cloudflare|ovh|hetzner|leaseweb|vultr|scaleway|contabo|choopa|m247|colo(?:cation)?|data ?cent(?:er|re)|hosting|vps|servers?\b/i;
export function looksAutomated(ua, cf, webdriver) {
  if (webdriver) return true;                           // navigator.webdriver: a driven browser
  if (cf.verifiedBotCategory) return true;              // Cloudflare-verified crawler
  if (ua && BOT_UA.test(ua)) return true;
  if (cf.asOrganization && DATACENTER.test(cf.asOrganization)) return true; // datacenter, not a home ISP
  return false;
}

// The people who run the site are not visitors to it. Their own browsing was
// the single largest source of hits, because the opt-out is a localStorage flag
// and so had to be ticked again on every device and every browser they used.
// This is the durable form of it: tied to the account, not to the browser.
//
// "Ours" is ADMIN_EMAILS plus OWN_EMAILS, and the second list is the point.
// Walking the site as an ordinary artist or buyer means signing in as one, and
// those accounts must NOT be admins or they would see the backstage tab instead
// of what a real artist sees. They still are not visitors.
//
// Both caches are per isolate with a TTL rather than forever. An address on the
// list belongs to no user row until that account exists, and an isolate that
// resolved the list first would go on counting a brand new account of ours as a
// stranger until it happened to be recycled. Five minutes bounds that.
const LIST_TTL_MS = 5 * 60 * 1000;

let ownIds = null, ownIdsAt = 0;
let notOurs = new Set();   // ids asked about and answered no, so we ask once
async function ownUserIds(env) {
  if (ownIds && Date.now() - ownIdsAt < LIST_TTL_MS) return ownIds;
  const emails = ownEmails(env);
  if (!emails.length) { ownIds = new Set(); ownIdsAt = Date.now(); return ownIds; }
  const marks = emails.map(() => '?').join(',');
  try {
    const { results } = await env.DB.prepare(
      `SELECT id FROM users WHERE lower(email) IN (${marks})`).bind(...emails).all();
    ownIds = new Set((results || []).map((r) => r.id));
    ownIdsAt = Date.now();
    notOurs = new Set();
  } catch { /* keep the previous answer rather than counting ourselves */ }
  return ownIds || new Set();
}

// The list above answers "is this one of the ids we already knew about", and
// that is not the same question. A NEW account of ours has no id in it until
// the cache next refreshes, and the first minutes of a new test account are
// exactly when it is being walked around the site. So a signed-in id we do not
// recognise is looked up once, by id, and the answer is remembered either way:
// a yes joins the set, a no joins notOurs and is never asked again. One extra
// read per signed-in person per isolate buys exactness instead of a window.
async function isOurs(env, userId) {
  const ids = await ownUserIds(env);
  if (ids.has(userId)) return true;
  if (notOurs.has(userId)) return false;
  let email = null;
  try {
    const row = await env.DB.prepare('SELECT lower(email) AS email FROM users WHERE id = ?')
      .bind(userId).first();
    email = row?.email || null;
  } catch { return false; }   // unknown, and NOT cached: ask again next time
  if (email && ownEmails(env).includes(email)) { ids.add(userId); return true; }
  if (notOurs.size > 5000) notOurs = new Set();   // bounded; it is a cache, not a record
  notOurs.add(userId);
  return false;
}

// Browsers already proven to be ours (own_visitors, v39). Read as a whole set
// because it is a handful of rows and the alternative is a D1 lookup on every
// hit the site takes. A claim made in another isolate is honoured within the
// TTL; the one that made it applies it immediately.
let ownVis = null, ownVisAt = 0;
async function ownVisitors(env) {
  if (ownVis && Date.now() - ownVisAt < LIST_TTL_MS) return ownVis;
  try {
    const { results } = await env.DB.prepare(
      'SELECT visitor FROM own_visitors LIMIT 5000').all();
    ownVis = new Set((results || []).map((r) => r.visitor));
    ownVisAt = Date.now();
  } catch { /* pre-v39, or D1 hiccup: the signed-in check below still holds */
    if (!ownVis) ownVis = new Set();
  }
  return ownVis;
}

// Signing in is what proves the browser is ours, and it usually happens partway
// through a visit: home page, gallery, storefront, THEN sign in. Recording the
// visitor id here is what makes the whole visit ours, the earlier anonymous
// half included, because the admin readout filters on this table rather than on
// user_id. It also carries to the next visit from the same browser, when we may
// never sign in at all.
//
// The write is re-asserted every LIST_TTL_MS rather than once per isolate. The
// row can go away underneath us: "not me" in backstage deletes it, and that
// runs in a different isolate, which cannot reach into this one's cache. A
// claim that was skipped forever on the strength of a stale Set would leave the
// browser recorded as unclaimed and un-hidden until the isolate died. Costs one
// INSERT OR IGNORE per browser per five minutes, and only while signed in.
const claimedAt = new Map();   // visitor -> when we last wrote the row
async function claimVisitor(env, visitor, userId) {
  const last = claimedAt.get(visitor) || 0;
  if (Date.now() - last < LIST_TTL_MS) return;
  try {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO own_visitors (visitor, user_id, at) VALUES (?,?,?)')
      .bind(visitor, userId || '', Date.now()).run();
    claimedAt.set(visitor, Date.now());
    if (claimedAt.size > 5000) claimedAt.clear();
    (await ownVisitors(env)).add(visitor);
  } catch { /* pre-v39: nothing to claim into, and this hit is dropped anyway */ }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (Number(request.headers.get('content-length') || 0) > 64 * 1024) {
    return json({ ok: false }, 413);
  }
  if (await tooMany(env, `track:${clientIp(request)}`, 120, 10 * 60 * 1000)) {
    return json({ ok: false }, 429);
  }
  let body = {};
  try {
    const raw = await request.text();
    if (raw.length > 64 * 1024) return json({ ok: false }, 413);
    body = JSON.parse(raw);
  } catch { return json({ ok: false }, 200); }

  const visitor = clip(body.visitor, 40);
  const session = clip(body.session, 40);
  const events = Array.isArray(body.events) ? body.events.slice(0, MAX_EVENTS) : [];
  if (!visitor || !session || !events.length) return json({ ok: false }, 200);

  const cf = request.cf || {};
  const city = clip(cf.city, 80);
  const region = clip(cf.region, 80);
  const country = clip(cf.country, 8);
  const ref = clip(body.ref, 300);
  const newv = body.newv ? 1 : 0;
  const device = body.device === 'mobile' ? 'mobile' : 'desktop';
  const ua = clip(request.headers.get('user-agent'), 400);
  const asn = clip(cf.asOrganization, 120);
  const bot = looksAutomated(ua, cf, body.wd) ? 1 : 0;
  const trackOwn = body.trackOwn === true || body.trackOwn === 1;
  const now = Date.now();

  // Who this is, when they are signed in. Read from the session cookie the
  // browser already sends, and verified by its HMAC — the tracker payload never
  // carries an identity, so a visitor cannot claim to be someone else. Only the
  // signature is checked (no users lookup), so this costs no extra D1 read.
  let userId = null;
  try {
    const s = await readSession(getCookie(request, 'ajw_sess'), env.SESSION_SECRET);
    userId = s?.uid || null;
  } catch { /* anonymous is the normal case */ }

  // Owner activity is dropped by default. An explicit per-browser opt-in may
  // record it, but the visitor remains claimed as ours so the Backstage display
  // can hide or reveal those rows independently.
  let ownBrowser = false;
  if (userId && await isOurs(env, userId)) {
    await claimVisitor(env, visitor, userId);
    ownBrowser = true;
  } else {
    ownBrowser = (await ownVisitors(env)).has(visitor);
  }
  if (shouldSkipOwnVisit({ isOwn: ownBrowser, trackOwn })) {
    return json({ ok: true, skipped: 'own' }, 200);
  }

  const stmt = env.DB.prepare(
    `INSERT INTO analytics_events
       (ts, ct, visitor, session, type, name, frm, path, ref, city, region, country, dur, newv, device, ua, asn, bot, user_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const batch = events.map((e) => stmt.bind(
    now,
    Number.isFinite(e.t) ? e.t : now,
    visitor, session,
    clip(e.type, 16) || 'event',
    clip(e.name, 120),
    clip(e.frm, 120),
    clip(e.path, 200),
    ref,
    city, region, country,
    Number.isFinite(e.dur) ? Math.min(e.dur, 86_400_000) : null,
    newv, device, ua, asn, bot, userId,
  ));
  try { await env.DB.batch(batch); } catch { /* best-effort; never block the page */ }
  return json({ ok: true }, 200);
}
