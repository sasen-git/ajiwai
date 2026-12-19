import { currentUser, ownEmails } from './session.js';
import { looksAutomated } from '../api/track.js';

const room = '/viewing-room/D_UvvTmeCUdg0zryFeqDC_Xq/';
const headers = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex, nofollow, noimageindex',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY'
};
const missing = () => new Response('Link unavailable', { status: 404, headers });

async function countOpen({ request, env }, code) {
  const h = request.headers;
  if (request.method !== 'GET' || h.has('range') ||
      /prefetch|prerender/i.test([h.get('purpose'), h.get('sec-purpose')].join(' ')) ||
      (h.has('sec-fetch-dest') && h.get('sec-fetch-dest') !== 'document') ||
      looksAutomated(h.get('user-agent'), request.cf || {}, false)) return;
  const user = await currentUser({ request, env });
  if (user?.email && ownEmails(env).includes(user.email.toLowerCase())) return;
  await env.DB.prepare('UPDATE private_links SET opens = opens + 1, last_open = max(coalesce(last_open,0), ?) WHERE code = ? AND revoked IS NULL')
    .bind(Date.now(), code).run();
}

export function serve(kind) {
  return async context => {
    const { env, params: { code }, request } = context;
    if (!['GET', 'HEAD'].includes(request.method) || !/^[\w-]{16}$/.test(code)) return missing();
    const row = await env.DB.prepare('SELECT target FROM private_links WHERE code = ? AND kind = ? AND revoked IS NULL')
      .bind(code, kind).first();
    if (!row) return missing();
    let response;
    if (kind === 'go' || kind === 'pitchdeck') {
      response = new Response(null, { status: 302, headers: { ...headers, Location: row.target } });
    } else {
      const asset = await env.ASSETS.fetch(new URL(room, request.url).href);
      if (!asset.ok) return missing();
      let html = (await asset.text()).replace(/ for Jar of Love Fund/gi, '')
        .replace('<p class="eyebrow">For Jar of Love Fund</p>', '')
        .replace(/(src|href)="(?![#/])/g, '$1="' + room);
      if (!html.includes('id="artist"')) return missing();
      if (kind === 'about-me') {
        html = html.replace(/<main id="works">[\s\S]*?(?=<section class="bio")/, '<main>')
          .replace('<a href="#works">Works</a>', '').replace('Selected works', 'About the artist');
      }
      response = new Response(html, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
    }
    context.waitUntil(countOpen(context, code));
    return response;
  };
}
