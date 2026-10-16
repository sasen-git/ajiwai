import { currentUser, publicUser, json } from '../lib/session.js';
import { mergePubSections } from '../../js/pub-sections.js';
import { TERMS_VERSION, REQUIRED_KEYS, termsHash } from '../../js/terms-text.js';
import { checkComment } from '../../js/contact-filter.js';
import { needsOnboarding, onboardingRecord, birthDateError } from '../../js/onboarding.js';
import {
  artistBasicsComplete, artistPracticeComplete, withProfileSetup,
} from '../../js/profile-setup.js';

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
    // A buyer-only invite grants buyer access, not the ability to turn that
    // account into a seller. Existing artists may keep their role; new artist
    // assignment must come from an artist invite (or an unbound legacy invite).
    if (roles.includes('artist') && !(user.roles || '').includes('artist') && user.invite_code) {
      const grant = await db.prepare('SELECT role FROM invites WHERE code = ?')
        .bind(user.invite_code).first();
      if (grant?.role === 'buyer') {
        return json({ error: 'artist_invite_required',
          message: 'this invitation is for collecting; an artist invitation is needed to sell work' }, 403);
      }
    }
    await db.prepare('UPDATE users SET roles = ? WHERE id = ?')
      .bind(roles.join(','), user.id).run();

  } else if (section === 'onboarding') {
    // Narrow PATCH semantics: a short signup must not erase optional profile
    // fields or change visibility settings that it never displayed.
    if (!needsOnboarding(user)) {
      // A lost final response is safe to retry; it must not reset the reminder.
      if (body.step === 'complete' && onboardingRecord(user).completedAt) {
        return json({ user: publicUser(user, context.env) });
      }
      return json({ error: 'Account setup is already complete.' }, 409);
    }
    const roles = (user.roles || '').split(',').filter(Boolean);
    if (!roles.length) return json({ error: 'Choose how you will use ajiwai first.' }, 409);
    const prefs = JSON.parse(user.prefs || '{}');
    const artist = roles.includes('artist');
    if (body.step === 'name') {
      const name = clip(body.displayName, 80);
      if (!name) return json({ error: 'Enter the name you would like people to see.', field: 'join-name' }, 400);
      prefs.onboarding = { ...prefs.onboarding, nameSaved: true };
      await db.prepare('UPDATE users SET name = ?, artist_display = ?, prefs = ? WHERE id = ?')
        .bind(name, artist ? name : user.artist_display, JSON.stringify(prefs), user.id).run();
    } else if (body.step === 'artist' && artist) {
      const country = clip(body.country, 56), city = clip(body.city, 80), dob = clip(body.dob, 10);
      const error = birthDateError(dob);
      if (error) return json({ error, field: 'join-dob' }, 400);
      if (!country || !city) return json({ error: 'Add your city and country.', field: 'join-city' }, 400);
      prefs.onboarding = { ...prefs.onboarding, artistSaved: true };
      await db.prepare('UPDATE users SET city = ?, country = ?, dob = ?, prefs = ? WHERE id = ?')
        .bind(city, country, dob, JSON.stringify(prefs), user.id).run();
    } else if (body.step === 'complete') {
      if (!user.terms_at || !prefs.onboarding.nameSaved || !clip(user.name, 80)
        || (artist && (!prefs.onboarding.artistSaved || birthDateError(user.dob)
          || !clip(user.city, 80) || !clip(user.country, 56)))) {
        return json({ error: 'Finish the essential questions and accept the agreement first.' }, 409);
      }
      const next = artist ? withProfileSetup(prefs, 'deferred') : prefs;
      next.onboarding = { ...prefs.onboarding, completedAt: Date.now() };
      // Completion retires the signed-in tour on the account itself. This is
      // atomic with setup and survives reload, another device and lost replies.
      await db.prepare('UPDATE users SET prefs = ?, welcome_tour_at = COALESCE(welcome_tour_at, ?) WHERE id = ?')
        .bind(JSON.stringify(next), next.onboarding.completedAt, user.id).run();
    } else return json({ error: 'Unknown account setup step.' }, 400);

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
        // 'decade' is the name the form uses now; 'range' is the same choice
        // under its old name and stays accepted so stored rows keep working.
        ['private', 'range', 'decade', 'year'].includes(body.showAge)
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
      stage: clip(body.stage, 40),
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
    // This branch owns the buyer-preference keys and nothing else. It used to
    // overwrite the whole prefs JSON with its fixed shape, which silently wiped
    // any other key stored there (the Explore filter, for one) every time a
    // buyer edited their preferences.
    let kept = {};
    try { kept = JSON.parse((await db.prepare('SELECT prefs FROM users WHERE id = ?')
      .bind(user.id).first())?.prefs || '{}') || {}; } catch { /* fresh */ }
    const p = {
      ...kept,
      types: (body.types ?? []).slice(0, 13).map((v) => clip(v, 40)),
      styles: (body.styles ?? []).slice(0, 17).map((v) => clip(v, 40)),
      colors: clip(body.colors, 160),
      priceRange: clip(body.priceRange, 40),
      offering: clip(body.offering, 30),
      stage: clip(body.stage, 40),
      commissions: !!body.commissions,
      support: clip(body.support, 240),
    };
    await db.prepare('UPDATE users SET prefs = ? WHERE id = ?')
      .bind(JSON.stringify(p), user.id).run();

  } else if (section === 'profileSetup') {
    if (!(user.roles || '').split(',').includes('artist')) {
      return json({ error: 'artist profile setup is only available to artists' }, 403);
    }
    const state = body.state === 'complete' ? 'complete'
      : body.state === 'deferred' ? 'deferred' : '';
    if (!state) return json({ error: 'unknown profile setup state' }, 400);
    if (!artistBasicsComplete(user)) {
      return json({ error: 'finish your basic profile before continuing' }, 409);
    }
    if (state === 'complete' && !artistPracticeComplete(user)) {
      return json({ error: 'finish the required details about your practice first' }, 409);
    }
    const prefs = withProfileSetup(user.prefs, state);
    await db.prepare('UPDATE users SET prefs = ? WHERE id = ?')
      .bind(JSON.stringify(prefs), user.id).run();

  } else if (section === 'pins') {
    // Pinned saves and pinned artists: they hold the top of the Studio's Saved
    // and Artists tabs while everything else stays chronological. Merged like
    // the explore filter — this section owns prefs.pins and nothing else.
    let prefs = {};
    try { prefs = JSON.parse((await db.prepare('SELECT prefs FROM users WHERE id = ?')
      .bind(user.id).first())?.prefs || '{}') || {}; } catch { /* fresh */ }
    prefs.pins = {
      works: (Array.isArray(body.works) ? body.works : []).slice(0, 200).map((v) => clip(v, 60)),
      artists: (Array.isArray(body.artists) ? body.artists : []).slice(0, 200).map((v) => clip(v, 60)),
    };
    await db.prepare('UPDATE users SET prefs = ? WHERE id = ?')
      .bind(JSON.stringify(prefs), user.id).run();

  } else if (section === 'explore') {
    // The Explore medium filter, remembered per account so it follows the
    // person across devices. Merged rather than overwritten: this section owns
    // prefs.explore and must not disturb the buyer-preference keys beside it.
    let prefs = {};
    try { prefs = JSON.parse((await db.prepare('SELECT prefs FROM users WHERE id = ?')
      .bind(user.id).first())?.prefs || '{}') || {}; } catch { /* fresh */ }
    const m = body.mediums || {};
    prefs.explore = {
      mediums: {
        groups: (Array.isArray(m.groups) ? m.groups : []).slice(0, 12).map((v) => clip(v, 40)),
        items: (Array.isArray(m.items) ? m.items : []).slice(0, 80).map((v) => clip(v, 40)),
      },
    };
    await db.prepare('UPDATE users SET prefs = ? WHERE id = ?')
      .bind(JSON.stringify(prefs), user.id).run();

  } else if (section === 'terms') {
    // An acceptance is EVIDENCE, so it is written as an append-only row and not
    // as a flag. See db/migrations/schema_v30.sql for what each column carries
    // and why a version label on its own is worth little.
    const clauses = (body.clauses && typeof body.clauses === 'object'
      && !Array.isArray(body.clauses)) ? body.clauses : {};

    // Checked here, not merely trusted: a client that skipped the page must not
    // be able to record an agreement nobody made.
    if (!REQUIRED_KEYS.every((k) => clauses[k] === true)) {
      return json({ error: 'all three are needed to continue' }, 400);
    }
    // A stale client showing last month's wording must not have its acceptance
    // recorded against this month's. It is asked again instead.
    if (String(body.version || '') !== TERMS_VERSION) {
      return json({ error: 'terms_changed',
        message: 'the rules have been updated; please reload and read them again' }, 409);
    }

    const answers = {};
    for (const [k, v] of Object.entries(clauses).slice(0, 20)) {
      answers[String(k).slice(0, 40)] = v === true;
    }
    const now = Date.now();
    const hash = await termsHash();
    try {
      await db.prepare(
        `INSERT INTO agreements (id, user_id, user_email, version, text_sha256,
                                 clauses, ip, user_agent, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`)
        .bind(crypto.randomUUID(), user.id, String(user.email || '').slice(0, 200),
          TERMS_VERSION, hash, JSON.stringify(answers),
          String(context.request.headers.get('cf-connecting-ip') || '').slice(0, 60),
          String(context.request.headers.get('user-agent') || '').slice(0, 400), now)
        .run();
    } catch (e) {
      // The evidence row is the point. If it cannot be written, the agreement
      // did not happen: recording the convenience flags without it would leave
      // an account marked as having agreed with nothing behind it.
      return json({ error: 'could not record that; please try again' }, 500);
    }

    // the fast path the gate reads on every request, derived from the row above
    await db.prepare(
      `UPDATE users SET terms_at = ?, terms_version = ?, consent_match = 1, consent_promo = ?
        WHERE id = ?`)
      .bind(now, TERMS_VERSION, answers.promo ? 1 : 0, user.id).run();

  } else if (section === 'privacy') {
    // A PATCH, not a replacement. Two clients write this setting and neither
    // knows every key: the storefront switches send one, the settings list
    // sends its seven. Replacing wholesale meant whichever keys the caller had
    // never heard of took their default, and five of the nine default to SHOWN,
    // so touching any settings switch un-hid a bio somebody had hidden. Keys
    // absent from the body keep whatever is stored. See js/pub-sections.js.
    let stored = {};
    try { stored = JSON.parse(user.pub_sections || '{}'); } catch { /* defaults */ }
    const pub = mergePubSections(stored, body);
    // public_profile is the same trap in a different column: a caller that does
    // not mention it must not be taken to mean "make it public".
    const nowPublic = body.publicProfile === undefined
      ? (user.public_profile !== 0)
      : body.publicProfile !== false;
    await db.prepare('UPDATE users SET public_profile = ?, pub_sections = ? WHERE id = ?')
      .bind(nowPublic ? 1 : 0, JSON.stringify(pub), user.id).run();
    // Promotional permission is independent of storefront visibility. The
    // rules promise it can be changed later, so Settings must be an authority
    // for this durable consent rather than a display-only switch.
    if (body.consentPromo !== undefined) {
      await db.prepare('UPDATE users SET consent_promo = ? WHERE id = ?')
        .bind(body.consentPromo === true ? 1 : 0, user.id).run();
    }

  } else if (section === 'studio') {
    // The room their storefront hangs in. The vocabulary is deliberately the
    // one a gallery uses — a curated wall, a hang, an entrance piece — never
    // free markup or a colour picker.
    const WALLS = ['gesso', 'bone', 'dove', 'slate', 'charcoal', 'viridian', 'oxblood', 'prussian'];
    const HANGS = ['gallery', 'eyeline', 'salon'];
    // the ink the wordmark and tabs take over the room; auto reads the banner
    // mirrors ROOM_CHROMES in js/storefront-room.js
    const CHROMES = ['auto', 'light', 'dark', 'none'];
    const LOGO_COLORS = ['auto', 'cobalt', 'black', 'white', 'brown', 'green'];
    const raw = body.studio ?? {};

    // Wall text and the listening line are public artist copy, so they pass
    // the same contact filter as comments and tags.
    for (const [label, text] of [['wall text', raw.note], ['listening', raw.listening]]) {
      const t = String(text ?? '').trim();
      if (!t) continue;
      const v = checkComment(t);
      if (!v.ok) return json({ error: `${label}: ${v.message}`, reason: v.reason }, 422);
    }

    // Featured pieces must be their own; anything else is silently dropped
    // rather than erroring, so a deleted work cannot strand the whole save.
    // Up to three, ordered, each with an optional frame id. The legacy single
    // `featured` stays populated with slot one, so every older reader — the
    // demo canon included — keeps working unchanged.
    const rawList = Array.isArray(raw.featuredList) ? raw.featuredList.slice(0, 3) : [];
    const featuredList = [];
    const seen = new Set();
    for (const f of rawList) {
      const id = clip(f?.id, 60);
      if (!id || seen.has(id)) continue;
      const own = await db.prepare(
        "SELECT 1 AS x FROM artworks WHERE id = ? AND artist_id = ? AND status != 'archived'")
        .bind(id, user.id).first();
      if (!own) continue;
      seen.add(id);
      // frame ids are validated at render (unknown ids hang the piece bare),
      // so the server only shape-checks: a short token, nothing else
      const frame = clip(f?.frame, 24);
      featuredList.push({ id, frame: /^[a-z0-9_-]*$/i.test(frame) ? frame : '' });
    }
    let featured = featuredList[0]?.id ?? '';
    if (!featured) {
      featured = clip(raw.featured, 60);
      if (featured) {
        const own = await db.prepare(
          "SELECT 1 AS x FROM artworks WHERE id = ? AND artist_id = ? AND status != 'archived'")
          .bind(featured, user.id).first();
        if (!own) featured = '';
      }
    }
    let listeningUrl = clip(raw.listeningUrl, 300);
    if (listeningUrl && !/^https:\/\/|^http:\/\//i.test(listeningUrl)) listeningUrl = '';

    // the banner is a media key from our own uploader, never a foreign URL
    let banner = clip(raw.banner, 120);
    if (banner && !/^[a-z]_[A-Za-z0-9-]+$/.test(banner)) banner = '';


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
      // the arrival reveal is on unless the artist turns it off
      reveal: raw.reveal !== false,
      // Older rooms predate the ornament switch and retain the original cord.
      goldCord: raw.goldCord !== false,
      chrome: CHROMES.includes(raw.chrome) ? raw.chrome : 'auto',
      logoColor: LOGO_COLORS.includes(raw.logoColor) ? raw.logoColor : 'auto',
      frames,
    };
    await db.prepare('UPDATE users SET studio = ? WHERE id = ?')
      .bind(JSON.stringify(studio), user.id).run();

  } else if (section === 'notify') {
    await db.prepare('UPDATE users SET notify_sales = ?, notify_comments = ? WHERE id = ?')
      .bind(body.sales === false ? 0 : 1, body.comments === false ? 0 : 1, user.id).run();

  } else {
    return json({ error: 'unknown section' }, 400);
  }

  const fresh = await db.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
  return json({ user: publicUser(fresh, context.env) });
}
