import { readFileSync } from 'node:fs';

// Exercise the real handlers with isolated auth/database dependencies. These
// unit checks complement test:invite-email's Miniflare integration coverage.
const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const strip = (s) => s.replace(/^import[\s\S]*?;\s*$/gm, '')
  .replace(/\bexport\s+(?=(?:async\s+)?function|const|let|class)/g, '');
const assert = (condition, message = 'assertion failed') => { if (!condition) throw new Error(message); };
const equal = (actual, expected) => assert(JSON.stringify(actual) === JSON.stringify(expected),
  JSON.stringify({ actual, expected }));
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('PASS  ' + name); };
const list = new Function(strip(read('js/invite-list.js')) +
  '; return {inviteRecipient, matchesInviteQuery};')();
const inviteUrl = new Function(strip(read('js/invite-email.js')) + ';return inviteUrl;')();
const exports = new Function('inviteRecipient', 'inviteUrl', strip(read('js/invite-export.js')) +
  ';return {inviteAuditCsv, resendInviteContacts};')(list.inviteRecipient, inviteUrl);
let nextCode = 0;
const api = new Function('currentUser', 'isAdmin', 'json', 'newInviteCode', 'normalizeCode',
  strip(read('functions/api/invites.js')) + ';return {onRequestGet, onRequestPost};')(
  async ({ user }) => user, (_env, user) => user.admin,
  (body, status = 200) => ({ body, status }),
  () => 'AJW-UNIT-' + String(++nextCode).padStart(4, '0'),
  (s) => String(s || '').trim().toUpperCase().replace(/\s+/g, ''));

function context(body, { user = { id: 'admin', admin: true }, rows = [], found = true } = {}) {
  const calls = [];
  return {
    user, calls, request: { json: async () => body },
    env: { DB: { async batch(statements) { return Promise.all(statements.map((s) => s.run())); }, prepare(sql) {
      const statement = {
        values: [],
        bind(...values) { statement.values = values; return statement; },
        async run() { calls.push({ sql, values: statement.values }); return { meta: { changes: 1 } }; },
        async first() { return found ? { code: statement.values[0] } : null; },
        async all() { calls.push({ sql, values: [] }); return { results: rows }; },
      };
      return statement;
    } } },
  };
}

await test('100 unassigned invitations are unique, single-use and do not expire by default', async () => {
  const ctx = context({ action: 'create', count: 100, note: 'Met at the art fair' });
  const result = await api.onRequestPost(ctx);
  equal(result.status, 200);
  equal(result.body.created.length, 100);
  equal(new Set(result.body.created).size, 100);
  equal(ctx.calls.length, 10);
  for (const call of ctx.calls) {
    assert(call.sql.includes('INSERT INTO invites'));
    // code, label, email, role, maxUses, expiresAt, note, createdBy, createdAt
    assert(call.values.length <= 100, 'D1 parameter limit exceeded');
    for (let start = 0; start < call.values.length; start += 9) {
      equal(call.values.slice(start + 1, start + 8), ['', '', 'artist', 1, null, 'Met at the art fair', 'admin']);
    }
  }
});
await test('the maximum batch stays within D1 query and parameter limits', async () => {
  const ctx = context({ action: 'create', count: 200 });
  const result = await api.onRequestPost(ctx);
  equal(result.status, 200);
  equal(result.body.created.length, 200);
  equal(ctx.calls.length, 20);
  assert(ctx.calls.every((call) => call.values.length <= 100));
});
await test('a code collision retries the complete transaction with fresh codes', async () => {
  const ctx = context({ action: 'create', count: 2 });
  let attempts = 0;
  const batches = [];
  ctx.env.DB.batch = async (statements) => {
    batches.push(statements.map((s) => s.values));
    if (++attempts === 1) throw new Error('UNIQUE constraint failed: invites.code');
    return statements.map(() => ({ success: true }));
  };
  const result = await api.onRequestPost(ctx);
  equal(result.status, 200);
  equal(attempts, 2);
  assert(batches[0][0][0] !== batches[1][0][0]);
});
await test('an uncertain database failure does not retry or report success', async () => {
  const ctx = context({ action: 'create', count: 100 });
  let attempts = 0;
  ctx.env.DB.batch = async () => { attempts++; throw new Error('database unavailable'); };
  equal((await api.onRequestPost(ctx)).status, 500);
  equal(attempts, 1);
});
await test('bad batch sizes create nothing', async () => {
  for (const count of [0, -1, 201, 1.5, 'bad', Infinity]) {
    const ctx = context({ action: 'create', count });
    equal((await api.onRequestPost(ctx)).status, 400);
    equal(ctx.calls.length, 0);
  }
});
await test('a chosen expiry still applies to a blank invite', async () => {
  const now = Date.now();
  const ctx = context({ action: 'create', count: 1, expiresDays: 10 });
  await api.onRequestPost(ctx);
  const expiry = ctx.calls[0].values[5];
  assert(expiry >= now + 10 * 86400000 && expiry <= Date.now() + 10 * 86400000);
});
await test('signed-out and ordinary accounts cannot read, create or edit invites', async () => {
  for (const user of [null, { id: 'artist', admin: false }]) {
    for (const action of ['create', 'updateNote']) {
      const ctx = context({ action, count: 1, code: 'AJW-TEST', note: 'private' }, { user });
      equal((await api.onRequestPost(ctx)).status, user ? 403 : 401);
      equal((await api.onRequestGet(ctx)).status, user ? 403 : 401);
      equal(ctx.calls.length, 0);
    }
  }
});
await test('private note editing only updates the note, never the code or redemption', async () => {
  const ctx = context({ action: 'updateNote', code: ' ajw-test ', note: '  Studio visit  ' });
  equal(await api.onRequestPost(ctx), { body: { ok: true, code: 'AJW-TEST', note: 'Studio visit' }, status: 200 });
  equal(ctx.calls, [{ sql: 'UPDATE invites SET note = ? WHERE code = ?', values: ['Studio visit', 'AJW-TEST'] }]);
});
await test('a note can be cleared, but malformed and overlong notes are rejected', async () => {
  equal((await api.onRequestPost(context({ action: 'updateNote', code: 'AJW-TEST', note: '' }))).status, 200);
  for (const note of [null, {}, 'x'.repeat(301)]) {
    const ctx = context({ action: 'updateNote', code: 'AJW-TEST', note });
    equal((await api.onRequestPost(ctx)).status, 400);
    equal(ctx.calls.length, 0);
  }
  equal((await api.onRequestPost(context({ action: 'updateNote', code: 'MISSING', note: '' }, { found: false }))).status, 404);
});
await test('the invite list exposes current redeemed identity while preserving intended recipient and note', async () => {
  const row = { code: 'AJW-TEST', name: '', email: '', note: 'Blue jacket', uses: 1, max_uses: 1,
    redeemed_by: 'artist-1', redeemed_name: 'Real Artist', redeemed_email: 'real@example.com',
    redeemed_roles: 'buyer,artist', redeemed_at: 1234 };
  const result = await api.onRequestGet(context(null, { rows: [row] }));
  const item = result.body.invites[0];
  equal(list.inviteRecipient(item), { name: 'Real Artist', email: 'real@example.com' });
  equal([item.name, item.email, item.note, item.state], ['', '', 'Blue jacket', 'used']);
  row.redeemed_name = 'Updated Artist';
  equal((await api.onRequestGet(context(null, { rows: [row] }))).body.invites[0].redeemedName, 'Updated Artist');
});
await test('a batch label stays a batch label, and notes and redeemed names are searchable', async () => {
  const row = { code: 'AJW-TEST', label: 'Printed cards', note: 'Blue jacket', redeemedName: 'Actual Artist' };
  equal(list.inviteRecipient({ label: row.label }), { name: '', email: '' });
  assert(list.matchesInviteQuery(row, 'blue jacket'));
  assert(list.matchesInviteQuery(row, 'actual artist'));
});
await test('CSV contains stable invite links, private notes and actual recipient details', async () => {
  const row = { code: 'AJW-TEST', label: 'Printed cards', note: 'Said "hello", twice',
    name: 'Intended', email: 'original@example.com', redeemedName: 'Actual',
    redeemedEmail: 'actual@example.com', state: 'used' };
  const csv = exports.inviteAuditCsv([row], 'https://ajiw.ai');
  assert(csv.includes('"Actual","actual@example.com","AJW-TEST","used"'));
  assert(csv.includes('"Said ""hello"", twice"'));
  assert(csv.includes('"https://ajiw.ai/app?invite=AJW-TEST"'));
  assert(csv.endsWith('"original@example.com"'));
  const before = inviteUrl('https://ajiw.ai', row.code);
  row.note = 'Changed private note';
  equal(inviteUrl('https://ajiw.ai', row.code), before);
  equal(exports.resendInviteContacts([{ code: 'AJW-CARD', state: 'open', note: 'private' }]), []);
});

const app = read('js/app.js');
const uiSource = app.slice(app.indexOf('async function createBlankInvites('), app.indexOf('function wireInvites()'));
function blankUi(fetchImpl, renderInvites = async () => {}) {
  const elements = Object.fromEntries(Object.entries({
    'inv-blank-count': { value: '100' }, 'inv-blank-days': { value: '0' },
    'inv-blank-label': { value: ' Cards ' }, 'inv-blank-note': { value: ' Optional note ' },
    'inv-blank-make': { disabled: false }, 'inv-blank-status': {},
  }));
  const create = new Function('$', 'fetch', 'renderInvites', uiSource + ';return createBlankInvites;')(
    (id) => elements[id], fetchImpl, renderInvites);
  return { elements, create: () => create({ preventDefault() {} }) };
}
await test('blank form sends no invented name or email and keeps notes out of email drafts', async () => {
  let payload;
  const ui = blankUi(async (_url, init) => { payload = JSON.parse(init.body); return { ok: true, json: async () => ({ created: ['AJW-TEST'] }) }; });
  await ui.create();
  equal(payload, { action: 'create', count: 100, maxUses: 1, role: 'artist', label: 'Cards',
    note: 'Optional note', expiresDays: null });
  equal(ui.elements['inv-blank-make'].disabled, false);
  assert(ui.elements['inv-blank-status'].textContent.includes('1 blank invite generated'));
});
await test('invalid blank form values do not send a request', async () => {
  const ui = blankUi(async () => { throw new Error('request should not run'); });
  ui.elements['inv-blank-count'].value = '1.5';
  await ui.create();
  assert(ui.elements['inv-blank-status'].textContent.includes('Choose 1'));
});
await test('a refresh failure after creation does not tell the user creation failed', async () => {
  const ui = blankUi(async () => ({ ok: true, json: async () => ({ created: ['AJW-TEST'] }) }),
    async () => { throw new Error('offline'); });
  await ui.create();
  assert(ui.elements['inv-blank-status'].textContent.includes('codes were created'));
});
await test('an uncertain request is not automatically retried', async () => {
  let calls = 0;
  const ui = blankUi(async () => { calls++; throw new Error('offline'); });
  await ui.create();
  equal(calls, 1);
  assert(ui.elements['inv-blank-status'].textContent.includes('some codes may have been created'));
  equal(ui.elements['inv-blank-make'].disabled, false);
});
await test('note save failures preserve the editable draft and allow retry', async () => {
  const button = { disabled: false }, status = {}, note = { value: 'My unsaved note' };
  const form = { dataset: { invNote: 'AJW-TEST' }, elements: { note },
    querySelector: (s) => s === 'button' ? button : status };
  const rows = [{ code: 'AJW-TEST', note: 'Original' }];
  const save = new Function('fetch', 'inviteRows', uiSource + ';return saveInviteNote;')(
    async () => ({ ok: false, json: async () => ({ error: 'try again' }) }), rows);
  await save({ preventDefault() {}, currentTarget: form });
  equal([note.value, rows[0].note, status.textContent, button.disabled],
    ['My unsaved note', 'Original', 'try again', false]);
});
await test('saving a note keeps it in the list and treats markup as text', async () => {
  const button = { disabled: false }, status = {}, summary = {}, note = { value: '<img src=x>' };
  const form = { dataset: { invNote: 'AJW-TEST' }, elements: { note },
    querySelector: (s) => s === 'button' ? button : status,
    closest: () => ({ querySelector: () => summary }) };
  const rows = [{ code: 'AJW-TEST', note: '' }];
  const save = new Function('fetch', 'inviteRows', uiSource + ';return saveInviteNote;')(
    async () => ({ ok: true, json: async () => ({ code: 'AJW-TEST', note: '<img src=x>' }) }), rows);
  await save({ preventDefault() {}, currentTarget: form });
  equal(rows[0].note, '<img src=x>');
  equal(summary.textContent, 'private note: <img src=x>');
  equal(status.textContent, 'saved');
});

console.log(passed + ' invite-card checks passed');
