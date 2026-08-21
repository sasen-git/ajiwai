// Rule-based matching: colour harmony + busyness balance + size fit,
// modulated by a "direction" (vibe): cohesive pieces blend into the room,
// statement pieces anchor it as a focal point. Size is a hard filter:
// originals are fixed-size, so a piece matches only if it (bare, or grown
// by some frame on the 0–100 slider) lands inside the marked wall space.

import { hueDelta, colorName } from './color.js';

const SAT_MIN = 0.15;

// The frame slider: 0 = no frame, 1–100 sweeps through genres of real,
// easily purchasable frame styles, getting thicker and more dramatic as the
// value rises — up to 1/3 of the piece's smaller side.
export const FRAME_GENRES = [
  { id: 'gallery-black', name: 'Gallery black', base: '#1f1c18', edge: '#0e0d0b' },
  { id: 'float-black', name: 'Black float', base: '#23201c', edge: '#0f0e0c', gap: true },
  { id: 'oak', name: 'Natural oak', base: '#c9a878', edge: '#a9885c', grain: '#a5895e' },
  { id: 'walnut', name: 'Walnut', base: '#5a3a26', edge: '#3a2618', grain: '#6d4a2f' },
  { id: 'rustic', name: 'Rustic barnwood', base: '#8a6b4f', edge: '#54402e', grain: '#66503a', rough: true },
  { id: 'gallery-white', name: 'White gallery', base: '#f4f1ea', edge: '#cfc8b8' },
  { id: 'crimson', name: 'Crimson lacquer', base: '#8e2f2a', edge: '#571b17', sheen: ['#b8473f', '#571b17'] },
  { id: 'forest', name: 'Forest green', base: '#2f4a3a', edge: '#1b2e23', grain: '#3d5c49' },
  { id: 'plum', name: 'Plum lacquer', base: '#332d42', edge: '#1a1722', sheen: ['#4a4463', '#1c1926'] },
  { id: 'asym', name: 'Asymmetric colour-block', base: '#d8503f', base2: '#22355c', edge: '#1a2745',
    sides: { t: 0.55, r: 1, b: 1.8, l: 1 } },
  { id: 'gilded', name: 'Gilded classic', base: '#c39b4a', edge: '#6e5220', sheen: ['#e6c87e', '#8f6b2c'] },
  { id: 'ornate-gold', name: 'Ornate gilded', base: '#b8923f', edge: '#5f4718', sheen: ['#e2c277', '#7a5c22'], ornate: true },
  { id: 'baroque', name: 'Baroque carved', base: '#7a5426', edge: '#3a290f', sheen: ['#caa25a', '#4a3312'], ornate: true },
];

// A family filter re-maps the whole 1–100 range onto a subset of genres, so
// thickness still ramps to the maximum within any family (a thick rustic wood
// frame lives at wood/100, not buried mid-slider).
export const FRAME_FAMILIES = {
  all: FRAME_GENRES.map((g) => g.id),
  black: ['gallery-black', 'float-black'],
  // 'walnut' has no tab of its own any more (species is a wood choice now); it
  // stays here so saved rooms from before the merge still resolve.
  walnut: ['walnut'],
  wood: ['oak', 'walnut', 'rustic'],
  artistic: ['crimson', 'forest', 'plum', 'asym'],
  gold: ['gilded', 'ornate-gold', 'baroque'],
};

const GENRE_BY_ID = Object.fromEntries(FRAME_GENRES.map((g) => [g.id, g]));

// --- wood: species x finish -------------------------------------------------
// One wood tab, with the two choices a framer actually offers you: the species
// (its natural colour and how loud the grain is) and the finish laid over it.
// The slider is then free to mean only one thing: how thick the moulding is.
export const WOOD_TYPES = [
  // grainA is how loudly the grain reads, open-pored species highest
  { id: 'oak', name: 'oak', base: '#c9a878', edge: '#a9885c', grain: '#8a6c42', grainA: 0.95 },
  { id: 'ash', name: 'ash', base: '#ddceb2', edge: '#b9a686', grain: '#a08d68', grainA: 0.8 },
  { id: 'maple', name: 'maple', base: '#e2caa2', edge: '#bfa079', grain: '#bda478', grainA: 0.4 },
  { id: 'pine', name: 'pine', base: '#dcbb85', edge: '#b08f5f', grain: '#a8853f', grainA: 0.7 },
  { id: 'cherry', name: 'cherry', base: '#a25a34', edge: '#6a3520', grain: '#7d3f22', grainA: 0.5 },
  { id: 'walnut', name: 'walnut', base: '#5a3a26', edge: '#3a2618', grain: '#2f1d10', grainA: 0.85 },
  { id: 'mahogany', name: 'mahogany', base: '#6b2f1c', edge: '#3a1810', grain: '#3d160a', grainA: 0.65 },
  { id: 'barnwood', name: 'barnwood', base: '#8a6b4f', edge: '#54402e', grain: '#42311f', grainA: 1.1, rough: true },
];

// Finishes are a stain multiplier plus an optional pigment mixed over it, so
// every finish works on every species instead of needing a colour per pair.
export const WOOD_TONES = [
  { id: 'natural', name: 'natural', mul: 1, tint: null, mix: 0 },
  { id: 'honey', name: 'honey', mul: 1.06, tint: '#c9903f', mix: 0.26 },
  { id: 'golden', name: 'golden', mul: 1.02, tint: '#b8853a', mix: 0.4 },
  { id: 'chestnut', name: 'chestnut', mul: 0.82, tint: '#6d4023', mix: 0.42 },
  // dark stains keep a lower pigment mix than they would in life, so the
  // species underneath still reads in the picker instead of going to mud
  { id: 'cocoa', name: 'cocoa', mul: 0.62, tint: '#43291a', mix: 0.4 },
  { id: 'espresso', name: 'espresso', mul: 0.46, tint: '#2a1a11', mix: 0.4 },
  { id: 'ebony', name: 'ebony', mul: 0.28, tint: '#14100c', mix: 0.6 },
  { id: 'driftwood', name: 'driftwood', mul: 0.95, tint: '#9b968c', mix: 0.48 },
  { id: 'whitewash', name: 'whitewash', mul: 1, tint: '#efe9dd', mix: 0.62 },
];

export const WOOD_TYPE_BY_ID = Object.fromEntries(WOOD_TYPES.map((w) => [w.id, w]));
export const WOOD_TONE_BY_ID = Object.fromEntries(WOOD_TONES.map((w) => [w.id, w]));

const hexRgb = (h) => {
  const v = parseInt(h.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};
const rgbHex = (r, g, b) => '#' + [r, g, b]
  .map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');

// species + finish → a genre the frame renderer already knows how to draw.
export function woodGenre(typeId, toneId) {
  const ty = WOOD_TYPE_BY_ID[typeId] ?? WOOD_TYPES[0];
  const tn = WOOD_TONE_BY_ID[toneId] ?? WOOD_TONES[0];
  const finish = (hex) => {
    const [r, g, b] = hexRgb(hex);
    const [tr, tg, tb] = tn.tint ? hexRgb(tn.tint) : [r, g, b];
    const m = tn.tint ? tn.mix : 0;
    return rgbHex(r * tn.mul * (1 - m) + tr * m,
      g * tn.mul * (1 - m) + tg * m,
      b * tn.mul * (1 - m) + tb * m);
  };
  return {
    id: `wood:${ty.id}:${tn.id}`,
    name: tn.id === 'natural' ? ty.name : `${tn.name} ${ty.name}`,
    base: finish(ty.base), edge: finish(ty.edge), grain: finish(ty.grain),
    grainA: ty.grainA, rough: ty.rough,
  };
}

// index (+ family lens) → concrete frame: genre + per-side depth in cm.
// opts.woodType / opts.woodTone override the genre inside the wood family, so
// there the slider only sets thickness.
export function frameSpec(index, wCm, hCm, family = 'all', opts = {}) {
  const i = Math.max(0, Math.min(100, Math.round(index || 0)));
  if (i === 0) return { index: 0, name: 'No frame', addCm: 0, genre: null, t: 0 };
  const ids = FRAME_FAMILIES[family] ?? FRAME_FAMILIES.all;
  const n = ids.length;
  const pos = ((i - 1) * n) / 100;
  const wood = family === 'wood' && opts.woodType
    ? woodGenre(opts.woodType, opts.woodTone) : null;
  const genre = wood ?? GENRE_BY_ID[ids[Math.min(n - 1, Math.floor(pos))]];
  const maxTh = Math.min(wCm, hCm) / 3;
  const addCm = Math.max(0.8, Math.pow(i / 100, 1.15) * maxTh);
  const t = pos - Math.floor(pos); // position within the genre slot (detail intensity)
  return { index: i, name: genre.name, addCm, genre, t };
}

function saturated(palette) {
  return palette.filter((c) => c.s >= SAT_MIN && c.l > 0.08 && c.l < 0.92);
}

// Fraction of the palette (by weight) that is unsaturated.
export function neutrality(palette) {
  return palette.reduce((s, c) => s + (c.s < SAT_MIN ? c.weight : 0), 0);
}

// Room character → suggested direction.
export function resolveVibe(room) {
  const busy = room.busyness;
  const neut = neutrality(room.palette);
  if (busy > 0.55) {
    return { mode: 'cohesive', copy: 'lively room — calm, cohesive pieces will balance it' };
  }
  if (busy < 0.33 && neut > 0.7) {
    return { mode: 'statement', copy: 'calm, neutral room — a statement piece could anchor it' };
  }
  if (busy < 0.33) {
    return { mode: 'balanced', copy: 'calm room with an established palette — echo it, or contrast it' };
  }
  return { mode: 'balanced', copy: 'balanced room — most directions work' };
}

const VIBE_WEIGHTS = {
  balanced: { complement: 0.4, cohesion: 0.35, contrast: 0.25 },
  cohesive: { complement: 0.15, cohesion: 0.6, contrast: 0.25 },
  statement: { complement: 0.55, cohesion: 0.1, contrast: 0.35 },
};

// What busyness we want from the art, per direction.
function busyTarget(mode, roomBusy) {
  if (mode === 'cohesive') return Math.min(1 - roomBusy, roomBusy + 0.15);
  if (mode === 'statement') return Math.min(1, 1 - roomBusy + 0.2);
  return 1 - roomBusy;
}

// Interior-style affinities, inferred from era, medium and subject.
// Deliberately light-touch — real style intelligence is the phase 3 ML work.
export function deriveStyles(meta) {
  const styles = new Set(['traditional']);
  const medium = (meta.medium || '').toLowerCase();
  const title = (meta.title || '').toLowerCase();
  const year = parseInt(((meta.date || '').match(/\d{3,4}/) || [])[0], 10);

  if (medium.includes('ink')) {
    styles.add('minimalist');
    styles.add('japandi');
    styles.delete('traditional');
  }
  if (/sea|boat|harbor|harbour|beach|coast|river|lake|marine|bay/.test(title)) styles.add('coastal');
  if (/flower|floral|garden|chrysanthemum|fruit|still life/.test(title)) styles.add('boho');
  if (year >= 1860) styles.add('mid-century');
  if (year && year < 1700) styles.add('industrial');
  return [...styles];
}

// Piecewise-linear harmony curve over hue separation (degrees).
const ANCHORS = [
  [0, 0.65], [30, 0.8], [60, 0.35], [90, 0.3], [120, 0.75], [150, 0.85], [180, 1.0],
];

function harmonyValue(d) {
  for (let i = 1; i < ANCHORS.length; i++) {
    const [x1, y1] = ANCHORS[i - 1];
    const [x2, y2] = ANCHORS[i];
    if (d <= x2) return y1 + ((d - x1) / (x2 - x1)) * (y2 - y1);
  }
  return 1;
}

export function busynessLabel(b) {
  if (b < 0.33) return 'calm';
  if (b < 0.6) return 'moderate';
  return 'busy';
}

// prefs: {targetWCm, targetHCm, tolerance, vibe, roomStyle, fmtDims}
// Returns null when the piece cannot fit the marked space with any frame.
export function scoreArtwork(room, art, meta, prefs) {
  if (!meta.widthCm || !meta.heightCm) return null;
  const vibe = prefs.vibe ?? 'balanced';
  const weights = VIBE_WEIGHTS[vibe];

  // --- size: search the slider for the frame that best fills the space -----
  let best = null;
  for (let i = 0; i <= 100; i++) {
    const spec = frameSpec(i, meta.widthCm, meta.heightCm);
    const effW = meta.widthCm + 2 * spec.addCm;
    const effH = meta.heightCm + 2 * spec.addCm;
    const devW = Math.abs(effW - prefs.targetWCm) / prefs.targetWCm;
    const devH = Math.abs(effH - prefs.targetHCm) / prefs.targetHCm;
    if (devW > prefs.tolerance || devH > prefs.tolerance) continue;
    const dev = (devW + devH) / 2;
    if (!best || dev < best.dev) {
      best = { spec, dev, effW: Math.round(effW), effH: Math.round(effH) };
    }
  }
  if (!best) return null;
  const sizeFit = 1 - best.dev / prefs.tolerance;

  // frame style names come from the app's default family (thickness is
  // family-independent, so the fit itself is unchanged)
  const styleName = best.spec.index === 0
    ? 'No frame'
    : frameSpec(best.spec.index, meta.widthCm, meta.heightCm, prefs.frameFamily ?? 'all').name;

  const fmt = prefs.fmtDims ?? ((w, h) => `${Math.round(w)} × ${Math.round(h)} cm`);
  const reasons = [];
  if (best.spec.index === 0) {
    reasons.push({
      w: 0.45 + sizeFit * 0.2,
      text: `true size ${fmt(meta.widthCm, meta.heightCm)} — fits your marked space as-is`,
    });
  } else {
    reasons.push({
      w: 0.45 + sizeFit * 0.2,
      text: `a ${styleName.toLowerCase()} frame brings it to ${fmt(best.effW, best.effH)}`,
    });
  }

  const wall = room.palette[0];
  const roomSat = saturated(room.palette);
  const artSat = saturated(art.palette);

  // --- colour harmony ------------------------------------------------------
  const anchor = wall.s >= 0.12 ? wall : (roomSat[0] ?? null);
  const anchorLabel = anchor === wall ? 'wall' : 'accents';

  let complement = 0.55;
  if (anchor && artSat.length) {
    let top = null;
    for (const c of artSat) {
      const v = harmonyValue(hueDelta(anchor.h, c.h));
      if (!top || v > top.v) top = { v, c };
    }
    complement = top.v;
    if (top.v >= 0.9) {
      reasons.push({ w: top.v, text: `${colorName(top.c)} tones complement your ${colorName(anchor)} ${anchorLabel}` });
    } else if (top.v >= 0.75) {
      reasons.push({ w: top.v * 0.9, text: `${colorName(top.c)} harmonises with your ${colorName(anchor)} ${anchorLabel}` });
    }
  } else if (!anchor && artSat.length) {
    const strongest = artSat.reduce((a, b) => (b.s > a.s ? b : a));
    complement = 0.5 + 0.5 * strongest.s;
    reasons.push({ w: complement, text: `adds a pop of ${colorName(strongest)} to your neutral room` });
  } else {
    reasons.push({ w: 0.3, text: 'quiet, tonal piece' });
  }

  let cohesion = 0;
  for (const c of art.palette) {
    const matches = room.palette.some((rc) => {
      const bothNeutral = c.s < SAT_MIN && rc.s < SAT_MIN;
      return bothNeutral
        ? Math.abs(c.lab.L - rc.lab.L) < 18
        : c.s >= SAT_MIN && rc.s >= SAT_MIN && hueDelta(c.h, rc.h) < 35;
    });
    if (matches) cohesion += c.weight;
  }
  cohesion = Math.min(1, cohesion);
  if (cohesion >= 0.55) {
    reasons.push({
      w: vibe === 'cohesive' ? 0.85 : 0.5 + cohesion / 2,
      text: vibe === 'cohesive'
        ? 'sits quietly within your existing palette'
        : "echoes your room's existing palette",
    });
  }

  const totalW = art.palette.reduce((s, c) => s + c.weight, 0);
  const artL = art.palette.reduce((s, c) => s + c.lab.L * c.weight, 0) / totalW;
  const dL = Math.abs(artL - wall.lab.L);
  let contrast;
  if (dL < 15) contrast = (dL / 15) * 0.9;
  else if (dL <= 45) contrast = 1;
  else contrast = Math.max(0, 1 - (dL - 45) / 30);
  if (contrast === 1) {
    reasons.push({ w: 0.55, text: 'stands out against the wall without clashing' });
  }

  const harmony =
    weights.complement * complement + weights.cohesion * cohesion + weights.contrast * contrast;

  // --- busyness fit for the chosen direction -------------------------------
  const target = busyTarget(vibe, room.busyness);
  const busyFit = 1 - Math.min(1, Math.abs(art.busyness - target));
  if (busyFit >= 0.75) {
    if (room.busyness > 0.55) {
      reasons.push({ w: busyFit * 0.8, text: 'calm composition balances a lively room' });
    } else if (vibe === 'statement' && art.busyness > 0.5) {
      reasons.push({ w: busyFit * 0.85, text: 'bold enough to be the wall’s focal point' });
    } else if (art.busyness > 0.55) {
      reasons.push({ w: busyFit * 0.8, text: 'adds visual energy to a calm space' });
    }
  }

  // --- interior-style affinity (light bonus) --------------------------------
  let styleBonus = 0;
  if (prefs.roomStyle && prefs.roomStyle !== 'any' && meta.styles?.includes(prefs.roomStyle)) {
    styleBonus = 0.06;
    reasons.push({ w: 0.5, text: `suits a ${prefs.roomStyle} scheme` });
  }

  const score = Math.min(1, 0.5 * harmony + 0.3 * busyFit + 0.2 * sizeFit + styleBonus);
  reasons.sort((a, b) => b.w - a.w);
  return {
    score,
    reasons: reasons.slice(0, 2).map((r) => r.text),
    fit: { frameIndex: best.spec.index, name: styleName, effW: best.effW, effH: best.effH },
  };
}
