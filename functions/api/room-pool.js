import { currentUser, json } from '../lib/session.js';
import { clientIp, tooMany } from '../lib/invites.js';
import {
  ROOM_POOL_CONSENT_VERSION, ROOM_POOL_RETENTION_DAYS,
} from '../../js/room-consent.js';
import { cleanupExpiredRoomPhotos } from '../lib/room-pool-retention.js';

const SNIFF = [
  { type: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { type: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { type: 'image/webp', bytes: [0x52, 0x49, 0x46, 0x46] },
];

export async function onRequestPost(context) {
  const { request, env } = context;
  if (request.headers.get('x-ajiwai-room-consent') !== 'yes'
      || request.headers.get('x-ajiwai-room-consent-version') !== ROOM_POOL_CONSENT_VERSION) {
    return json({ error: 'current explicit room-photo consent is required' }, 403);
  }
  if (await tooMany(env, `room:${clientIp(request)}`, 3, 60 * 60 * 1000)) {
    return json({ error: 'too_many', message: 'room-pool upload limit reached' }, 429);
  }

  const buf = await request.arrayBuffer();
  if (buf.byteLength < 100) return json({ error: 'empty upload' }, 400);
  if (buf.byteLength > 6 * 1024 * 1024) return json({ error: 'max 6 MB per photo' }, 400);
  const head = new Uint8Array(buf.slice(0, 12));
  const hit = SNIFF.find((s) => s.bytes.every((b, i) => head[i] === b));
  if (!hit) return json({ error: 'JPEG, PNG or WebP only' }, 400);
  if (hit.type === 'image/webp'
      && !(head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50)) {
    return json({ error: 'JPEG, PNG or WebP only' }, 400);
  }

  const now = Date.now();
  await cleanupExpiredRoomPhotos(env, { now, limit: 10 }).catch(() => {});
  const user = await currentUser(context).catch(() => null);
  const key = `taste-rooms/${crypto.randomUUID()}`;
  const expiresAt = now + ROOM_POOL_RETENTION_DAYS * 86400 * 1000;
  await env.MEDIA.put(key, buf, { httpMetadata: { contentType: hit.type } });
  try {
    await env.DB.prepare(
      `INSERT INTO room_pool
         (r2_key, user_id, content_type, bytes, consent_version, expires_at, created_at)
       VALUES (?,?,?,?,?,?,?)`)
      .bind(key, user?.id ?? null, hit.type, buf.byteLength,
        ROOM_POOL_CONSENT_VERSION, expiresAt, now).run();
  } catch (e) {
    await env.MEDIA.delete(key).catch(() => {});
    throw e;
  }
  return json({ ok: true, expiresAt }, 201);
}
