import { currentUser, publicUser, json } from '../lib/session.js';

const clip = (v, n) => String(v ?? '').slice(0, n).trim();
const VIS = ['show', 'discover', 'private'];

function cleanIdentityField(f) {
  if (!f || typeof f !== 'object') return undefined;
  return {
    values: Array.isArray(f.values) ? f.values.slice(0, 12).map((v) => clip(v, 60)) : [],
    custom: clip(f.custom, 80),
    vis: VIS.includes(f.vis) ? f.vis : 'private',
  };
}

// Profile updates arrive per wizard chunk: {section, ...data}. Everything is
// optional except the required trio enforced by the basics section.
export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'not signed in' }, 401);
  let body = {};
  try { body = await context.request.json(); } catch { /* 400 below */ }
  const db = context.env.DB;
  const section = body.section;

  if (section === 'roles') {
    const roles = Array.isArray(body.roles)
      ? body.roles.filter((r) => r === 'buyer' || r === 'artist')
      : [];
    if (!roles.length) return json({ error: 'pick buyer, artist or both' }, 400);
    await db.prepare('UPDATE users SET roles = ? WHERE id = ?')
      .bind(roles.join(','), user.id).run();

  } else if (section === 'basics') {
    const name = clip(body.displayName, 80);
    const avatar = String(body.avatar ?? user.avatar ?? '');
    if (!name) return json({ error: 'a display name is required' }, 400);
    if (!avatar) return json({ error: 'a profile photo is required' }, 400);
    if (avatar !== user.avatar
      && (!avatar.startsWith('data:image/') || avatar.length > 400000)) {
      return json({ error: 'photo must be an image under ~300 KB' }, 400);
    }
    const isArtist = (user.roles || '').includes('artist');
    await db.prepare(
      `UPDATE users SET name = ?, artist_display = ?, avatar = ?, full_name = ?,
         show_full_name = ?, pronouns = ?, dob = ?, show_age = ?, city = ?,
         show_city = ?, country = ?, bio = ?, links = ?, languages = ?,
         public_profile = ? WHERE id = ?`)
      .bind(
        name,
        isArtist ? name : user.artist_display,
        avatar,
        clip(body.fullName, 120),
        body.showFullName ? 1 : 0,
        clip(body.pronouns, 40),
        clip(body.dob, 10),
        VIS.includes(body.showAge) || ['range', 'year'].includes(body.showAge)
          ? body.showAge : 'private',
        clip(body.city, 80),
        body.showCity === false ? 0 : 1,
        clip(body.country, 56),
        clip(body.bio, 500),
        clip(body.links, 300),
        clip(body.languages, 160),
        body.publicProfile === false ? 0 : 1,
        user.id)
      .run();

  } else if (section === 'practice') {
    const p = {
      years: clip(body.years, 30),
      types: (body.types ?? []).slice(0, 13).map((v) => clip(v, 40)),
      materials: clip(body.materials, 240),
      styles: (body.styles ?? []).slice(0, 17).map((v) => clip(v, 40)),
      themes: clip(body.themes, 240),
      inspiration: clip(body.inspiration, 240),
      training: clip(body.training, 30),
      commissions: !!body.commissions,
      offering: clip(body.offering, 30),
      collabs: !!body.collabs,
      priceRange: clip(body.priceRange, 40),
      aiConfirm: !!body.aiConfirm,
    };
    await db.prepare('UPDATE users SET practice = ? WHERE id = ?')
      .bind(JSON.stringify(p), user.id).run();

  } else if (section === 'identity') {
    const idn = {};
    for (const key of ['ethnicity', 'gender', 'communities']) {
      const f = cleanIdentityField(body[key]);
      if (f) idn[key] = f;
    }
    await db.prepare('UPDATE users SET identity = ? WHERE id = ?')
      .bind(JSON.stringify(idn), user.id).run();

  } else if (section === 'tags') {
    const tags = (Array.isArray(body.tags) ? body.tags : [])
      .map((t) => clip(t, 40)).filter(Boolean).slice(0, 5);
    await db.prepare('UPDATE users SET tags = ? WHERE id = ?')
      .bind(JSON.stringify(tags), user.id).run();

  } else if (section === 'prefs') {
    const p = {
      types: (body.types ?? []).slice(0, 13).map((v) => clip(v, 40)),
      styles: (body.styles ?? []).slice(0, 17).map((v) => clip(v, 40)),
      colors: clip(body.colors, 160),
      priceRange: clip(body.priceRange, 40),
      offering: clip(body.offering, 30),
      commissions: !!body.commissions,
      support: clip(body.support, 240),
    };
    await db.prepare('UPDATE users SET prefs = ? WHERE id = ?')
      .bind(JSON.stringify(p), user.id).run();

  } else if (section === 'privacy') {
    // `follows` is who they follow; `followers` is who follows them. Two
    // switches because they leak different things — one is taste, the other
    // is audience size and identity.
    const pub = {
      likes: !!body.likes, follows: !!body.follows,
      followers: !!body.followers, purchases: !!body.purchases,
    };
    await db.prepare('UPDATE users SET public_profile = ?, pub_sections = ? WHERE id = ?')
      .bind(body.publicProfile === false ? 0 : 1, JSON.stringify(pub), user.id).run();

  } else if (section === 'notify') {
    await db.prepare('UPDATE users SET notify_sales = ?, notify_comments = ? WHERE id = ?')
      .bind(body.sales === false ? 0 : 1, body.comments === false ? 0 : 1, user.id).run();

  } else {
    return json({ error: 'unknown section' }, 400);
  }

  const fresh = await db.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return json({ user: publicUser(fresh, context.env) });
}
