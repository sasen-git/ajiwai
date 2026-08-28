import { json, readSession, getCookie } from '../lib/session.js';
import { tooMany, clientIp } from '../lib/invites.js';

// First-party analytics ingest. Public (no auth) — it's the tracker. Accepts a
// small batch of events from one visitor and stamps each with coarse geo from
// Cloudflare's edge (request.cf). We never read or store the IP address.
//
// Body (JSON, may arrive as text/plain via navigator.sendBeacon):
//   { visitor, session, newv, ref, wd, events: [{ t, type, name, frm, path, dur }] }
//   wd — navigator.webdriver, i.e. the browser is being driven by a test tool
const MAX_EVENTS = 40;
const clip = (s, n) => (s == null ? null : String(s).slice(0, n));

// Automated-hit signals. UA matches known bots/crawlers/preview-fetchers/tools;
// datacenter matches hosting networks (real people use residential ISPs).
const BOT_UA = /bot\b|crawl|spider|slurp|facebookexternalhit|facebookcatalog|embedly|slackbot|discordbot|telegrambot|whatsapp|redditbot|applebot|bingbot|googlebot|yandex|baidu|duckduckbot|sogou|petalbot|semrush|ahrefs|mj12|dotbot|headless|phantom|puppeteer|playwright|python-requests|python-urllib|go-http-client|curl\/|wget\/|libwww|okhttp|axios\/|node-fetch|lighthouse|pagespeed|gtmetrix|uptimerobot|pingdom|statuscake|site24x7|datadog|newrelic|prerender|monitor/i;
const DATACENTER = /amazon|aws|google|cloud|microsoft|azure|digitalocean|linode|akamai|fastly|cloudflare|ovh|hetzner|leaseweb|vultr|scaleway|contabo|choopa|m247|colo(?:cation)?|data ?cent(?:er|re)|hosting|vps|servers?\b/i;
function looksAutomated(ua, cf, webdriver) {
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
// Resolved once per isolate — the admin list is a config value, not user data.
let adminIds = null;
async function adminUserIds(env) {
  if (adminIds) return adminIds;
  const emails = String(env.ADMIN_EMAILS || '').split(',')
    .map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!emails.length) { adminIds = new Set(); return adminIds; }
  const marks = emails.map(() => '?').join(',');
  try {
    const { results } = await env.DB.prepare(
      `SELECT id FROM users WHERE lower(email) IN (${marks})`).bind(...emails).all();
    adminIds = new Set((results || []).map((r) => r.id));
  } catch { adminIds = new Set(); }
  return adminIds;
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

  // An admin's own visit is never recorded, on any device.
  if (userId && (await adminUserIds(env)).has(userId)) return json({ ok: true, skipped: 'own' }, 200);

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
