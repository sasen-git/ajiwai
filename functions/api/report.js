import { currentUser, json } from '../lib/session.js';
import { tooMany, clientIp } from '../lib/invites.js';
import { sendMail } from '../lib/mail.js';

// Report a seller. Two things happen, in order of importance: a durable
// moderation_cases row (kind 'seller_report') that the moderation queue can
// see, and a best-effort email to the house address. The row is the record;
// sendMail never throws and a mail outage must not eat a report.
//
// Open to signed-out visitors on purpose — the person most likely to spot a
// stolen portfolio is the artist it was stolen from, who may not have an
// account here. Rate-limited by IP either way.

const REASONS = {
  not_their_work: 'selling work that is not theirs',
  scam: 'scam or fraudulent listing',
  off_platform: 'pushing sales outside the site',
  other: 'something else',
};

const clip = (v, n) => String(v ?? '').slice(0, n).trim();

export async function onRequestPost(context) {
  const { request, env } = context;
  let body = {};
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, 400); }

  const artistId = clip(body.artistId, 60);
  const reason = REASONS[body.reason] ? body.reason : '';
  const note = clip(body.note, 600);
  if (!artistId || !reason) return json({ error: 'pick a reason' }, 400);

  const ip = clientIp(request);
  if (await tooMany(env, `report:${ip}`, 5, 60 * 60 * 1000)) {
    return json({ error: 'too many reports from here, give it an hour' }, 429);
  }

  const artist = await env.DB.prepare(
    "SELECT id, COALESCE(NULLIF(artist_display, ''), name) AS name, email FROM users WHERE id = ?")
    .bind(artistId).first();
  if (!artist) return json({ error: 'no such seller' }, 404);

  const reporter = await currentUser(context);
  const caseNote = [`reason: ${REASONS[reason]}`, note && `note: ${note}`,
    `reported by: ${reporter ? `${reporter.email} (${reporter.id})` : 'signed-out visitor'}`]
    .filter(Boolean).join('\n');

  // actor stays empty on insert: in this table it means the resolving admin,
  // set at resolve time. The reporter lives in the note.
  await env.DB.prepare(
    `INSERT INTO moderation_cases (id, kind, subject_id, status, note, actor, created_at)
     VALUES (?,?,?,?,?,?,?)`)
    .bind(crypto.randomUUID(), 'seller_report', artistId, 'open', caseNote, '', Date.now()).run();

  // Behind the response: the report is already recorded either way.
  const mail = sendMail(env, {
    to: env.REPORT_EMAIL || 'hello@ajiw.ai',
    subject: `Seller report: ${artist.name} \u00b7 ${REASONS[reason]}`,
    text: `Seller: ${artist.name} (${artist.id}, ${artist.email})\n${caseNote}\n\nModeration queue: https://ajiw.ai/app?tab=admin`,
  });
  if (context.waitUntil) context.waitUntil(mail); else await mail;

  return json({ ok: true });
}
