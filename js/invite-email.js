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

// The signature every invitation draft is signed with.
//
// Deliberately written here rather than in the Backstage template: the template
// is converted from plain text with everything escaped, which is what keeps a
// personal note from injecting markup. Keeping the one piece of real HTML in
// code preserves that guarantee instead of trading it for an editable logo.
//
// Written for mail clients, not browsers. Outlook on Windows renders through
// Word, so this is a table rather than flexbox, the width is an HTML attribute
// as well as CSS, and the image carries border=\"0\" because Word otherwise draws
// a border around a linked image. Most clients block remote images by default,
// so the alt text and the text sign-off above it have to carry the meaning on
// their own — the logo is a flourish, never the message.
export const INVITE_SIGNATURE_HTML = [
  '<br><br>',
  '<table role="presentation" cellpadding="0" cellspacing="0" border="0"',
  ' style="border-collapse:collapse"><tr><td style="padding:14px 0 0;',
  'border-top:1px solid #e1e1e1">',
  '<a href="https://ajiw.ai/"><img src="https://ajiw.ai/assets/ajiwai-blue-400.png"',
  ' width="150" height="36" border="0" alt="ajiwai"',
  ' style="display:block;border:0;width:150px;height:auto">',
  '</a></td></tr><tr><td style="padding:8px 0 0;font-family:Georgia,',
  `'Times New Roman',serif;font-size:13px;line-height:1.5;color:#1a1a1a">`,
  'Sasen Efrem<br>',
  '<a href="https://ajiw.ai/" style="color:#0000f6;text-decoration:none">ajiw.ai</a>',
  '</td></tr></table>',
].join('');

// The body a draft is created with: the plain-text message, escaped and
// converted, with the signature after it.
export function emailHtmlWithSignature(value) {
  return textEmailToHtml(value) + INVITE_SIGNATURE_HTML;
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
