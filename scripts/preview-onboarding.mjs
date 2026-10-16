// Local-only, disposable review environment. No real OAuth, email, D1 or R2.
// Scripts are excluded from deployment by stage.mjs. Bind loopback only.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, relative, extname, sep } from 'node:path';
import { onboardingFixture } from './lib/onboarding-fixture.mjs';
import { onRequestPost as google } from '../functions/api/auth/google.js';
import { onRequestPost as profile } from '../functions/api/profile.js';
import { onRequestPost as tour } from '../functions/api/welcome-tour.js';
import { onRequestGet as notices, onRequestPost as readNotices } from '../functions/api/notifications.js';
import { onRequestPost as saveListing, onRequestGet as getListings } from '../functions/api/listings.js';
import { onRequestGet as getArtworks } from '../functions/api/artworks.js';
import { onRequestGet as getArtists } from '../functions/api/artists.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = await onboardingFixture();
const port = Number(process.env.PREVIEW_PORT || 8643);
let uid = null, generation = 0, listings = [];
const uploads = new Map();
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const mockGoogle = `window.google={accounts:{id:{initialize(o){this.options=o},
  renderButton(el){const b=document.createElement('button');
    b.textContent='Preview Google sign-in';b.type='button';b.className='btn';
    b.onclick=()=>this.options.callback({credential:'local-preview'});el.append(b)},disableAutoSelect(){}}}};`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`), path = url.pathname;
  const reply = (body, type = 'application/json', status = 200) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(type === 'application/json' && !Buffer.isBuffer(body) ? JSON.stringify(body) : body);
  };
  try {
    if (req.headers.origin && ![`http://localhost:${port}`, `http://127.0.0.1:${port}`].includes(req.headers.origin)) {
      return reply({ error: 'Local preview only' }, 'application/json', 403);
    }
    if (path === '/__preview/google.js') return reply(mockGoogle, 'text/javascript');
    if (path === '/__preview/reset') {
      uid = null; listings = []; uploads.clear(); generation++;
      res.writeHead(303, { location: '/app?invite=AJW-PREVIEW-ONLY' }); return res.end();
    }
    if (path.startsWith('/api/')) {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 32 * 1024 * 1024) return reply({ error: 'Image is too large' }, 'application/json', 413);
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      const body = bytes.length && path !== '/api/media' ? JSON.parse(bytes) : null;
      if (path === '/api/me') return reply({ user: uid ? await fixture.user(uid) : null });
      if (path === '/api/auth/logout') { uid = null; generation++; listings = []; return reply({ ok: true }); }
      if (path === '/api/auth/google') {
        const r = await fixture.call(google, null, { devEmail: `preview-${generation}@example.test` }, path);
        await fixture.db.prepare("UPDATE users SET invite_code='AJW-PREVIEW-ONLY' WHERE id=?").bind(r.data.user.id).run();
        uid = r.data.user.id; return reply(r.data, 'application/json', r.status);
      }
      if (path === '/api/auth/email') return reply({ error: 'Use Preview Google sign-in in this local demo. Real email is not connected.' }, 'application/json', 400);
      const handler = path === '/api/listings' ? (body ? saveListing : getListings)
        : path === '/api/artworks' ? getArtworks : path === '/api/artists' ? getArtists
        : path === '/api/profile' ? profile : path === '/api/welcome-tour' ? tour
        : path === '/api/notifications' ? (body ? readNotices : notices) : null;
      if (handler) {
        const r = await fixture.call(handler, uid, body, path + url.search); return reply(r.data, 'application/json', r.status);
      }
      if (path === '/api/media') {
        if (req.method === 'DELETE') return reply({ ok: true });
        const key = await fixture.upload(uid, url.searchParams.get('kind') || 'display', bytes,
          url.searchParams.get('w') || 100, url.searchParams.get('h') || 100);
        uploads.set(key, { bytes, type: req.headers['content-type'] || 'image/jpeg' });
        return reply({ key });
      }
      if (path.startsWith('/api/media/')) {
        const image = uploads.get(path.split('/').pop());
        return image ? reply(image.bytes, image.type) : reply({}, 'application/json', 404);
      }
      if (path === '/api/connect') return reply({ status: 'unconfigured', artistSharePct: 87 });
      if (path === '/api/likes') return reply({ ids: [] });
      if (path === '/api/follows') return reply({ followers: 0, following: 0, artists: [], users: [] });
      if (path === '/api/reviews') return reply({ count: 0, average: 0, reviews: [] });
      if (path === '/api/orders') return reply({ orders: [] });
      return reply({});
    }
    const asset = path === '/' ? '/index.html' : path === '/app' ? '/app.html' : path;
    const file = resolve(root, `.${decodeURIComponent(asset)}`);
    const normalized = relative(root, file).split(sep).join('/');
    if (!/^((?:app|index)\.html$|brown_example_livingroom\.png$|favicon[^/]*$|(?:css|js|hero|assets|demo-art|data|vendor|models|art|rooms|gallery|frames)\/)/.test(normalized)) {
      return reply({}, 'application/json', 404);
    }
    if (!file.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) return reply({}, 'application/json', 403);
    let content = await readFile(file);
    if (asset === '/app.html' || asset === '/index.html') content = content.toString()
      .replace('https://accounts.google.com/gsi/client', '/__preview/google.js')
      .replace('</body>', '<div style="position:fixed;bottom:0;left:0;right:0;z-index:100000;background:#fff;text-align:center;font:12px Georgia;padding:5px;border-top:1px solid #ddd">Local preview · simulated sign-in · <a href="/__preview/reset">start again</a></div></body>');
    return reply(content, mime[extname(file)] || 'application/octet-stream');
  } catch (error) {
    if (error.code === 'ENOENT') return reply({}, 'application/json', 404);
    console.error(error);
    return reply({ error: 'Local preview request failed' }, 'application/json', 500);
  }
});
server.listen(port, '127.0.0.1', () => console.log(`Disposable preview: http://localhost:${port}/app?invite=AJW-PREVIEW-ONLY`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  server.close(); await fixture.dispose(); process.exit(0);
});
