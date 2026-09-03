import { currentUser, isAdmin, json } from '../lib/session.js';
import { newInviteCode, normalizeCode } from '../lib/invites.js';

// Admin-only invite management for the artist drive.
//   GET  /api/invites                     -> every code with its redemption state
//   POST { action:'create', count, label?, email?, note?, role?, expiresDays? }
//   POST { action:'revoke', code }
//   POST { action:'restore', code }
//   POST { action:'decline'|'archive'|'unarchive', code }
// Admin is decided by the ADMIN_EMAILS allowlist, never by a user-editable field.

const clip = (s, n) => String(s ?? '').slice(0, n);

async function requireAdmin(context) {
  const user = await currentUser(context);
  if (!user) return { error: json({ error: 'sign in first' }, 401) };
  if (!isAdmin(context.env, user)) return { error: json({ error: 'admins only' }, 403) };
  return { user };
}

export async function onRequestGet(context) {
  const gate = await requireAdmin(context);
  if (gate.error) return gate.error;
  const { results } = await context.env.DB.prepare(
    `SELECT i.*,
            r.user_id AS redeemed_by,
            r.at      AS redeemed_at,
            u.email   AS redeemed_email,
            u.roles   AS redeemed_roles
       FROM invites i
       LEFT JOIN invite_redemptions r ON r.code = i.code
       LEFT JOIN users u ON u.id = r.user_id
      ORDER BY i.created_at DESC`).all();
  const now = Date.now();
  const invites = (results || []).map((i) => ({
    code: i.code,
    name: i.name || '',
    label: i.label || '',
    email: i.email || '',
    role: i.role || 'artist',
    maxUses: i.max_uses,
    uses: i.uses,
    note: i.note || '',
    createdAt: i.created_at,
    expiresAt: i.expires_at,
    revokedAt: i.revoked_at,
    declinedAt: i.declined_at || null,
    archivedAt: i.archived_at || null,
    state: i.archived_at ? 'archived'
      : i.declined_at ? 'declined'
        : i.revoked_at ? 'revoked'
      : i.expires_at && i.expires_at < now ? 'expired'
        : i.uses >= i.max_uses ? 'used' : 'open',
    redeemedBy: i.redeemed_by || '',
    redeemedEmail: i.redeemed_email || '',
    redeemedAt: i.redeemed_at || null,
    // The roles they actually chose, not a boolean. `joinedAsArtist` flattened
    // "buyer,artist" into one ARTIST badge, which reads as "they signed up as
    // an artist" to the person who remembers picking both.
    joinedAsArtist: !!(i.redeemed_roles || '').includes('artist'),
    redeemedRoles: String(i.redeemed_roles || '').split(',').map((r) => r.trim()).filter(Boolean),
  }));
  return json({
    invites,
    summary: {
      total: invites.length,
      open: invites.filter((i) => i.state === 'open').length,
      used: invites.filter((i) => i.state === 'used').length,
      revoked: invites.filter((i) => i.state === 'revoked').length,
      expired: invites.filter((i) => i.state === 'expired').length,
      declined: invites.filter((i) => i.state === 'declined').length,
      archived: invites.filter((i) => i.state === 'archived').length,
    },
  });
}

export async function onRequestPost(context) {
  const gate = await requireAdmin(context);
  if (gate.error) return gate.error;
  const { env } = context;
  let body = {};
  try { body = await context.request.json(); } catch { return json({ error: 'bad request' }, 400); }

  // One code per named person: the invite list doubles as the contact list, and
  // every redemption is attributable to a name rather than an anonymous code.
  if (body.action === 'createNamed') {
    const people = Array.isArray(body.people) ? body.people : [];
    if (!people.length) return json({ error: 'add at least one person' }, 400);
    if (people.length > 200) return json({ error: 'generate no more than 200 invitations at a time' }, 400);
    const days = Number(body.expiresDays);
    const expiresAt = Number.isFinite(days) && days > 0 ? Date.now() + days * 86400 * 1000 : null;
    const now = Date.now();
    const batchLabel = clip(body.label, 120);
    const made = [];
    const reused = [];
    const normalized = people.map((p) => ({
      name: clip(p?.name, 120).trim(),
      email: String(p?.email || '').trim().toLowerCase(),
      personalNote: clip(p?.personalNote, 4000),
    })).filter((p) => p.name || p.email);
    const existingByEmail = new Map();
    const emails = [...new Set(normalized.map((p) => p.email).filter(Boolean))];
    // Fetch resumable rows in bounded groups. One lookup for the ordinary
    // outreach batch keeps recovery comfortably below Worker subrequest caps.
    for (let start = 0; start < emails.length; start += 80) {
      const group = emails.slice(start, start + 80);
      const placeholders = group.map(() => '?').join(',');
      const { results = [] } = await env.DB.prepare(
        `SELECT code, name, email FROM invites
          WHERE email IN (${placeholders}) AND label = ? AND role = 'artist'
            AND created_at >= ? AND uses < max_uses AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > ?)
          ORDER BY created_at DESC`)
        .bind(...group, batchLabel, now - 86400 * 1000, now).all();
      for (const row of results) if (!existingByEmail.has(row.email)) existingByEmail.set(row.email, row);
    }
    const recoveryUpdates = [];
    for (const p of normalized) {
      const { name, email } = p;
      // A request can time out after D1 has accepted its first rows. Treat an
      // unused code for the same address as the same work when the form is
      // retried, so recovery never sends one artist two live invitations.
      if (email) {
        const existing = existingByEmail.get(email);
        if (existing) {
          recoveryUpdates.push(env.DB.prepare(
            `UPDATE invite_email_drafts SET personal_note = ?, updated_by = ?, updated_at = ?
              WHERE invite_code = ? AND review_state = 'editing'
                AND COALESCE(outlook_draft_id, '') = ''`)
            .bind(p.personalNote, gate.user.id, now, existing.code));
          reused.push({ code: existing.code, name: existing.name || name, email });
          continue;
        }
      }
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newInviteCode();
        try {
          await env.DB.batch([
            env.DB.prepare(
              `INSERT INTO invites (code, name, label, email, role, max_uses, uses,
                                    expires_at, note, created_by, created_at)
               VALUES (?,?,?,?,?,1,0,?,?,?,?)`)
              .bind(code, name, batchLabel, email, 'artist',
                expiresAt, clip(body.note, 300), gate.user.id, now),
            env.DB.prepare(
              `INSERT INTO invite_email_drafts
                (invite_code, personal_note, subject, body, review_state,
                 updated_by, updated_at)
               VALUES (?,?, '', '', 'editing', ?, ?)`)
              .bind(code, p.personalNote, gate.user.id, now),
          ]);
          made.push({ code, name, email });
          break;
        } catch {
          if (attempt === 4) return json({ error: `could not generate a code for ${name || email}` }, 500);
        }
      }
    }
    if (recoveryUpdates.length) await env.DB.batch(recoveryUpdates);
    return json({ created: made, reused });
  }

  if (body.action === 'create') {
    const count = Math.min(200, Math.max(1, Number(body.count) || 1));
    const role = body.role === 'buyer' ? 'buyer' : 'artist';
    const maxUses = Math.min(500, Math.max(1, Number(body.maxUses) || 1));
    const days = Number(body.expiresDays);
    const expiresAt = Number.isFinite(days) && days > 0
      ? Date.now() + days * 86400 * 1000 : null;
    const now = Date.now();
    const made = [];
    for (let i = 0; i < count; i++) {
      // Collisions are vanishingly unlikely (27^8) but a PK clash would throw,
      // so retry a few times rather than failing the whole batch.
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newInviteCode();
        try {
          await env.DB.prepare(
            `INSERT INTO invites (code, label, email, role, max_uses, uses,
                                  expires_at, note, created_by, created_at)
             VALUES (?,?,?,?,?,0,?,?,?,?)`)
            .bind(code, clip(body.label, 120), String(body.email || '').trim().toLowerCase(),
              role, maxUses, expiresAt, clip(body.note, 300), gate.user.id, now)
            .run();
          made.push(code);
          break;
        } catch (e) {
          if (attempt === 4) return json({ error: 'could not generate codes' }, 500);
        }
      }
    }
    return json({ created: made });
  }

  if (['revoke', 'restore', 'decline', 'archive', 'unarchive'].includes(body.action)) {
    const code = normalizeCode(body.code);
    const found = await env.DB.prepare(
      'SELECT code, expires_at, revoked_at, declined_at, archived_at FROM invites WHERE code = ?')
      .bind(code).first();
    if (!found) return json({ error: 'no such code' }, 404);
    const expired = found.expires_at && found.expires_at < Date.now();
    if (body.action === 'archive' && !found.revoked_at && !found.declined_at && !expired) {
      return json({ error: 'revoke or mark this invitation declined before moving it to deleted' }, 409);
    }
    if (body.action === 'revoke') {
      await env.DB.prepare('UPDATE invites SET revoked_at = ? WHERE code = ?').bind(Date.now(), code).run();
    } else if (body.action === 'decline') {
      await env.DB.prepare(
        'UPDATE invites SET declined_at = ?, revoked_at = COALESCE(revoked_at, ?) WHERE code = ?')
        .bind(Date.now(), Date.now(), code).run();
    } else if (body.action === 'archive') {
      await env.DB.prepare('UPDATE invites SET archived_at = ? WHERE code = ?').bind(Date.now(), code).run();
    } else if (body.action === 'unarchive') {
      await env.DB.prepare('UPDATE invites SET archived_at = NULL WHERE code = ?').bind(code).run();
    } else {
      await env.DB.prepare(
        'UPDATE invites SET revoked_at = NULL, declined_at = NULL, archived_at = NULL WHERE code = ?')
        .bind(code).run();
    }
    return json({ ok: true, code, action: body.action });
  }

  return json({ error: 'unknown action' }, 400);
}
