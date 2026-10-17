import { makeSession, sessionCookie, publicUser, json } from '../../lib/session.js';
import { checkInvite, redeemInvite, tooMany, clientIp } from '../../lib/invites.js';
import { NEW_ONBOARDING } from '../../../js/onboarding.js';
import { background, notifyAdminsOfSignup } from '../../lib/notify.js';

// "Continue with Google": the browser sends the Google ID token; we confirm
// it with Google (signature, expiry), check it was minted for OUR client id,
// upsert the user, and set the session cookie. No passwords anywhere.
//
// New accounts must present a valid invite code (see functions/lib/invites.js).
// Attempts are throttled per IP so the gate cannot be guessed at machine speed.
export async function onRequestPost(context) {
  const { request, env } = context;
  let body = {};
  try { body = await request.json(); } catch { /* fall through to 400 */ }

  const ip = clientIp(request);
  if (await tooMany(env, `auth:${ip}`, 20, 10 * 60 * 1000)) {
    return json({ error: 'too_many', message: 'too many attempts, wait a few minutes' }, 429);
  }

  let claims = null;
  // Fake auth is local-only. Belt and braces: the flag must be set AND the
  // request must not be arriving over a public hostname, so a stray production
  // env var cannot by itself turn into an unauthenticated admin login.
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i
    .test(new URL(request.url).host);
  const devAuth = env.DEV_FAKE_AUTH === '1' && localHost && !!body.devEmail;
  if (devAuth) {
    claims = {
      sub: `dev-${body.devEmail}`,
      email: body.devEmail,
      name: body.devEmail.split('@')[0],
      email_verified: 'true',
    };
  } else {
    if (!body.credential) return json({ error: 'missing credential' }, 400);
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token='
      + encodeURIComponent(body.credential));
    if (!r.ok) return json({ error: 'invalid token' }, 401);
    claims = await r.json();
    if (claims.aud !== env.GOOGLE_CLIENT_ID) return json({ error: 'wrong audience' }, 401);
    if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') {
      return json({ error: 'wrong issuer' }, 401);
    }
    if (claims.email_verified !== 'true' && claims.email_verified !== true) {
      return json({ error: 'email not verified' }, 401);
    }
  }

  let user = await env.DB.prepare('SELECT * FROM users WHERE google_sub = ?')
    .bind(claims.sub).first();
  let invite = null;
  let created = false;
  if (!user) {
    // same email from a future sign-in method links to one account
    user = await env.DB.prepare('SELECT * FROM users WHERE email = ?')
      .bind(claims.email).first();
    if (user) {
      await env.DB.prepare('UPDATE users SET google_sub = ? WHERE id = ?')
        .bind(claims.sub, user.id).run();
    } else {
      if (!devAuth) {
        if (await tooMany(env, `invite:${ip}`, 10, 10 * 60 * 1000)) {
          return json({ error: 'too_many', message: 'too many code attempts, wait a few minutes' }, 429);
        }
        invite = await checkInvite(env, body.inviteCode, claims.email);
        if (!invite.ok) {
          return json({ error: 'invite_required', message: invite.reason }, 403);
        }
      }
      const id = crypto.randomUUID();
      const roles = invite?.invite?.role === 'buyer' ? 'buyer' : '';
      await env.DB.prepare(
        'INSERT INTO users (id, email, name, google_sub, roles, prefs, created_at) VALUES (?,?,?,?,?,?,?)')
        .bind(id, claims.email, claims.name ?? '', claims.sub, roles,
          JSON.stringify({ onboarding: NEW_ONBOARDING }), Date.now()).run();
      user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
      if (!devAuth && !await redeemInvite(env, invite, user, request.cf?.country || '')) {
        await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
        return json({ error: 'invite_used',
          message: 'that invitation was just used; ask for a new one' }, 409);
      }
      user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
      created = true;
    }
  }

  const token = await makeSession(user.id, env.SESSION_SECRET);
  if (created) background(context, notifyAdminsOfSignup(env, env.DB, user));
  const out = publicUser(user, env);
  return json({ user: out }, 200,
    { 'set-cookie': sessionCookie(token, 30 * 86400) });
}
