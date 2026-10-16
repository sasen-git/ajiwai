import { currentUser, json } from '../lib/session.js';
import { artistProfileSetupPending, profileSetupRecord } from '../../js/profile-setup.js';
import { onboardingRecord } from '../../js/onboarding.js';
import { sellingDetailsReady } from '../../js/listing-readiness.js';

// The bell.
//
//   GET                      -> { unread, items: [...] }   newest 30
//   POST { read: 'all' }     -> mark everything read
//   POST { ids: [...] }      -> mark those read
//
// Signed out, this is an empty list rather than a 401: the header asks for it
// on every load and a stream of 401s in the console is noise, not information.

const LIMIT = 30;

const profileSetupNotice = (user) => {
  if (!artistProfileSetupPending(user)) return null;
  const setup = profileSetupRecord(user);
  return {
    id: `profile-setup-${user.id}`,
    kind: 'profile_setup',
    title: 'Help people discover your work',
    body: 'Add to your artist profile when you are ready. Community details are optional; choose what you share publicly.',
    href: '/app?tab=studio&profile=finish-profile',
    read: false,
    at: setup.deferredAt,
  };
};

async function draftNotice(db, user) {
  if (!(user.roles || '').split(',').includes('artist') || !onboardingRecord(user).completedAt) return null;
  const draft = await db.prepare(`SELECT id, title, updated_at FROM artworks
    WHERE artist_id = ? AND status = 'draft' ORDER BY updated_at DESC LIMIT 1`).bind(user.id).first();
  if (!draft) return null;
  return { id: `artwork-draft-${draft.id}`, kind: 'artwork_draft',
    title: 'Your artwork is saved as a draft',
    body: `${draft.title || 'Your first piece'} is private. Continue working on it in Studio when you are ready.`,
    href: `/app?tab=studio&draft=${encodeURIComponent(draft.id)}`, read: false, at: draft.updated_at };
}

async function firstPieceNotice(db, user) {
  const id = onboardingRecord(user).firstArtworkId;
  if (!id) return null;
  const a = await db.prepare(`SELECT a.*,
    (SELECT transfers_status FROM connected_accounts WHERE user_id = a.artist_id) AS transfers_status,
    (SELECT COUNT(*) FROM artwork_media WHERE artwork_id = a.id AND COALESCE(status, 'approved') = 'approved') AS photos
    FROM artworks a WHERE a.id = ? AND a.artist_id = ? AND a.status = 'live'`).bind(id, user.id).first();
  if (!a) return null;
  const details = sellingDetailsReady(a), payouts = a.transfers_status === 'active';
  const richer = !!a.description?.trim() && !!a.medium?.trim() && a.photos >= 2;
  if (details && payouts && richer) return null;
  return { id: `first-piece-${id}`, kind: 'artwork_setup',
    title: !details || !payouts ? 'Enable purchases for your piece' : 'Help people discover your piece',
    body: `${a.title || 'Your first piece'} is live. ${!details || !payouts
      ? `${!details ? 'Add size and shipping details. ' : ''}${!payouts ? 'Connect payouts in Studio to accept payments. ' : ''}Extra photos and artist details can wait.`
      : 'A description, medium and another photo can help visitors get to know it. These are optional; your piece can already be purchased.'}`,
    href: details && !payouts ? '/app?tab=studio' : `/app?tab=studio&draft=${encodeURIComponent(id)}`,
    read: false, at: a.updated_at };
}

export async function onRequestGet(context) {
  const user = await currentUser(context);
  if (!user) return json({ unread: 0, items: [] });

  try {
    const { results } = await context.env.DB.prepare(
      `SELECT id, kind, subject_id, title, body, href, read_at, created_at
         FROM notifications WHERE user_id = ?
        ORDER BY created_at DESC LIMIT ?`).bind(user.id, LIMIT).all();

    const row = await context.env.DB.prepare(
      'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
      .bind(user.id).first();

    const setupNotice = profileSetupNotice(user);
    const artworkNotice = await draftNotice(context.env.DB, user);
    const publicNotice = await firstPieceNotice(context.env.DB, user);
    const items = (results || []).map((r) => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        body: r.body || '',
        href: r.href || '',
        read: r.read_at != null,
        at: r.created_at,
      }));
    if (setupNotice) items.unshift(setupNotice);
    if (artworkNotice) items.unshift(artworkNotice);
    if (publicNotice) items.unshift(publicNotice);
    return json({
      unread: (row?.n || 0) + (setupNotice ? 1 : 0) + (artworkNotice ? 1 : 0) + (publicNotice ? 1 : 0),
      items: items.slice(0, LIMIT),
    });
  } catch (e) {
    // A missing table is expected before v16, and for that an empty bell is
    // the honest answer. Everything else must not render the same way: a D1
    // outage or a statement broken by a later migration would show as "you
    // have no notifications", which is pixel-identical to the truth, so
    // nobody would ever report it and we would never find out.
    //
    // (v16 is applied now, so the branch this catch was written for cannot
    // happen any more — leaving it swallowing everything else was the bug.)
    const missing = /no such table|no such column/i.test(e?.message || '');
    if (!missing) console.log('notifications read failed', e?.message);
    return json({ unread: 0, items: [], unavailable: !missing });
  }
}

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);

  let body = {};
  try { body = await context.request.json(); } catch { /* treated as no-op */ }
  const now = Date.now();
  const db = context.env.DB;

  try {
    if (body.read === 'all') {
      await db.prepare(
        'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
        .bind(now, user.id).run();
    } else if (Array.isArray(body.ids) && body.ids.length) {
      // Bounded, and scoped to the caller: an id belonging to someone else
      // simply matches nothing.
      const ids = body.ids.map(String).slice(0, LIMIT);
      await db.prepare(
        `UPDATE notifications SET read_at = ?
          WHERE user_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`)
        .bind(now, user.id, ...ids).run();
    } else {
      return json({ error: 'nothing to mark' }, 400);
    }
  } catch {
    return json({ error: 'notifications unavailable' }, 503);
  }

  const row = await db.prepare(
    'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
    .bind(user.id).first().catch(() => null);
  return json({
    ok: true,
    unread: (row?.n || 0) + (artistProfileSetupPending(user) ? 1 : 0)
      + (await draftNotice(db, user) ? 1 : 0) + (await firstPieceNotice(db, user) ? 1 : 0),
  });
}
