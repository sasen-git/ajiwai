import { currentUser, publicUser, json, makeSession, sessionCookie } from '../lib/session.js';

export async function onRequestGet(context) {
  const user = await currentUser(context);
  const out = publicUser(user, context.env);
  const headers = {};
  if (out) {
    // rolling session: refresh the 30-day cookie on each visit so an active
    // user stays signed in indefinitely (only idle >30 days logs them out)
    const token = await makeSession(user.id, context.env.SESSION_SECRET);
    headers['set-cookie'] = sessionCookie(token, 30 * 86400);
  }
  return json({ user: out }, 200, headers);
}
