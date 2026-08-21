import { json } from '../lib/session.js';

// TEMPORARY labeling endpoint — stores Sasen's wall + placement corrections per
// room (the ground-truth labels for the future ML model). Coordinates are
// fractions of the image (0..1), resolution-independent. Remove before deploy.
export async function onRequestPost(context) {
  if (context.env.DEV_FAKE_AUTH !== '1') return json({ error: 'not available' }, 404); // local-only tool
  const db = context.env.DB;
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS room_annotations
       (name TEXT PRIMARY KEY, keep INTEGER, wall TEXT, place TEXT, at INTEGER)`).run();
  let body = {};
  try { body = await context.request.json(); } catch { /* empty */ }
  const anns = Array.isArray(body.annotations) ? body.annotations : [];
  const now = Date.now();
  let saved = 0;
  for (const a of anns) {
    if (!/^room-\d{2}\.jpg$/.test(a.name || '')) continue;
    await db.prepare(
      'INSERT OR REPLACE INTO room_annotations (name, keep, wall, place, at) VALUES (?,?,?,?,?)')
      .bind(a.name, a.keep ? 1 : 0, JSON.stringify(a.wall || []), JSON.stringify(a.place || []), now)
      .run();
    saved += 1;
  }
  return json({ ok: true, saved });
}

export async function onRequestGet(context) {
  if (context.env.DEV_FAKE_AUTH !== '1') return json({ error: 'not available' }, 404); // local-only tool
  const db = context.env.DB;
  try {
    const { results } = await db.prepare('SELECT * FROM room_annotations ORDER BY name').all();
    return json({
      annotations: results.map((r) => ({
        name: r.name, keep: !!r.keep,
        wall: JSON.parse(r.wall || '[]'), place: JSON.parse(r.place || '[]'),
      })),
    });
  } catch {
    return json({ annotations: [] });
  }
}
