// Turning things that happened into mail somebody wants.
//
// Two events matter enough to interrupt someone: a piece sold, and a piece got
// a note. Everything here is best-effort — a payment confirms and a comment
// posts whether or not the mail goes out — so every call is wrapped and every
// query tolerates a database that has not had v15 applied yet.
//
// Two things come out of every event, and they follow different rules.
//
//   notifications      a row for the bell, always written. A badge costs the
//                      reader nothing, so nothing here is suppressed or gated
//                      on a preference.
//   notification_log   a record of mail actually sent. Suppression lives here:
//                      a piece that attracts twenty notes in an evening mails
//                      its artist once, not twenty times, and the email links
//                      to the piece so opening it shows everything since.
//
// Which means the bell can show five notes while only one email went out. That
// is the intent, not a bug.

import { sendMail, money, saleToArtist, receiptToBuyer, commentToArtist } from './mail.js';

const uid = () => crypto.randomUUID();

const COMMENT_WINDOW_MS = 30 * 60 * 1000;

/** Run work after the response goes out when the platform allows it. */
export function background(ctx, promise) {
  const p = Promise.resolve(promise).catch((e) => console.log('notify failed', e?.message));
  if (ctx?.waitUntil) { ctx.waitUntil(p); return; }
  // no waitUntil (local dev, direct calls): let it run, do not block on it
}

async function recentlySent(db, userId, kind, subjectId, windowMs) {
  try {
    const row = await db.prepare(
      `SELECT 1 FROM notification_log
        WHERE user_id = ? AND kind = ? AND subject_id = ? AND created_at > ? LIMIT 1`)
      .bind(userId, kind, subjectId, Date.now() - windowMs).first();
    return !!row;
  } catch {
    return false; // pre-v15: no log table, so nothing has been sent
  }
}

/** A row for the bell. Never gated, never windowed, never fatal. */
async function push(db, { id = uid(), userId, kind, subjectId = '', title, body = '', href = '', actorId = '' }) {
  const now = Date.now();
  const text = String(body).slice(0, 300);
  try {
    await db.prepare(
      `INSERT INTO notifications (id, user_id, kind, subject_id, title, body, href, created_at, actor_id)
       VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
      .bind(id, userId, kind, subjectId, title, text, href, now, actorId)
      .run();
    return;
  } catch { /* pre-v17: no actor_id column. Fall through and write without it. */ }
  try {
    await db.prepare(
      `INSERT INTO notifications (id, user_id, kind, subject_id, title, body, href, created_at)
       VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
      .bind(id, userId, kind, subjectId, title, text, href, now)
      .run();
  } catch (e) {
    // Expected before v16 is applied, when there is no table to write to. Any
    // other cause means the bell silently never rings, so say so out loud
    // rather than letting a swallowed error look like "no notifications".
    console.log('notifications insert failed', e?.message);
  }
}

/** Has this person already been told that this actor did this to this thing? */
async function alreadyToldOf(db, userId, kind, subjectId, actorId) {
  try {
    const row = await db.prepare(
      `SELECT 1 FROM notifications
        WHERE user_id = ? AND kind = ? AND subject_id = ? AND actor_id = ? LIMIT 1`)
      .bind(userId, kind, subjectId, actorId).first();
    return !!row;
  } catch {
    return false; // pre-v17: no actor to compare, so treat it as unseen
  }
}

async function record(db, userId, kind, subjectId, res) {
  try {
    await db.prepare(
      `INSERT INTO notification_log (user_id, kind, subject_id, channel, delivered, detail, created_at)
       VALUES (?,?,?,'email',?,?,?)`)
      .bind(userId, kind, subjectId, res?.delivered ? 1 : 0,
        String(res?.detail || '').slice(0, 200), Date.now()).run();
  } catch { /* pre-v15: the mail still went, we just cannot note it */ }
}

// Both default on. A column that does not exist yet reads as undefined, which
// must mean "yes" — otherwise applying the code before the schema silences
// every notification.
const wants = (user, column) => user && user[column] !== 0;

const displayName = (u) => (u?.artist_display || u?.name || '').trim() || 'Someone';

async function getUser(db, id) {
  if (!id) return null;
  try { return await db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first(); }
  catch { return null; }
}

// ------------------------------------------------------------------- sales --

/**
 * A piece has been paid for. Tell the artist, and give the buyer a receipt.
 * Called by the one caller that commits the durable confirming -> paid order
 * transition, so it runs exactly once per order however many times the webhook
 * and the success-return both fire.
 */
export async function notifySale(env, db, order) {
  let snap = {};
  try { snap = JSON.parse(order.artwork_snapshot || '{}'); } catch { /* untitled */ }
  const title = snap.title || 'your work';
  const priceText = money(order.total_cents, order.currency || 'USD');

  const [artist, buyer] = await Promise.all([
    getUser(db, order.artist_id),
    getUser(db, order.buyer_id),
  ]);

  if (artist) {
    await push(db, {
      userId: artist.id, kind: 'sale', subjectId: order.id,
      title: 'Your work sold',
      body: [title, priceText].filter(Boolean).join(' · '),
      href: '/app?tab=studio',
    });
  }
  if (buyer) {
    await push(db, {
      userId: buyer.id, kind: 'receipt', subjectId: order.id,
      title: 'Order confirmed', body: title, href: '/app?tab=orders',
    });
  }

  if (artist?.email && wants(artist, 'notify_sales')
      && !await recentlySent(db, artist.id, 'sale', order.id, 86400000)) {
    const msg = saleToArtist({
      artist: displayName(artist) === 'Someone' ? '' : displayName(artist),
      title, priceText, orderId: order.id,
    });
    const res = await sendMail(env, { to: artist.email, ...msg });
    await record(db, artist.id, 'sale', order.id, res);
  }

  // A receipt is part of the transaction, not a subscription, so it is not
  // behind notify_sales — but it is still deduped against a replayed webhook.
  if (buyer?.email && !await recentlySent(db, buyer.id, 'receipt', order.id, 86400000)) {
    const msg = receiptToBuyer({
      title, artistName: artist ? displayName(artist) : '', priceText, orderId: order.id,
    });
    const res = await sendMail(env, { to: buyer.email, ...msg });
    await record(db, buyer.id, 'receipt', order.id, res);
  }
}

// ---------------------------------------------------------------- comments --

/**
 * A note was left. Up to three people care, and they are often the same
 * person, so each address is written to once and the most personal reason
 * wins: a reply to you beats a mention beats a note on your work.
 */
export async function notifyComment(env, db, { commentId, workId, body, author, parentId, mentions = [] }) {
  const from = displayName(author);
  const targets = new Map(); // userId -> { kind, subjectId }

  // 1. whoever is being replied to
  if (parentId) {
    try {
      const parent = await db.prepare('SELECT user_id FROM comments WHERE id = ?')
        .bind(parentId).first();
      if (parent?.user_id) targets.set(parent.user_id, { kind: 'reply', subjectId: commentId });
    } catch { /* no parent to find */ }
  }

  // 2. anyone named with @ (already verified against the artists table on write)
  for (const id of mentions) {
    if (!targets.has(id)) targets.set(id, { kind: 'mention', subjectId: commentId });
  }

  // 3. the artist whose work it is. work_id may be a Met catalogue id, which
  //    belongs to nobody, so this simply finds nothing for those.
  let title = 'a piece';
  try {
    const work = await db.prepare('SELECT artist_id, title FROM artworks WHERE id = ?')
      .bind(workId).first();
    if (work) {
      title = work.title || title;
      if (work.artist_id && !targets.has(work.artist_id)) {
        targets.set(work.artist_id, { kind: 'comment', subjectId: workId });
      }
    }
  } catch { /* not one of ours */ }

  targets.delete(author?.id); // nobody needs mail about their own note

  for (const [userId, { kind, subjectId }] of targets) {
    const u = await getUser(db, userId);
    if (!u) continue;

    await push(db, {
      userId, kind, subjectId: workId,
      title: kind === 'reply' ? `${from} replied to your note`
        : kind === 'mention' ? `${from} mentioned you`
          : `${from} left a note on ${title}`,
      body,
      href: `/app?tab=gallery&work=${encodeURIComponent(workId)}`,
    });

    if (!u.email || !wants(u, 'notify_comments')) continue;
    // Only the artist-on-their-work case is windowed. A reply or a mention is
    // addressed to one person and keyed to this comment, so it always lands.
    if (kind === 'comment' && await recentlySent(db, userId, kind, subjectId, COMMENT_WINDOW_MS)) continue;
    const msg = commentToArtist({ title, who: from, body, workId, kind });
    const res = await sendMail(env, { to: u.email, ...msg });
    await record(db, userId, kind, subjectId, res);
  }
}

// ------------------------------------------------------------- comment likes --

/**
 * Someone liked a note. This is deliberately bell-only: a row in
 * notifications, never a row in notification_log and never an email. A like is
 * a small kindness, not something worth an interruption in someone's inbox,
 * and notify_comments does not gate it for the same reason.
 *
 * Told once per person per comment. Unliking and liking again does not ring
 * the bell a second time, which is what actor_id is for.
 */
export async function notifyCommentLike(env, db, { comment, liker, workId }) {
  if (!comment?.user_id || !liker?.id) return;
  if (comment.user_id === liker.id) return;              // your own note
  if (await alreadyToldOf(db, comment.user_id, 'like', comment.id, liker.id)) return;

  await push(db, {
    userId: comment.user_id,
    kind: 'like',
    subjectId: comment.id,
    actorId: liker.id,
    title: `${displayName(liker)} liked your note`,
    body: comment.body,
    href: `/app?tab=gallery&work=${encodeURIComponent(workId || comment.work_id || '')}`,
  });
}

/** A new tester report, to every admin's bell.
 *
 * Best-effort like everything else here: filing a report must succeed whether
 * or not the bell rings, so this never throws into the caller. Admins are
 * resolved from ADMIN_EMAILS at call time rather than a stored flag, because
 * that env var is already the single definition of "admin" everywhere else
 * (session.js isAdmin) and a second one would drift.
 *
 * The admin IS notified of their own report, which reads odd until you see
 * what this bell is: not "someone did something to you" but a work queue. A
 * report you filed yourself is still a report waiting to be triaged, and it
 * belongs in the same list as everyone else's. It also matters practically:
 * today every account that can sign in is Sasen's, so a self-skip would mean
 * the feature never fires and looks broken to the only person who can test it.
 *
 * REVISIT WHEN A SECOND ACCOUNT CAN SIGN IN. At that point self-notify stops
 * being the only way to see the bell work and starts being noise on every
 * report the admin files themselves. This is a decision with an expiry, not a
 * rule; the trigger is the artist invite drive going out.
 */
/**
 * A photograph added to a live listing has been looked at. The listing never
 * left Explore, so this bell is the only way the artist finds out either way,
 * and "approved" is as worth saying as "not this one".
 */
export async function notifyPhotoReview(db, { artistId, workId, title, approved, note = '' }) {
  const name = title || 'your listing';
  await push(db, {
    userId: artistId,
    kind: approved ? 'photo_approved' : 'photo_declined',
    subjectId: workId,
    title: approved
      ? `New photo added to ${name}`
      : `A new photo on ${name} was not added`,
    body: approved
      ? 'It is live now, alongside the others.'
      : (note || 'The listing is unchanged and still live.'),
    href: `/app?tab=studio&work=${workId}`,
  });
}

async function adminRecipients(env, db) {
  const emails = [...new Set(String(env?.ADMIN_EMAILS || '').split(',')
    .map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (!emails.length) return [];
  const marks = emails.map(() => '?').join(',');
  const { results } = await db.prepare(
    `SELECT id FROM users WHERE lower(email) IN (${marks})`).bind(...emails).all();
  return results || [];
}

// One durable bell item per event and administrator. A deterministic primary
// key makes concurrent/retried delivery harmless without resetting read state.
// These are bell-only: no email and no notification_log entry.
async function notifyAdminsOnce(env, db, event) {
  try {
    for (const row of await adminRecipients(env, db)) {
      await push(db, { ...event, userId: row.id,
        id: JSON.stringify([event.kind, event.subjectId, row.id]) });
    }
  } catch (e) { console.log('admin activity notification failed', e?.message); }
}

// Called only after a genuinely new account has redeemed its invitation.
export async function notifyAdminsOfSignup(env, db, user) {
  if (!user?.id) return;
  await notifyAdminsOnce(env, db, {
    kind: 'admin_signup', subjectId: user.id, actorId: user.id,
    title: 'A new user joined ajiwai',
    body: [user.name?.trim(), user.email].filter(Boolean).join(' · '),
    href: '/app?tab=admin',
  });
}

// A new piece becomes actionable when submitted for review or published via
// the invited first-piece flow. Private draft saves and extra photos/crops on
// an existing piece do not create a second "new artwork" event.
export async function notifyAdminsOfArtwork(env, db, { artist, artwork }) {
  if (!artist?.id || !artwork?.id || !['submitted', 'live'].includes(artwork.status)) return;
  await notifyAdminsOnce(env, db, {
    kind: 'admin_artwork', subjectId: artwork.id, actorId: artist.id,
    title: `${displayName(artist)} uploaded new artwork`,
    body: `${artwork.title?.trim() || 'Untitled'} · ${artwork.status === 'submitted' ? 'Ready for review' : 'Published'}`,
    href: artwork.status === 'submitted' ? '/app?tab=admin&admin=moderation'
      : `/app?tab=artist&artist=${encodeURIComponent(artist.id)}&art=${encodeURIComponent(artwork.id)}`,
  });
}

export async function notifyAdminsOfReport(env, db, report) {
  try {
    const results = await adminRecipients(env, db);
    const kind = report.kind === 'idea' ? 'an idea'
      : report.kind === 'feedback' ? 'feedback' : 'a bug report';
    for (const row of results || []) {
      await push(db, {
        userId: row.id,
        kind: 'report',
        subjectId: report.id,
        title: `${report.who || 'A tester'} sent ${kind}`,
        // 'report' is a new kind for the bell. Nothing there switches on kind
        // (js/app.js renderNotifList paints title/body/href verbatim), so it
        // needs no client change to render.

        body: report.note || '',
        href: '/app?tab=admin&admin=moderation',
      });
    }
  } catch (e) {
    // Never fatal to the report itself, but say so: a silent failure here looks
    // exactly like "nobody has filed anything".
    console.log('report notify failed', e?.message);
  }
}
