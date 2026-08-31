import { currentUser, json } from '../lib/session.js';
import { estimateShipping } from '../lib/shipping-estimate.js';

// The Studio shipping page. GET returns every piece the artist could sell with
// its estimated carrier-cost range (US and Canada) and the current settings;
// POST saves settings for one piece, several, or all. The estimate is advice —
// what the buyer pays is whatever the artist sets here (NULL = the estimator's
// max applied at checkout, so an untouched piece still charges protectively).

const SELLABLE = "('draft','submitted','changes_requested','live','paused')";

export async function onRequestGet(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  if (!(user.roles || '').includes('artist')) return json({ error: 'artists only' }, 403);

  const { results } = await context.env.DB.prepare(
    `SELECT id, title, status, width_cm, height_cm, depth_cm, framed, medium,
            materials, substrate, price_cents, ships_to, ship_us_cents, ship_ca_cents,
            (SELECT COALESCE(thumb_key, r2_key) FROM artwork_media m
              WHERE m.artwork_id = a.id AND COALESCE(m.status, 'approved') = 'approved'
              ORDER BY sort LIMIT 1) AS thumb
       FROM artworks a WHERE artist_id = ? AND status IN ${SELLABLE}
      ORDER BY created_at DESC`).bind(user.id).all();

  return json({
    pieces: results.map((a) => {
      const est = estimateShipping(a);
      return {
        id: a.id,
        title: a.title || 'Untitled',
        status: a.status,
        thumb: a.thumb ? `/api/media/${a.thumb}` : '',
        widthCm: a.width_cm, heightCm: a.height_cm,
        priceCents: a.price_cents,
        shipsTo: a.ships_to || 'us',
        shipUsCents: a.ship_us_cents,
        shipCaCents: a.ship_ca_cents,
        estimate: est, // {us:[min,max], ca:[min,max], method, oversize, freight}
      };
    }),
  });
}

// POST { pieces: [{ id, shipsTo, shipUsCents, shipCaCents }] }
//   or { all: { shipsTo?, shipUsCents?, shipCaCents? } }  — bulk apply; omitted
//   fields are left as they are. shipUsCents/shipCaCents accept null to mean
//   "back to the estimator default".
const asCents = (v) => {
  if (v === null) return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(1000000, n)) : undefined;
};
const asShipsTo = (v) => (['us', 'us_ca'].includes(v) ? v : undefined);

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  if (!(user.roles || '').includes('artist')) return json({ error: 'artists only' }, 403);
  let body = {};
  try { body = await context.request.json(); } catch { /* 400 below */ }
  const db = context.env.DB;
  const now = Date.now();

  if (body.all && typeof body.all === 'object') {
    const to = asShipsTo(body.all.shipsTo);
    const us = 'shipUsCents' in body.all ? asCents(body.all.shipUsCents) : undefined;
    const ca = 'shipCaCents' in body.all ? asCents(body.all.shipCaCents) : undefined;
    await db.prepare(
      `UPDATE artworks SET
         ships_to      = COALESCE(?, ships_to),
         ship_us_cents = CASE WHEN ? THEN ? ELSE ship_us_cents END,
         ship_ca_cents = CASE WHEN ? THEN ? ELSE ship_ca_cents END,
         updated_at = ?
       WHERE artist_id = ? AND status IN ${SELLABLE}`)
      .bind(to ?? null, us !== undefined ? 1 : 0, us ?? null,
        ca !== undefined ? 1 : 0, ca ?? null, now, user.id).run();
    return json({ ok: true, applied: 'all' });
  }

  const pieces = Array.isArray(body.pieces) ? body.pieces.slice(0, 200) : [];
  if (!pieces.length) return json({ error: 'nothing to save' }, 400);
  let saved = 0;
  for (const p of pieces) {
    const to = asShipsTo(p.shipsTo);
    const us = 'shipUsCents' in p ? asCents(p.shipUsCents) : undefined;
    const ca = 'shipCaCents' in p ? asCents(p.shipCaCents) : undefined;
    const r = await db.prepare(
      `UPDATE artworks SET
         ships_to      = COALESCE(?, ships_to),
         ship_us_cents = CASE WHEN ? THEN ? ELSE ship_us_cents END,
         ship_ca_cents = CASE WHEN ? THEN ? ELSE ship_ca_cents END,
         updated_at = ?
       WHERE id = ? AND artist_id = ?`)
      .bind(to ?? null, us !== undefined ? 1 : 0, us ?? null,
        ca !== undefined ? 1 : 0, ca ?? null, now, String(p.id ?? ''), user.id).run();
    saved += r.meta?.changes || 0;
  }
  return json({ ok: true, saved });
}
