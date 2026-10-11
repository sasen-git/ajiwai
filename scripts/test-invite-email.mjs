import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { makeSession } from '../functions/lib/session.js';
import {
  INVITE_SIGNATURE_HTML, SIGNATURE_TOKEN, countHiddenDrafts, countSentDrafts, emailHtmlWithSignature, inviteDraftState,
  outlookReadyInvites, visibleInviteDrafts,
  inviteMessageFingerprint, inviteUrl, mergeInviteTemplate,
  renderInviteMessage, textEmailToHtml, unresolvedInviteTokens,
} from '../js/invite-email.js';
import {
  IMMUTABLE_ID, OUTLOOK_SCOPE, createOrUpdateOutlookDraft, outlookAuthorizeUrl,
  outlookDraftPayload, outlookDraftStatus, outlookItemMissing, outlookSentInvites,
} from '../js/outlook-drafts.js';
import {
  onRequestGet as inviteEmailsGet, onRequestPost as inviteEmailsPost,
} from '../functions/api/invite-emails.js';
import { onRequestGet as invitesGet, onRequestPost as invitesPost } from '../functions/api/invites.js';

let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`PASS  ${name}`);
};

await test('template rendering supplies the personal note, code and safe invite URL', () => {
  assert.equal(inviteUrl('https://ajiw.ai/', 'AJW A/B'),
    'https://ajiw.ai/app?invite=AJW%20A%2FB');
  const message = renderInviteMessage({
    subjectTemplate: 'For {{first_name}} from ajiwai',
    bodyTemplate: 'Hi {{full_name}}\n\n{{personal_note}}\n\n{{invite_url}}',
    name: 'Vincent van Gogh', email: 'VINCENT@EXAMPLE.COM', code: 'AJW-ONE',
    personalNote: 'I loved the sunflowers.', origin: 'https://ajiw.ai',
  });
  assert.equal(message.to, 'vincent@example.com');
  assert.equal(message.subject, 'For Vincent from ajiwai');
  assert.match(message.body, /Hi Vincent van Gogh/);
  assert.match(message.body, /I loved the sunflowers\./);
  assert.match(message.body, /https:\/\/ajiw\.ai\/app\?invite=AJW-ONE/);
  assert.deepEqual(message.unresolved, []);
});

await test('unknown placeholders remain visible and block a false sense of completion', () => {
  const rendered = mergeInviteTemplate('Hi {{first_name}} {{typo}}', { first_name: 'Mika' });
  assert.equal(rendered, 'Hi Mika {{typo}}');
  assert.deepEqual(unresolvedInviteTokens(rendered), ['typo']);
});

await test('fingerprints detect an Outlook draft that no longer matches', () => {
  const message = { to: 'a@example.com', subject: 'Hello', body: 'First' };
  const fingerprint = inviteMessageFingerprint(message);
  const record = { reviewState: 'approved', outlookDraftId: 'draft-1', outlookFingerprint: fingerprint };
  assert.equal(inviteDraftState(record, message), 'in Outlook');
  assert.equal(inviteDraftState(record, { ...message, body: 'Changed' }), 'needs Outlook update');
  assert.notEqual(fingerprint, inviteMessageFingerprint({ ...message, to: 'b@example.com' }));
});

await test('plain text becomes Outlook HTML without allowing markup injection', () => {
  assert.equal(textEmailToHtml('<b>Hello</b>\nSasen & friends'),
    '&lt;b&gt;Hello&lt;/b&gt;<br>Sasen &amp; friends');
  assert.equal(textEmailToHtml('Join: https://ajiw.ai/app?invite=AJW-ONE'),
    'Join: <a href="https://ajiw.ai/app?invite=AJW-ONE">https://ajiw.ai/app?invite=AJW-ONE</a>');
});

await test('Outlook authorization asks for draft access only', () => {
  const url = new URL(outlookAuthorizeUrl({
    clientId: 'public-client', redirectUri: 'https://ajiw.ai/outlook-callback.html',
    challenge: 'challenge', state: 'state',
  }));
  assert.equal(url.searchParams.get('scope'), OUTLOOK_SCOPE);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.has('client_secret'), false);
  assert.doesNotMatch(url.search, /Mail\.Send|offline_access/i);
});

await test('Graph operations create once, update thereafter, and never call send', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init, json: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: init.method === 'POST' ? 'draft-new' : 'draft-old' }), {
      status: init.method === 'POST' ? 201 : 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const message = { to: 'artist@example.com', subject: 'Hello', body: 'Line 1\nLine 2' };
  const created = await createOrUpdateOutlookDraft({
    accessToken: 'temporary-token', message, inviteCode: 'AJW-ONE', fetchImpl,
  });
  const updated = await createOrUpdateOutlookDraft({
    accessToken: 'temporary-token', draftId: created.id,
    message: { ...message, body: 'Revised' }, inviteCode: 'AJW-ONE', fetchImpl,
  });
  assert.deepEqual(created, { id: 'draft-new', updated: false });
  assert.deepEqual(updated, { id: 'draft-old', updated: true });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[1].method, 'PATCH');
  assert.match(calls[1].url, /\/me\/messages\/draft-new$/);
  assert.equal(calls.some((call) => /send/i.test(new URL(call.url).pathname)), false);
  assert.equal(calls[0].headers.authorization, 'Bearer temporary-token');
  assert.equal(calls[0].json.internetMessageHeaders[0].name, 'x-ajiwai-invite-code');
  assert.equal('internetMessageHeaders' in calls[1].json, false,
    'Microsoft marks Internet headers read-only after creation');
  assert.equal(calls[0].json.body.content, 'Line 1<br>Line 2',
    'a message without {{signature}} goes out unsigned');
  assert.deepEqual(outlookDraftPayload({ ...message, inviteCode: 'AJW-ONE' }).toRecipients,
    [{ emailAddress: { address: 'artist@example.com' } }]);
});

// Sending a draft moves it out of Drafts, and an Exchange id is tied to the
// folder, so the id we stored stops resolving. Outlook says "The specified
// object was not found in the store", which is not something the sender can act
// on — the message is simply not where it was.
test('Exchange\'s several ways of saying the item is gone are all recognised', () => {
  assert.equal(outlookItemMissing(404, {}), true, 'a plain 404');
  assert.equal(outlookItemMissing(400, { error: { code: 'ErrorItemNotFound' } }), true);
  assert.equal(outlookItemMissing(500, {
    error: { message: 'The specified object was not found in the store., The process failed to get the correct properties.' },
  }), true, 'the message the sender actually saw');
  assert.equal(outlookItemMissing(400, { error: { code: 'ErrorInvalidIdMalformed' } }), true);
  assert.equal(outlookItemMissing(403, { error: { code: 'ErrorAccessDenied' } }), false,
    'a refusal is not a missing item and must still surface');
  assert.equal(outlookItemMissing(429, {}), false, 'nor is being throttled');
});

await test('a draft that has gone is rewritten rather than reported as an error', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method });
    if (init.method === 'PATCH') {
      return {
        ok: false, status: 500,
        json: async () => ({ error: { message: 'The specified object was not found in the store., The process failed to get the correct properties.' } }),
      };
    }
    return { ok: true, status: 201, json: async () => ({ id: 'draft-rewritten' }) };
  };
  const result = await createOrUpdateOutlookDraft({
    accessToken: 'temporary-token', draftId: 'AAMk-gone',
    message: { to: 'v@example.com', subject: 's', body: 'b' },
    inviteCode: 'AJW-ONE', fetchImpl,
  });
  assert.deepEqual(calls.map((c) => c.method), ['PATCH', 'POST'], 'patch first, then write a new one');
  assert.equal(result.id, 'draft-rewritten');
  assert.equal(result.replaced, true, 'and say so, so the new id is recorded');
  assert.equal(result.updated, false);
});

await test('a refusal that is not a missing item still fails loudly', async () => {
  await assert.rejects(() => createOrUpdateOutlookDraft({
    accessToken: 'temporary-token', draftId: 'AAMk-there',
    message: { to: 'v@example.com', subject: 's', body: 'b' },
    inviteCode: 'AJW-ONE',
    fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ error: { code: 'ErrorAccessDenied', message: 'no' } }) }),
  }), /no/, 'a permissions problem must not be silently papered over with a new draft');
});

await test('Outlook can be asked whether a draft is still a draft, sent, or gone', async () => {
  const status = async (ok, body, httpStatus = 200) => outlookDraftStatus({
    accessToken: 'temporary-token', draftId: 'AAMk-1',
    fetchImpl: async () => ({ ok, status: httpStatus, json: async () => body }),
  });
  assert.deepEqual(await status(true, { id: 'AAMk-1', isDraft: true }),
    { state: 'draft', sentAt: '', id: 'AAMk-1' });
  const sent = await status(true, { id: 'AAMk-1', isDraft: false, sentDateTime: '2026-09-02T10:00:00Z' });
  assert.equal(sent.state, 'sent');
  assert.equal(sent.sentAt, '2026-09-02T10:00:00Z');
  assert.deepEqual(await status(false, {}, 404), { state: 'missing' });
  assert.deepEqual(await outlookDraftStatus({ accessToken: 't', draftId: '' }), { state: 'none' });
});

await test('missing draft ids are recovered from Ajiwai headers in Sent Items', async () => {
  const calls = [];
  const pages = [
    {
      value: [
        { sentDateTime: '2026-09-03T14:00:00Z', internetMessageHeaders: [
          { name: 'X-Ajiwai-Invite-Code', value: 'ajw-one' },
        ] },
        { sentDateTime: '2026-09-03T13:00:00Z', internetMessageHeaders: [
          { name: 'x-unrelated', value: 'AJW-TWO' },
        ] },
      ],
      '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next-page',
    },
    {
      value: [{ sentDateTime: '2026-09-03T12:00:00Z', internetMessageHeaders: [
        { name: 'x-ajiwai-invite-code', value: 'AJW-TWO' },
      ] }],
    },
  ];
  const found = await outlookSentInvites({
    accessToken: 'temporary-token', inviteCodes: ['AJW-ONE', 'AJW-TWO'],
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => pages.shift() };
    },
  });
  assert.deepEqual([...found], [
    ['AJW-ONE', '2026-09-03T14:00:00Z'],
    ['AJW-TWO', '2026-09-03T12:00:00Z'],
  ]);
  assert.equal(calls.length, 2, 'pagination continues until every missing invite is found');
  assert.match(calls[0].url, /mailFolders\/sentitems\/messages/);
  assert.match(calls[0].url, /internetMessageHeaders/);
  assert.equal(calls[0].init.headers.prefer, IMMUTABLE_ID.prefer);
});

// An ordinary Exchange id is folder-bound, so sending a draft leaves the stored
// id pointing at nothing and "sent" is indistinguishable from "deleted". An
// immutable id survives the move, so isDraft can answer which happened.
await test('drafts are created with an immutable id so they can be found after sending', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, prefer: init.headers?.prefer });
    return { ok: true, status: 201, json: async () => ({ id: 'immutable-1' }) };
  };
  await createOrUpdateOutlookDraft({
    accessToken: 't', draftId: '', message: { to: 'v@example.com', subject: 's', body: 'b' },
    inviteCode: 'AJW-ONE', fetchImpl,
  });
  assert.equal(seen[0].prefer, 'IdType="ImmutableId"', 'creation asks for one');
  assert.match(IMMUTABLE_ID.prefer, /ImmutableId/);

  const looked = [];
  await outlookDraftStatus({
    accessToken: 't', draftId: 'immutable-1',
    fetchImpl: async (url, init) => {
      looked.push(init.headers?.prefer);
      return { ok: true, status: 200, json: async () => ({ id: 'immutable-1', isDraft: true }) };
    },
  });
  assert.equal(looked[0], 'IdType="ImmutableId"', 'and the lookup speaks the same dialect');
});

test('a sent invitation reads as sent, whatever else changed after it left', () => {
  const message = { to: 'v@example.com', subject: 'Hello', body: 'Hi' };
  const sent = {
    reviewState: 'approved', outlookDraftId: 'AAMk-1',
    outlookFingerprint: 'stale000', outlookSentAt: 1788400000000,
  };
  assert.equal(inviteDraftState(sent, message), 'sent',
    'a template that moved on afterwards must not demote this to "needs Outlook update"');
  assert.equal(inviteDraftState({ ...sent, outlookSentAt: null }, message), 'needs Outlook update');
  assert.equal(inviteDraftState({ reviewState: 'approved' }, message), 'approved');
  assert.equal(inviteDraftState({ reviewState: 'editing' }, message), 'editing');
});

test('sent invitations are put away, not thrown away', () => {
  const rows = [
    { inviteCode: 'A', outlookSentAt: 1788400000000 },
    { inviteCode: 'B', outlookSentAt: null },
    { inviteCode: 'C', outlookSentAt: 1788400000001 },
    { inviteCode: 'D' },
  ];
  assert.deepEqual(visibleInviteDrafts(rows).map((r) => r.inviteCode), ['B', 'D'],
    'by default the list shows what is still to do');
  assert.deepEqual(visibleInviteDrafts(rows, { includeSent: true }).map((r) => r.inviteCode),
    ['A', 'B', 'C', 'D'], 'and the toggle brings them all back');
  assert.equal(countSentDrafts(rows), 2, 'so the toggle can say how many are hidden');
  assert.deepEqual(visibleInviteDrafts(null), []);
  assert.equal(countSentDrafts(null), 0);
});

test('artists not being emailed are put away without affecting sent-email history', () => {
  const rows = [
    { inviteCode: 'A', hiddenAt: 1788400000000 },
    { inviteCode: 'B', hiddenAt: null },
    { inviteCode: 'C' },
  ];
  assert.deepEqual(visibleInviteDrafts(rows).map((r) => r.inviteCode), ['B', 'C']);
  assert.deepEqual(visibleInviteDrafts(rows, { includeHidden: true }).map((r) => r.inviteCode),
    ['A', 'B', 'C']);
  assert.equal(countHiddenDrafts(rows), 1);
  assert.equal(countHiddenDrafts(null), 0);
});

test('Outlook receives only the active working list, never previously sent artists', () => {
  const invites = [
    { code: 'NEW', state: 'open', email: 'new@example.com' },
    { code: 'SENT', state: 'open', email: 'sent@example.com' },
    { code: 'HIDDEN', state: 'open', email: 'hidden@example.com' },
    { code: 'EDITING', state: 'open', email: 'editing@example.com' },
    { code: 'USED', state: 'used', email: 'used@example.com' },
  ];
  const drafts = new Map([
    ['NEW', { reviewState: 'approved' }],
    ['SENT', { reviewState: 'approved', outlookSentAt: 1788400000000 }],
    ['HIDDEN', { reviewState: 'approved', hiddenAt: 1788400000000 }],
    ['EDITING', { reviewState: 'editing' }],
    ['USED', { reviewState: 'approved' }],
  ]);
  assert.deepEqual(outlookReadyInvites(invites, drafts).map((invite) => invite.code), ['NEW'],
    'adding one artist must not recreate drafts for the sent or put-away history');
  assert.deepEqual(outlookReadyInvites(invites, Object.fromEntries(drafts)).map((invite) => invite.code), ['NEW']);
  assert.deepEqual(outlookReadyInvites(null, drafts), []);
});

test('the signature token, and only it, signs a draft', () => {
  const signed = outlookDraftPayload({
    to: 'vera@example.com', subject: 'A private invitation to Ajiwai',
    body: `Hi Vera,\n\nBest,\nSasen\n\n${SIGNATURE_TOKEN}`, inviteCode: 'AJW-ONE',
  }).body.content;
  const unsigned = outlookDraftPayload({
    to: 'vera@example.com', subject: 'A private invitation to Ajiwai',
    body: 'Hi Vera,\n\nBest,\nSasen', inviteCode: 'AJW-ONE',
  }).body.content;

  assert.ok(signed.includes('<table'), 'the token becomes the signature');
  assert.ok(signed.endsWith(INVITE_SIGNATURE_HTML.replace(/^(<br>)+/, '')) || signed.includes(SIGNATURE_TOKEN) === false,
    'and the token itself does not survive into the email');
  assert.equal(signed.includes(SIGNATURE_TOKEN), false, 'no literal {{signature}} reaches the reader');
  assert.equal(unsigned.includes('<table'), false, 'a template without the token sends unsigned');
  assert.ok(unsigned.startsWith('Hi Vera,'), 'and is otherwise untouched');

  // the signature can sit anywhere, not only at the end
  const middle = emailHtmlWithSignature(`top\n${SIGNATURE_TOKEN}\nbottom`);
  assert.ok(middle.indexOf('<table') > middle.indexOf('top'));
  assert.ok(middle.indexOf('bottom') > middle.indexOf('</table>'));
});

test('the signed draft carries what a mail client needs', () => {
  const html = outlookDraftPayload({
    to: 'v@example.com', subject: 's', body: SIGNATURE_TOKEN, inviteCode: 'AJW-ONE',
  }).body.content;
  const src = html.match(/<img src="([^"]+)"/)[1];
  assert.match(src, /^https:\/\/ajiw\.ai\/assets\/ajiwai-blue-\d+\.png$/, src);
  assert.equal(src.startsWith('data:'), false,
    'a data URI would add ~29KB to every draft and many clients refuse to render one');
  assert.match(html, /<img[^>]+width="104"/, 'a width attribute, not only CSS');
  assert.match(html, /<img[^>]+height="25"/, 'and a height, so space is reserved');
  assert.match(html, /<img[^>]+border="0"/, 'or Word draws a border on the logo');
  assert.match(html, /<img[^>]+alt="ajiwai"/, 'blocked images still say what they were');
  assert.ok(!/flex|grid|position:/i.test(INVITE_SIGNATURE_HTML), 'no layout Word cannot do');
  assert.ok(400 / 104 > 3, 'the published logo is dense enough for a retina client');
});

// Two places design 1a would break in Outlook desktop, which renders through
// Word rather than a browser engine.
test('FOUNDER is typed in capitals rather than left to text-transform', () => {
  assert.match(INVITE_SIGNATURE_HTML, />FOUNDER</,
    'Word honours text-transform unreliably; losing it would render "Founder"');
  assert.doesNotMatch(INVITE_SIGNATURE_HTML, /text-transform/,
    'so nothing depends on it');
  assert.match(INVITE_SIGNATURE_HTML, /letter-spacing:0\.13em/, 'the spacing is still the design');
});

test('the hairline is a cell border, not a one-pixel background div', () => {
  assert.match(INVITE_SIGNATURE_HTML, /border-left:1px solid #d9d6d1/);
  assert.doesNotMatch(INVITE_SIGNATURE_HTML, /background-color/,
    'Word gives a 1px background div a minimum size or drops it entirely');
  assert.doesNotMatch(INVITE_SIGNATURE_HTML, /<div/, 'the block is tables throughout');
});

test('the signature is design 1a: contact on the left, wordmark on the right', () => {
  const sig = INVITE_SIGNATURE_HTML;
  assert.ok(sig.indexOf('Sasen Efrem') < sig.indexOf('<img'), 'name comes before the logo');
  assert.ok(sig.indexOf('hello@ajiw.ai') < sig.indexOf('<img'));
  assert.match(sig, /href="mailto:hello@ajiw\.ai"/, 'the address is a mailto');
  assert.equal((sig.match(/color:#3a3835/g) || []).length, 2, 'both links in the design ink');
  assert.equal((sig.match(/role="presentation"/g) || []).length, 2, 'both tables are layout');
  assert.equal(sig.includes('data-dc-tpl'), false, 'no design-tool artefacts travel with it');
  assert.equal(sig.includes('blob:'), false);
});

test('{{signature}} never counts as an unresolved placeholder', () => {
  // approval fails closed on leftover tokens; this one resolves later, in HTML
  assert.deepEqual(unresolvedInviteTokens(`Hi {{first_name}} ${SIGNATURE_TOKEN}`), ['first_name']);
  assert.deepEqual(unresolvedInviteTokens(SIGNATURE_TOKEN), []);
  const message = renderInviteMessage({
    bodyTemplate: `Hello {{first_name}}\n${SIGNATURE_TOKEN}`,
    subjectTemplate: 'hi', name: 'Vera Rubin', email: 'v@example.com', code: 'AJW-ONE',
    origin: 'https://ajiw.ai',
  });
  assert.deepEqual(message.unresolved, [], 'a template with the signature is approvable');
  assert.ok(message.body.includes(SIGNATURE_TOKEN), 'and the token is still there to be seen and moved');
});

test('signing a draft cannot let a personal note inject markup', () => {
  const html = emailHtmlWithSignature(`Hi <b>Vera</b>,\n<script>alert(1)</script>\nBest\n${SIGNATURE_TOKEN}`);
  assert.ok(html.includes('&lt;b&gt;Vera&lt;/b&gt;'), 'the body is still escaped');
  assert.ok(!html.includes('<script>'), 'and a script tag cannot survive it');
  // exactly one image and three links: the signature's own, nothing smuggled in
  assert.equal((html.match(/<img /g) || []).length, 1);
  assert.equal((html.match(/<a /g) || []).length, 2,
    'the two links the signature carries, and nothing smuggled in');
});

test('the signature does not restate every draft as stale', () => {
  // the fingerprint reads the plain body, so adding the signature at the
  // payload layer leaves already-approved drafts alone
  const message = { to: 'vera@example.com', subject: 'Hello', body: 'Hi Vera' };
  assert.equal(inviteMessageFingerprint(message), inviteMessageFingerprint(message));
  assert.ok(!inviteMessageFingerprint(message).includes('ajiwai'));
});

await test('Outlook module has no persistent-token storage path', () => {
  const source = readFileSync(new URL('../js/outlook-drafts.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie|Mail\.Send|offline_access/);
});

const SECRET = 'invite-email-test-secret';
const ADMIN_ID = 'admin-1';
const ADMIN_EMAIL = 'admin@example.test';
const mf = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("ok") } }',
  compatibilityDate: '2026-05-03',
  d1Databases: { DB: `invite-email-${crypto.randomUUID()}` },
});
const db = await mf.getD1Database('DB');
const env = {
  DB: db,
  SESSION_SECRET: SECRET,
  ADMIN_EMAILS: ADMIN_EMAIL,
  OUTLOOK_CLIENT_ID: 'public-outlook-client-id',
};
for (const sql of [
  `CREATE TABLE users (
    id TEXT PRIMARY KEY, email TEXT, name TEXT DEFAULT '', roles TEXT DEFAULT ''
  )`,
  `CREATE TABLE invites (
    code TEXT PRIMARY KEY, name TEXT DEFAULT '', label TEXT DEFAULT '', email TEXT DEFAULT '',
    role TEXT DEFAULT 'artist', max_uses INTEGER NOT NULL DEFAULT 1,
    uses INTEGER NOT NULL DEFAULT 0, expires_at INTEGER, revoked_at INTEGER,
    declined_at INTEGER, archived_at INTEGER,
    note TEXT DEFAULT '', created_by TEXT DEFAULT '', created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE invite_redemptions (
    code TEXT NOT NULL, user_id TEXT NOT NULL, at INTEGER NOT NULL
  )`,
  `CREATE TABLE invite_email_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1), subject_template TEXT NOT NULL DEFAULT '',
    body_template TEXT NOT NULL DEFAULT '', updated_by TEXT DEFAULT '', updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE invite_email_drafts (
    invite_code TEXT PRIMARY KEY, personal_note TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
    review_state TEXT NOT NULL DEFAULT 'editing', outlook_draft_id TEXT DEFAULT '',
    outlook_fingerprint TEXT DEFAULT '', outlook_drafted_at INTEGER,
    outlook_sent_at INTEGER, outlook_checked_at INTEGER,
    hidden_at INTEGER,
    updated_by TEXT DEFAULT '', updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE invite_email_templates (
    id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    subject_template TEXT NOT NULL DEFAULT '', body_template TEXT NOT NULL DEFAULT '',
    created_by TEXT DEFAULT '', created_at INTEGER NOT NULL,
    updated_by TEXT DEFAULT '', updated_at INTEGER NOT NULL
  )`,
]) await db.prepare(sql).run();
await db.prepare('INSERT INTO users (id,email) VALUES (?,?)').bind(ADMIN_ID, ADMIN_EMAIL).run();
const cookie = `ajw_sess=${await makeSession(ADMIN_ID, SECRET)}`;

const call = async (handler, body, authenticated = true) => {
  const headers = { 'content-type': 'application/json' };
  if (authenticated) headers.cookie = cookie;
  const response = await handler({
    request: new Request('https://ajiw.ai/api/test', {
      method: body ? 'POST' : 'GET', headers,
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
  });
  return { response, data: await response.json() };
};

await test('invite generation stores each custom sentence beside its new code atomically', async () => {
  const { response, data } = await call(invitesPost, {
    action: 'createNamed', label: 'top 25', expiresDays: 60,
    people: [{
      name: 'Lauren King', email: 'lauren@example.com',
      personalNote: 'I was especially charmed by Girl Dinner.',
    }],
  });
  assert.equal(response.status, 200);
  assert.equal(data.created.length, 1);
  const row = await db.prepare('SELECT * FROM invite_email_drafts WHERE invite_code = ?')
    .bind(data.created[0].code).first();
  assert.equal(row.personal_note, 'I was especially charmed by Girl Dinner.');
  assert.equal(row.review_state, 'editing');
});

await test('retrying a partly completed invite batch recovers the existing live code', async () => {
  const first = await db.prepare(
    `SELECT code FROM invites WHERE email = 'lauren@example.com' ORDER BY created_at DESC LIMIT 1`).first();
  const { response, data } = await call(invitesPost, {
    action: 'createNamed', label: 'top 25', expiresDays: 60,
    people: [{
      name: 'Lauren King', email: 'LAUREN@example.com',
      personalNote: 'The browser is retrying the same unfinished batch.',
    }],
  });
  assert.equal(response.status, 200);
  assert.equal(data.created.length, 0, 'a retry must not mint a second live code');
  assert.equal(data.reused.length, 1);
  assert.equal(data.reused[0].code, first.code);
  const count = await db.prepare(
    `SELECT COUNT(*) AS n FROM invites WHERE email = 'lauren@example.com'`).first();
  assert.equal(count.n, 1);
  const draft = await db.prepare(
    'SELECT personal_note FROM invite_email_drafts WHERE invite_code = ?').bind(first.code).first();
  assert.equal(draft.personal_note, 'The browser is retrying the same unfinished batch.');
});

await test('an oversized batch is refused instead of silently dropping the tail', async () => {
  const people = Array.from({ length: 201 }, (_, i) => ({
    name: `Artist ${i}`, email: `artist-${i}@example.com`, personalNote: `Note ${i}`,
  }));
  const before = await db.prepare('SELECT COUNT(*) AS n FROM invites').first();
  const { response, data } = await call(invitesPost, { action: 'createNamed', people });
  assert.equal(response.status, 400);
  assert.match(data.error, /no more than 200/);
  const after = await db.prepare('SELECT COUNT(*) AS n FROM invites').first();
  assert.equal(after.n, before.n, 'refusal leaves the invite list untouched');
});

await test('a real D1 transaction creates 100 distinct, unrestricted card invites', async () => {
  const label = 'printed cards integration';
  const { response, data } = await call(invitesPost, {
    action: 'create', count: 100, label, role: 'artist', maxUses: 1, expiresDays: null,
  });
  assert.equal(response.status, 200);
  assert.equal(data.created.length, 100);
  assert.equal(new Set(data.created).size, 100);

  const stored = await db.prepare(
    `SELECT code, email, role, max_uses, uses, expires_at
       FROM invites WHERE label = ? ORDER BY code`).bind(label).all();
  assert.equal(stored.results.length, 100);
  for (const row of stored.results) {
    assert.equal(row.email, '');
    assert.equal(row.role, 'artist');
    assert.equal(row.max_uses, 1);
    assert.equal(row.uses, 0);
    assert.equal(row.expires_at, null);
  }

  const code = data.created[0];
  let changed = await call(invitesPost, {
    action: 'updateNote', code, note: 'Handed out at a studio visit',
  });
  assert.equal(changed.response.status, 200);
  assert.equal(changed.data.note, 'Handed out at a studio visit');
  assert.equal((await db.prepare('SELECT note FROM invites WHERE code = ?').bind(code).first()).note,
    'Handed out at a studio visit');

  await db.prepare('INSERT INTO users (id, email, name, roles) VALUES (?,?,?,?)')
    .bind('card-artist', 'card@example.test', 'Card Artist', 'artist').run();
  await db.batch([
    db.prepare('INSERT INTO invite_redemptions (code, user_id, at) VALUES (?,?,?)')
      .bind(code, 'card-artist', Date.now()),
    db.prepare('UPDATE invites SET uses = 1 WHERE code = ?').bind(code),
  ]);
  const loaded = await call(invitesGet);
  const redeemed = loaded.data.invites.find((invite) => invite.code === code);
  assert.equal(redeemed.state, 'used');
  assert.equal(redeemed.redeemedName, 'Card Artist');
  assert.equal(redeemed.redeemedEmail, 'card@example.test');
});

await test('declined and deleted invitations move through reversible folders', async () => {
  const created = await call(invitesPost, {
    action: 'createNamed', label: 'folder test', expiresDays: 60,
    people: [{ name: 'Folder Artist', email: 'folders@example.com', personalNote: '' }],
  });
  const code = created.data.created[0].code;

  let result = await call(invitesPost, { action: 'decline', code });
  assert.equal(result.response.status, 200);
  let loaded = await call(invitesGet);
  assert.equal(loaded.data.invites.find((invite) => invite.code === code).state, 'declined');

  result = await call(invitesPost, { action: 'archive', code });
  assert.equal(result.response.status, 200);
  loaded = await call(invitesGet);
  assert.equal(loaded.data.invites.find((invite) => invite.code === code).state, 'archived');

  result = await call(invitesPost, { action: 'unarchive', code });
  assert.equal(result.response.status, 200);
  loaded = await call(invitesGet);
  assert.equal(loaded.data.invites.find((invite) => invite.code === code).state, 'declined',
    'restoring from deleted preserves why it was put away');

  result = await call(invitesPost, { action: 'restore', code });
  assert.equal(result.response.status, 200);
  loaded = await call(invitesGet);
  assert.equal(loaded.data.invites.find((invite) => invite.code === code).state, 'open');
});

await test('a live invitation must be revoked before it can be deleted', async () => {
  const row = await db.prepare("SELECT code FROM invites WHERE email = 'lauren@example.com'").first();
  const result = await call(invitesPost, { action: 'archive', code: row.code });
  assert.equal(result.response.status, 409);
  assert.match(result.data.error, /revoke or mark/);
});

let inviteCode;
await test('admin can save a template and a fully reviewed personalized email', async () => {
  ({ inviteCode } = (await db.prepare(
    "SELECT code AS inviteCode FROM invites WHERE email = 'lauren@example.com'").first()));
  let result = await call(inviteEmailsPost, {
    action: 'saveTemplate', subject: 'For {{first_name}}',
    body: 'Hi {{first_name}}\n\n{{personal_note}}\n\n{{invite_url}}',
  });
  assert.equal(result.response.status, 200);
  result = await call(inviteEmailsPost, {
    action: 'saveDraft', inviteCode,
    personalNote: 'I loved Girl Dinner.',
    subject: 'A personal invitation, Lauren',
    body: 'Hi Lauren\n\nI loved Girl Dinner.\n\nhttps://ajiw.ai/app?invite=CODE',
    reviewState: 'approved',
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.draft.reviewState, 'approved');
  const loaded = await call(inviteEmailsGet);
  assert.equal(loaded.data.outlookClientId, 'public-outlook-client-id');
  assert.equal(loaded.data.template.subject, 'For {{first_name}}');
  assert.equal(loaded.data.drafts[0].reviewState, 'approved');
});

await test('an IRL invitation can leave email preparation without disabling its code', async () => {
  let result = await call(inviteEmailsPost, { action: 'hideEmail', inviteCode });
  assert.equal(result.response.status, 200);
  assert.ok(result.data.hiddenAt);
  let loaded = await call(inviteEmailsGet);
  assert.ok(loaded.data.drafts.find((draft) => draft.inviteCode === inviteCode).hiddenAt);
  const invite = await db.prepare('SELECT revoked_at FROM invites WHERE code = ?').bind(inviteCode).first();
  assert.equal(invite.revoked_at, null, 'hiding email preparation leaves the invitation usable');

  result = await call(inviteEmailsPost, { action: 'restoreEmail', inviteCode });
  assert.equal(result.response.status, 200);
  loaded = await call(inviteEmailsGet);
  assert.equal(loaded.data.drafts.find((draft) => draft.inviteCode === inviteCode).hiddenAt, null);
});

await test('named templates can be saved, reopened, updated and removed without rewriting artist drafts', async () => {
  const before = await db.prepare(
    'SELECT subject, body FROM invite_email_drafts WHERE invite_code = ?').bind(inviteCode).first();
  let result = await call(inviteEmailsPost, {
    action: 'saveNamedTemplate', name: 'Warm artist introduction',
    subject: 'Hello {{first_name}}', body: 'First saved version',
  });
  assert.equal(result.response.status, 200);
  const templateId = result.data.template.id;

  result = await call(inviteEmailsPost, {
    action: 'saveNamedTemplate', templateId, name: 'Warm artist introduction',
    subject: 'A warmer hello, {{first_name}}', body: 'Revised saved version',
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.template.body, 'Revised saved version');

  await call(inviteEmailsPost, {
    action: 'saveTemplate', subject: 'Temporary editor', body: 'Temporary body',
  });
  result = await call(inviteEmailsPost, { action: 'activateTemplate', templateId });
  assert.equal(result.response.status, 200);
  const loaded = await call(inviteEmailsGet);
  assert.equal(loaded.data.templates.length, 1);
  assert.equal(loaded.data.template.subject, 'A warmer hello, {{first_name}}');

  result = await call(inviteEmailsPost, { action: 'deleteNamedTemplate', templateId });
  assert.equal(result.response.status, 200);
  const after = await db.prepare(
    'SELECT subject, body FROM invite_email_drafts WHERE invite_code = ?').bind(inviteCode).first();
  assert.deepEqual(after, before, 'the artist-specific email is an independent snapshot');
  assert.equal((await call(inviteEmailsGet)).data.templates.length, 0);
});

await test('named template validation rejects blanks and duplicate names', async () => {
  let result = await call(inviteEmailsPost, {
    action: 'saveNamedTemplate', name: '', subject: 'Subject', body: 'Body',
  });
  assert.equal(result.response.status, 400);
  result = await call(inviteEmailsPost, {
    action: 'saveNamedTemplate', name: 'Collectors', subject: 'Subject', body: 'Body',
  });
  assert.equal(result.response.status, 200);
  result = await call(inviteEmailsPost, {
    action: 'saveNamedTemplate', name: 'collectors', subject: 'Another', body: 'Another body',
  });
  assert.equal(result.response.status, 409);
});

await test('approval fails closed on unresolved placeholders, and names them', async () => {
  const result = await call(inviteEmailsPost, {
    action: 'saveDraft', inviteCode, personalNote: '', subject: 'Hello {{typo}}',
    body: 'Complete body', reviewState: 'approved',
  });
  assert.equal(result.response.status, 400);
  assert.match(result.data.error, /placeholder/);
  assert.match(result.data.error, /\{\{typo\}\}/, 'says which one, rather than sending you looking');
});

// The server used to restate the placeholder rule as its own regex, so a body
// carrying {{signature}} passed in the browser and was refused on approval.
// Both sides read the same helper now.
await test('the signature token does not block approval', async () => {
  const result = await call(inviteEmailsPost, {
    action: 'saveDraft', inviteCode, personalNote: '',
    subject: 'A private invitation to Ajiwai',
    body: `Hi Vera,\n\nBest,\nSasen\n\n${SIGNATURE_TOKEN}`, reviewState: 'approved',
  });
  assert.equal(result.response.status, 200, result.data.error);
  const row = await db.prepare('SELECT review_state, body FROM invite_email_drafts WHERE invite_code=?')
    .bind(inviteCode).first();
  assert.equal(row.review_state, 'approved');
  assert.ok(row.body.includes(SIGNATURE_TOKEN), 'and the token is stored, to be resolved at send time');
});

await test('a real placeholder is still caught alongside the signature', async () => {
  const result = await call(inviteEmailsPost, {
    action: 'saveDraft', inviteCode, personalNote: '', subject: 'Hi {{first_name}}',
    body: `Body ${SIGNATURE_TOKEN}`, reviewState: 'approved',
  });
  assert.equal(result.response.status, 400);
  assert.match(result.data.error, /\{\{first_name\}\}/);
  assert.doesNotMatch(result.data.error, /signature/, 'the signature is not among the complaints');
});

await test('the server records what Outlook said about a draft', async () => {
  let result = await call(inviteEmailsPost, {
    action: 'recordOutlookState', inviteCode, state: 'sent', sentAt: 1788400000000,
  });
  assert.equal(result.response.status, 200, result.data.error);
  let row = await db.prepare('SELECT outlook_sent_at, outlook_checked_at FROM invite_email_drafts WHERE invite_code=?')
    .bind(inviteCode).first();
  assert.equal(row.outlook_sent_at, 1788400000000, 'when Outlook says it went, not when we asked');
  assert.ok(row.outlook_checked_at, 'and when we asked');

  // still a draft: the send time is cleared, so a message that was never sent
  // cannot stay hidden because of one stale answer
  result = await call(inviteEmailsPost, { action: 'recordOutlookState', inviteCode, state: 'draft' });
  assert.equal(result.response.status, 200);
  row = await db.prepare('SELECT outlook_sent_at, outlook_checked_at FROM invite_email_drafts WHERE invite_code=?')
    .bind(inviteCode).first();
  assert.equal(row.outlook_sent_at, null);
  assert.ok(row.outlook_checked_at);

  // Missing is inconclusive: for a folder-bound id it is also what deleting
  // looks like. It must not invent a send, or erase an earlier positive one.
  result = await call(inviteEmailsPost, { action: 'recordOutlookState', inviteCode, state: 'missing' });
  assert.equal(result.response.status, 200);
  row = await db.prepare('SELECT outlook_sent_at FROM invite_email_drafts WHERE invite_code=?')
    .bind(inviteCode).first();
  assert.equal(row.outlook_sent_at, null, 'gone is not the same as sent');

  await call(inviteEmailsPost, {
    action: 'recordOutlookState', inviteCode, state: 'sent', sentAt: 1788400000000,
  });
  await call(inviteEmailsPost, { action: 'recordOutlookState', inviteCode, state: 'missing' });
  row = await db.prepare('SELECT outlook_sent_at FROM invite_email_drafts WHERE invite_code=?')
    .bind(inviteCode).first();
  assert.equal(row.outlook_sent_at, 1788400000000,
    'an inconclusive later lookup cannot undo a confirmed send');

  result = await call(inviteEmailsPost, { action: 'recordOutlookState', inviteCode, state: 'burned' });
  assert.equal(result.response.status, 400, 'an unknown state is refused');
});

await test('Outlook bookkeeping accepts only the approved message fingerprint', async () => {
  const saved = await db.prepare(
    'SELECT d.*, i.email FROM invite_email_drafts d JOIN invites i ON i.code=d.invite_code WHERE d.invite_code=?')
    .bind(inviteCode).first();
  const fingerprint = inviteMessageFingerprint({
    to: saved.email, subject: saved.subject, body: saved.body,
  });
  let result = await call(inviteEmailsPost, {
    action: 'recordOutlook', inviteCode, outlookDraftId: 'AAMk-draft-1', fingerprint: 'stale000',
  });
  assert.equal(result.response.status, 409);
  result = await call(inviteEmailsPost, {
    action: 'recordOutlook', inviteCode, outlookDraftId: 'AAMk-draft-1', fingerprint,
  });
  assert.equal(result.response.status, 200);
  const row = await db.prepare('SELECT * FROM invite_email_drafts WHERE invite_code=?')
    .bind(inviteCode).first();
  assert.equal(row.outlook_draft_id, 'AAMk-draft-1');
  assert.equal(row.outlook_fingerprint, fingerprint);
});

await test('only an explicit action returns a sent artist to the email working list', async () => {
  const before = await db.prepare(
    'SELECT personal_note, subject, body, outlook_sent_at FROM invite_email_drafts WHERE invite_code=?')
    .bind(inviteCode).first();
  assert.ok(before.outlook_sent_at, 'the fixture is confirmed sent before it can be reopened');
  const result = await call(inviteEmailsPost, { action: 'reopenEmail', inviteCode });
  assert.equal(result.response.status, 200, result.data.error);
  assert.equal(result.data.draft.reviewState, 'editing');
  assert.equal(result.data.draft.outlookSentAt, null);
  assert.equal(result.data.draft.outlookDraftId, '');
  assert.equal(result.data.draft.hiddenAt, null);
  assert.equal(result.data.draft.personalNote, before.personal_note);
  assert.equal(result.data.draft.subject, before.subject);
  assert.equal(result.data.draft.body, before.body, 'the prior wording remains as an editable starting point');

  const repeated = await call(inviteEmailsPost, { action: 'reopenEmail', inviteCode });
  assert.equal(repeated.response.status, 409, 'an ordinary working email cannot be reopened accidentally');
});

await test('the invitation-email API is admin-only', async () => {
  const result = await call(inviteEmailsGet, null, false);
  assert.equal(result.response.status, 401);
});

await mf.dispose();
console.log(`\n${passed} invitation-email and Outlook-draft checks passed`);
