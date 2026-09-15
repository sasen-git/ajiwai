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
export function visibleInviteDrafts(rows, { includeSent = false, includeHidden = false } = {}) {
  return (rows ?? []).filter((row) => (includeSent || !row?.outlookSentAt)
    && (includeHidden || !row?.hiddenAt));
}

export function countSentDrafts(rows) {
  return (rows ?? []).filter((row) => row?.outlookSentAt).length;
}

export function countHiddenDrafts(rows) {
  return (rows ?? []).filter((row) => row?.hiddenAt).length;
}

// Outlook creation consumes the working list, not every email that has ever
// been approved. A sent message stays approved as a record of what was
// reviewed, so checking reviewState alone recreates old drafts whenever one new
// artist is added. Sent and deliberately hidden records only re-enter this list
// through an explicit action in the editor.
export function outlookReadyInvites(invites, drafts) {
  const draftFor = (code) => drafts instanceof Map ? drafts.get(code) : drafts?.[code];
  return (invites ?? []).filter((invite) => {
    const draft = draftFor(invite?.code);
    return invite?.state === 'open'
      && String(invite?.email || '').includes('@')
      && draft?.reviewState === 'approved'
      && !draft?.outlookSentAt
      && !draft?.hiddenAt;
  });
}

// The signature every invitation draft is signed with.
//
// This is design 1a from brand/ajiwai-signature-1a.html — name and contact on
// the left, a hairline, the wordmark on the right — so a draft the app creates
// and a reply Sasen sends by hand carry the same block. Microsoft Graph has no
// signature API, so emitting identical markup is the only way they match.
//
// Deliberately in code rather than in the Backstage template: the template is
// authored as plain text and escaped on the way out, which is what stops a
// personal note from injecting markup. Keeping the one piece of real HTML here
// preserves that guarantee. {{signature}} is where it lands.
//
// Two departures from the design file, both because a mail client is not a
// browser:
//
//   The rule is a cell border, not a 1px <div> with a background. Word gives
//   background divs a minimum size or drops them, and a rule that vanishes in
//   Outlook desktop is the most likely way this design breaks.
//
//   FOUNDER is typed in capitals rather than produced by text-transform, which
//   Word honours unreliably. Losing it would silently render "Founder".
//
// The logo is an absolute https URL, not the design file's data: URI. A data URI
// is ideal for a signature pasted into a client, which embeds it on paste, but
// mail clients frequently refuse to render one that arrives over the wire, and
// it would add ~29KB of base64 to every draft. Most clients block remote images
// by default, so the alt text and the sign-off above carry the meaning alone.
export const INVITE_SIGNATURE_HTML = [
  "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\"",
  " style=\"border-collapse:collapse;font-family:Georgia,'Times New Roman',serif\">",
  "<tr>",
  "<td valign=\"middle\" style=\"vertical-align:middle;padding:0 24px 0 0\">",
  "<table role=\"presentation\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\"",
  " style=\"border-collapse:collapse;font-family:Georgia,'Times New Roman',serif\">",
  "<tr><td style=\"padding:0;font-size:16px;line-height:21px;color:#14141a\">Sasen Efrem",
  "<span style=\"color:#b3afa9\">&nbsp;&nbsp;&middot;&nbsp;&nbsp;</span>",
  "<span style=\"font-size:11px;letter-spacing:0.13em;color:#6d6a66\">FOUNDER</span>",
  "</td></tr>",
  "<tr><td style=\"padding:5px 0 0;font-size:14px;line-height:20px;color:#b3afa9\">",
  "<a href=\"mailto:hello@ajiw.ai\" style=\"color:#3a3835;text-decoration:none\">hello@ajiw.ai</a>",
  "&nbsp;&nbsp;&middot;&nbsp;&nbsp;",
  "<a href=\"https://ajiw.ai/\" style=\"color:#3a3835;text-decoration:none\">ajiw.ai</a>",
  "</td></tr>",
  "</table>",
  "</td>",
  "<td valign=\"middle\" style=\"vertical-align:middle;padding:0 0 0 24px;",
  "border-left:1px solid #d9d6d1\">",
  "<img src=\"https://ajiw.ai/assets/ajiwai-blue-400.png\" alt=\"ajiwai\"",
  " width=\"104\" height=\"25\" border=\"0\"",
  " style=\"display:block;width:104px;height:25px;border:0\">",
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
