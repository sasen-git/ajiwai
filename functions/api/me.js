import { currentUser, publicUser, json, makeSession, sessionCookie } from '../lib/session.js';

export async function onRequestGet(context) {
  const user = await currentUser(context);
  const out = publicUser(user, context.env);
  if (out) {
    // Beta tester = anyone signed in, because SIGNING UP IS ITSELF THE GATE.
    // google.js refuses a new account without a valid invite (403
    // invite_required), so every account in existence presented a code.
    //
    // The tempting definition, "has a row in invite_redemptions", identifies
    // nobody: checkInvite has a `legacy` path for the shared INVITE_CODE, and
    // that path writes neither a redemption row nor users.invite_code. Today
    // that is the ONLY path in use — production carries 7 users, 0 redemptions
    // and 0 populated invite_code, because the per-artist drive has not run
    // yet. Keying the badge off redemptions would have shipped a feature
    // visible to nobody, including Sasen, and a bug reporter nobody could open.
    //
    // When the artist drive does run, per-artist codes DO leave both markers,
    // so narrowing the cohort later is a change to this one line and needs no
    // migration. What it will be narrowing FROM is worth knowing: of the 7
    // accounts, 6 are @seed.ajiw.ai rows from 2025-07-31 that predate invites
    // entirely, carry no google_sub, and have no mailbox behind their address,
    // so nothing can sign in as them and none of them can see this flag. Today
    // "every signed-in user" is one person. The day a real invited artist signs
    // in it becomes a cohort, and the seed rows stay in the count without ever
    // being in the audience.
    out.beta = true;
  }
  const headers = {};
  if (out) {
    // rolling session: refresh the 30-day cookie on each visit so an active
    // user stays signed in indefinitely (only idle >30 days logs them out)
    const token = await makeSession(user.id, context.env.SESSION_SECRET);
    headers['set-cookie'] = sessionCookie(token, 30 * 86400);
  }
  return json({ user: out }, 200, headers);
}
