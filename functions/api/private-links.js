import { currentUser, isAdmin, json } from '../lib/session.js';

const reply = (body, status) => json(body, status, { 'Cache-Control': 'private, no-store' });
const fail = error => reply({ error }, 400);

export async function onRequest({ request, env }) {
  if (!isAdmin(env, await currentUser({ request, env }))) return reply({ error: 'Admins only' }, 403);
  const db = env.DB;
  if (request.method === 'GET') {
    const { results } = await db.prepare(
      'SELECT code, kind, label, target, created, opens, last_open, revoked FROM private_links ORDER BY created DESC'
    ).all();
    return reply(results);
  }
  if (request.method !== 'POST') return reply({}, 405);
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply({}, 403);
  const data = await request.formData().catch(() => null);
  if (!data) return fail('Invalid form.');
  if (data.has('revoke')) {
    await db.prepare('UPDATE private_links SET revoked = ? WHERE code = ? AND revoked IS NULL')
      .bind(Date.now(), String(data.get('revoke'))).run();
    return reply({ ok: true });
  }
  const kind = data.get('kind');
  const label = String(data.get('label') || '').trim();
  if (!['pitchdeck', 'works', 'about-me', 'go'].includes(kind) || !label || label.length > 100)
    return fail('Choose a destination and enter a private label.');
  const code = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12))))
    .replaceAll('+', '-').replaceAll('/', '_');
  let target = null;
  if (kind === 'go' || kind === 'pitchdeck') {
    let url;
    try { url = new URL(data.get('url')); } catch { return fail('Enter a valid HTTPS link.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 4096)
      return fail('Enter a valid HTTPS link.');
    target = url.href;
  }
  await db.prepare('INSERT INTO private_links (code, kind, label, target, created) VALUES (?, ?, ?, ?, ?)')
    .bind(code, kind, label, target, Date.now()).run();
  return reply({ code }, 201);
}
