// Invite codes, throttling and terms stamping.
//
// The old gate was one shared string in wrangler.toml: anyone who received it
// could forward it, nothing recorded who joined, and there was no way to turn a
// single code off. For a ~100-artist drive each artist gets their own
// single-use code that can be capped, expired and revoked, and every redemption
// is written to an append-only log.

export const TOS_VERSION = '2026-08-19';

// Unambiguous alphabet: no O/0, I/1, S/5, Z/2 — these get read aloud and typed
// off a phone screen, so the cost of a confusable pair is a support email.
const ALPHABET = 'ABCDEFGHJKLMNPQRTUVWXY46789';

export function newInviteCode(rand = crypto.getRandomValues.bind(crypto)) {
  const bytes = rand(new Uint8Array(8));
  const pick = (i) => ALPHABET[bytes[i] % ALPHABET.length];
  return `AJW-${pick(0)}${pick(1)}${pick(2)}${pick(3)}-${pick(4)}${pick(5)}${pick(6)}${pick(7)}`;
}

export const normalizeCode = (s) => String(s || '').trim().toUpperCase().replace(/\s+/g, '');

// Constant-time string compare: the legacy shared code is still accepted as a
// fallback, and `!==` on a secret leaks its length and prefix through timing.
export function safeEqual(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

// Fixed-window throttle in D1. Returns true when the caller is over budget.
// Fails OPEN on a database error: a broken counter must not lock everyone out.
export async function tooMany(env, bucket, limit, windowMs) {
  const now = Date.now();
  try {
    const row = await env.DB.prepare(
      'SELECT count, window_start FROM rate_limits WHERE bucket = ?').bind(bucket).first();
    if (!row || now - row.window_start > windowMs) {
      await env.DB.prepare(
        `INSERT INTO rate_limits (bucket, count, window_start) VALUES (?,1,?)
           ON CONFLICT(bucket) DO UPDATE SET count = 1, window_start = ?`)
        .bind(bucket, now, now).run();
      return false;
    }
    if (row.count >= limit) return true;
    await env.DB.prepare('UPDATE rate_limits SET count = count + 1 WHERE bucket = ?')
      .bind(bucket).run();
    return false;
  } catch {
    return false;
  }
}

export const clientIp = (request) =>
  request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';

/**
 * Check a code without consuming it.
 * -> { ok: true, invite } | { ok: true, legacy: true } | { ok: false, reason }
 */
export async function checkInvite(env, rawCode, email = '') {
  const code = normalizeCode(rawCode);
  if (!code) return { ok: false, reason: 'enter your invite code' };

  // Tolerate the invites table not existing yet: if the new code is deployed
  // before schema_v11 is applied, fall through to the legacy shared code rather
  // than 500-ing every new sign-up.
  let invite = null;
  try {
    invite = await env.DB.prepare('SELECT * FROM invites WHERE code = ?').bind(code).first();
  } catch {
    invite = null;
  }
  if (invite) {
    const now = Date.now();
    if (invite.revoked_at) return { ok: false, reason: 'that code has been turned off' };
    if (invite.expires_at && invite.expires_at < now) return { ok: false, reason: 'that code has expired' };
    if (invite.uses >= invite.max_uses) return { ok: false, reason: 'that code has already been used' };
    if (invite.email && email
      && invite.email.toLowerCase() !== String(email).toLowerCase()) {
      return { ok: false, reason: 'that code was issued to a different email address' };
    }
    return { ok: true, invite };
  }

  // Legacy shared code stays valid so existing links keep working during the
  // switchover. Remove INVITE_CODE from wrangler.toml to retire it.
  if (env.INVITE_CODE && safeEqual(code, normalizeCode(env.INVITE_CODE))) {
    return { ok: true, legacy: true };
  }
  return { ok: false, reason: 'that code didn’t work — check it and try again' };
}

// Consume a code for a newly created user. Best-effort and idempotent-ish: the
// account already exists by this point, so a failure here must not 500 the
// sign-in. The UNIQUE index on invite_redemptions.user_id stops double counting.
export async function redeemInvite(env, result, user, country = '') {
  if (!result?.ok || result.legacy || !result.invite) return;
  const code = result.invite.code;
  try {
    await env.DB.batch([
      env.DB.prepare('UPDATE invites SET uses = uses + 1 WHERE code = ?').bind(code),
      env.DB.prepare(
        `INSERT OR IGNORE INTO invite_redemptions (code, user_id, email, country, at)
           VALUES (?,?,?,?,?)`)
        .bind(code, user.id, user.email || '', country || '', Date.now()),
      env.DB.prepare('UPDATE users SET invite_code = ? WHERE id = ?').bind(code, user.id),
    ]);
  } catch { /* auth already succeeded; the log is not worth failing the login */ }
}

export async function stampTos(env, userId) {
  try {
    await env.DB.prepare('UPDATE users SET tos_version = ?, tos_at = ? WHERE id = ?')
      .bind(TOS_VERSION, Date.now(), userId).run();
  } catch { /* non-fatal */ }
}
