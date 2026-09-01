// Resend-ready exports for the named artist invite list. Keep this pure so the
// filtering and per-person code mapping can be pinned without a browser.

const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;

export function splitContactName(value) {
  const parts = String(value || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return { firstName: parts[0] || '', lastName: '' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

export function resendInviteContacts(invites = []) {
  const seen = new Set();
  const contacts = [];

  for (const invite of invites) {
    if (invite?.state !== 'open') continue;
    const email = String(invite.email || '').trim().toLowerCase();
    const code = String(invite.code || '').trim();
    if (!email || !email.includes('@') || !code || seen.has(email)) continue;

    seen.add(email);
    const { firstName, lastName } = splitContactName(invite.name || invite.label);
    contacts.push({ email, firstName, lastName, inviteCode: code });
  }

  return contacts;
}

export function resendInviteCsv(invites = []) {
  const header = ['email', 'first_name', 'last_name', 'invite_code'];
  const rows = resendInviteContacts(invites).map((contact) => [
    contact.email,
    contact.firstName,
    contact.lastName,
    contact.inviteCode,
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
}
