// Pure invitation-email rendering. The admin editor and its tests share this
// module so a preview cannot quietly differ from the message copied to Outlook.

export const INVITE_EMAIL_TOKENS = [
  'first_name', 'full_name', 'personal_note', 'invite_code', 'invite_url',
  'signature',
];

// {{signature}} is the one token that does not resolve to text.
//
// Everything else is merged while the message is still plain text, which is
// what lets the whole body be escaped on the way out. This one has to survive
// that escaping and become real markup afterwards, so it is deliberately left
// alone by the merge and swapped in at the very end, once nothing else can be
// mistaken for HTML. It contains no characters that escaping would alter, so it
// passes through untouched and is still there to find.
//
// It is also how the signature is switched on: a template with the token is
// signed, one without it is not. Nothing is appended behind your back, and what
// you approve on the card is what leaves for Outlook.
export const SIGNATURE_TOKEN = '{{signature}}';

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
  return [...String(value || '').matchAll(TOKEN)]
    .map((match) => match[1].toLowerCase())
    // the signature is resolved later, in the HTML, so it is not outstanding
    .filter((name) => name !== 'signature');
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
  // Sent outranks everything else it could say. Once the email has gone there is
  // nothing left to prepare, and describing it as needing an Outlook update
  // because the template moved on afterwards would be worse than useless.
  if (record?.outlookSentAt) return 'sent';
  if (!record?.outlookDraftId) return record?.reviewState === 'approved' ? 'approved' : 'editing';
  return record.outlookFingerprint === inviteMessageFingerprint(message)
    ? 'in Outlook' : 'needs Outlook update';
}

// A sent invitation is put away by default. Nothing is deleted: the toggle in
// the review list brings them back, and the record keeps when it went.
export function visibleInviteDrafts(rows, { includeSent = false } = {}) {
  return (rows ?? []).filter((row) => includeSent || !row?.outlookSentAt);
}

export function countSentDrafts(rows) {
  return (rows ?? []).filter((row) => row?.outlookSentAt).length;
}

// The signature every invitation draft is signed with.
//
// This is the design in brand/Ajiwai Email Signature.html, so a draft the app
// creates and a reply Sasen sends by hand carry the same block. Microsoft Graph
// has no signature API — not read, not write, not apply, and roaming signatures
// are not exposed either — so the client's saved signature cannot be fetched
// and applied here. Emitting identical markup is what makes them match.
//
// Deliberately in code rather than in the Backstage template: the template is
// authored as plain text and escaped on the way out, which is what stops a
// personal note from injecting markup. Keeping the one piece of real HTML here
// preserves that guarantee.
//
// Written for mail clients, not browsers. Outlook on Windows renders through
// Word, so this is a table, the rule is a cell border rather than a styled div,
// and the logo carries width, height and border as attributes as well as CSS —
// Word ignores enough CSS to draw a blue box around a linked image otherwise.
// The image is an absolute https URL because Microsoft's servers have no
// session in which a blob: reference would mean anything. Most clients block
// remote images by default, so the alt text and the sign-off above it have to
// carry the meaning alone.
// No leading break: the blank line before {{signature}} in the template is the
// spacing, so whoever writes the email decides how much room it gets.
export const INVITE_SIGNATURE_HTML = [
  "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\"",
  " style=\"border-collapse:collapse;font-family:Georgia,'Times New Roman',serif\">",
  "<tr>",
  "<td style=\"vertical-align:top;padding:0 26px 0 0\">",
  "<a href=\"https://ajiw.ai/\">",
  "<img src=\"https://ajiw.ai/assets/ajiwai-blue-400.png\" alt=\"ajiwai\"",
  " width=\"132\" height=\"32\" border=\"0\"",
  " style=\"display:block;width:132px;height:auto;border:0\"></a>",
  "</td>",
  "<td style=\"vertical-align:top;padding:0 0 0 26px;border-left:1px solid #dedbd6\">",
  "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\"",
  " style=\"border-collapse:collapse;font-family:Georgia,'Times New Roman',serif\">",
  "<tr><td style=\"padding:0 0 2px;font-size:17px;line-height:22px;color:#14141a;",
  "letter-spacing:0.01em\">Sasen Efrem</td></tr>",
  "<tr><td style=\"padding:0 0 12px;font-size:12px;line-height:16px;",
  "letter-spacing:0.14em;text-transform:uppercase;color:#6d6a66\">Founder</td></tr>",
  "<tr><td style=\"padding:0 0 3px;font-size:14px;line-height:20px\">",
  "<a href=\"mailto:hello@ajiw.ai\" style=\"color:#0000f6;text-decoration:none\">hello@ajiw.ai</a>",
  "</td></tr>",
  "<tr><td style=\"font-size:14px;line-height:20px\">",
  "<a href=\"https://ajiw.ai/\" style=\"color:#0000f6;text-decoration:none\">ajiw.ai</a>",
  "</td></tr>",
  "</table>",
  "</td>",
  "</tr>",
  "</table>",
].join('');

// The body a draft is created with: the plain-text message, escaped and
// converted, and then — and only then — {{signature}} replaced by real markup.
// A message without the token is sent unsigned, which is the point of it.
export function emailHtmlWithSignature(value) {
  return textEmailToHtml(value).replaceAll(SIGNATURE_TOKEN, INVITE_SIGNATURE_HTML);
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
