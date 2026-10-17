import { makeSession, sessionCookie, publicUser, json } from '../../lib/session.js';
import { checkInvite, redeemInvite, tooMany, clientIp, safeEqual } from '../../lib/invites.js';
import { NEW_ONBOARDING } from '../../../js/onboarding.js';
import { background, notifyAdminsOfSignup } from '../../lib/notify.js';

// Email sign-in for artists who don't use Google.
//
//   POST { step:'send',   email, inviteCode? }  -> mails a 6-digit code
//   POST { step:'verify', email, code, inviteCode? } -> session cookie
//
// Only a hash of the code is stored, so reading the database does not yield a
// working login. Codes expire in 10 minutes and die after 5 wrong guesses.
// Sending is throttled per address and per IP.
//
// Mail goes out via Resend (RESEND_API_KEY + MAIL_FROM). With no key configured
// the code is logged to the Worker console instead, which is what local dev uses.

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_TRIES = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const normEmail = (s) => String(s || '').trim().toLowerCase();

async function hashCode(code, secret) {
  const data = new TextEncoder().encode(`${code}:${secret}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sixDigits() {
  // rejection-free: 000000-999999 from 4 random bytes is close enough to uniform
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return String(n).padStart(6, '0');
}

async function sendMail(env, to, code) {
  if (!env.RESEND_API_KEY) {
    console.log(`[dev] sign-in code for ${to}: ${code}`);
    return { delivered: false, dev: true };
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.RESEND_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      from: env.MAIL_FROM || 'Ajiwai <hello@ajiw.ai>',
      to: [to],
      // A real reply-to and a matching HTML+text pair both help deliverability:
      // a bare one-line text email containing a number looks like spam to
      // Microsoft in particular, which is where most junk-foldering happens.
      reply_to: env.MAIL_REPLY_TO || env.MAIL_FROM || 'hello@ajiw.ai',
      subject: `${code} is your Ajiwai sign-in code`,
      text: [
        `Your Ajiwai sign-in code is ${code}`,
        '',
        'Enter it on the sign-in screen. It expires in 10 minutes and can only be used once.',
        '',
        'If you did not ask for this code, you can ignore this email. Nobody can',
        'get into your account without it.',
        '',
        'Ajiwai · art that fits your space',
        'https://ajiw.ai',
      ].join('\n'),
      html: `<!doctype html><html><body style="margin:0;padding:24px;background:#f9f9f9;
  font-family:Georgia,'Times New Roman',serif;color:#1a1a1a;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0"
         style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #e1e1e1;
                border-radius:12px;padding:28px 32px;">
    <tr><td>
      <p style="margin:0 0 18px;font-size:15px;">Your Ajiwai sign-in code is</p>
      <p style="margin:0 0 18px;font-size:30px;letter-spacing:.22em;font-weight:bold;">${code}</p>
      <p style="margin:0 0 14px;font-size:14px;color:#555;line-height:1.55;">
        Enter it on the sign-in screen. It expires in 10 minutes and can only be used once.
      </p>
      <p style="margin:0 0 20px;font-size:14px;color:#555;line-height:1.55;">
        If you did not ask for this code you can ignore this email. Nobody can get
        into your account without it.
      </p>
      <p style="margin:0;font-size:12px;color:#8a8a8a;">
        <a href="https://ajiw.ai" style="color:#0000f6;text-decoration:none;">Ajiwai</a>
        · art that fits your space
      </p>
    </td></tr>
  </table>
</body></html>`,
    }),
  });
  if (!r.ok) {
    const detail = await r.text().catch(() => '');
    console.log('resend failed', r.status, detail);
    // Common cause is an unverified sending domain or a MAIL_FROM that is not
    // on it. Surface it rather than swallowing: a silent failure looks to the
    // artist like a code that never arrives.
    return { delivered: false, error: true, status: r.status, detail: detail.slice(0, 300) };
  }
  return { delivered: true };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let body = {};
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, 400); }

  const ip = clientIp(request);
  const email = normEmail(body.email);
  if (!EMAIL_RE.test(email)) return json({ error: 'enter a valid email address' }, 400);

  // ------------------------------------------------------------- send step --
  if (body.step === 'send') {
    if (await tooMany(env, `mail:${ip}`, 10, 15 * 60 * 1000)
      || await tooMany(env, `mail:${email}`, 4, 15 * 60 * 1000)) {
      return json({ error: 'too_many', message: 'too many codes requested, wait a few minutes' }, 429);
    }
    // New addresses need a valid invite before we will send anything, so the
    // endpoint cannot be used to mail strangers.
    // email_codes only exists after schema_v11; say so plainly rather than 500.
    try {
      await env.DB.prepare('SELECT 1 FROM email_codes LIMIT 1').first();
    } catch {
      return json({ error: 'email sign-in is not switched on yet, use Google' }, 503);
    }
    const known = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
    let bound = '';
    if (!known) {
      const invite = await checkInvite(env, body.inviteCode, email);
      if (!invite.ok) return json({ error: 'invite_required', message: invite.reason }, 403);
      // Bind the invite to this send. Verify then reads it back rather than
      // trusting the client to resend the same code.
      bound = invite.invite?.code || '';
    }
    const code = sixDigits();
    // Send FIRST. Storing a code we could not deliver just leaves the artist
    // staring at a "check your email" screen with nothing on the way.
    const sent = await sendMail(env, email, code);
    if (sent.error) {
      return json({
        error: 'mail_failed',
        message: 'we couldn’t send that email just now, try Continue with Google '
          + 'or tell us and we’ll sort it out',
      }, 502);
    }
    const hash = await hashCode(code, env.SESSION_SECRET);
    const exp = Date.now() + CODE_TTL_MS;
    await env.DB.prepare(
      `INSERT INTO email_codes (email, code_hash, invite_code, expires_at, tries, sent_at)
         VALUES (?,?,?,?,0,?)
         ON CONFLICT(email) DO UPDATE
           SET code_hash = ?, invite_code = ?, expires_at = ?, tries = 0, sent_at = ?`)
      .bind(email, hash, bound, exp, Date.now(), hash, bound, exp, Date.now())
      .run();
    return json({ sent: true, devCode: sent.dev ? code : undefined });
  }

  // ----------------------------------------------------------- verify step --
  if (body.step !== 'verify') return json({ error: 'bad request' }, 400);
  if (await tooMany(env, `verify:${ip}`, 20, 15 * 60 * 1000)) {
    return json({ error: 'too_many', message: 'too many attempts, wait a few minutes' }, 429);
  }
  const row = await env.DB.prepare('SELECT * FROM email_codes WHERE email = ?').bind(email).first();
  if (!row) return json({ error: 'ask for a new code' }, 400);
  if (row.expires_at < Date.now()) {
    await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
    return json({ error: 'that code expired, ask for a new one' }, 400);
  }
  if (row.tries >= MAX_TRIES) {
    await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
    return json({ error: 'too many wrong tries, ask for a new code' }, 400);
  }
  const given = String(body.code || '').trim();
  if (!safeEqual(await hashCode(given, env.SESSION_SECRET), row.code_hash)) {
    const bumped = await env.DB.prepare(
      'UPDATE email_codes SET tries = tries + 1 WHERE email = ? AND tries < ?')
      .bind(email, MAX_TRIES).run();
    if (!bumped.meta?.changes) {
      await env.DB.prepare('DELETE FROM email_codes WHERE email = ?').bind(email).run();
      return json({ error: 'too many wrong tries, ask for a new code' }, 400);
    }
    return json({ error: 'that code didn’t match' }, 400);
  }
  // Correct: only the request that atomically burns this exact code proceeds.
  const burned = await env.DB.prepare(
    'DELETE FROM email_codes WHERE email = ? AND code_hash = ?')
    .bind(email, row.code_hash).run();
  if (!burned.meta?.changes) return json({ error: 'that code was already used' }, 400);

  let user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  let created = false;
  if (!user) {
    // Use the invite bound at send time; fall back to the body only for a
    // client that predates the binding.
    const invite = await checkInvite(env, row.invite_code || body.inviteCode, email);
    if (!invite.ok) return json({ error: 'invite_required', message: invite.reason }, 403);
    const id = crypto.randomUUID();
    await env.DB.prepare(
      'INSERT INTO users (id, email, name, roles, prefs, created_at) VALUES (?,?,?,?,?,?)')
      .bind(id, email, '', invite.invite?.role === 'buyer' ? 'buyer' : '',
        JSON.stringify({ onboarding: NEW_ONBOARDING }), Date.now())
      .run();
    user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    if (!await redeemInvite(env, invite, user, request.cf?.country || '')) {
      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
      return json({ error: 'invite_used',
        message: 'that invitation was just used; ask for a new one' }, 409);
    }
    user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    created = true;
  }

  const token = await makeSession(user.id, env.SESSION_SECRET);
  if (created) background(context, notifyAdminsOfSignup(env, env.DB, user));
  return json({ user: publicUser(user, env) }, 200,
    { 'set-cookie': sessionCookie(token, 30 * 86400) });
}
