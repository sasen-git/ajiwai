import { currentUser, json } from '../lib/session.js';

// Consented Match-My-Room photos → the Tastemaker room pool. Stored under a
// dedicated R2 prefix ("the folder") plus a D1 row for later curation; nothing
// reads from the pool yet. Anonymous visitors can consent too, so no auth wall,
// but the same magic-byte sniff and size cap as /api/media apply.
const SNIFF = [
  { type: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { type: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { type: 'image/webp', bytes: [0x52, 0x49, 0x46, 0x46] }, // RIFF….WEBP
];

export async function onRequestPost(context) {
  const buf = await context.request.arrayBuffer();
  if (buf.byteLength < 100) return json({ error: 'empty upload' }, 400);
  if (buf.byteLength > 6 * 1024 * 1024) return json({ error: 'max 6 MB per photo' }, 400);
  const head = new Uint8Array(buf.slice(0, 12));
  const hit = SNIFF.find((s) => s.bytes.every((b, i) => head[i] === b));
  if (!hit) return json({ error: 'JPEG, PNG or WebP only' }, 400);
  if (hit.type === 'image/webp'
    && !(head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50)) {
    return json({ error: 'JPEG, PNG or WebP only' }, 400);
  }
  const user = await currentUser(context).catch(() => null);
  const key = `taste-rooms/${crypto.randomUUID()}`;
  await context.env.MEDIA.put(key, buf, { httpMetadata: { contentType: hit.type } });
  await context.env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS room_pool (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       r2_key TEXT NOT NULL,
       user_id INTEGER,
       content_type TEXT,
       bytes INTEGER,
       created_at TEXT DEFAULT CURRENT_TIMESTAMP
     )`,
  ).run();
  await context.env.DB.prepare(
    'INSERT INTO room_pool (r2_key, user_id, content_type, bytes) VALUES (?, ?, ?, ?)',
  ).bind(key, user?.id ?? null, hit.type, buf.byteLength).run();
  return json({ ok: true });
}
