import { json } from '../lib/session.js';

// TEMPORARY curation endpoint — stores which photo candidates Sasen selected on
// the /photos-sheet picker so Claude can read them back. Remove before deploy.
export async function onRequestPost(context) {
  if (context.env.DEV_FAKE_AUTH !== '1') return json({ error: 'not available' }, 404); // local-only tool
  const db = context.env.DB;
  await db.prepare('CREATE TABLE IF NOT EXISTS photo_picks (name TEXT PRIMARY KEY, at INTEGER)').run();
  let body = {};
  try { body = await context.request.json(); } catch { /* empty */ }
  const picks = Array.isArray(body.picks)
    ? body.picks.filter((x) => /^photo-\d{2}\.jpg$/.test(x)).slice(0, 60) : [];
  await db.prepare('DELETE FROM photo_picks').run();
  const now = Date.now();
  for (const p of picks) {
    await db.prepare('INSERT OR IGNORE INTO photo_picks (name, at) VALUES (?,?)').bind(p, now).run();
  }
  return json({ ok: true, saved: picks.length });
}

export async function onRequestGet(context) {
  if (context.env.DEV_FAKE_AUTH !== '1') return json({ error: 'not available' }, 404); // local-only tool
  const db = context.env.DB;
  try {
    const { results } = await db.prepare('SELECT name FROM photo_picks ORDER BY name').all();
    return json({ picks: results.map((r) => r.name) });
  } catch {
    return json({ picks: [] });
  }
}
