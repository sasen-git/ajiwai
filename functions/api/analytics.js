import { currentUser, isAdmin, json } from '../lib/session.js';

// Admin-only analytics readout. Aggregates + a full per-visitor timeline
// (grouped by visit), so revisits by the same browser roll up under one entry.
// Bots are hidden by default (?bots=show to include). All displayed times use
// the SERVER clock (ts), never the visitor's device clock.

const WINDOWS = { '24h': 864e5, '7d': 6048e5, '30d': 2592e6, all: 0 };
const MAX_VISITORS = 300;   // most-recent visitors returned with full detail
const MAX_TL_ROWS = 12000;  // safety cap on timeline rows fetched

export async function onRequestGet(context) {
  const { request, env } = context;
  const user = await currentUser(context);
  if (!isAdmin(env, user)) return json({ error: 'admins only' }, 403);

  const params = new URL(request.url).searchParams;
  const win = params.get('window') || 'all';
  const showBots = params.get('bots') === 'show';
  const span = WINDOWS[win] ?? 0;
  const cutoff = span ? Date.now() - span : 0;
  // literal, not user input — safe to interpolate. Manually hidden visitors
  // (hidden_visitors) ride the same toggle as auto-detected bots.
  const bots = showBots ? ''
    : ' AND bot = 0 AND visitor NOT IN (SELECT visitor FROM hidden_visitors)';
  const db = env.DB;

  const q = (sql) => db.prepare(sql).bind(cutoff);
  let rows;
  try {
    rows = await db.batch([
      q(`SELECT COUNT(*) events, SUM(type='pageview') views,
              COUNT(DISTINCT visitor) visitors, COUNT(DISTINCT session) sessions,
              COUNT(DISTINCT CASE WHEN newv=1 THEN visitor END) new_visitors
         FROM analytics_events WHERE ts >= ?${bots}`),
      q(`SELECT AVG(dur) avg_dur, COUNT(dur) ended FROM analytics_events
         WHERE type='end' AND dur IS NOT NULL AND ts >= ?${bots}`),
      q(`SELECT COALESCE(NULLIF(city,''),'Unknown') city, COALESCE(country,'') country,
              COUNT(DISTINCT visitor) visitors, SUM(type='pageview') views
         FROM analytics_events WHERE ts >= ?${bots}
         GROUP BY city, country ORDER BY visitors DESC, views DESC LIMIT 50`),
      q(`SELECT name, COUNT(*) views, COUNT(DISTINCT visitor) visitors
         FROM analytics_events WHERE type='pageview' AND name IS NOT NULL AND ts >= ?${bots}
         GROUP BY name ORDER BY views DESC LIMIT 50`),
      q(`SELECT name, COUNT(*) count FROM analytics_events
         WHERE type='click' AND name IS NOT NULL AND ts >= ?${bots}
         GROUP BY name ORDER BY count DESC LIMIT 50`),
      q(`SELECT COALESCE(frm,'(entry)') frm, name, COUNT(*) count FROM analytics_events
         WHERE type='pageview' AND name IS NOT NULL AND ts >= ?${bots}
         GROUP BY frm, name ORDER BY count DESC LIMIT 60`),
      // MAX(user_id) picks up the signed-in identity even when most of the
      // browser's events are anonymous (they browse, then sign in mid-visit).
      q(`SELECT visitor, MAX(newv) is_new, MIN(ts) first_seen, MAX(ts) last_seen,
              COUNT(DISTINCT session) visits, SUM(type='pageview') views, SUM(type='click') clicks,
              MAX(user_id) user_id,
              (SELECT SUM(dur) FROM analytics_events x WHERE x.visitor=e.visitor AND x.type='end') total_dur
         FROM analytics_events e WHERE ts >= ?${bots}
         GROUP BY visitor ORDER BY last_seen DESC LIMIT ${MAX_VISITORS}`),
      q(`SELECT COALESCE(device,'desktop') device, COUNT(DISTINCT visitor) visitors,
              SUM(type='pageview') views FROM analytics_events WHERE ts >= ?${bots}
         GROUP BY device ORDER BY visitors DESC`),
      // bot totals — always computed (regardless of the filter) so we can show how many are hidden
      q(`SELECT COUNT(DISTINCT visitor) visitors, COUNT(*) hits
         FROM analytics_events WHERE ts >= ? AND bot = 1`),
      // manually hidden totals, same idea
      q(`SELECT COUNT(DISTINCT visitor) visitors, COUNT(*) hits
         FROM analytics_events WHERE ts >= ? AND visitor IN (SELECT visitor FROM hidden_visitors)`),
    ]);
  } catch (err) {
    return json({ error: 'query failed', detail: String(err).slice(0, 300) }, 500);
  }

  const [sum, dur, cities, pages, clicks, trans, visRows, devRows, botRows, hiddenRows] = rows.map((r) => r.results);
  let hiddenSet = new Set();
  try {
    const { results: hv } = await db.prepare('SELECT visitor FROM hidden_visitors').all();
    hiddenSet = new Set((hv || []).map((r) => r.visitor));
  } catch { /* table empty or missing: nothing hidden */ }
  const devices = devRows || [];
  const mobileVisitors = devices.find((d) => d.device === 'mobile')?.visitors || 0;
  const visitors = visRows || [];

  // Resolve signed-in visitors to a person, so an invited artist's visit reads
  // differently from a passer-by. One query for every id on the page.
  const people = {};
  const userIds = [...new Set(visitors.map((v) => v.user_id).filter(Boolean))];
  if (userIds.length) {
    const ph = userIds.map(() => '?').join(',');
    const { results: us } = await db.prepare(
      `SELECT u.id, u.email, u.name, u.artist_display, u.roles, u.invite_code,
              i.name AS invite_name,
              (SELECT COUNT(*) FROM artworks a
                WHERE a.artist_id = u.id AND a.status != 'archived')            AS listings,
              (SELECT COUNT(*) FROM artworks a
                WHERE a.artist_id = u.id AND a.status = 'live')                 AS live_listings,
              (SELECT COUNT(*) FROM artworks a
                WHERE a.artist_id = u.id AND a.status = 'submitted')            AS pending_listings,
              (SELECT COUNT(*) FROM orders o
                WHERE o.artist_id = u.id AND o.payment_status = 'paid')         AS sales,
              (SELECT COALESCE(SUM(o.total_cents),0) FROM orders o
                WHERE o.artist_id = u.id AND o.payment_status = 'paid')         AS sales_cents,
              (SELECT COUNT(*) FROM orders o
                WHERE o.buyer_id = u.id AND o.payment_status = 'paid')          AS buys,
              (SELECT COUNT(*) FROM likes l WHERE l.user_id = u.id)             AS likes
         FROM users u LEFT JOIN invites i ON i.code = u.invite_code
        WHERE u.id IN (${ph})`).bind(...userIds).all();
    for (const u of us || []) {
      people[u.id] = {
        id: u.id,
        email: u.email,
        name: u.artist_display || u.invite_name || u.name || '',
        isArtist: (u.roles || '').includes('artist'),
        inviteCode: u.invite_code || '',
        listings: u.listings || 0,
        liveListings: u.live_listings || 0,
        pendingListings: u.pending_listings || 0,
        sales: u.sales || 0,
        salesCents: u.sales_cents || 0,
        buys: u.buys || 0,
        likes: u.likes || 0,
      };
    }
  }

  // Full timelines for the returned visitors, grouped by visit (session).
  const ids = visitors.map((v) => v.visitor);
  const timelines = {};
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    const { results: tl } = await db.prepare(
      `SELECT visitor, session, ts, ct, type, name, frm, path, city, region, country, device, dur, ua, asn, bot
         FROM analytics_events WHERE visitor IN (${ph})${bots}
         ORDER BY visitor, ct LIMIT ${MAX_TL_ROWS}`).bind(...ids).all();
    for (const e of tl) {
      const v = (timelines[e.visitor] ||= { sessions: {}, order: [], city: '', region: '', country: '', device: 'desktop', ua: '', asn: '', bot: 0 });
      if (e.city) { v.city = e.city; v.region = e.region || ''; v.country = e.country || ''; }
      if (e.device) v.device = e.device;
      if (e.ua) v.ua = e.ua;
      if (e.asn) v.asn = e.asn;
      if (e.bot) v.bot = 1;
      const s = (v.sessions[e.session] ||= { session: e.session, start: e.ts, end: e.ts, device: 'desktop', maxDur: 0, events: [] });
      if (e.device) s.device = e.device;
      s.start = Math.min(s.start, e.ts);
      s.end = Math.max(s.end, e.ts);
      if (Number.isFinite(e.dur)) s.maxDur = Math.max(s.maxDur, e.dur); // client-measured elapsed (skew-free)
      if (!v.order.includes(e.session)) v.order.push(e.session);
      s.events.push({ t: e.ct, type: e.type, name: e.name, frm: e.frm, path: e.path });
    }
  }

  const detail = visitors.map((v) => {
    const t = timelines[v.visitor] || { sessions: {}, order: [] };
    const visits = t.order.map((sid) => {
      const s = t.sessions[sid];
      return {
        session: sid, start: s.start, end: s.end, device: s.device || 'desktop',
        // dwell = client-reported ENGAGED (visible) time; span = wall-clock range
        dwellMs: s.maxDur > 0 ? s.maxDur : Math.max(0, s.end - s.start),
        spanMs: Math.max(0, s.end - s.start),
        events: s.events,
      };
    }).reverse(); // most-recent visit first
    return {
      visitor: v.visitor,
      isNew: !!v.is_new,
      device: t.device || 'desktop',
      isBot: !!t.bot,
      isHidden: hiddenSet.has(v.visitor),
      ua: t.ua || '', asn: t.asn || '',
      city: t.city || 'Unknown', region: t.region || '', country: t.country || '',
      firstSeen: v.first_seen, lastSeen: v.last_seen, // server clock
      visitCount: v.visits, views: v.views, clicks: v.clicks,
      totalDwellMs: visits.reduce((a, b) => a + b.dwellMs, 0),
      reportedDurMs: v.total_dur || 0,
      person: v.user_id ? people[v.user_id] || null : null,
      visits,
    };
  });

  return json({
    window: win,
    showBots,
    summary: {
      events: sum[0]?.events || 0,
      pageviews: sum[0]?.views || 0,
      visitors: sum[0]?.visitors || 0,
      sessions: sum[0]?.sessions || 0,
      newVisitors: sum[0]?.new_visitors || 0,
      avgSessionMs: Math.round(dur[0]?.avg_dur || 0),
      endedSessions: dur[0]?.ended || 0,
      mobileVisitors,
      botVisitors: botRows[0]?.visitors || 0,
      botHits: botRows[0]?.hits || 0,
      hiddenVisitors: hiddenRows[0]?.visitors || 0,
      hiddenHits: hiddenRows[0]?.hits || 0,
    },
    cities, pages, clicks, transitions: trans, devices,
    visitors: detail,
    truncated: detail.length >= MAX_VISITORS,
  });
}

// Admin action: permanently delete bot-flagged hits.
export async function onRequestPost(context) {
  const { env, request } = context;
  const user = await currentUser(context);
  if (!isAdmin(env, user)) return json({ error: 'admins only' }, 403);
  let body = {};
  try { body = await request.json(); } catch { /* 400 below */ }
  if (body.action === 'purgeBots') {
    const r = await env.DB.prepare('DELETE FROM analytics_events WHERE bot = 1').run();
    return json({ ok: true, removed: r.meta?.changes ?? 0 });
  }
  // Hits recorded while someone on the admin list was signed in. /api/track no
  // longer stores these at all; this clears whatever was collected before that.
  if (body.action === 'purgeMine') {
    const emails = String(env.ADMIN_EMAILS || '').split(',')
      .map((e) => e.trim().toLowerCase()).filter(Boolean);
    if (!emails.length) return json({ ok: true, removed: 0 });
    const marks = emails.map(() => '?').join(',');
    const r = await env.DB.prepare(
      `DELETE FROM analytics_events WHERE user_id IN
         (SELECT id FROM users WHERE lower(email) IN (${marks}))`).bind(...emails).run();
    return json({ ok: true, removed: r.meta?.changes ?? 0 });
  }
  // manual hide/unhide of a visitor the admin does not care about (e.g. an
  // undetected bot). Hiding filters the visitor everywhere and stays in
  // effect if they return; unhide via the "show bots" view.
  const visitor = typeof body.visitor === 'string' && body.visitor.length <= 100 ? body.visitor : '';
  if (body.action === 'hideVisitor' && visitor) {
    await env.DB.prepare('INSERT OR IGNORE INTO hidden_visitors (visitor, at) VALUES (?, ?)')
      .bind(visitor, Date.now()).run();
    return json({ ok: true });
  }
  if (body.action === 'unhideVisitor' && visitor) {
    await env.DB.prepare('DELETE FROM hidden_visitors WHERE visitor = ?').bind(visitor).run();
    return json({ ok: true });
  }
  // Stronger than hiding: the rows go. For the admin's own devices and for any
  // automated run that slipped past the bot heuristics.
  if (body.action === 'purgeVisitor' && visitor) {
    const r = await env.DB.prepare('DELETE FROM analytics_events WHERE visitor = ?')
      .bind(visitor).run();
    await env.DB.prepare('DELETE FROM hidden_visitors WHERE visitor = ?').bind(visitor).run();
    return json({ ok: true, removed: r.meta?.changes ?? 0 });
  }
  return json({ error: 'unknown action' }, 400);
}
