// Searching and paging the invite list: pure rules, no browser.
import assert from 'node:assert/strict';

const touched = [];
for (const name of ['window', 'document', 'localStorage']) {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get() { touched.push(name); throw new Error(`invite-list read ${name} at import time`); },
  });
}
{ // positive control, so silence here means something
  let fired = false;
  try { void globalThis.document; } catch { fired = true; }
  assert.equal(fired, true, 'global trap did not fire — this test cannot detect anything');
  assert.deepEqual(touched, ['document']);
  touched.length = 0;
}
const mod = await import('../js/invite-list.js');
const importTouched = [...touched];
for (const name of ['window', 'document', 'localStorage']) delete globalThis[name];

const {
  INVITE_PAGE_SIZE, INVITE_STATES, filterInvites, inviteBatches, matchesInviteQuery,
  paginateInvites, inviteRangeLabel,
} = mod;

const test = (name, fn) => {
  try { fn(); console.log(`  PASS ${name}`); }
  catch (e) { console.error(`  FAIL ${name}`); throw e; }
};

const row = (over = {}) => ({
  code: 'AJW-AAAA-0001', name: 'Vera Rubin', email: 'vera@example.com',
  state: 'open', redeemedEmail: '', label: '', ...over,
});

test('importing the rules touches no browser global', () => {
  assert.deepEqual(importTouched, []);
});

test('a code is found by name, however it is capitalised', () => {
  const r = row();
  assert.equal(matchesInviteQuery(r, 'vera'), true);
  assert.equal(matchesInviteQuery(r, 'VERA'), true);
  assert.equal(matchesInviteQuery(r, 'Rubin'), true);
  assert.equal(matchesInviteQuery(r, '  rubin  '), true, 'stray spaces do not defeat it');
  assert.equal(matchesInviteQuery(r, 'ruben'), false);
});

test('and by the other things you might actually remember', () => {
  assert.equal(matchesInviteQuery(row(), 'example.com'), true, 'the address');
  assert.equal(matchesInviteQuery(row(), 'AAAA-0001'), true, 'part of the code');
  assert.equal(matchesInviteQuery(row({ label: 'batch two' }), 'batch'), true, 'the batch label');
  assert.equal(matchesInviteQuery(row({ name: '', redeemedEmail: 'late@x.io' }), 'late@'), true,
    'the address they actually signed up with');
});

test('an empty search hides nothing', () => {
  assert.equal(matchesInviteQuery(row(), ''), true);
  assert.equal(matchesInviteQuery(row(), '   '), true);
  assert.equal(matchesInviteQuery(row(), null), true);
});

test('filtering by state uses the words the summary already uses', () => {
  const rows = [row({ state: 'open' }), row({ state: 'used' }), row({ state: 'revoked' }),
    row({ state: 'expired' }), row({ state: 'used' }), row({ state: 'declined' }),
    row({ state: 'archived' })];
  assert.equal(filterInvites(rows, { state: 'all' }).length, 5);
  assert.equal(filterInvites(rows, { state: 'used' }).length, 2);
  assert.equal(filterInvites(rows, { state: 'revoked' }).length, 1);
  assert.equal(filterInvites(rows, { state: 'declined' }).length, 1);
  assert.equal(filterInvites(rows, { state: 'archived' }).length, 1);
  assert.equal(filterInvites(rows, {}).length, 5, 'the current folder hides declined and deleted');
  assert.equal(filterInvites(rows, { state: 'nonsense' }).length, 5,
    'an unknown state falls back to the current folder');
  for (const s of INVITE_STATES) assert.ok(Array.isArray(filterInvites(rows, { state: s })));
});

test('search and state narrow together', () => {
  const rows = [
    row({ name: 'Vera Rubin', email: 'rubin@example.com', state: 'used' }),
    row({ name: 'Vera Wang', email: 'wang@example.com', state: 'open' }),
    row({ name: 'Ada Lovelace', email: 'ada@example.com', state: 'used' }),
  ];
  assert.deepEqual(filterInvites(rows, { query: 'vera', state: 'used' }).map((r) => r.name),
    ['Vera Rubin']);
});

test('batch choices are unique, named and sorted for the picker', () => {
  const rows = [
    row({ label: 'NYC painters' }), row({ label: 'batch two' }),
    row({ label: 'NYC painters' }), row({ label: '' }), row({ label: '  ' }),
  ];
  assert.deepEqual(inviteBatches(rows), ['batch two', 'NYC painters']);
  assert.deepEqual(inviteBatches(null), []);
});

test('batch narrows exactly and composes with search and state', () => {
  const rows = [
    row({ name: 'Ada', label: 'batch one', state: 'open' }),
    row({ name: 'Vera', label: 'batch one', state: 'used' }),
    row({ name: 'Vera', label: 'batch two', state: 'used' }),
  ];
  assert.deepEqual(filterInvites(rows, { batch: 'batch one' }).map((r) => r.name), ['Ada', 'Vera']);
  assert.deepEqual(filterInvites(rows, {
    batch: 'batch one', query: 'vera', state: 'used',
  }).map((r) => r.label), ['batch one']);
  assert.equal(filterInvites(rows, { batch: '' }).length, 3, 'all batches remains the default');
});

test('a page holds a fixed number of rows', () => {
  assert.equal(INVITE_PAGE_SIZE, 25);
  const rows = Array.from({ length: 60 }, (_, i) => row({ code: `AJW-${i}` }));
  const first = paginateInvites(rows, 1);
  assert.equal(first.rows.length, 25);
  assert.deepEqual([first.page, first.pages, first.total], [1, 3, 60]);
  assert.deepEqual([first.first, first.last], [1, 25]);
  const last = paginateInvites(rows, 3);
  assert.equal(last.rows.length, 10, 'the last page is short, not padded');
  assert.deepEqual([last.first, last.last], [51, 60]);
});

test('a page number out of range lands somewhere real', () => {
  const rows = Array.from({ length: 30 }, (_, i) => row({ code: `AJW-${i}` }));
  assert.equal(paginateInvites(rows, 99).page, 2, 'past the end clamps to the last page');
  assert.equal(paginateInvites(rows, 0).page, 1);
  assert.equal(paginateInvites(rows, -4).page, 1);
  assert.equal(paginateInvites(rows, 1.7).page, 1, 'a fractional page is not a page');
  // narrowing a search while deep in the list must not strand you
  const narrowed = paginateInvites(rows.slice(0, 3), 2);
  assert.equal(narrowed.page, 1);
  assert.equal(narrowed.rows.length, 3);
});

test('an empty list is a page, not a crash', () => {
  const empty = paginateInvites([], 1);
  assert.deepEqual([empty.rows.length, empty.page, empty.pages, empty.total], [0, 1, 1, 0]);
  assert.deepEqual([empty.first, empty.last], [0, 0]);
  assert.deepEqual(paginateInvites(null, 1).rows, []);
});

test('the range label says what is on screen', () => {
  const rows = Array.from({ length: 60 }, (_, i) => row({ code: `AJW-${i}` }));
  assert.equal(inviteRangeLabel(paginateInvites(rows, 2)), '26-50 of 60');
  assert.equal(inviteRangeLabel(paginateInvites(rows, 2), true), '26-50 of 60 matching');
  assert.equal(inviteRangeLabel(paginateInvites([], 1)), 'no codes yet');
  assert.equal(inviteRangeLabel(paginateInvites([], 1), true), 'no codes match',
    'an empty search reads differently from an empty account');
  assert.equal(inviteRangeLabel(paginateInvites([row()], 1)), '1 code');
  assert.equal(inviteRangeLabel(paginateInvites([row()], 1), true), '1 code matches');
});

test('paging leaves the rows themselves untouched', () => {
  const rows = [row({ name: 'A' }), row({ name: 'B' })];
  const before = JSON.stringify(rows);
  paginateInvites(rows, 1);
  filterInvites(rows, { query: 'A' });
  assert.equal(JSON.stringify(rows), before, 'searching must not mutate what it searched');
});

console.log('invite list rules OK');
