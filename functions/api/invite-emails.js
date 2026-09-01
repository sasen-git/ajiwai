import { currentUser, isAdmin, json } from '../lib/session.js';
import { inviteMessageFingerprint } from '../../js/invite-email.js';

const clip = (value, max) => String(value ?? '').slice(0, max);

async function requireAdmin(context) {
  const user = await currentUser(context);
  if (!user) return { error: json({ error: 'sign in first' }, 401) };
  if (!isAdmin(context.env, user)) return { error: json({ error: 'admins only' }, 403) };
  return { user };
}

const asDraft = (row) => ({
  inviteCode: row.invite_code,
  personalNote: row.personal_note || '',
  subject: row.subject || '',
  body: row.body || '',
  reviewState: row.review_state || 'editing',
  outlookDraftId: row.outlook_draft_id || '',
  outlookFingerprint: row.outlook_fingerprint || '',
  outlookDraftedAt: row.outlook_drafted_at || null,
  updatedAt: row.updated_at || null,
});

export async function onRequestGet(context) {
  const gate = await requireAdmin(context);
  if (gate.error) return gate.error;
  const [settings, drafts] = await context.env.DB.batch([
    context.env.DB.prepare(
      `SELECT subject_template, body_template, updated_at
         FROM invite_email_settings WHERE id = 1`),
    context.env.DB.prepare(
      `SELECT invite_code, personal_note, subject, body, review_state,
              outlook_draft_id, outlook_fingerprint, outlook_drafted_at, updated_at
         FROM invite_email_drafts ORDER BY updated_at DESC`),
  ]);
  const template = settings.results?.[0] || {};
  return json({
    template: {
      subject: template.subject_template || '',
      body: template.body_template || '',
      updatedAt: template.updated_at || null,
    },
    drafts: (drafts.results || []).map(asDraft),
    outlookClientId: String(context.env.OUTLOOK_CLIENT_ID || ''),
  });
}

export async function onRequestPost(context) {
  const gate = await requireAdmin(context);
  if (gate.error) return gate.error;
  let body;
  try { body = await context.request.json(); }
  catch { return json({ error: 'bad request' }, 400); }
  const now = Date.now();

  if (body.action === 'saveTemplate') {
    const subject = clip(body.subject, 300);
    const emailBody = clip(body.body, 30000);
    await context.env.DB.prepare(
      `INSERT INTO invite_email_settings
        (id, subject_template, body_template, updated_by, updated_at)
       VALUES (1,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         subject_template=excluded.subject_template,
         body_template=excluded.body_template,
         updated_by=excluded.updated_by,
         updated_at=excluded.updated_at`)
      .bind(subject, emailBody, gate.user.id, now).run();
    return json({ ok: true, template: { subject, body: emailBody, updatedAt: now } });
  }

  const code = clip(body.inviteCode, 40).trim().toUpperCase();
  if (!code) return json({ error: 'invite code required' }, 400);
  const invite = await context.env.DB.prepare(
    `SELECT code, name, email, uses, max_uses, expires_at, revoked_at
       FROM invites WHERE code = ?`).bind(code).first();
  if (!invite) return json({ error: 'no such invitation' }, 404);

  if (body.action === 'saveDraft') {
    const reviewState = body.reviewState === 'approved' ? 'approved' : 'editing';
    const personalNote = clip(body.personalNote, 4000);
    const subject = clip(body.subject, 300);
    const emailBody = clip(body.body, 30000);
    if (reviewState === 'approved') {
      if (!String(invite.email || '').includes('@')) {
        return json({ error: 'add a valid recipient email before approving' }, 400);
      }
      if (!subject.trim() || !emailBody.trim()) {
        return json({ error: 'subject and email body are required before approving' }, 400);
      }
      if (/{{\s*[a-z_]+\s*}}/i.test(`${subject}\n${emailBody}`)) {
        return json({ error: 'resolve every {{placeholder}} before approving' }, 400);
      }
    }
    await context.env.DB.prepare(
      `INSERT INTO invite_email_drafts
        (invite_code, personal_note, subject, body, review_state, updated_by, updated_at)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(invite_code) DO UPDATE SET
         personal_note=excluded.personal_note,
         subject=excluded.subject,
         body=excluded.body,
         review_state=excluded.review_state,
         updated_by=excluded.updated_by,
         updated_at=excluded.updated_at`)
      .bind(code, personalNote, subject, emailBody, reviewState, gate.user.id, now).run();
    const saved = await context.env.DB.prepare(
      `SELECT * FROM invite_email_drafts WHERE invite_code = ?`).bind(code).first();
    return json({ ok: true, draft: asDraft(saved) });
  }

  if (body.action === 'recordOutlook') {
    const draft = await context.env.DB.prepare(
      `SELECT * FROM invite_email_drafts WHERE invite_code = ?`).bind(code).first();
    if (!draft || draft.review_state !== 'approved') {
      return json({ error: 'approve this email before creating an Outlook draft' }, 409);
    }
    const expected = inviteMessageFingerprint({
      to: invite.email || '', subject: draft.subject || '', body: draft.body || '',
    });
    if (body.fingerprint !== expected) {
      return json({ error: 'the email changed while its Outlook draft was being created' }, 409);
    }
    const outlookDraftId = clip(body.outlookDraftId, 1000).trim();
    if (!outlookDraftId) return json({ error: 'Outlook returned no draft id' }, 400);
    await context.env.DB.prepare(
      `UPDATE invite_email_drafts
          SET outlook_draft_id = ?, outlook_fingerprint = ?,
              outlook_drafted_at = ?, updated_by = ?, updated_at = ?
        WHERE invite_code = ?`)
      .bind(outlookDraftId, expected, now, gate.user.id, now, code).run();
    return json({ ok: true, outlookDraftId, fingerprint: expected, draftedAt: now });
  }

  if (body.action === 'forgetOutlook') {
    await context.env.DB.prepare(
      `UPDATE invite_email_drafts
          SET outlook_draft_id = '', outlook_fingerprint = '',
              outlook_drafted_at = NULL, updated_by = ?, updated_at = ?
        WHERE invite_code = ?`)
      .bind(gate.user.id, now, code).run();
    return json({ ok: true });
  }

  return json({ error: 'unknown action' }, 400);
}
