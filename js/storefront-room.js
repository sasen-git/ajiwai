// Storefront-room presentation rules live here instead of inside app.js so the
// public room and its editor share one small, testable owner. These are visual
// rules only: account, privacy, listing, and persistence behavior stay in the
// application shell.

// Which ink the header takes over the room. Two candidates only, light or
// dark, because the header has to stay legible and a third option is a hue
// that is only legible over some photographs.
//
// The wall answers when there is no banner. When there IS one the header is
// standing on the artist's photograph, not on the wall, so the photograph
// answers: the top band of it (which is the part the header actually covers,
// object-fit: cover crops the sides before the top) is sampled down to a few
// hundred pixels and averaged in perceived luminance. Bright band, dark ink.
//
// Fails closed: any reason the pixels cannot be read, a decode that never
// finished, a tainted canvas, a zero-width image, leaves the wall's answer in
// place rather than guessing. The scrim under the header covers the margin
// either way.
const DARK_WALLS = new Set(['slate', 'charcoal', 'viridian', 'oxblood', 'prussian']);

// A narrow screen crops the banner to a different shape than a wide one, so an
// artist can save a second framing for it. Absent, mobile inherits the desktop
// one, which is also what every banner saved before this existed does.
export const ROOM_NARROW = '(max-width: 720px)';

// The demo's canonical header lives with the site rather than in an artist's
// media bucket. Its id deliberately has the same bounded shape as a media id so
// the existing demo-studio validator can persist it without a second protocol.
export const DEMO_VANGOGH_BANNER = 'd_vangogh-landscape-wheat';
const DEMO_VANGOGH_BANNER_SRC = '/assets/Vangogh_Landscape_Wheat.webp';

// One curation for the public demo, invitation tour and room editor. Keep these
// tied to artwork ids, not grid order, so a rehang never changes a piece's frame.
export const DEMO_VANGOGH_FRAMES = Object.freeze({
  'vg-starry-night': 'u_15',
  'vg-sunflowers': 'u_16',
  'vg-cafe-terrace': 'sw_001',
  'vg-irises': 'wood-ash',
  'vg-wheatfield-cypresses': 'wood-honey',
  'vg-almond-blossom': 'wood-birch',
  'vg-starry-rhone': 'u_17',
  'vg-wheatfield-crows': 'wood-ebony',
  'vg-potato-eaters': 'wood-walnut',
  'vg-la-berceuse': 'sw_036',
  'vg-shoes': 'wood-oak',
  'vg-roses': 'sw_037',
  'vg-self-portrait-straw-hat': 'rp_2',
  'vg-red-vineyard': 'wood-mahogany',
});

export function demoFrameDefaults(studio = {}) {
  const frames = { ...DEMO_VANGOGH_FRAMES, ...studio.frames };
  const featured = studio.featuredList?.length ? studio.featuredList
    : studio.featured ? [{ id: studio.featured }] : [];
  return { ...studio, frames, featuredList: featured.map(item => ({
    ...item, frame: item.frame || frames[item.id] || '',
  })) };
}

// Real storefront banners are R2 media ids. The demo cannot write to a real
// account, so its editor may keep a resized image in sessionStorage as a data
// URL instead. Only the image formats accepted by the upload control bypass
// the media route; every other value is treated as an opaque server id.
const LOCAL_BANNER = /^data:image\/(?:jpeg|png|webp);base64,/i;

export function bannerSource(value) {
  const banner = String(value ?? '');
  if (!banner) return '';
  if (banner === DEMO_VANGOGH_BANNER) return DEMO_VANGOGH_BANNER_SRC;
  return LOCAL_BANNER.test(banner) ? banner : `/api/media/${encodeURIComponent(banner)}`;
}

export const ROOM_WALLS = [
  ['gesso', 'white cube'],
  ['bone', 'warm white'],
  ['dove', 'pale grey'],
  ['slate', 'photography grey'],
  ['charcoal', 'near black'],
  ['viridian', 'gallery green'],
  ['oxblood', 'salon red'],
  ['prussian', 'deep blue'],
];

// The colours behind and in front of the wordmark, kept here rather than read
// back out of the stylesheet: the check below has to run before anything is
// painted, and at that point the only place these values exist is CSS the
// browser has not necessarily applied yet. They mirror the tokens in
// css/style.css (#artist-view[data-wall=...] and the --logo-* palette).
export const WALL_INK = Object.freeze({
  gesso: '#f9f9f9', bone: '#f4efe4', dove: '#e7e4de', slate: '#77777a',
  charcoal: '#2b2b2c', viridian: '#24382d', oxblood: '#4b262a', prussian: '#1f2b3a',
});
export const LOGO_INK = Object.freeze({
  cobalt: '#0000f6', black: '#1a1a1a', white: '#f9f9f9', brown: '#3b2a22', green: '#2a7f00',
});

const channel = (c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
const luminance = (hex) => {
  const n = Number.parseInt(String(hex).replace('#', ''), 16);
  if (!Number.isFinite(n)) return null;
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
};

/** WCAG contrast between two hex colours; 1 is invisible, 21 is black on white. */
export function contrastRatio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  if (la == null || lb == null) return null;
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

// Below this the wordmark stops being a word and becomes a smudge. 3:1 is the
// WCAG threshold for large text, which is what a wordmark is.
export const LOGO_CONTRAST_MIN = 3;

/**
 * The wordmark colours that would disappear into a given wall.
 *
 * Only meaningful when the header is actually standing ON the wall. With a
 * banner it is standing on a photograph instead, and a rule about the wall
 * would be refusing a choice for a reason that is not on screen — an artist
 * with a dark banner has every right to a white wordmark over a pale wall.
 */
export function unusableLogoColors(wall, { hasBanner = false } = {}) {
  if (hasBanner) return [];
  const back = WALL_INK[wall] || WALL_INK.gesso;
  return Object.keys(LOGO_INK).filter((key) => {
    const r = contrastRatio(back, LOGO_INK[key]);
    return r != null && r < LOGO_CONTRAST_MIN;
  });
}

/** Is this a colour the artist may still be shown as chosen? */
export function logoColorUsable(choice, wall, opts) {
  if (!choice || choice === 'auto') return true;
  return !unusableLogoColors(wall, opts).includes(choice);
}

// The wordmark and the tabs sit on the room now, so they need an ink. Auto
// reads the banner (or the wall when there is none); the other two are for the
// photograph auto cannot read as one number, dark on the left where the logo
// is and bright on the right where the tabs are.
export const ROOM_CHROMES = [
  ['auto', 'auto', 'reads your photograph, or the wall when there is none'],
  ['light', 'light', 'white lettering, for a dark photograph'],
  ['dark', 'dark', 'dark lettering, for a pale photograph'],
  // No contrast treatment at all: no shading over the banner, and the lettering
  // simply takes the wordmark colour chosen below. For an artist whose banner
  // already reads well on its own, the safeguards are the thing spoiling it.
  ['none', 'none', 'no shading over your banner; the lettering follows your logo colour'],
];

// A deliberately small wordmark palette. `auto` inherits the contrast choice
// above; the named colours affect only the Ajiwai wordmark, never the navigation
// or account controls that must remain readable over the photograph.
export const ROOM_LOGOS = [
  ['auto', 'auto', 'follow the header lettering'],
  ['cobalt', 'cobalt', 'Ajiwai cobalt blue'],
  ['black', 'black', 'near-black ink'],
  ['white', 'white', 'soft white ink'],
  ['brown', 'deep brown', 'a warm, dark gallery brown'],
  ['green', 'green', 'the green used for positive actions'],
];

const ROOM_LOGO_KEYS = new Set(ROOM_LOGOS.map(([key]) => key));

export function applyLogoColor(choice, { wall, hasBanner } = {}) {
  let safe = ROOM_LOGO_KEYS.has(choice) ? choice : 'auto';
  // A wall can be changed long after the wordmark colour was chosen, and a
  // combination stored before this rule existed can be illegible today. Falling
  // back to 'auto' is what stops a storefront rendering its own name invisibly;
  // refusing the choice in the editor only covers the choices made from now on.
  if (wall !== undefined && !logoColorUsable(safe, wall, { hasBanner })) safe = 'auto';
  document.body.dataset.logoColor = safe;
  return safe;
}

export const ROOM_HANGS = [
  ['gallery', 'gallery', 'an even grid, quiet spacing'],
  ['eyeline', 'eye line', 'one work per wall, museum pacing'],
  ['salon', 'salon', 'a dense cluster, floor to ceiling'],
];

// Tiny line-art diagrams, same hairline style as the upload studio's slots.
export const ROOM_HANG_ART = {
  gallery: '<rect x="4" y="5" width="10" height="8"/><rect x="17" y="5" width="10" height="8"/><rect x="30" y="5" width="10" height="8"/><rect x="4" y="17" width="10" height="8"/><rect x="17" y="17" width="10" height="8"/><rect x="30" y="17" width="10" height="8"/>',
  eyeline: '<path d="M2 15h10M32 15h10" stroke-dasharray="2 3"/><rect x="15" y="8" width="14" height="14"/>',
  salon: '<rect x="4" y="3" width="12" height="9"/><rect x="18" y="4" width="8" height="6"/><rect x="28" y="3" width="12" height="12"/><rect x="4" y="14" width="8" height="12"/><rect x="14" y="12" width="12" height="8"/><rect x="14" y="22" width="12" height="5"/><rect x="28" y="17" width="12" height="9"/>',
};

export function normaliseCrop(crop) {
  return {
    x: Number(crop?.x) || 0,
    y: Number(crop?.y) || 0,
    z: Math.min(3, Math.max(1, Number(crop?.z) || 1)),
  };
}

export function activeCrop(studio, narrow = window.matchMedia(ROOM_NARROW).matches) {
  const c = studio?.bannerCrop || {};
  const pick = (narrow && c.m) ? c.m : c.d;
  return normaliseCrop(pick);
}

// Cover can create pannable image outside the frame before the artist adds any
// zoom at all. A portrait-ish photograph in a wide banner has a large vertical
// reserve; treating the fitted image as exactly frame-sized made that reserve
// unreachable. With intrinsic geometry, each axis is bounded by the full
// fitted-and-zoomed image. The old frame-only bound remains the safe fallback
// while an image is still loading.
export function clampCrop(crop, { imageAspect, frameAspect } = {}) {
  const c = normaliseCrop(crop);
  const hasGeometry = Number(imageAspect) > 0 && Number(frameAspect) > 0;
  const coverW = hasGeometry && imageAspect > frameAspect ? imageAspect / frameAspect : 1;
  const coverH = hasGeometry && imageAspect < frameAspect ? frameAspect / imageAspect : 1;
  const limX = Math.max(0, ((coverW * c.z) - 1) * 50);
  const limY = Math.max(0, ((coverH * c.z) - 1) * 50);
  const at = (v, lim) => lim ? Math.max(-lim, Math.min(lim, Number(v) || 0)) : 0;
  return { x: at(c.x, limX), y: at(c.y, limY), z: c.z };
}

export function applyCrop(img, crop, metrics = {}) {
  if (!img) return;
  const frame = img.parentElement;
  const box = frame?.getBoundingClientRect?.();
  const imageAspect = Number(metrics.imageAspect)
    || (img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0);
  const frameAspect = Number(metrics.frameAspect)
    || (box?.width && box.height ? box.width / box.height : 0);
  const c = clampCrop(crop, { imageAspect, frameAspect });
  const coverW = imageAspect > 0 && frameAspect > 0 && imageAspect > frameAspect
    ? imageAspect / frameAspect : 1;
  const coverH = imageAspect > 0 && frameAspect > 0 && imageAspect < frameAspect
    ? frameAspect / imageAspect : 1;
  img.style.setProperty('--cover-w', coverW.toFixed(6));
  img.style.setProperty('--cover-h', coverH.toFixed(6));
  img.style.setProperty('--bx', `${c.x.toFixed(3)}%`);
  img.style.setProperty('--by', `${c.y.toFixed(3)}%`);
  img.style.setProperty('--bz', c.z.toFixed(4));
  return c;
}

export function tintChrome(wall, bannerImg, choice, crop) {
  // The artist's word is final; 'auto' (and anything unrecognised) is read.
  // 'none' is a word like any other: it says do not read the photograph and do
  // not shade it, so there is nothing to measure and the banner is left alone.
  if (choice === 'light' || choice === 'dark' || choice === 'none') {
    document.body.dataset.chrome = choice;
    return;
  }
  let chrome = DARK_WALLS.has(wall) ? 'light' : 'dark';
  if (bannerImg?.naturalWidth) {
    const lum = bandLuminance(bannerImg, crop);
    if (lum != null) chrome = lum > 0.55 ? 'dark' : 'light';
  }
  document.body.dataset.chrome = chrome;
}

function bandLuminance(img, crop) {
  try {
    const w = 48;
    const h = Math.max(1, Math.round(w * 0.18));   // the top band, not the whole photo
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    // The crop is DATA now, not something to infer from layout. This used to
    // read the image's own box and assume object-fit had centred it, which was
    // true only while nobody could pan or zoom.
    //
    // Be precise about what was broken, because two of the three quantities
    // were always fine and a reader who "fixes" them repairs nothing. `scale`
    // was correct: the zoom appears in both terms of max(box.w/nw, box.h/nh)
    // and cancels. `bandH` was correct: source-to-screen is s*z, so the
    // header's pixels are hdr/(s*z) of source by definition. The defect was
    // that box.height belonged to the SCALED IMAGE while the visible region is
    // bounded by the FRAME, so visH inherited a stray zoom, and srcY, computed
    // from visH by assuming a centred crop, was the thing that pointed at the
    // wrong part of the photograph: 150px out at z=2, 225px at z=4, and wrong
    // at z=1 the instant anyone panned. Nothing threw. The header simply took
    // its ink from a band nobody was looking at.
    //
    // So the offset arrives as data and the image's box is never read. The one
    // surviving layout read is the FRAME's, which is safe precisely because
    // the frame is the element the geometry moved onto: it carries no
    // transform, so it means what it says.
    const frame = img.parentElement;
    const box = frame?.getBoundingClientRect();
    if (!box?.width || !box.height) return null;
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!nw || !nh) return null;
    const z = Math.max(1, Number(crop?.z) || 1);
    const s = Math.max(box.width / nw, box.height / nh);
    // The source rectangle actually inside the frame, given cover, pan and zoom.
    const visW = Math.min(nw, box.width / (s * z));
    const visH = Math.min(nh, box.height / (s * z));
    const dx = ((Number(crop?.x) || 0) / 100) * box.width;
    const dy = ((Number(crop?.y) || 0) / 100) * box.height;
    const cx = (nw - box.width / s) / 2 + (box.width / 2 - dx / z) / s;
    const cy = (nh - box.height / s) / 2 + (box.height / 2 - dy / z) / s;
    const srcX = Math.max(0, Math.min(nw - visW, cx - visW / 2));
    const srcY = Math.max(0, Math.min(nh - visH, cy - visH / 2));
    const hdr = parseFloat(getComputedStyle(document.documentElement)
      .getPropertyValue('--hdr-h')) || 112;
    const bandH = Math.max(1, Math.min(visH, hdr / (s * z)));
    ctx.drawImage(img, srcX, srcY, visW, bandH, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    let sum = 0;
    let n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 8) continue;              // skip anything transparent
      sum += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
      n += 1;
    }
    return n ? sum / n : null;
  } catch {
    // A tainted canvas or a browser refusing getImageData: the wall keeps the vote.
    return null;
  }
}
