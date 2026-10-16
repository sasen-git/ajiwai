import { currentUser, isAdmin, json, ownEmails } from '../lib/session.js';

// Admin-only analytics readout. Aggregates + a full per-visitor timeline
// (grouped by visit), so revisits by the same browser roll up under one entry.
// Bots and owner visits are hidden by default (?bots=show and ?own=show include
// them independently). All displayed times use the SERVER clock (ts), never
// the visitor's device clock.

const WINDOWS = { '24h': 864e5, '7d': 6048e5, '30d': 2592e6, all: 0 };
const MAX_VISITORS = 300;   // most-recent visitors returned with full detail
const MAX_TL_ROWS = 12000;  // safety cap on timeline rows fetched

// Keep one card per browser visitor, but let a return visit move that whole
// card back to the top. Sorting here, after the timelines are assembled, makes
// recency an API guarantee rather than an incidental property of the aggregate
// SQL row order. The sessions inside each card follow the same newest-first
// rule, using their server timestamps.
export function orderAnalyticsVisitors(visitors = []) {
  return visitors.map((visitor) => ({
    ...visitor,
    visits: [...(visitor.visits || [])].sort((a, b) =>
      Number(b.end || b.start || 0) - Number(a.end || a.start || 0)),
  })).sort((a, b) => Number(b.lastSeen || 0) - Number(a.lastSeen || 0));
}

export function analyticsVisibilityClause({ showBots = false, ownFilter = true } = {}) {
  const own = ownFilter ? ' AND visitor NOT IN (SELECT visitor FROM own_visitors)' : '';
  if (showBots) return own;
  return ' AND bot = 0 AND visitor NOT IN (SELECT visitor FROM hidden_visitors)' + own;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const user = await currentUser(context);
  if (!isAdmin(env, user)) return json({ error: 'admins only' }, 403);

  const params = new URL(request.url).searchParams;
  const win = params.get('window') || 'all';
  const showBots = params.get('bots') === 'show';
  const showOwn = params.get('own') === 'show';
  const span = WINDOWS[win] ?? 0;
  const cutoff = span ? Date.now() - span : 0;
  // These are literal clauses, not user input. Bot/manual-hidden visibility and
  // owner visibility are independent. Filtering on own_visitors rather than on
  // user_id makes a visit ours retroactively: the anonymous half recorded
  // before sign-in sits under the same visitor id.
  const hidden = (hasOwnTable) => analyticsVisibilityClause({
    showBots,
    ownFilter: hasOwnTable && !showOwn,
  });
  const db = env.DB;

  // own_visitors arrives in v39. Schema is applied before the deploy that needs
  // it (db/migrations/README.md), but if that order ever slips, the readout
  // should degrade to the pre-v39 filter rather than 500 on every load. The
  // retry costs nothing while the table is there.
  const NO_TABLE = /no such table:\s*own_visitors/i;
  const readAll = async (hasOwnTable) => {
    const bots = hidden(hasOwnTable);
    const q = (sql) => db.prepare(sql).bind(cutoff);
    return db.batch([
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
      // Owner hits still on file: what "Remove my own hits" would delete. This
      // is normally zero going forward, unless this browser explicitly opted in.
      hasOwnTable ? q(`SELECT COUNT(DISTINCT visitor) visitors, COUNT(*) hits
         FROM analytics_events WHERE ts >= ? AND visitor IN (SELECT visitor FROM own_visitors)`)
          : q('SELECT 0 visitors, 0 hits WHERE ? >= 0'),
      q(`SELECT name, COUNT(DISTINCT visitor) visitors FROM analytics_events
         WHERE type='onboarding' AND ts >= ?${bots} GROUP BY name LIMIT 20`),
    ]);
  };

  let rows, hasOwn = true;
  try {
    rows = await readAll(true);
  } catch (err) {
    if (!NO_TABLE.test(String(err))) {
      return json({ error: 'query failed', detail: String(err).slice(0, 300) }, 500);
    }
    hasOwn = false;   // pre-v39 database: report it rather than hiding it
    try {
      rows = await readAll(false);
    } catch (err2) {
      return json({ error: 'query failed', detail: String(err2).slice(0, 300) }, 500);
    }
  }

  const [sum, dur, cities, pages, clicks, trans, visRows, devRows, botRows, hiddenRows, ownRows, onboarding] = rows.map((r) => r.results);
  let hiddenSet = new Set();
  try {
    const { results: hv } = await db.prepare('SELECT visitor FROM hidden_visitors').all();
    hiddenSet = new Set((hv || []).map((r) => r.visitor));
  } catch { /* table empty or missing: nothing hidden */ }
  // the same filter the aggregates used, for the timeline query below
  const bots = hidden(hasOwn);
  let ownSet = new Set();
  if (hasOwn) {
    try {
      const { results: ov } = await db.prepare('SELECT visitor FROM own_visitors').all();
      ownSet = new Set((ov || []).map((r) => r.visitor));
    } catch { /* handled by hasOwn above */ }
  }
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

  const detail = orderAnalyticsVisitors(visitors.map((v) => {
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
      isOwn: ownSet.has(v.visitor),   // one of our own browsers, claimed at sign-in
      ua: t.ua || '', asn: t.asn || '',
      city: t.city || 'Unknown', region: t.region || '', country: t.country || '',
      firstSeen: v.first_seen, lastSeen: v.last_seen, // server clock
      visitCount: v.visits, views: v.views, clicks: v.clicks,
      totalDwellMs: visits.reduce((a, b) => a + b.dwellMs, 0),
      reportedDurMs: v.total_dur || 0,
      person: v.user_id ? people[v.user_id] || null : null,
      visits,
    };
  }));

  return json({
    window: win,
    showBots,
    showOwn,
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
      ownVisitors: ownRows?.[0]?.visitors || 0,
      ownHits: ownRows?.[0]?.hits || 0,
    },
    ownFilter: hasOwn && !showOwn,
    ownVisitorSupport: hasOwn, // false means schema_v39 has not been applied yet
    cities, pages, clicks, transitions: trans, devices, onboarding,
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
  // Our own hits. /api/track stores none of these any more, so this is history:
  // everything collected before a browser was claimed, plus anything recorded
  // between the claim and the purge.
  //
  // It deletes by BROWSER, not by user_id. A hit only carries a user_id while
  // we happened to be signed in, and the reason this needed fixing at all is
  // that the interesting half of a visit happens before that: home page,
  // gallery, a storefront, then sign in. Those rows are anonymous and the old
  // version of this query could never see them. own_visitors is the link, so
  // the first step is to make sure it holds every browser the events themselves
  // can prove is ours, and the second is to delete on that.
  if (body.action === 'purgeMine') {
    const emails = ownEmails(env);
    if (!emails.length) return json({ ok: true, removed: 0 });
    const marks = emails.map(() => '?').join(',');
    const ours = `SELECT id FROM users WHERE lower(email) IN (${marks})`;
    try {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO own_visitors (visitor, user_id, at)
         SELECT visitor, MAX(user_id), ? FROM analytics_events
          WHERE user_id IN (${ours}) GROUP BY visitor`).bind(Date.now(), ...emails).run();
      const r = await env.DB.prepare(
        `DELETE FROM analytics_events
          WHERE visitor IN (SELECT visitor FROM own_visitors)
             OR user_id IN (${ours})`).bind(...emails).run();
      return json({ ok: true, removed: r.meta?.changes ?? 0 });
    } catch (err) {
      // Loud, because a purge that silently removed nothing looks identical to
      // a purge that had nothing to remove.
      return json({ error: 'purge failed', detail: String(err).slice(0, 300) }, 500);
    }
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
  // Undo a claim: this browser is not ours after all. The case it exists for is
  // signing in on someone else's machine to show them something, which claims
  // their browser and would otherwise erase a real visitor from the numbers for
  // good. Signing in on it again re-claims it, which is the right default.
  //
  // Its hits start being recorded again within five minutes rather than at
  // once: /api/track holds the claimed list in isolate memory on a TTL, and
  // nothing here can reach into another isolate to expire it early. The rows
  // already on file reappear in the readout immediately, which is the part that
  // matters, since the reason to press this is that they should never have gone.
  if (body.action === 'unclaimVisitor' && visitor) {
    try {
      await env.DB.prepare('DELETE FROM own_visitors WHERE visitor = ?').bind(visitor).run();
    } catch (err) {
      return json({ error: 'unclaim failed', detail: String(err).slice(0, 300) }, 500);
    }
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
