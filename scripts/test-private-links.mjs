// Run with Node 22.13+ from the repository root.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { makeSession } from '../functions/lib/session.js';
import { onRequest } from '../functions/api/private-links.js';
import { serve } from '../functions/lib/private-link.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync('db/migrations/schema_v47.sql', 'utf8'));
db.exec("CREATE TABLE users(id TEXT, email TEXT); INSERT INTO users VALUES ('1','owner@example.org')");
const env = {
  SESSION_SECRET: crypto.randomUUID(), ADMIN_EMAILS: 'owner@example.org',
  ASSETS: { fetch: url => new Response(readFileSync('.' + new URL(url).pathname + 'index.html')) },
  DB: { prepare(sql) {
    const stmt = db.prepare(sql);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      first: () => stmt.get(...args), run: () => stmt.run(...args),
      all: () => ({ results: stmt.all(...args) })
    };
  } }
};
const cookie = 'ajw_sess=' + await makeSession('1', env.SESSION_SECRET);
const origin = 'https://example.org';
const api = (body, headers = { origin, cookie }) => onRequest({ env, request: new Request(origin, {
  headers, method: body ? 'POST' : 'GET', body: body && new URLSearchParams(body)
}) });
async function open(kind, code, headers = {}, method = 'GET') {
  const work = [];
  const response = await serve(kind)({ env, params: { code }, waitUntil: job => work.push(job),
    request: new Request(origin + '/' + kind + '/' + code, { method, headers }) });
  await Promise.all(work);
  return response;
}
const url = 'https://slides.example.org/deck?share=abc#intro';
const form = { kind: 'pitchdeck', label: 'Private recipient', url };
assert.equal((await api(null, {})).status, 403);
assert.equal((await api(form, { cookie, origin: 'https://other.example.org' })).status, 403);
assert.equal((await api({ ...form, url: 'javascript:void(0)' })).status, 400);
const create = async kind => (await (await api({ ...form, kind })).json()).code;
const first = await create('pitchdeck');
const second = await create('pitchdeck');
assert.notEqual(first, second);
assert.match(first, /^[\w-]{16}$/);
assert.equal((await open('go', first)).status, 404);
for (const h of [{ cookie }, { purpose: 'prefetch' }, { 'user-agent': 'Slackbot' }]) await open('pitchdeck', first, h);
await open('pitchdeck', first, {}, 'HEAD');
for (let i = 0; i < 2; i++) {
  const response = await open('pitchdeck', first);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), url);
}
const rows = await (await api()).json();
assert.equal(rows.find(r => r.code === first).opens, 2);
assert.ok(rows.find(r => r.code === first).last_open);
assert.equal(rows.find(r => r.code === second).opens, 0);
await api({ revoke: first });
assert.equal((await open('pitchdeck', first)).status, 404);
assert.equal((await open('pitchdeck', second)).status, 302);
assert.equal((await open('go', await create('go'))).headers.get('Location'), url);
for (const kind of ['works', 'about-me']) {
  const html = await (await open(kind, await create(kind))).text();
  assert.doesNotMatch(html, /Jar of Love|Private recipient/);
  assert.match(html, /id="artist"/);
  assert.match(html, /src="\/viewing-room\/[^/]+\/exhibition.webp"/);
  assert.equal(html.includes('danakil.webp'), kind === 'works');
}
console.log('Private links OK');
