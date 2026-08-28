import { currentUser, json } from '../lib/session.js';
import { checkComment } from '../../js/contact-filter.js';
import { parseTags } from '../../js/tags.js';
import { ARTIST_LISTING_TRANSITIONS } from '../../js/listing-rules.js';

// The listing lifecycle, enforced server-side. Client state never decides
// what is purchasable.
const clip = (v, n) => String(v ?? '').slice(0, n).trim();
const AI_CONFIRM_VERSION = '2026-08-05';


async function ownListing(db, user, id) {
  return db.prepare('SELECT * FROM artworks WHERE id = ? AND artist_id = ?')
    .bind(id, user.id).first();
}

export async function onRequestGet(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  // The same engagement the piece shows in Explore. An artist could see who
  // had commented on their work only by finding it in the public grid, which
  // is a strange way to learn that someone left them a note.
  const { results } = await context.env.DB.prepare(
    `SELECT a.*, ${MEDIA_SELECT},
       (SELECT COUNT(*) FROM likes l WHERE l.work_id = a.id) AS like_count,
       (SELECT COUNT(*) FROM comments c
         WHERE c.work_id = a.id AND c.status = 'live') AS comment_count
     FROM artworks a WHERE a.artist_id = ? AND a.status != 'archived'
     ORDER BY a.updated_at DESC`).bind(user.id).all();
  return json({ listings: results.map(shapeOwn) });
}

function shapeOwn(a) {
  let media = [];
  try { media = JSON.parse(a.media || '[]').sort((x, y) => x.sort - y.sort); } catch { /* none */ }
  return {
    ...a,
    media: media.map((m) => `/api/media/${m.key}`),
    mediaKeys: media.map((m) => m.key),
    // the wizard round-trips the full shape so roles and crops survive an edit
    photos: media.map((m) => ({
      key: m.key,
      thumbKey: m.thumb || '',
      origKey: m.orig || '',
      role: m.role || 'front',
      crop: m.crop || '',
      url: `/api/media/${m.key}`,
      thumbUrl: `/api/media/${m.thumb || m.key}`,
    })),
  };
}

const MEDIA_SELECT =
  `(SELECT json_group_array(json_object(
       'key', m.r2_key, 'sort', m.sort, 'role', m.role,
       'thumb', m.thumb_key, 'orig', m.orig_key, 'crop', m.crop))
      FROM artwork_media m WHERE m.artwork_id = a.id) AS media`;

const ROLES = ['front', 'angle', 'detail', 'scale', 'back', 'other'];
const KEY_RE = /^(?:[odt]_)?[a-f0-9-]{36}$/;

function attestedState(listing, media = []) {
  return JSON.stringify({
    workType: listing?.work_type || 'original',
    medium: listing?.medium || '',
    materials: listing?.materials || '',
    substrate: listing?.substrate || '',
    media: media.map((m) => ({
      key: m.r2_key || '', thumb: m.thumb_key || '', orig: m.orig_key || '',
      role: m.role || '', crop: m.crop || '', sort: Number(m.sort) || 0,
    })).sort((a, b) => a.sort - b.sort),
  });
}

// Only attach R2 objects this artist actually uploaded. Without this check any
// artist who learned another's key could hang someone else's photograph on
// their own listing.
async function ownedKeys(db, userId, keys) {
  const wanted = [...new Set(keys.filter((k) => KEY_RE.test(k)))];
  if (!wanted.length) return new Set();
  const marks = wanted.map(() => '?').join(',');
  const { results } = await db.prepare(
    `SELECT r2_key FROM media_uploads WHERE user_id = ? AND r2_key IN (${marks})`)
    .bind(userId, ...wanted).all();
  const owned = new Set((results || []).map((r) => r.r2_key));
  // Pre-v11 uploads predate media_uploads and have no ownership row. They are
  // already attached to this artist's listings, so accept those specifically.
  const legacy = wanted.filter((k) => !owned.has(k) && /^[a-f0-9-]{36}$/.test(k));
  if (legacy.length) {
    const lm = legacy.map(() => '?').join(',');
    const { results: rows } = await db.prepare(
      `SELECT m.r2_key FROM artwork_media m JOIN artworks a ON a.id = m.artwork_id
        WHERE a.artist_id = ? AND m.r2_key IN (${lm})`).bind(userId, ...legacy).all();
    for (const r of rows || []) owned.add(r.r2_key);
  }
  return owned;
}

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  if (!(user.roles || '').includes('artist')) return json({ error: 'artists only' }, 403);
  // The house rules are a GATE, and a gate enforced only in a browser is a
  // curtain: every check in js/app.js runs on a machine the visitor controls.
  // Listing is the act the rules are actually about, since it is where "this is
  // my own work" and "it may be analysed to match it to rooms" become claims
  // about a specific picture. So it is refused here, where it cannot be
  // skipped, rather than only being asked for at the door. (ajiwai-ea's point.)
  if (!user.terms_at) {
    return json({ error: 'terms_required',
      message: 'agree to the house rules before listing work' }, 403);
  }
  let body = {};
  try { body = await context.request.json(); } catch { /* 400 below */ }
  const db = context.env.DB;
  const now = Date.now();

  if (body.action === 'save') {
    // create or update a draft (or a changes_requested listing being revised)
    let id = body.id;
    let existing = null;
    if (id) {
      existing = await ownListing(db, user, id);
      if (!existing) return json({ error: 'not your listing' }, 403);
      if (!['draft', 'changes_requested'].includes(existing.status)) {
        return json({ error: `can't edit a ${existing.status} listing, pause or archive it first` }, 400);
      }
    } else {
      id = crypto.randomUUID();
      await db.prepare(
        'INSERT INTO artworks (id, artist_id, status, created_at, updated_at) VALUES (?,?,?,?,?)')
        .bind(id, user.id, 'draft', now, now).run();
    }
    const f = body.fields ?? {};
    const beforeMedia = existing ? (await db.prepare(
      `SELECT r2_key, thumb_key, orig_key, role, crop, sort
       FROM artwork_media WHERE artwork_id = ? ORDER BY sort`).bind(id).all()).results || [] : [];
    const beforeAttestedState = existing ? attestedState(existing, beforeMedia) : null;

    // Tags are public text, so they go through the same filter as comments: an
    // address hidden in a tag would be a way around it.
    const tags = parseTags(f.tags);
    for (const tag of tags) {
      const verdict = checkComment(tag);
      if (!verdict.ok && verdict.reason !== 'empty') {
        return json({ error: `tag "${tag}": ${verdict.message}`, reason: verdict.reason }, 422);
      }
    }
    await db.prepare(
      `UPDATE artworks SET title=?, description=?, year=?, work_type=?, edition_info=?,
        medium=?, materials=?, styles=?, tags=?, width_cm=?, height_cm=?, depth_cm=?, unit_pref=?,
        substrate=?, signed=?, orientation=?,
        framed=?, price_cents=?, quantity=?, ship_from=?, ship_note=?, lead_time=?,
        updated_at=? WHERE id=?`)
      .bind(
        clip(f.title, 140), clip(f.description, 2000), clip(f.year, 12),
        ['original', 'edition', 'print'].includes(f.workType) ? f.workType : 'original',
        clip(f.editionInfo, 120), clip(f.medium, 80), clip(f.materials, 240),
        JSON.stringify((f.styles ?? []).slice(0, 6).map((s) => clip(s, 40))),
        JSON.stringify(tags),
        Number(f.widthCm) || null, Number(f.heightCm) || null, Number(f.depthCm) || null,
        f.unitPref === 'cm' ? 'cm' : 'in',
        clip(f.substrate, 80),
        ['', 'front', 'back', 'both', 'unsigned'].includes(f.signed) ? f.signed : '',
        Number(f.widthCm) > Number(f.heightCm) ? 'landscape'
          : Number(f.widthCm) < Number(f.heightCm) ? 'portrait' : 'square',
        ['unframed', 'framed', 'framing_optional'].includes(f.framed) ? f.framed : 'unframed',
        Math.max(0, Math.round(Number(f.price) * 100)) || null,
        // One-of-ones only for launch: checkout and the sold-claim treat every
        // artwork as unique, so a quantity above 1 would silently under-sell an
        // edition (first sale marks it sold). Clamp until editions are real.
        1,
        clip(f.shipFrom, 120), clip(f.shipNote, 300), clip(f.leadTime, 60),
        now, id)
      .run();

    // Media set. `photos` is the v11 shape (key + role + variants); `mediaKeys`
    // is still accepted so an older client keeps working.
    const photos = Array.isArray(body.photos) ? body.photos
      : Array.isArray(body.mediaKeys) ? body.mediaKeys.map((k) => ({ key: k })) : null;
    if (photos) {
      const owned = await ownedKeys(db, user.id,
        photos.flatMap((p) => [p?.key, p?.thumbKey, p?.origKey]).filter(Boolean));
      const keep = photos.filter((p) => p?.key && owned.has(p.key)).slice(0, 8);
      // Detach first, then delete the R2 objects that are no longer referenced.
      const before = await db.prepare(
        'SELECT r2_key, thumb_key, orig_key FROM artwork_media WHERE artwork_id = ?')
        .bind(id).all();
      const mediaWrites = [
        db.prepare('DELETE FROM artwork_media WHERE artwork_id = ?').bind(id),
      ];
      for (let i = 0; i < keep.length; i++) {
        const p = keep[i];
        mediaWrites.push(db.prepare(
          `INSERT INTO artwork_media
             (id, artwork_id, r2_key, sort, role, thumb_key, orig_key, crop, created_at)
           VALUES (?,?,?,?,?,?,?,?,?)`)
          .bind(crypto.randomUUID(), id, p.key, i,
            ROLES.includes(p.role) ? p.role : (i === 0 ? 'front' : 'other'),
            owned.has(p.thumbKey) ? p.thumbKey : '',
            owned.has(p.origKey) ? p.origKey : '',
            typeof p.crop === 'string' ? clip(p.crop, 200) : '', now));
        mediaWrites.push(db.prepare(
          'UPDATE media_uploads SET artwork_id = ? WHERE r2_key IN (?,?,?)')
          .bind(id, p.key, p.thumbKey || '', p.origKey || ''));
      }
      // D1 batch is transactional: either the old set is replaced completely,
      // or it remains attached. R2 cleanup happens only after this commits.
      await db.batch(mediaWrites);
      const kept = new Set(keep.flatMap((p) => [p.key, p.thumbKey, p.origKey]).filter(Boolean));
      const removed = new Set();
      for (const row of before.results || []) {
        for (const k of [row.r2_key, row.thumb_key, row.orig_key]) {
          if (!k || kept.has(k) || removed.has(k)) continue;
          removed.add(k);
          try {
            await context.env.MEDIA.delete(k);
            await db.prepare('DELETE FROM media_uploads WHERE r2_key = ?').bind(k).run();
          } catch { /* retain the ownership row so storage cleanup stays possible */ }
        }
      }
    }
    const attestedListing = await ownListing(db, user, id);
    const attestedMedia = (await db.prepare(
      `SELECT r2_key, thumb_key, orig_key, role, crop, sort
       FROM artwork_media WHERE artwork_id = ? ORDER BY sort`).bind(id).all()).results || [];
    const materialChanged = beforeAttestedState !== null
      && beforeAttestedState !== attestedState(attestedListing, attestedMedia);
    const freshlyConfirmed = body.aiConfirmFresh === true && f.aiConfirm === true;
    if (freshlyConfirmed) {
      await db.prepare(
        'UPDATE artworks SET ai_confirm_version = ?, ai_confirm_at = ? WHERE id = ?')
        .bind(AI_CONFIRM_VERSION, now, id).run();
    } else if (f.aiConfirm === false || materialChanged) {
      // A stale client may carry `aiConfirm:true` from an older read. It cannot
      // preserve an attestation across new materials or media without the new
      // explicit fresh-confirmation signal.
      await db.prepare(
        "UPDATE artworks SET ai_confirm_version = '', ai_confirm_at = NULL WHERE id = ?")
        .bind(id).run();
    }
    const fresh = await db.prepare(
      `SELECT a.*, ${MEDIA_SELECT} FROM artworks a WHERE a.id = ?`).bind(id).first();
    return json({ listing: shapeOwn(fresh) });
  }

  // state transitions
  const t = ARTIST_LISTING_TRANSITIONS[body.action];
  if (!t) return json({ error: 'unknown action' }, 400);
  const listing = await ownListing(db, user, body.id);
  if (!listing) return json({ error: 'not your listing' }, 403);
  if (!t.from.includes(listing.status)) {
    return json({ error: `can't ${body.action} from ${listing.status}` }, 400);
  }
  if (body.action === 'submit') {
    const missing = [];
    if (!listing.title) missing.push('title');
    if (!listing.price_cents) missing.push('price');
    if (!listing.width_cm || !listing.height_cm) missing.push('dimensions');
    if (!listing.ai_confirm_at) missing.push('originality confirmation');
    const m = await db.prepare(
      'SELECT COUNT(*) AS n FROM artwork_media WHERE artwork_id = ?').bind(listing.id).first();
    if (!m.n) missing.push('at least one image');
    if (missing.length) return json({ error: `missing: ${missing.join(', ')}` }, 400);
    await db.prepare(
      'INSERT INTO moderation_cases (id, kind, subject_id, status, created_at) VALUES (?,?,?,?,?)')
      .bind(crypto.randomUUID(), 'listing', listing.id, 'open', Date.now()).run();
  }
  await db.prepare('UPDATE artworks SET status = ?, updated_at = ? WHERE id = ?')
    .bind(t.to, Date.now(), listing.id).run();
  return json({ ok: true, status: t.to });
}
