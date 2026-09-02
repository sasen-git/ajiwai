import { currentUser, publicUser, json } from '../lib/session.js';

// Finishing and skipping mean the same durable thing: do not interrupt this
// person with the first-visit tour again, on this browser or another one.
// COALESCE makes retries idempotent and preserves the original completion time.
export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'not signed in' }, 401);

  await context.env.DB.prepare(
    'UPDATE users SET welcome_tour_at = COALESCE(welcome_tour_at, ?) WHERE id = ?')
    .bind(Date.now(), user.id).run();
  const updated = await context.env.DB.prepare('SELECT * FROM users WHERE id = ?')
    .bind(user.id).first();
  return json({ ok: true, user: publicUser(updated, context.env) });
}
