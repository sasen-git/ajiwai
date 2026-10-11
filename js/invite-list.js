// Which invite rows are on screen, and which page of them.
//
// The whole list arrives in one response and stays in memory, so searching and
// paging are decisions about presentation rather than trips to the server. They
// are pure, which is what lets them be tested without a browser; the table that
// renders the answer stays in js/app.js.

export const INVITE_PAGE_SIZE = 25;

// The states the summary line already names, so the filter and the count above
// it speak the same vocabulary.
export const INVITE_STATES = ['all', 'open', 'used', 'revoked', 'expired', 'declined', 'archived'];

// A code is matched on the things a person actually remembers about it: who it
// was for, where it was sent, and the code itself. Searching by name is the
// stated need; email and code cost nothing and are what you have when the name
// is spelled differently than you remember.
export function matchesInviteQuery(row, query) {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return true;
  return [row?.name, row?.label, row?.email, row?.redeemedName, row?.redeemedEmail,
    row?.note, row?.code]
    .some((field) => String(field ?? '').toLowerCase().includes(needle));
}

// Keep the original intended recipient intact; display the account that actually
// redeemed the code once there is one. A batch label is never a person's name.
export function inviteRecipient(row) {
  return {
    name: row?.redeemedName || row?.name || '',
    email: row?.redeemedEmail || row?.email || '',
  };
}

export function inviteBatches(rows) {
  return [...new Set((rows ?? []).map((row) => String(row?.label ?? '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

export function filterInvites(rows, { query = '', state = 'all', batch = '' } = {}) {
  const wanted = INVITE_STATES.includes(state) ? state : 'all';
  return (rows ?? []).filter((row) => ((wanted === 'all'
    ? !['declined', 'archived'].includes(row?.state)
    : row?.state === wanted))
    && (!batch || String(row?.label ?? '') === batch)
    && matchesInviteQuery(row, query));
}

// Page numbers are clamped rather than trusted: narrowing a search while on
// page nine should land on the last page that exists, not on an empty table
// with no way back.
export function paginateInvites(rows, page = 1, size = INVITE_PAGE_SIZE) {
  const list = rows ?? [];
  const perPage = Math.max(1, Math.floor(size) || INVITE_PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(list.length / perPage));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const from = (current - 1) * perPage;
  return {
    rows: list.slice(from, from + perPage),
    page: current,
    pages,
    total: list.length,
    // 1-based and inclusive, for "showing 26-50 of 118"
    first: list.length ? from + 1 : 0,
    last: Math.min(from + perPage, list.length),
  };
}

// What the control under the table says. Kept here so the wording is covered by
// the same tests as the arithmetic it describes.
export function inviteRangeLabel({ first, last, total }, filtered = false) {
  if (!total) return filtered ? 'no codes match' : 'no codes yet';
  if (total === 1) return filtered ? '1 code matches' : '1 code';
  return `${first}-${last} of ${total}${filtered ? ' matching' : ''}`;
}
