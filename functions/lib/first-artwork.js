import { onboardingRecord } from '../../js/onboarding.js';
import { firstStorefront } from '../../js/first-storefront.js';

// A deliberately narrow exception to the normal moderation submission flow:
// an invited artist's first piece after compact onboarding. Autosave never
// calls this. Existing listings and subsequent new photos keep their rules.
export async function publishFirstArtwork(db, user, id, now = Date.now()) {
  const record = onboardingRecord(user);
  if (!user.invite_code || record.version !== 1 || !record.completedAt) {
    return { error: 'Complete your invited artist setup first.', status: 403 };
  }
  const a = await db.prepare('SELECT * FROM artworks WHERE id = ? AND artist_id = ?')
    .bind(String(id || ''), user.id).first();
  if (!a) return { error: 'not your listing', status: 403 };
  if (record.firstArtworkId === a.id && a.status === 'live') return { id: a.id };
  if (a.status !== 'draft') return { error: 'Only a new draft can be published here.', status: 409 };
  if (!Number.isSafeInteger(a.price_cents) || a.price_cents <= 0) {
    return { error: 'Add a price greater than zero.', status: 400 };
  }
  if (!a.ai_confirm_at) return { error: 'Please confirm this is your own, human-made work.', status: 400 };
  const photos = (await db.prepare('SELECT role, status FROM artwork_media WHERE artwork_id = ?')
    .bind(a.id).all()).results;
  if (photos.length !== 1 || photos[0].role !== 'front' || (photos[0].status || 'approved') !== 'approved') {
    return { error: 'Choose one front photograph for your first piece.', status: 400 };
  }

  // The grant and the publication commit together. Two tabs cannot consume
  // this exception for different pieces; replays cannot revive paused/sold art.
  // published_at also prevents reusing the grant if later profile writes carry
  // an older preferences snapshot without firstArtworkId.
  const available = `NOT EXISTS (SELECT 1 FROM artworks WHERE artist_id = ?
    AND id != ? AND published_at IS NOT NULL)`;
  const eligible = `status = 'draft' AND price_cents > 0 AND ai_confirm_at IS NOT NULL
    AND (SELECT COUNT(*) FROM artwork_media WHERE artwork_id = artworks.id) = 1
    AND EXISTS (SELECT 1 FROM artwork_media WHERE artwork_id = artworks.id AND role = 'front'
      AND COALESCE(status, 'approved') = 'approved')`;
  const results = await db.batch([
    db.prepare(`UPDATE users SET prefs = json_set(COALESCE(prefs, '{}'), '$.onboarding.firstArtworkId', ?)
      WHERE id = ? AND json_extract(prefs, '$.onboarding.completedAt') IS NOT NULL
      AND (json_extract(prefs, '$.onboarding.firstArtworkId') IS NULL
        OR json_extract(prefs, '$.onboarding.firstArtworkId') = ?) AND ${available}
      AND EXISTS (SELECT 1 FROM artworks WHERE id = ? AND artist_id = ? AND ${eligible})`)
      .bind(a.id, user.id, a.id, user.id, a.id, a.id, user.id),
    db.prepare(`UPDATE artworks SET status = 'live', title = CASE WHEN trim(title) = '' THEN 'Untitled' ELSE title END,
      published_at = ?, updated_at = ? WHERE id = ? AND artist_id = ? AND ${eligible} AND ${available}
      AND (SELECT json_extract(prefs, '$.onboarding.firstArtworkId') FROM users WHERE id = ?) = id`)
      .bind(now, now, a.id, user.id, user.id, a.id, user.id),
    db.prepare(`UPDATE users SET studio = ? WHERE id = ? AND (studio IS NULL OR studio = '{}' OR studio = '')
      AND json_extract(prefs, '$.onboarding.firstArtworkId') = ?
      AND EXISTS (SELECT 1 FROM artworks WHERE id = ? AND artist_id = ? AND status = 'live')`)
      .bind(JSON.stringify(firstStorefront(a.id)), user.id, a.id, a.id, user.id),
  ]);
  if (!results[1].meta.changes) {
    // A simultaneous retry may have succeeded while this request was reading.
    const live = await db.prepare(`SELECT a.id FROM artworks a JOIN users u ON u.id = a.artist_id
      WHERE a.id = ? AND a.artist_id = ? AND a.status = 'live'
      AND json_extract(u.prefs, '$.onboarding.firstArtworkId') = a.id`).bind(a.id, user.id).first();
    if (!live) return { error: 'Your first piece is already published, or this draft changed. Continue from Studio.', status: 409 };
  }
  return { id: a.id };
}
