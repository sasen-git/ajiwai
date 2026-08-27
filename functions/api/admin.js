import { currentUser, isAdmin, json } from '../lib/session.js';
import { releaseOrder, releaseDuePayouts } from '../lib/payouts.js';

// Minimal moderation surface, gated by an email allowlist (ADMIN_EMAILS).

// The feedback vocabulary. Sending a listing back is not a rejection: it names
// the pieces that are still missing so the artist can fill them in and resubmit.
// Keys are stored on the listing so the studio can render the same checklist.
export const FEEDBACK_ITEMS = {
  photos: 'a clearer photo of the work',
  dims: 'the size (width × height)',
  price: 'a price',
  medium: 'the medium and materials',
  year: 'the year it was made',
  description: 'a short description',
  shipping: 'where it ships from',
  attestation: 'the originality attestation',
  edition: 'edition details',
};

export async function onRequestGet(context) {
  const user = await currentUser(context);
  if (!isAdmin(context.env, user)) return json({ error: 'admins only' }, 403);
  const { results } = await context.env.DB.prepare(
    `SELECT a.*, u.artist_display AS artist_name, u.email AS artist_email,
       (SELECT json_group_array(json_object('key', m.r2_key, 'sort', m.sort,
          'role', m.role, 'orig', m.orig_key, 'thumb', m.thumb_key))
        FROM artwork_media m WHERE m.artwork_id = a.id) AS media
     FROM artworks a JOIN users u ON u.id = a.artist_id
     WHERE a.status = 'submitted' ORDER BY a.updated_at ASC`).all();
  // Seller reports, written by /api/report (kind 'seller_report'). Without this
  // reader a report was a row and a best-effort email and nothing else — the
  // moderation tab showed no trace of it.
  let reports = [];
  try {
    const { results: reps } = await context.env.DB.prepare(
      `SELECT c.id, c.subject_id, c.note, c.created_at,
              u.artist_display, u.name AS plain_name, u.email AS artist_email
         FROM moderation_cases c LEFT JOIN users u ON u.id = c.subject_id
        WHERE c.kind = 'seller_report' AND c.status = 'open'
        ORDER BY c.created_at LIMIT 100`).all();
    reports = (reps || []).map((r) => ({
      id: r.id,
      artistId: r.subject_id,
      artist: r.artist_display || r.plain_name || '(unknown account)',
      email: r.artist_email || '',
      note: r.note || '',
      at: r.created_at,
    }));
  } catch { /* no reports is the normal case */ }

  // Tester reports, written by /api/bug. The diagnostics are the point: a report
  // without them is a sentence, with them it is reproducible.
  //
  // All statuses come back, not just open. Backstage needs to show the icebox
  // and what has been fixed, and the whole table is a couple of hundred rows;
  // filtering here would mean three queries to rebuild what one already has.
  //
  // OPEN FIRST IS LOAD-BEARING, not cosmetic. The client sorts these into
  // shelves anyway, so the order looks decorative, but the LIMIT is now shared
  // across every status: under plain `created_at DESC` the first row to fall
  // off the end is the OLDEST OPEN one, which is precisely the report that has
  // gone unanswered longest and is likeliest to be forgotten. It would not
  // error, it would just stop being sent, and backstage cannot show what it was
  // never given: a report could age out of the queue by being ignored long
  // enough. Sorting open first means settled clutter can only ever displace
  // other settled clutter. (ajiwai-ea's catch.)
  //
  // The COALESCE/NULLIF mirrors the mapper below, which reads a missing or
  // empty status as 'open'. The two must agree, or a row the client shows as
  // open sorts as resolved and drops out first, which is the same bug wearing
  // a different hat. `status` is NOT NULL DEFAULT 'open' today, so neither
  // branch can fire; they are here so the SQL and the mapper cannot drift.
  let bugs = [];
  try {
    const { results: bs } = await context.env.DB.prepare(
      `SELECT id, user_email, user_name, note, kind, status, page, view, device,
              viewport, screen, ua, app_version, meta, trail, created_at,
              claude_at, claude_note, resolved_at
         FROM bug_reports
        ORDER BY (COALESCE(NULLIF(status, ''), 'open') = 'open') DESC,
                 created_at DESC
        LIMIT 200`).all();
    bugs = (bs || []).map((b) => ({
      id: b.id,
      kind: b.kind || 'bug',
      status: b.status || 'open',
      claudeAt: b.claude_at || null,
      claudeNote: b.claude_note || '',
      resolvedAt: b.resolved_at || null,
      who: b.user_name || b.user_email || '(unknown)',
      email: b.user_email || '',
      note: b.note || '',
      page: b.page || '',
      view: b.view || '',
      device: b.device || '',
      viewport: b.viewport || '',
      screen: b.screen || '',
      ua: b.ua || '',
      appVersion: b.app_version || '',
      meta: (() => { try { return JSON.parse(b.meta || '{}'); } catch { return {}; } })(),
      trail: (() => {
        try { const t = JSON.parse(b.trail || '[]'); return Array.isArray(t) ? t : []; }
        catch { return []; }
      })(),
      at: b.created_at,
    }));
  } catch { /* table not applied yet: no bugs rather than a broken backstage */ }

  return json({
    feedbackItems: FEEDBACK_ITEMS,
    reports,
    bugs,
    pending: results.map((a) => {
      let media = [];
      try { media = JSON.parse(a.media || '[]'); } catch { /* none */ }
      return {
        id: a.id,
        title: a.title,
        // artists are grouped in the queue, so the id matters as much as the name
        artistId: a.artist_id,
        artist: a.artist_name,
        artistEmail: a.artist_email,
        priceCents: a.price_cents,
        widthCm: a.width_cm,
        heightCm: a.height_cm,
        humanMade: !!a.ai_confirm_at,
        aiConfirmVersion: a.ai_confirm_version,
        // enough of the record to tell what a listing is still missing
        description: a.description || '',
        medium: a.medium || '',
        materials: a.materials || '',
        year: a.year || '',
        workType: a.work_type || 'original',
        editionInfo: a.edition_info || '',
        shipFrom: a.ship_from || '',
        updatedAt: a.updated_at,
        // the rest of the record, for the expanded view
        currency: a.currency || 'USD',
        quantity: a.quantity,
        framed: a.framed || '',
        orientation: a.orientation || '',
        styles: a.styles || '[]',
        substrate: a.substrate || '',
        depthCm: a.depth_cm,
        signed: a.signed || '',
        provenance: a.provenance || '',
        shipNote: a.ship_note || '',
        leadTime: a.lead_time || '',
        createdAt: a.created_at,
        // every photo, largest first by sort order, with its role and original
        media: media
          .sort((x, y) => (x.sort ?? 0) - (y.sort ?? 0))
          .map((m) => ({
            url: `/api/media/${m.key}`,
            thumb: `/api/media/${m.thumb || m.key}`,
            full: `/api/media/${m.orig || m.key}`,
            role: m.role || '',
          })),
      };
    }),
  });
}

export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!isAdmin(context.env, user)) return json({ error: 'admins only' }, 403);
  let body = {};
  try { body = await context.request.json(); } catch { /* 400 below */ }
  const db = context.env.DB;

  // Payout release (hold-until-delivered). Kept above the listing-moderation
  // flow because it operates on orders, not on `ids`. Two forms:
  //   { action: 'run_payouts' }                  -> release everything now due
  //   { action: 'run_payouts', orderId, force }  -> release one order (force skips the timer)
  if (body.action === 'run_payouts') {
    if (!context.env.STRIPE_SECRET_KEY) {
      return json({ error: 'payments_not_configured' }, 501);
    }
    if (body.orderId) {
      const order = await db.prepare('SELECT * FROM orders WHERE id = ?')
        .bind(String(body.orderId)).first();
      if (!order) return json({ error: 'no such order' }, 404);
      const result = await releaseOrder(context.env, db, order, { force: !!body.force });
      return json({ ok: true, result });
    }
    const summary = await releaseDuePayouts(context.env, db, {});
    return json({ ok: true, ...summary });
  }

  // A tester report moves shelf: open -> fixed, open -> icebox, or back.
  //   { action: 'bugStatus', id, status }
  // resolved_at is set on the way out of open and cleared on the way back, so
  // "when did this stop being open" never disagrees with which shelf it is on.
  if (body.action === 'bugStatus') {
    const STATUSES = ['open', 'fixed', 'icebox'];
    const id = String(body.id ?? '').slice(0, 60);
    const status = String(body.status ?? '');
    if (!id || !STATUSES.includes(status)) return json({ error: 'bad request' }, 400);
    try {
      await db.prepare('UPDATE bug_reports SET status = ?, resolved_at = ? WHERE id = ?')
        .bind(status, status === 'open' ? null : Date.now(), id).run();
    } catch (e) {
      return json({ error: 'could not move that report' }, 500);
    }
    return json({ ok: true, id, status });
  }

  // Handing a report to Claude: stamps the queue and stores whatever the admin
  // added on the way out.
  //   { action: 'bugToClaude', id, note? }   send (or re-send, with a new note)
  //   { action: 'bugToClaude', id, undo: true }
  //
  // NOT a status. Handing a bug over does not close it: it can be sent, worked
  // on, and only then marked fixed, and the shelf it is on is a separate
  // question from whether anyone has picked it up.
  if (body.action === 'bugToClaude') {
    const id = String(body.id ?? '').slice(0, 60);
    if (!id) return json({ error: 'bad request' }, 400);
    const note = String(body.note ?? '').slice(0, 2000).trim();
    try {
      if (body.undo) {
        await db.prepare('UPDATE bug_reports SET claude_at = NULL WHERE id = ?').bind(id).run();
        return json({ ok: true, id, claudeAt: null });
      }
      const at = Date.now();
      await db.prepare('UPDATE bug_reports SET claude_at = ?, claude_note = ? WHERE id = ?')
        .bind(at, note, id).run();
      return json({ ok: true, id, claudeAt: at, claudeNote: note });
    } catch (e) {
      return json({ error: 'could not queue that report' }, 500);
    }
  }

  // Closing a seller report: status flips, the resolving admin goes in actor —
  // the same meaning actor has on every other resolved row in this table.
  if (body.action === 'resolveReport') {
    const rid = String(body.id ?? '').slice(0, 60);
    if (!rid) return json({ error: 'bad report' }, 400);
    await db.prepare(
      `UPDATE moderation_cases SET status = 'resolved', actor = ?, resolved_at = ?
        WHERE id = ? AND kind = 'seller_report' AND status = 'open'`)
      .bind(user.email, Date.now(), rid).run();
    return json({ ok: true });
  }

  // One listing or many: `id` stays for older callers, `ids` is the bulk form.
  const ids = [...new Set(
    (Array.isArray(body.ids) ? body.ids : [body.id])
      .map((v) => String(v ?? '')).filter(Boolean))].slice(0, 200);
  if (!ids.length) return json({ error: 'no listing given' }, 400);

  const note = String(body.note ?? '').slice(0, 500);
  const flags = (Array.isArray(body.feedback) ? body.feedback : [])
    .filter((k) => Object.hasOwn(FEEDBACK_ITEMS, k));
  // 'feedback' reads like what it is; 'changes' is what the old client sends.
  const action = body.action === 'feedback' ? 'changes' : body.action;
  if (action === 'changes' && !note && !flags.length) {
    return json({ error: 'say what is missing' }, 400);
  }

  const done = [];
  const failed = [];
  for (const id of ids) {
    const listing = await db.prepare('SELECT * FROM artworks WHERE id = ?').bind(id).first();
    if (!listing) { failed.push({ id, error: 'no such listing' }); continue; }

    let to = null;
    if (action === 'approve' && listing.status === 'submitted') to = 'live';
    else if (action === 'changes' && listing.status === 'submitted') to = 'changes_requested';
    else if (action === 'pause' && listing.status === 'live') to = 'paused';
    if (!to) { failed.push({ id, error: `can't ${body.action} from ${listing.status}` }); continue; }

    // Publishing and selling are deliberately separate. Approved work appears in
    // Explore straight away so artists can share a portfolio; /api/checkout is the
    // authority on whether money can move, and refuses until the artist's payouts
    // are active. Blocking publication on Stripe as well only stranded good work.
    let payoutReady = true;
    if (to === 'live') {
      const ca = await db.prepare('SELECT transfers_status FROM connected_accounts WHERE user_id = ?')
        .bind(listing.artist_id).first();
      payoutReady = !!ca && ca.transfers_status === 'active';
    }

    const now = Date.now();
    await db.prepare(
      `UPDATE artworks SET status = ?, moderation_note = ?, updated_at = ?,
         published_at = CASE WHEN ? = 'live' THEN ? ELSE published_at END WHERE id = ?`)
      .bind(to, note, now, to, now, listing.id).run();
    // Separate statement, and forgiving: a database that has not had v13 applied
    // yet still gets the note and the status change.
    try {
      await db.prepare('UPDATE artworks SET feedback_flags = ? WHERE id = ?')
        .bind(JSON.stringify(to === 'changes_requested' ? flags : []), listing.id).run();
    } catch { /* pre-v13 schema: the note carries the feedback on its own */ }
    await db.prepare(
      `UPDATE moderation_cases SET status = 'resolved', note = ?, actor = ?, resolved_at = ?
       WHERE kind = 'listing' AND subject_id = ? AND status = 'open'`)
      .bind(note, user.email, now, listing.id).run();
    done.push({ id: listing.id, status: to, payoutReady });
  }

  if (!done.length) return json({ error: failed[0]?.error ?? 'nothing to do', failed }, 400);
  // Single-listing callers still get the flat shape they expect.
  return json({
    ok: true, done, failed,
    status: done[0].status,
    payoutReady: done.every((d) => d.payoutReady),
  });
}
