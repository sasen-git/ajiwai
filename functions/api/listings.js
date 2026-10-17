import { currentUser, json } from '../lib/session.js';
import { checkComment } from '../../js/contact-filter.js';
import { parseTags } from '../../js/tags.js';
import { ARTIST_LISTING_TRANSITIONS } from '../../js/listing-rules.js';
import { publishFirstArtwork } from '../lib/first-artwork.js';
import { background, notifyAdminsOfArtwork } from '../lib/notify.js';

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
  // An approved photograph that a pending one is waiting to take over from. It
  // is still the public picture, so it must not vanish from the artist's view
  // or from what their next save sends back, but it is not the photograph they
  // are looking at in the slot either.
  const supersededIds = new Set(media
    .filter((m) => m.status === 'pending' && m.replacesId)
    .map((m) => m.replacesId));
  const approved = media.filter((m) => (m.status || 'approved') === 'approved');
  return {
    ...a,
    // `media` and `mediaKeys` are the public-facing shape and mean "what a
    // buyer sees", so they stay approved-only even here.
    media: approved.map((m) => `/api/media/${m.key}`),
    mediaKeys: approved.map((m) => m.key),
    // the wizard round-trips the full shape so roles and crops survive an edit
    photos: media.map((m) => ({
      key: m.key,
      thumbKey: m.thumb || '',
      origKey: m.orig || '',
      role: m.role || 'front',
      crop: m.crop || '',
      // 'pending' while a photo added to a live listing waits for review. The
      // artist sees it; Explore does not, which is what lets the listing stay
      // live and buyable while one of its photographs is being looked at.
      status: m.status || 'approved',
      // identity, which survives a re-crop, is what a replacement names
      identity: m.orig || m.key,
      replaces: m.replacesId
        ? (media.find((x) => x.id === m.replacesId) || {}).orig
          || (media.find((x) => x.id === m.replacesId) || {}).key || ''
        : '',
      superseded: supersededIds.has(m.id),
      url: `/api/media/${m.key}`,
      thumbUrl: `/api/media/${m.thumb || m.key}`,
    })),
    pendingPhotos: media.filter((m) => (m.status || 'approved') === 'pending').length,
    rejectedPhotos: media.filter((m) => m.status === 'rejected').length,
    approvedPhotos: approved.length,
  };
}

// The artist's own view of their media: every photo, whatever its review
// state, because "which of my photographs is still waiting" is a question only
// this view can answer.
const MEDIA_SELECT =
  `(SELECT json_group_array(json_object(
       'id', m.id, 'key', m.r2_key, 'sort', m.sort, 'role', m.role,
       'thumb', m.thumb_key, 'orig', m.orig_key, 'crop', m.crop,
       'status', COALESCE(m.status, 'approved'),
       'replacesId', COALESCE(m.replaces_id, '')))
      FROM artwork_media m
     WHERE m.artwork_id = a.id
       AND COALESCE(m.status, 'approved') != 'retired') AS media`;

const ROLES = ['front', 'angle', 'detail', 'scale', 'back', 'other'];
const KEY_RE = /^(?:[odt]_)?[a-f0-9-]{36}$/;

// A listing can be edited after it goes live. `live` and `paused` are included
// deliberately; `submitted` is not, because editing a listing while a moderator
// is looking at it means they approve something the artist has already changed.
const EDITABLE = ['draft', 'changes_requested', 'live', 'paused'];
// Published states, where an edit has to keep faith with what buyers can
// already see: new photographs wait for review, everything else takes effect.
const PUBLISHED = ['live', 'paused'];

// A photograph's identity is its ORIGINAL. Cropping re-derives the display and
// thumbnail from that same original, so it changes two keys out of three while
// the picture is unchanged — judging by the display key would send every crop
// back for review, which is the thing this is built to avoid. Photos uploaded
// before v11 have no original recorded, so their display key is the best
// identity available.
const photoIdentity = (p) => p.origKey || p.orig_key || p.key || p.r2_key || '';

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
      if (!EDITABLE.includes(existing.status)) {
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
      // Sanitised FIRST, and everything downstream reads this rather than the
      // body. A key the artist does not own is dropped on the way into the
      // database, so a rule that judged the incoming payload would be judging
      // values that are about to change: an unowned origKey is stored as '',
      // and the photo's identity would then differ between the row just written
      // and the row read back, which reads as "this is a new photograph" on
      // every subsequent save and sends an untouched picture for review again.
      const keep = photos.filter((p) => p?.key && owned.has(p.key)).slice(0, 8)
        .map((p, i) => ({
          key: p.key,
          thumbKey: owned.has(p.thumbKey) ? p.thumbKey : '',
          origKey: owned.has(p.origKey) ? p.origKey : '',
          role: ROLES.includes(p.role) ? p.role : (i === 0 ? 'front' : 'other'),
          crop: typeof p.crop === 'string' ? clip(p.crop, 200) : '',
          // The identity of the photograph this one is offered as a replacement
          // for. Sent by the browser, believed only after it resolves to an
          // approved row on THIS listing (see `replacedTarget`).
          replaces: typeof p.replaces === 'string' ? clip(p.replaces, 60) : '',
        }));
      // Detach first, then delete the R2 objects that are no longer referenced.
      const before = await db.prepare(
        `SELECT id, r2_key, thumb_key, orig_key, role, crop, sort, status, replaces_id
           FROM artwork_media WHERE artwork_id = ?`).bind(id).all();

      // What review state each photo comes back with. On an unpublished listing
      // the whole thing is reviewed at submit, so every photo is simply
      // approved. On a live one, a photograph already approved keeps its
      // approval through a re-crop or a reorder (its ORIGINAL is unchanged),
      // and a photograph whose original was never approved here waits.
      const publishedEdit = PUBLISHED.includes(existing?.status);
      const knownState = new Map();
      for (const row of before.results || []) {
        knownState.set(photoIdentity(row), row.status || 'approved');
      }
      const isNew = (p) => publishedEdit && !knownState.has(photoIdentity(p));
      const stateFor = (p) => {
        if (!publishedEdit) return 'approved';
        return knownState.get(photoIdentity(p)) ?? 'pending';
      };
      // Existing rows by identity, so a photograph can be recognised across a
      // re-crop (which changes two of its three keys but not its original).
      const rowsBefore = (before.results || []).filter((r) => (r.status || 'approved') !== 'retired');
      const byIdentity = new Map(rowsBefore.map((r) => [photoIdentity(r), r]));
      // A replacement claim is believed only if it names an APPROVED row of
      // this listing. An unresolvable one is REFUSED rather than quietly
      // demoted to an ordinary addition: the two mean different things to the
      // artist, and the difference only becomes visible at approval, when the
      // photograph they meant to retire is still there beside the new one. A
      // claim naming a stale key, another listing's photo, or a row that is
      // itself still pending is a client that has lost track of what it is
      // editing, and the honest answer is to say so.
      const replacedTarget = (p) => {
        if (!publishedEdit || !p.replaces) return null;
        const row = byIdentity.get(p.replaces);
        return row && (row.status || 'approved') === 'approved' ? row : null;
      };
      const unresolvedClaims = !publishedEdit ? [] : keep.filter(
        (p) => p.replaces && !byIdentity.has(photoIdentity(p)) && !replacedTarget(p));
      // Two different counts, and conflating them was a bug worth naming. A
      // photograph THIS save introduces needs a fresh attestation. A photograph
      // that was already waiting from an earlier save is pending too, but the
      // artist attested to it when they added it — demanding it again would
      // mean that while anything is in review, no crop and no typo fix could be
      // saved at all without stepping back through Review.
      const introduced = keep.filter(isNew).length;
      const nowPending = keep.filter((p) => stateFor(p) === 'pending').length;

      // Refused before any MEDIA write, so no photograph moves and nothing a
      // buyer can see changes. Not a rollback of the whole request: the text
      // fields above have already been written, exactly as they are on the
      // attestation refusal below. That is deliberate — those fields are valid
      // and the refusal is about the photograph — but it is worth saying
      // plainly, because "before writing anything" would be wrong.
      if (unresolvedClaims.length) {
        return json({
          error: 'that photograph says it replaces one this listing does not have approved; '
            + 'reopen the listing and try again',
          reason: 'unknown_replacement',
        }, 400);
      }

      // The tick is asked for in the browser and enforced here, for the same
      // reason listing at all is: a gate that only exists in a page the visitor
      // controls is a curtain. Refused BEFORE the batch, so a listing cannot
      // gain an unattested photograph even for an instant.
      if (publishedEdit && introduced
          && !(body.aiConfirmFresh === true && f.aiConfirm === true)) {
        return json({
          error: 'confirm this is your own work before adding a photograph',
          reason: 'attestation_required',
        }, 422);
      }

      // The rows this save takes off the listing. R2 objects are deleted from
      // this list and no other: on a published listing most rows survive the
      // save untouched, and the old "everything that was here before" reading
      // would delete the objects of photographs that are still on the page.
      let detached = [];
      const mediaWrites = [];
      const claim = (p) => db.prepare(
        'UPDATE media_uploads SET artwork_id = ? WHERE r2_key IN (?,?,?)')
        .bind(id, p.key, p.thumbKey || '', p.origKey || '');

      if (!publishedEdit) {
        // Nothing here is public yet, so the whole set can be replaced. This is
        // the original path and it stays as it was.
        mediaWrites.push(db.prepare('DELETE FROM artwork_media WHERE artwork_id = ?').bind(id));
        for (let i = 0; i < keep.length; i++) {
          const p = keep[i];
          mediaWrites.push(db.prepare(
            `INSERT INTO artwork_media
               (id, artwork_id, r2_key, sort, role, thumb_key, orig_key, crop, status, created_at)
             VALUES (?,?,?,?,?,?,?,?,?,?)`)
            .bind(crypto.randomUUID(), id, p.key, i, p.role,
              p.thumbKey, p.origKey, p.crop, 'approved', now));
          mediaWrites.push(claim(p));
        }
        detached = rowsBefore;
      } else {
        // A LIVE listing is edited in place. Deleting the set and writing it
        // back was what took the public photograph down the moment a
        // replacement was uploaded: for the length of the review the piece was
        // live, buyable, and blank. Approved rows are therefore never touched
        // by a save; they are updated, kept, or explicitly removed.
        const matchedRowIds = new Set();
        for (let i = 0; i < keep.length; i++) {
          const p = keep[i];
          const row = byIdentity.get(photoIdentity(p));
          if (row) {
            // The same photograph, possibly re-cropped or moved. Its review
            // state is not up for reconsideration.
            matchedRowIds.add(row.id);
            mediaWrites.push(db.prepare(
              `UPDATE artwork_media SET r2_key = ?, thumb_key = ?, orig_key = ?,
                 role = ?, crop = ?, sort = ? WHERE id = ?`)
              .bind(p.key, p.thumbKey, p.origKey, p.role, p.crop, i, row.id));
          } else {
            const target = replacedTarget(p);
            if (target) matchedRowIds.add(target.id);   // kept, not removed
            mediaWrites.push(db.prepare(
              `INSERT INTO artwork_media
                 (id, artwork_id, r2_key, sort, role, thumb_key, orig_key, crop,
                  status, replaces_id, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
              // it inherits the position of what it stands to replace, so
              // promoting it later puts it exactly where the old one was
              .bind(crypto.randomUUID(), id, p.key, target ? target.sort : i, p.role,
                p.thumbKey, p.origKey, p.crop, 'pending', target ? target.id : '', now));
          }
          mediaWrites.push(claim(p));
        }

        // Rows the artist did not send back. An approved one is a deliberate
        // removal; a pending or rejected one is a withdrawal.
        const dropped = rowsBefore.filter((r) => !matchedRowIds.has(r.id));
        const approvedAfter = rowsBefore.filter((r) => (r.status || 'approved') === 'approved'
          && !dropped.some((d) => d.id === r.id)).length;
        // THE INVARIANT: a live listing always has a photograph. A pending
        // replacement is not one yet, which is the whole reason it is pending,
        // so removing the last approved photograph is refused rather than
        // leaving a buyable piece with nothing to look at.
        if (!approvedAfter) {
          return json({
            error: 'a live listing needs at least one approved photograph; '
              + 'add a replacement and wait for it to be approved before removing this one',
            reason: 'last_approved_photo',
          }, 409);
        }
        for (const r of dropped) {
          mediaWrites.push(db.prepare('DELETE FROM artwork_media WHERE id = ?').bind(r.id));
        }
        detached = dropped;
      }
      // D1 batch is transactional: either every write lands or none does. R2
      // cleanup happens only after this commits.
      await db.batch(mediaWrites);

      // One open case per listing, not per photo: backstage reviews "the new
      // photographs on this piece" in one go, and a second save while the first
      // is still waiting must not queue the same listing twice.
      if (nowPending) {
        const open = await db.prepare(
          `SELECT id FROM moderation_cases
            WHERE kind = 'listing_media' AND subject_id = ? AND status = 'open'`).bind(id).first();
        if (!open) {
          await db.prepare(
            'INSERT INTO moderation_cases (id, kind, subject_id, status, created_at) VALUES (?,?,?,?,?)')
            .bind(crypto.randomUUID(), 'listing_media', id, 'open', now).run();
        }
      } else {
        // Every pending photo was withdrawn again before anyone looked. Nothing
        // left to review, so the case should not sit in the queue forever.
        await db.prepare(
          `UPDATE moderation_cases SET status = 'resolved', actor = 'artist', resolved_at = ?
            WHERE kind = 'listing_media' AND subject_id = ? AND status = 'open'`)
          .bind(now, id).run();
      }
      // Still referenced by SOMETHING on this listing: the incoming set, or a
      // row that stayed behind (an approved photograph waiting to be replaced,
      // or a pending one waiting to be looked at). Both must keep their files.
      const stillHeld = await db.prepare(
        'SELECT r2_key, thumb_key, orig_key FROM artwork_media WHERE artwork_id = ?')
        .bind(id).all();
      const kept = new Set([
        ...keep.flatMap((p) => [p.key, p.thumbKey, p.origKey]),
        ...(stillHeld.results || []).flatMap((r) => [r.r2_key, r.thumb_key, r.orig_key]),
      ].filter(Boolean));
      const removed = new Set();
      for (const row of detached) {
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
    } else if (PUBLISHED.includes(existing?.status)) {
      // A live listing keeps the attestation it was published on. Clearing it
      // here would mean a re-crop, or fixing a typo in the description, quietly
      // erasing the record that the artist ever attested to this work — and the
      // check above has already refused the one edit that would need a new one.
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

  if (body.action === 'publish_first') {
    const result = await publishFirstArtwork(db, user, body.id, now);
    if (result.error) return json({ error: result.error }, result.status);
    const fresh = await db.prepare(`SELECT a.*, ${MEDIA_SELECT} FROM artworks a WHERE a.id = ?`)
      .bind(result.id).first();
    const owner = await db.prepare('SELECT studio FROM users WHERE id = ?').bind(user.id).first();
    background(context, notifyAdminsOfArtwork(context.env, db, { artist: user, artwork: fresh }));
    return json({ listing: shapeOwn(fresh), studio: JSON.parse(owner.studio || '{}') });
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
  if (body.action === 'submit') {
    background(context, notifyAdminsOfArtwork(context.env, db, {
      artist: user, artwork: { ...listing, status: t.to },
    }));
  }
  // Archiving withdraws the piece, and with it any photograph of it that was
  // still waiting to be looked at. Backstage filters the queue by status
  // anyway, so this is about not leaving an open case with nothing behind it.
  if (t.to === 'archived') {
    await db.prepare(
      `UPDATE moderation_cases SET status = 'resolved', actor = 'artist', resolved_at = ?
        WHERE kind = 'listing_media' AND subject_id = ? AND status = 'open'`)
      .bind(Date.now(), listing.id).run();
  }
  return json({ ok: true, status: t.to });
}
