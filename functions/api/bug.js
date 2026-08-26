import { currentUser, json } from '../lib/session.js';
import { tooMany, clientIp } from '../lib/invites.js';
import { checkComment } from '../../js/contact-filter.js';
import { background, notifyAdminsOfReport } from '../lib/notify.js';

// Tester reports: bugs, ideas and plain feedback.
//
//   POST {note, kind?, page?, view?, device?, viewport?, screen?, appVersion?, meta?}
//
// One endpoint for all three kinds rather than three. A tester who has just
// found the words for "this bit confused me" will not go looking for a second
// place to put it, and everything a bug report captures about the environment
// is just as useful under an idea: which page they were on when they thought
// of it is most of what makes it actionable.
//
// Signed in only, unlike /api/report. A seller report is open to the public
// because the person best placed to spot a stolen portfolio may have no
// account; a bug report is the opposite — an anonymous one is close to
// useless, and the whole point of the badge is that we know who is testing.
//
// The client sends its own environment because only the client can see it, so
// every field here is UNTRUSTED and clipped rather than believed. None of it is
// ever rendered as markup: backstage prints it as text. What the server will
// not take from the client is identity — user_id and email come from the
// session, so a report cannot be filed in someone else's name.
//
// The note passes the same contact filter as comments and reviews. That is not
// about spam here so much as consistency: one filter, every free-text field, so
// there is no surface where the rule quietly does not apply.

const clip = (v, n) => String(v ?? '').slice(0, n).trim();

export async function onRequestPost(context) {
  const { request, env } = context;
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);

  let body = {};
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, 400); }

  const KINDS = ['bug', 'idea', 'feedback'];
  const kind = KINDS.includes(body.kind) ? body.kind : 'bug';
  const note = clip(body.note, 2000);
  if (!note) return json({ error: 'tell us what went wrong' }, 400);
  const v = checkComment(note);
  if (!v.ok) return json({ error: v.message, reason: v.reason }, 422);

  // generous, because a tester hitting a real bug often files two or three in a
  // row while it is fresh, and throttling that is throttling the useful case
  const ip = clientIp(request);
  if (await tooMany(env, `bug:${ip}`, 20, 60 * 60 * 1000)) {
    return json({ error: 'that is a lot of reports in an hour; give it a moment' }, 429);
  }

  // meta is the long tail: accepted as an object, stored as JSON, never trusted
  let meta = '{}';
  try {
    const m = (body.meta && typeof body.meta === 'object' && !Array.isArray(body.meta))
      ? body.meta : {};
    const trimmed = {};
    for (const [k, val] of Object.entries(m).slice(0, 30)) {
      trimmed[clip(k, 40)] = clip(typeof val === 'object' ? JSON.stringify(val) : val, 300);
    }
    meta = JSON.stringify(trimmed).slice(0, 4000);
  } catch { meta = '{}'; }

  // The click trail. Shape-checked and clipped rather than trusted: this is
  // the one field the client composes freely, so it is the one field a crafted
  // payload could use as storage. Twelve entries, and each one small.
  let trailJson = '[]';
  try {
    const raw = Array.isArray(body.trail) ? body.trail.slice(-12) : [];
    trailJson = JSON.stringify(raw.map((x) => ({
      t: Math.max(0, Math.min(86400, Math.round(Number(x?.t)) || 0)),
      at: clip(x?.at, 80),
      p: clip(x?.p, 120),
    })).filter((x) => x.at)).slice(0, 2400);
  } catch { trailJson = '[]'; }

  const id = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO bug_reports (id, user_id, user_email, user_name, note, kind, page, view,
                                device, viewport, screen, ua, app_version, meta, trail,
                                status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'open',?)`)
      .bind(id, user.id, clip(user.email, 200), clip(user.name, 120), note, kind,
        clip(body.page, 300), clip(body.view, 60), clip(body.device, 20),
        clip(body.viewport, 24), clip(body.screen, 24),
        clip(request.headers.get('user-agent'), 400),
        clip(body.appVersion, 40), meta, trailJson, now)
      .run();
  } catch (err) {
    // A failed write must say so. An "it worked" toast over a dropped report
    // trains a tester to stop filing them, which costs more than the bug.
    return json({ error: 'could not save that report; please try again' }, 500);
  }
  // The bell, after the response. A report that saved is filed whether or not
  // anyone is told about it, so this must not be in the way of the 200.
  background(context, notifyAdminsOfReport(env, env.DB, {
    id, kind, userId: user.id, who: user.name || user.email, note,
  }));
  return json({ ok: true, id, kind });
}
