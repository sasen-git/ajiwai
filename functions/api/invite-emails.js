import { currentUser, isAdmin, json } from '../lib/session.js';
import { inviteMessageFingerprint, unresolvedInviteTokens } from '../../js/invite-email.js';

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
  outlookSentAt: row.outlook_sent_at || null,
  outlookCheckedAt: row.outlook_checked_at || null,
  hiddenAt: row.hidden_at || null,
  updatedAt: row.updated_at || null,
});

const asTemplate = (row) => ({
  id: row.id,
  name: row.name,
  subject: row.subject_template || '',
  body: row.body_template || '',
  createdAt: row.created_at || null,
  updatedAt: row.updated_at || null,
});

const currentTemplateStatement = (env, subject, body, userId, now) => env.DB.prepare(
  `INSERT INTO invite_email_settings
    (id, subject_template, body_template, updated_by, updated_at)
   VALUES (1,?,?,?,?)
   ON CONFLICT(id) DO UPDATE SET
     subject_template=excluded.subject_template,
     body_template=excluded.body_template,
     updated_by=excluded.updated_by,
     updated_at=excluded.updated_at`)
  .bind(subject, body, userId, now);

export async function onRequestGet(context) {
  const gate = await requireAdmin(context);
  if (gate.error) return gate.error;
  const [settings, drafts, templates] = await context.env.DB.batch([
    context.env.DB.prepare(
      `SELECT subject_template, body_template, updated_at
         FROM invite_email_settings WHERE id = 1`),
    context.env.DB.prepare(
      `SELECT invite_code, personal_note, subject, body, review_state,
              outlook_draft_id, outlook_fingerprint, outlook_drafted_at,
              outlook_sent_at, outlook_checked_at, hidden_at, updated_at
         FROM invite_email_drafts ORDER BY updated_at DESC`),
    context.env.DB.prepare(
      `SELECT id, name, subject_template, body_template, created_at, updated_at
         FROM invite_email_templates ORDER BY updated_at DESC, name COLLATE NOCASE`),
  ]);
  const template = settings.results?.[0] || {};
  return json({
    template: {
      subject: template.subject_template || '',
      body: template.body_template || '',
      updatedAt: template.updated_at || null,
    },
    drafts: (drafts.results || []).map(asDraft),
    templates: (templates.results || []).map(asTemplate),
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
    await currentTemplateStatement(context.env, subject, emailBody, gate.user.id, now).run();
    return json({ ok: true, template: { subject, body: emailBody, updatedAt: now } });
  }

  if (body.action === 'saveNamedTemplate') {
    const id = clip(body.templateId, 80).trim();
    const name = clip(body.name, 120).trim();
    const subject = clip(body.subject, 300);
    const emailBody = clip(body.body, 30000);
    if (!name) return json({ error: 'give this template a name' }, 400);
    if (!subject.trim() || !emailBody.trim()) {
      return json({ error: 'a subject and email body are required' }, 400);
    }
    const templateId = id || `tpl-${crypto.randomUUID()}`;
    try {
      if (id) {
        const existing = await context.env.DB.prepare(
          'SELECT id, created_at FROM invite_email_templates WHERE id = ?').bind(id).first();
        if (!existing) return json({ error: 'that saved template no longer exists' }, 404);
        await context.env.DB.batch([
          context.env.DB.prepare(
            `UPDATE invite_email_templates
                SET name=?, subject_template=?, body_template=?, updated_by=?, updated_at=?
              WHERE id=?`)
            .bind(name, subject, emailBody, gate.user.id, now, id),
          currentTemplateStatement(context.env, subject, emailBody, gate.user.id, now),
        ]);
      } else {
        await context.env.DB.batch([
          context.env.DB.prepare(
            `INSERT INTO invite_email_templates
              (id,name,subject_template,body_template,created_by,created_at,updated_by,updated_at)
             VALUES (?,?,?,?,?,?,?,?)`)
            .bind(templateId, name, subject, emailBody, gate.user.id, now, gate.user.id, now),
          currentTemplateStatement(context.env, subject, emailBody, gate.user.id, now),
        ]);
      }
    } catch (error) {
      if (/unique/i.test(String(error))) return json({ error: 'a template with that name already exists' }, 409);
      throw error;
    }
    const saved = await context.env.DB.prepare(
      'SELECT * FROM invite_email_templates WHERE id = ?').bind(templateId).first();
    return json({ ok: true, template: asTemplate(saved) });
  }

  if (body.action === 'activateTemplate') {
    const id = clip(body.templateId, 80).trim();
    const saved = await context.env.DB.prepare(
      'SELECT * FROM invite_email_templates WHERE id = ?').bind(id).first();
    if (!saved) return json({ error: 'that saved template no longer exists' }, 404);
    await currentTemplateStatement(context.env, saved.subject_template, saved.body_template,
      gate.user.id, now).run();
    return json({ ok: true, template: asTemplate(saved) });
  }

  if (body.action === 'deleteNamedTemplate') {
    const id = clip(body.templateId, 80).trim();
    const result = await context.env.DB.prepare(
      'DELETE FROM invite_email_templates WHERE id = ?').bind(id).run();
    if (!result.meta?.changes) return json({ error: 'that saved template no longer exists' }, 404);
    return json({ ok: true, templateId: id });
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
      // The same rule the editor applies, imported rather than restated. A
      // second copy of it here is what let {{signature}} pass in the browser and
      // be refused by the server: that token resolves later, in the HTML, so it
      // is not outstanding. Naming what is actually missing beats a general
      // instruction to go and find it.
      const outstanding = unresolvedInviteTokens(`${subject}\n${emailBody}`);
      if (outstanding.length) {
        return json({
          error: `resolve every {{placeholder}} before approving: ${outstanding.map((name) => `{{${name}}}`).join(', ')}`,
        }, 400);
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

  // What Outlook currently holds for this draft, as reported by the browser
  // that just asked it. The server does not talk to Graph: the delegated token
  // belongs to the admin's browser and deliberately never comes here.
  //
  // 'sent' and 'missing' are kept apart. A sent message is finished business and
  // can be put away; a missing one only means the id no longer resolves, which
  // for a pre-immutable id is also what sending looks like, so it is recorded as
  // checked and left visible rather than being quietly hidden.
  if (body.action === 'recordOutlookState') {
    const state = String(body.state || '');
    if (!['draft', 'sent', 'missing'].includes(state)) {
      return json({ error: 'unknown Outlook state' }, 400);
    }
    const sentAt = state === 'sent'
      ? (Number.isFinite(Number(body.sentAt)) && Number(body.sentAt) > 0 ? Number(body.sentAt) : now)
      : null;
    if (state === 'missing') {
      // A missing id is inconclusive: the draft may have been deleted, or its
      // sent copy may not be addressable by the saved id. Never erase an
      // earlier positive Sent Items result merely because a later lookup is
      // inconclusive.
      await context.env.DB.prepare(
        `UPDATE invite_email_drafts
            SET outlook_checked_at = ?, updated_at = ?
          WHERE invite_code = ?`)
        .bind(now, now, code).run();
    } else {
      await context.env.DB.prepare(
        `UPDATE invite_email_drafts
            SET outlook_sent_at = ?, outlook_checked_at = ?, updated_at = ?
          WHERE invite_code = ?`)
        .bind(sentAt, now, now, code).run();
    }
    return json({ ok: true, state, sentAt, checkedAt: now });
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

  if (body.action === 'reopenEmail') {
    const draft = await context.env.DB.prepare(
      'SELECT outlook_sent_at FROM invite_email_drafts WHERE invite_code = ?').bind(code).first();
    if (!draft?.outlook_sent_at) {
      return json({ error: 'this invitation email has not been confirmed sent' }, 409);
    }
    // This is the deliberate boundary between the completed email and a new
    // outreach attempt. Keep the personalized words as a starting point, but
    // clear every piece of active Outlook bookkeeping so the next approval
    // creates a fresh draft rather than trying to edit the sent message.
    await context.env.DB.prepare(
      `UPDATE invite_email_drafts
          SET review_state = 'editing', outlook_draft_id = '',
              outlook_fingerprint = '', outlook_drafted_at = NULL,
              outlook_sent_at = NULL, outlook_checked_at = NULL,
              hidden_at = NULL, updated_by = ?, updated_at = ?
        WHERE invite_code = ?`)
      .bind(gate.user.id, now, code).run();
    const reopened = await context.env.DB.prepare(
      'SELECT * FROM invite_email_drafts WHERE invite_code = ?').bind(code).first();
    return json({ ok: true, draft: asDraft(reopened) });
  }

  if (body.action === 'hideEmail' || body.action === 'restoreEmail') {
    await context.env.DB.prepare(
      'UPDATE invite_email_drafts SET hidden_at = ?, updated_by = ?, updated_at = ? WHERE invite_code = ?')
      .bind(body.action === 'hideEmail' ? now : null, gate.user.id, now, code).run();
    return json({ ok: true, hiddenAt: body.action === 'hideEmail' ? now : null });
  }

  return json({ error: 'unknown action' }, 400);
}
