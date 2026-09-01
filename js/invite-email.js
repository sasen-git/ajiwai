// Pure invitation-email rendering. The admin editor and its tests share this
// module so a preview cannot quietly differ from the message copied to Outlook.

export const INVITE_EMAIL_TOKENS = [
  'first_name', 'full_name', 'personal_note', 'invite_code', 'invite_url',
];

const TOKEN = /{{\s*([a-z_]+)\s*}}/gi;

export function inviteUrl(origin, code) {
  const base = String(origin || '').replace(/\/$/, '');
  return `${base}/app?invite=${encodeURIComponent(String(code || '').trim())}`;
}

export function inviteFields({ name = '', code = '', personalNote = '', origin = '' } = {}) {
  const fullName = String(name).trim();
  return {
    first_name: fullName.split(/\s+/).filter(Boolean)[0] || '',
    full_name: fullName,
    personal_note: String(personalNote || '').trim(),
    invite_code: String(code || '').trim(),
    invite_url: inviteUrl(origin, code),
  };
}

export function mergeInviteTemplate(template, fields) {
  return String(template || '').replace(TOKEN, (whole, key) => (
    Object.hasOwn(fields, String(key).toLowerCase())
      ? String(fields[String(key).toLowerCase()] ?? '')
      : whole
  ));
}

export function unresolvedInviteTokens(value) {
  return [...String(value || '').matchAll(TOKEN)].map((match) => match[1].toLowerCase());
}

export function renderInviteMessage({
  subjectTemplate = '', bodyTemplate = '', name = '', email = '', code = '',
  personalNote = '', origin = '', subject = '', body = '',
} = {}) {
  const fields = inviteFields({ name, code, personalNote, origin });
  const renderedSubject = subject || mergeInviteTemplate(subjectTemplate, fields);
  const renderedBody = body || mergeInviteTemplate(bodyTemplate, fields);
  return {
    to: String(email || '').trim().toLowerCase(),
    subject: renderedSubject,
    body: renderedBody,
    fields,
    unresolved: [...new Set([
      ...unresolvedInviteTokens(renderedSubject),
      ...unresolvedInviteTokens(renderedBody),
    ])],
  };
}

// This is a change detector, not a security primitive. Its stable eight-byte
// label is stored beside the Outlook draft id so edits can be marked stale.
export function inviteMessageFingerprint({ to = '', subject = '', body = '' } = {}) {
  const input = `${String(to).trim().toLowerCase()}\u0000${subject}\u0000${body}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function inviteDraftState(record, message) {
  if (!record?.outlookDraftId) return record?.reviewState === 'approved' ? 'approved' : 'editing';
  return record.outlookFingerprint === inviteMessageFingerprint(message)
    ? 'in Outlook' : 'needs Outlook update';
}

export function textEmailToHtml(value) {
  const escaped = String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
  return escaped
    .replace(/https:\/\/[^\s<]+/g, (url) => `<a href="${url}">${url}</a>`)
    .replace(/\r?\n/g, '<br>');
}
