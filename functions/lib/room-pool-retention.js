// Delete expired optional room-pool copies from both R2 and D1. Shared by the
// upload path (opportunistic cleanup) and the scheduled Worker (the retention
// guarantee when nobody uploads again).
export async function cleanupExpiredRoomPhotos(env, { now = Date.now(), limit = 100 } = {}) {
  if (!env?.DB || !env?.MEDIA) return { checked: 0, deleted: 0, failed: 0 };
  const { results } = await env.DB.prepare(
    `SELECT id, r2_key FROM room_pool
     WHERE expires_at IS NOT NULL AND expires_at <= ?
     ORDER BY expires_at LIMIT ?`)
    .bind(now, limit).all();
  let deleted = 0;
  let failed = 0;
  for (const row of results || []) {
    try {
      await env.MEDIA.delete(row.r2_key);
      const removed = await env.DB.prepare(
        'DELETE FROM room_pool WHERE id = ? AND expires_at <= ?')
        .bind(row.id, now).run();
      deleted += Number(removed.meta?.changes || 0);
    } catch {
      // Keep the D1 row so the next hourly run can find and retry the object.
      failed++;
    }
  }
  return { checked: (results || []).length, deleted, failed };
}
