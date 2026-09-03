import { currentUser, isAdmin, json } from '../lib/session.js';
import { checkComment } from '../../js/contact-filter.js';

// The canonical dressing of the Van Gogh demo room. Anyone can read it — it is
// what every demo session opens with and what a shared demo link shows. Only an
// admin can write it: visitors' redecorations live in their own sessionStorage
// and never reach this endpoint, which is the whole reset mechanism.

const clip = (v, n) => String(v ?? '').slice(0, n).trim();
const KEY = 'demo_studio';

export async function onRequestGet(context) {
  const row = await context.env.DB.prepare(
    'SELECT value FROM site_config WHERE key = ?').bind(KEY).first();
  let studio = {};
  try { studio = JSON.parse(row?.value || '{}'); } catch { /* default */ }
  return json({ studio });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const user = await currentUser(context);
  if (!isAdmin(env, user)) return json({ error: 'admins only' }, 403);

  let body = {};
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, 400); }
  const raw = body.studio ?? {};

  // same vocabulary and the same filter as a real artist's room
  const WALLS = ['gesso', 'bone', 'dove', 'slate', 'charcoal', 'viridian', 'oxblood', 'prussian'];
  const HANGS = ['gallery', 'eyeline', 'salon'];
  // mirrors ROOM_CHROMES in js/storefront-room.js
  const CHROMES = ['auto', 'light', 'dark', 'none'];
  const LOGO_COLORS = ['auto', 'cobalt', 'black', 'white', 'brown', 'green'];
  for (const [label, text] of [['wall text', raw.note], ['listening', raw.listening]]) {
    const t = String(text ?? '').trim();
    if (!t) continue;
    const v = checkComment(t);
    if (!v.ok) return json({ error: `${label}: ${v.message}` }, 422);
  }
  let listeningUrl = clip(raw.listeningUrl, 300);
  if (listeningUrl && !/^https?:\/\//i.test(listeningUrl)) listeningUrl = '';
  let banner = clip(raw.banner, 120);
  if (banner && !/^[a-z]_[A-Za-z0-9-]+$/.test(banner)) banner = '';
  // Identical shape to profile.js's studio branch (matched validation, per the
  // cross-session agreement), minus ownership: canon ids are vangogh.json's,
  // which live in no table. Without this the endpoint's whitelist silently
  // dropped featuredList and the demo room quietly fell back to one piece.
  const rawList = Array.isArray(raw.featuredList) ? raw.featuredList.slice(0, 3) : [];
  const featuredList = [];
  const seenF = new Set();
  for (const f of rawList) {
    const id = clip(f?.id, 60);
    if (!id || seenF.has(id) || !/^[a-z0-9-]+$/i.test(id)) continue;
    seenF.add(id);
    const frame = clip(f?.frame, 24);
    featuredList.push({ id, frame: /^[a-z0-9_-]*$/i.test(frame) ? frame : '' });
  }
  let featured = featuredList[0]?.id ?? clip(raw.featured, 60);
  if (featured && !/^[a-z0-9-]+$/i.test(featured)) featured = '';


  // Frames for the gallery pieces: a work id to a frame id. Shape-checked
  // only, exactly as the featured frames are, because an unknown frame id
  // hangs the piece bare at render rather than breaking anything. Bounded so
  // the JSON cannot be used as storage.
  const frames = {};
  const rawFrames = (raw.frames && typeof raw.frames === 'object' && !Array.isArray(raw.frames))
    ? raw.frames : {};
  for (const [wid, fid] of Object.entries(rawFrames).slice(0, 200)) {
    const k = clip(wid, 60);
    const v = clip(fid, 24);
    if (k && v && /^[a-z0-9_-]+$/i.test(k) && /^[a-z0-9_-]+$/i.test(v)) frames[k] = v;
  }

  // Where the banner looks: a pan and a zoom, `d` for wide screens and an
  // optional `m` for narrow ones. Clamped to the same range the editor
  // enforces, because a crafted payload could otherwise push the picture off
  // its frame and leave a strip of bare wall down one edge. Three numbers
  // per entry and at most two entries, so it cannot be used as storage.
  const oneCrop = (o) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    const z = Math.min(3, Math.max(1, Number(o.z) || 1));
    const lim = ((z - 1) / 2) * 100;
    const at = (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(-lim, Math.min(lim, n)) : 0;
    };
    return { x: at(o.x), y: at(o.y), z };
  };
  const rawCrop = (raw.bannerCrop && typeof raw.bannerCrop === 'object'
    && !Array.isArray(raw.bannerCrop)) ? raw.bannerCrop : {};
  const bannerCrop = {
    d: oneCrop(rawCrop.d) || { x: 0, y: 0, z: 1 },
    m: oneCrop(rawCrop.m),
  };
  const studio = {
    wall: WALLS.includes(raw.wall) ? raw.wall : 'gesso',
    hang: HANGS.includes(raw.hang) ? raw.hang : 'gallery',
    featured,
    featuredList,
    note: clip(raw.note, 200),
    listening: clip(raw.listening, 120),
    listeningUrl,
    banner,
    // the banner sits ON the wall: half-transparent by default so the two blend
    bannerAlpha: Math.min(100, Math.max(5, Math.round(Number(raw.bannerAlpha)) || 50)),
    bannerCrop,
    reveal: raw.reveal !== false,
    // Preserve the original dressed-room appearance for older saved canon.
    goldCord: raw.goldCord !== false,
    chrome: CHROMES.includes(raw.chrome) ? raw.chrome : 'auto',
    logoColor: LOGO_COLORS.includes(raw.logoColor) ? raw.logoColor : 'auto',
    frames,
  };
  await env.DB.prepare(
    `INSERT INTO site_config (key, value, updated_by, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value,
       updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(KEY, JSON.stringify(studio), user.email, Date.now()).run();
  return json({ ok: true, studio });
}
