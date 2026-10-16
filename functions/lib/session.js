import { PUB_BLOCKS, pubShows } from '../../js/pub-sections.js';

// Session = HMAC-signed token in an httpOnly cookie. Stateless: nothing to
// store or leak server-side beyond the users row itself.

const enc = new TextEncoder();

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, enc.encode(data));
}

export async function makeSession(uid, secret) {
  const payload = b64u(enc.encode(JSON.stringify(
    { uid, exp: Date.now() + 30 * 86400 * 1000 })));
  return `${payload}.${b64u(await hmac(secret, payload))}`;
}

export async function readSession(token, secret) {
  if (!token) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  if (sig !== b64u(await hmac(secret, payload))) return null;
  try {
    const data = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

export function sessionCookie(token, maxAgeSec) {
  return `ajw_sess=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

export function getCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

const parse = (s, fallback) => { try { return JSON.parse(s || ''); } catch { return fallback; } };

// Admin access is decided by the ADMIN_EMAILS allowlist and nothing else —
// never by display name or any other field the user can edit about themselves.
export function isAdmin(env, u) {
  if (!u?.email) return false;
  return String(env?.ADMIN_EMAILS || '').split(',')
    .map((e) => e.trim().toLowerCase()).filter(Boolean)
    .includes(u.email.toLowerCase());
}

// Every address that is US: the admin allowlist plus OWN_EMAILS, which holds
// the accounts used to walk the site as an ordinary artist or buyer. Analytics
// treats a hit from any of them as ours (see functions/api/track.js), and
// nothing else does — an OWN_EMAILS address gets no admin powers whatsoever,
// which is the whole reason the two lists are separate.
export function ownEmails(env) {
  return [...new Set(`${env?.ADMIN_EMAILS || ''},${env?.OWN_EMAILS || ''}`.split(',')
    .map((e) => e.trim().toLowerCase()).filter(Boolean))];
}

// The signed-in user's own view: everything, private fields included. Pass env
// so every endpoint that hands back a user carries isAdmin — a response that
// omits it reads as "not an admin" on the client and hides the backstage tab.
export function publicUser(u, env) {
  if (!u) return null;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    isAdmin: isAdmin(env, u),
    // Every signed-in account is participating in the current beta and needs
    // the feedback control referenced by the first-visit guide.
    beta: true,
    roles: u.roles ? u.roles.split(',') : [],
    country: u.country,
    avatar: u.avatar || '',
    pronouns: u.pronouns || '',
    fullName: u.full_name || '',
    showFullName: !!u.show_full_name,
    dob: u.dob || '',
    showAge: u.show_age || 'private',
    city: u.city || '',
    showCity: u.show_city !== 0,
    bio: u.bio || '',
    links: u.links || '',
    languages: u.languages || '',
    artistDisplay: u.artist_display || '',
    practice: parse(u.practice, {}),
    identity: parse(u.identity, {}),
    tags: parse(u.tags, []),
    prefs: parse(u.prefs, {}),
    publicProfile: u.public_profile !== 0,
    pubSections: parse(u.pub_sections, {}),
    termsAt: u.terms_at || null,
    termsVersion: u.terms_version || '',
    consentMatch: !!u.consent_match,
    consentPromo: !!u.consent_promo,
    welcomeTourAt: u.welcome_tour_at || null,
    studio: parse(u.studio, {}),
    // both default on, including on a database still on v14 where the columns
    // read as undefined
    notify: { sales: u.notify_sales !== 0, comments: u.notify_comments !== 0 },
  };
}

// "in their 30s" said something about the person; "Born in the 1990s" says
// something about when, which is what was actually being shared and reads as a
// fact rather than a bracket. 'decade' is the name; 'range' is the old stored
// value and still means the same thing.
const AGE_LABEL = (dob, mode) => {
  const year = Number(String(dob).slice(0, 4));
  if (!year || !mode || mode === 'private') return '';
  if (mode === 'year') return `Born in ${year}`;
  if (mode === 'range' || mode === 'decade') return `Born in the ${Math.floor(year / 10) * 10}s`;
  return '';
};

// What everyone else sees. This is the one public artist serializer: every API
// path gets the same public-profile gate and the same per-block defaults.
export function artistCard(u, followerCount = 0) {
  if (!u || u.public_profile === 0) return null;
  const identity = parse(u.identity, {});
  const shownIdentity = [];
  for (const key of ['ethnicity', 'gender', 'communities']) {
    const f = identity?.[key];
    if (f?.vis === 'show') {
      shownIdentity.push(...(Array.isArray(f.values) ? f.values : [])
        .filter((v) => typeof v === 'string' && v !== 'Prefer not to say'));
      if (f.custom) shownIdentity.push(f.custom);
    }
  }
  const location = u.show_city !== 0 && u.city
    ? [u.city, u.country].filter(Boolean).join(', ')
    : u.country || '';
  const card = {
    id: u.id,
    name: u.artist_display || u.name,
    fullName: u.show_full_name ? u.full_name : '',
    pronouns: u.pronouns === 'Prefer not to say' ? '' : u.pronouns,
    age: AGE_LABEL(u.dob, u.show_age),
    location,
    bio: u.bio || '',
    avatar: u.avatar || '',
    tags: parse(u.tags, []),
    identity: shownIdentity,
    links: u.links || '',
    languages: u.languages || '',
    practice: parse(u.practice, {}),
    followers: followerCount,
  };
  const pub = parse(u.pub_sections, {});
  const hidden = PUB_BLOCKS.filter((key) => !pubShows(pub, key));
  for (const key of hidden) {
    if (key === 'tags') card.tags = [];
    else if (key === 'practice') card.practice = {};
    else card[key] = '';
  }
  card.hidden = hidden;
  return card;
}

export async function currentUser({ request, env }) {
  const session = await readSession(getCookie(request, 'ajw_sess'), env.SESSION_SECRET);
  if (!session) return null;
  return env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(session.uid).first();
}

export const json = (data, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...extraHeaders },
  });
