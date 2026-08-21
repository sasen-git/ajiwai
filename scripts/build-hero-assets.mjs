#!/usr/bin/env node
// Build optimized assets + data manifest for the homepage hero demo.
// Sources: Demo_Pic/ (rooms with art + Art_Removed_PNG/) and art/ (decoy pieces).
// Output:  hero/assets/*.webp + hero/hero-data.json
//
// The originals and the AI-removed versions don't align perfectly, so
// crossfading between them shows a visible room shift. Instead: the stage
// shows ONE base image (the bare room) and per-artwork feathered overlay
// cutouts (taken from the original, resized onto the base grid). "With art"
// = overlays at opacity 1; the tile is the same composite baked flat. The
// room outside the art region is literally the same pixels at all times.
//
// Debug: pass --debug to also write rect-overlay previews (HERO_DEBUG_DIR).

import sharp from 'sharp';
import { mkdirSync, writeFileSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PIC = join(ROOT, 'Demo_Pic');
const REMOVED = join(PIC, 'Art_Removed_PNG');
const OUT = join(ROOT, 'hero', 'assets');
const DEBUG_OUT = process.env.HERO_DEBUG_DIR || '/tmp/hero-debug';
const DEBUG = process.argv.includes('--debug');
mkdirSync(OUT, { recursive: true });
if (DEBUG) mkdirSync(DEBUG_OUT, { recursive: true });

// Every photo is a full demo room; array order = belt order. Artwork
// rects/quads are computed by diffing original vs bare (see diffRegions).
const ROOMS = [
  {
    id: 'midcentury',
    orig: join(PIC, '04_mid-century_portrait-with-two-lemons_1365x1820.jpg'),
    empty: join(REMOVED, '01_living-room_red-portrait-removed.png'),
    style: 'Mid-century modern',
    busyness: 'Low',
    artCount: 1,
  },
  {
    id: 'img3',
    orig: join(PIC, 'img3.png'),
    empty: join(REMOVED, '07_dining-room_yellow-abstract-removed.png'),
    style: 'Scandi rustic',
    busyness: 'Low',
    artCount: 1,
  },
  {
    id: 'Photo2',
    orig: join(PIC, 'Photo2.jpg'),
    empty: join(REMOVED, '15_living-room_right-wall-portrait-removed.png'),
    style: 'Vintage sunroom',
    busyness: 'High',
    artCount: 1,
  },
  {
    id: 'eclectic',
    orig: join(PIC, '06_eclectic_figure-and-white-orb_1284x1847.jpg'),
    empty: join(REMOVED, '02_lounge_figurative-orb-art-removed.png'),
    style: 'Eclectic modern',
    busyness: 'Medium',
    artCount: 1,
  },
  {
    id: 'img5',
    orig: join(PIC, 'img5.jpg'),
    empty: join(REMOVED, '09_living-room_seated-figure-art-removed.png'),
    style: 'Contemporary playful',
    busyness: 'Medium',
    artCount: 1,
  },
  {
    id: 'img10',
    orig: join(PIC, 'img10.jpg'),
    empty: join(REMOVED, '04_dining-room_dark-landscape-removed.png'),
    style: 'Rustic modern',
    busyness: 'Medium',
    artCount: 1,
  },
  {
    id: 'moody',
    orig: join(PIC, '13_moody_antique-male-portrait_1280x1572.jpg'),
    empty: join(REMOVED, '03_sitting-room_antique-portrait-removed.png'),
    style: 'Antique · moody',
    busyness: 'Medium',
    artCount: 1,
  },
  {
    id: 'img6',
    orig: join(PIC, 'img6.png'),
    empty: join(REMOVED, '10_lounge_tennis-court-photo-removed.png'),
    style: 'Warm minimal',
    busyness: 'Low',
    artCount: 1,
    // the photograph's white mat vanishes against the white wall in the
    // diff, so the full framed bounds (thin warm frame + mat) are pinned.
    // Grid-measured on the 602px source; rect carries ~5px of safety so the
    // edge feather never touches the thin frame line.
    rectsOverride: [[0.240, 0.087, 0.514, 0.396]],
    quadsOverride: [[[0.2475, 0.1013], [0.7442, 0.0947], [0.7458, 0.4668], [0.2525, 0.4751]]],
  },
  {
    id: 'img8',
    orig: join(PIC, 'img8.jpg'),
    empty: join(REMOVED, '12_bedroom_central-green-art-removed.png'),
    style: 'Mediterranean calm',
    busyness: 'Low',
    artCount: 1,
  },
  {
    id: 'bedroom',
    orig: join(PIC, 'img13.jpg'),
    empty: join(REMOVED, '06_bedroom_two-large-artworks-removed.png'),
    style: 'Casual eclectic',
    busyness: 'High',
    artCount: 2,
  },
  {
    id: 'img4',
    orig: join(PIC, 'img4.jpg'),
    empty: join(REMOVED, '08_dining-room_wood-artwork-removed.png'),
    style: 'Japandi',
    busyness: 'Medium',
    artCount: 1,
  },
  {
    id: 'img9',
    orig: join(PIC, 'img9.jpg'),
    empty: join(REMOVED, '13_bedroom_large-abstract-canvas-removed.png'),
    style: 'Moody contemporary',
    busyness: 'Medium',
    artCount: 1,
  },
  {
    id: 'Photo1_',
    orig: join(PIC, 'Photo1_.jpg'),
    empty: join(REMOVED, '14_living-room_large-brown-art-removed.png'),
    style: 'Warm modernist',
    busyness: 'Medium',
    artCount: 1,
  },
  {
    id: 'img7',
    orig: join(PIC, 'img7.jpg'),
    empty: join(REMOVED, '11_living-room_large-gray-abstract-removed.png'),
    style: 'Soft modern',
    busyness: 'Medium',
    artCount: 1,
  },
  {
    id: 'img11',
    orig: join(PIC, 'img11.png'),
    empty: join(REMOVED, '05_kitchen_black-yellow-portrait-removed.png'),
    style: 'Utility eclectic',
    busyness: 'Medium',
    artCount: 1,
  },
];

// no more analysis-only fillers: every photo runs the full demo
const FILLER = [];

const DECOY_COUNT = 12;

// --- color analysis ------------------------------------------------------
async function pixelsOf(input, size = 64) {
  const { data, info } = await sharp(input)
    .resize(size, size, { fit: 'inside' })
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = [];
  for (let i = 0; i < info.width * info.height; i++)
    px.push([data[i * 3], data[i * 3 + 1], data[i * 3 + 2]]);
  return px;
}

const hex = rgb => '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');

// tiny median-cut quantizer
function medianCut(px, n = 5) {
  let boxes = [px];
  while (boxes.length < n) {
    boxes.sort((a, b) => spread(b) - spread(a));
    const box = boxes.shift();
    if (!box || box.length < 2) { boxes.push(box); break; }
    const axis = widestAxis(box);
    box.sort((p, q) => p[axis] - q[axis]);
    const mid = box.length >> 1;
    boxes.push(box.slice(0, mid), box.slice(mid));
  }
  return boxes.map(box =>
    hex([0, 1, 2].map(c => box.reduce((s, p) => s + p[c], 0) / box.length))).sort();
}
const spread = box => Math.max(...[0, 1, 2].map(c => axisRange(box, c))) * box.length;
const axisRange = (box, c) => {
  let lo = 255, hi = 0;
  for (const p of box) { if (p[c] < lo) lo = p[c]; if (p[c] > hi) hi = p[c]; }
  return hi - lo;
};
const widestAxis = box => [0, 1, 2].reduce((a, c) => axisRange(box, c) > axisRange(box, a) ? c : a, 0);

// accent tones: saturated outlier hues that make an image pop.
// bucket saturated pixels by hue, return the mean color of the top buckets.
function accentTones(px, n = 3, minS = 0.32, bucketDeg = 30) {
  const buckets = new Map();
  for (const [r, g, b] of px) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const v = max / 255, s = max ? (max - min) / max : 0;
    if (s < minS || v < 0.18 || v > 0.97) continue;
    const d = max - min;
    let h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const key = Math.floor(h * 60 / bucketDeg);
    const cur = buckets.get(key) || [0, 0, 0, 0];
    buckets.set(key, [cur[0] + 1, cur[1] + r, cur[2] + g, cur[3] + b]);
  }
  const min = px.length * 0.004;
  return [...buckets.values()]
    .filter(b => b[0] >= min)
    .sort((a, b) => b[0] - a[0]).slice(0, n)
    .map(b => hex([b[1] / b[0], b[2] / b[0], b[3] / b[0]]));
}

// --- small hsl toolkit for the suggested-art-palette harmonizers ---------
function hex2hsl(hx) {
  const r = parseInt(hx.slice(1, 3), 16) / 255, g = parseInt(hx.slice(3, 5), 16) / 255,
    b = parseInt(hx.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hsl2hex(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s, xx = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, xx, 0] : h < 120 ? [xx, c, 0] : h < 180 ? [0, c, xx]
    : h < 240 ? [0, xx, c] : h < 300 ? [xx, 0, c] : [c, 0, xx];
  return hex([(r + m) * 255, (g + m) * 255, (b + m) * 255]);
}
// primaries of the piece, its saturated highlight colors (e.g. the boxer's
// yellow gloves: small in area, loud in effect, invisible to median-cut),
// plus a few colors that live within that palette (tint/analogous/shade)
const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
function suggestedArtPalette(px) {
  const primaries = medianCut(px, 3);
  const primHsl = primaries.map(hex2hsl);
  const highlights = accentTones(px, 10, 0.38, 15).filter(hx => {
    const [h, s] = hex2hsl(hx);
    return s > 0.3 && primHsl.every(([ph, ps]) => ps < 0.12 || hueDist(h, ph) > 28);
  }).slice(0, 2);
  const hsls = [...primHsl].sort((a, b) => b[1] - a[1]);
  const p = hsls[0], q = hsls[1] || hsls[0];
  const harmonizers = [
    hsl2hex(p[0], p[1] * 0.9, Math.min(0.92, p[2] + (1 - p[2]) * 0.45)),
    hsl2hex(p[0] + 28, p[1] * 0.8, p[2]),
    hsl2hex(q[0], q[1] * 0.85, q[2] * 0.6),
  ];
  return [...primaries, ...highlights, ...harmonizers].slice(0, 6);
}

// --- find the true artwork region: diff the original against the bare
// version. The changed pixels ARE the artwork, so rects and perspective
// quads come out exact instead of hand-eyeballed.
async function diffRegions(origPath, emptyPath, count = 1) {
  const W = 640, T = 26, CELL = 8;
  const m = await sharp(origPath).metadata();
  const H = Math.round(W * m.height / m.width);
  const a = await sharp(origPath).resize(W, H, { fit: 'fill' }).greyscale().blur(1.6).raw().toBuffer();
  const b = await sharp(emptyPath).resize(W, H, { fit: 'fill' }).greyscale().blur(1.6).raw().toBuffer();
  const gw = Math.ceil(W / CELL), gh = Math.ceil(H / CELL);
  const counts = new Int32Array(gw * gh);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    if (Math.abs(a[y * W + x] - b[y * W + x]) > T)
      counts[((y / CELL) | 0) * gw + ((x / CELL) | 0)]++;
  // a cell must be mostly-different to count: kills texture/alignment noise
  const solid = new Uint8Array(gw * gh);
  for (let i = 0; i < counts.length; i++) solid[i] = counts[i] >= CELL * CELL * 0.45 ? 1 : 0;

  // connected components over solid cells; keep the largest `count`
  const seen = new Uint8Array(gw * gh), comps = [];
  for (let i = 0; i < solid.length; i++) {
    if (!solid[i] || seen[i]) continue;
    const stack = [i], cells = []; seen[i] = 1;
    while (stack.length) {
      const c = stack.pop(); cells.push(c);
      const cx = c % gw, cy = (c / gw) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const n = ny * gw + nx;
        if (solid[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
      }
    }
    comps.push(cells);
  }
  comps.sort((p, q) => q.length - p.length);
  const chosen = comps.slice(0, count)
    .sort((p, q) => Math.min(...p.map(c => c % gw)) - Math.min(...q.map(c => c % gw)));

  return chosen.map(cells => {
    const cellSet = new Set(cells);
    const pts = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (Math.abs(a[y * W + x] - b[y * W + x]) <= T) continue;
      if (!cellSet.has(((y / CELL) | 0) * gw + ((x / CELL) | 0))) continue;
      pts.push([x, y]);
    }
    // percentile-trimmed extents for the rect
    const q = (arr, f) => arr[Math.max(0, Math.min(arr.length - 1, Math.round(f * (arr.length - 1))))];
    const byX = pts.map(p => p[0]).sort((u, v) => u - v);
    const byY = pts.map(p => p[1]).sort((u, v) => u - v);
    const x0 = q(byX, 0.004), x1 = q(byX, 0.996);
    const y0 = q(byY, 0.004), y1 = q(byY, 0.996);

    // quad: fit a robust line to each visible edge and intersect them.
    // Occluders (a chair in front of a canvas) can only HIDE artwork, so
    // the true edge is the envelope of the boundary samples; iterative
    // trimming pulls the fit onto it and corners extrapolate naturally
    // behind whatever blocks them.
    const minYc = new Map(), maxYc = new Map(), minXr = new Map(), maxXr = new Map();
    for (const [x, y] of pts) {
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      if (!minYc.has(x) || y < minYc.get(x)) minYc.set(x, y);
      if (!maxYc.has(x) || y > maxYc.get(x)) maxYc.set(x, y);
      if (!minXr.has(y) || x < minXr.get(y)) minXr.set(y, x);
      if (!maxXr.has(y) || x > maxXr.get(y)) maxXr.set(y, x);
    }
    const lsq = (ps) => {
      const n = ps.length;
      let st = 0, sv = 0, stt = 0, stv = 0;
      for (const [t, v] of ps) { st += t; sv += v; stt += t * t; stv += t * v; }
      const den = n * stt - st * st;
      const m = Math.abs(den) < 1e-9 ? 0 : (n * stv - st * sv) / den;
      return { m, c: (sv - m * st) / n };
    };
    // RANSAC over the envelope: a candidate edge is only valid if (almost)
    // no sample lies beyond it. An occluder's silhouette may have more
    // samples, but the true artwork edge always lies outside it, so the
    // occluder line collects violations and loses.
    const fitEdge = (map, side) => {                 // side: 'min' | 'max'
      const S = [...map.entries()];
      if (S.length < 6) return lsq(S);
      const step = Math.max(1, Math.ceil(S.length / 80));
      const dec = S.filter((_, i) => i % step === 0);
      const maxViol = Math.max(2, S.length * 0.02);
      let best = null;
      for (let i = 0; i < dec.length; i++) for (let j = i + 1; j < dec.length; j++) {
        const [t1, v1] = dec[i], [t2, v2] = dec[j];
        if (Math.abs(t2 - t1) < 6) continue;
        const m = (v2 - v1) / (t2 - t1);
        if (Math.abs(m) > 0.35) continue;            // edges are near-axis-aligned
        const c = v1 - m * t1;
        let viol = 0, support = 0;
        for (const [t, v] of S) {
          const d = v - (m * t + c);
          if (side === 'min' ? d < -3 : d > 3) { if (++viol > maxViol) break; }
          else if (Math.abs(d) <= 3) support++;
        }
        if (viol <= maxViol && (!best || support > best.support)) best = { m, c, support };
      }
      if (!best) return lsq(S);
      const inl = S.filter(([t, v]) => Math.abs(v - (best.m * t + best.c)) <= 3);
      return inl.length >= 5 ? lsq(inl) : { m: best.m, c: best.c };
    };
    const top = fitEdge(minYc, 'min');               // y = m x + c
    const bottom = fitEdge(maxYc, 'max');
    const left = fitEdge(minXr, 'min');              // x = m y + c
    const right = fitEdge(maxXr, 'max');
    const meet = (h, v) => {                         // horiz(y of x) with vert(x of y)
      const x = (v.m * h.c + v.c) / (1 - v.m * h.m);
      return [x, h.m * x + h.c];
    };
    const clamp = ([x, y]) =>
      [Math.min(W - 1, Math.max(0, x)), Math.min(H - 1, Math.max(0, y))];
    const tl = clamp(meet(top, left)), tr = clamp(meet(top, right));
    const br = clamp(meet(bottom, right)), bl = clamp(meet(bottom, left));

    const P = 3;
    const rx0 = Math.max(0, x0 - P), ry0 = Math.max(0, y0 - P);
    const rx1 = Math.min(W - 1, x1 + P), ry1 = Math.min(H - 1, y1 + P);
    return {
      rect: [rx0 / W, ry0 / H, (rx1 - rx0) / W, (ry1 - ry0) / H].map(v => +v.toFixed(4)),
      quad: [tl, tr, br, bl].map(([x, y]) => [+(x / W).toFixed(4), +(y / H).toFixed(4)]),
    };
  });
}

// feathered-edge alpha mask so a pasted crop melts into the bare wall
function featherMask(w, h, f = 5) {
  return Buffer.from(
    `<svg width="${w}" height="${h}">
      <defs><filter id="b" x="-20%" y="-20%" width="140%" height="140%">
        <feGaussianBlur stdDeviation="${f}"/></filter></defs>
      <rect x="${f * 2}" y="${f * 2}" width="${w - f * 4}" height="${h - f * 4}"
        fill="#fff" filter="url(#b)"/>
    </svg>`);
}

// --- build --------------------------------------------------------------
// cache-buster: filenames stay stable on disk, but every manifest URL
// carries the build stamp so clients can never mix builds
const QV = '?v=' + Date.now().toString(36);
const manifest = { rooms: [], filler: [], decoys: [] };

for (const room of ROOMS) {
  const metaO = await sharp(room.orig).metadata();
  const metaE = await sharp(room.empty).metadata();
  const W = 1200, H = Math.round(W * metaE.height / metaE.width);

  const regions = await diffRegions(room.orig, room.empty, room.artCount);
  room.rects = room.rectsOverride || regions.map(r => r.rect);
  room.quads = room.quadsOverride || regions.map(r => r.quad);

  const emptyBuf = await sharp(room.empty).resize(W, H).png().toBuffer();

  // cut each artwork (from the original, with a little wall margin) and
  // feather its edges; shipped as its own alpha-webp overlay for the stage
  const overlays = [];
  const overlayMeta = [];
  const arts = [];
  const MARGIN = 0.012;                                 // wall bleed around art
  for (let i = 0; i < room.rects.length; i++) {
    const [x, y, w, h] = room.rects[i];
    const mx = Math.max(0, x - MARGIN), my = Math.max(0, y - MARGIN);
    const mw = Math.min(1 - mx, w + MARGIN * 2), mh = Math.min(1 - my, h + MARGIN * 2);
    const tw = Math.round(mw * W), th = Math.round(mh * H);
    const crop = await sharp(room.orig).extract({
      left: Math.round(mx * metaO.width), top: Math.round(my * metaO.height),
      width: Math.round(mw * metaO.width), height: Math.round(mh * metaO.height),
    }).resize(tw, th, { fit: 'fill' }).toBuffer();
    const feathered = await sharp(crop)
      .composite([{ input: featherMask(tw, th), blend: 'dest-in' }])
      .png().toBuffer();
    overlays.push({ input: feathered, left: Math.round(mx * W), top: Math.round(my * H) });
    const ovName = `overlay_${room.id}_${i}.webp`;
    await sharp(feathered).webp({ quality: 82 }).toFile(join(OUT, ovName));
    overlayMeta.push({ img: ovName + QV, rect: [mx, my, mw, mh] });

    // strip thumbnail: pure artwork, inset 4% to avoid background bleed
    const ix = x + w * 0.04, iy = y + h * 0.04, iw = w * 0.92, ih = h * 0.92;
    const name = `art_${room.id}_${i}.webp`;
    await sharp(room.orig).extract({
      left: Math.round(ix * metaO.width), top: Math.round(iy * metaO.height),
      width: Math.round(iw * metaO.width), height: Math.round(ih * metaO.height),
    }).resize({ width: 480 }).webp({ quality: 80 }).toFile(join(OUT, name));
    arts.push(name);
  }
  const withBuf = await sharp(emptyBuf).composite(overlays).png().toBuffer();

  await sharp(emptyBuf).webp({ quality: 80 }).toFile(join(OUT, `room_${room.id}_empty.webp`));
  await sharp(withBuf).resize({ height: 640 }).webp({ quality: 75 })
    .toFile(join(OUT, `tile_${room.id}.webp`));

  if (DEBUG) {
    // QC render: the restored composite with the detected rect (red) and
    // the perspective quad the green outline collapses to (green)
    const dh = Math.round(800 * H / W);
    const rects = room.rects.map(([x, y, w, h]) =>
      `<rect x="${x * 800}" y="${y * dh}" width="${w * 800}" height="${h * dh}" fill="none" stroke="#ff2244" stroke-width="2" stroke-dasharray="6 5"/>`).join('');
    const quads = room.quads.map(q =>
      `<polygon points="${q.map(([px, py]) => `${px * 800},${py * dh}`).join(' ')}" fill="none" stroke="#1fa063" stroke-width="3"/>`).join('');
    const svg = Buffer.from(`<svg width="800" height="${dh}">${rects}${quads}</svg>`);
    await sharp(withBuf).resize(800).composite([{ input: svg }])
      .jpeg({ quality: 80 }).toFile(join(DEBUG_OUT, `rect_${room.id}.jpg`));
  }

  // palette + accents from the BARE room (the analysis runs pre-art);
  // the "palette that works" comes from the artwork itself
  const emptyPx = await pixelsOf(emptyBuf);
  const artPx = (await Promise.all(arts.map(n => pixelsOf(join(OUT, n), 48)))).flat();

  manifest.rooms.push({
    id: room.id, style: room.style, busyness: room.busyness,
    aspect: +(W / H).toFixed(4),
    rects: room.rects,
    quads: room.quads,
    palette: medianCut(emptyPx, 5),
    accents: accentTones(emptyPx, 3),
    artPalette: suggestedArtPalette(artPx),
    empty: `room_${room.id}_empty.webp` + QV,
    tile: `tile_${room.id}.webp` + QV,
    arts: arts.map((n) => n + QV), overlays: overlayMeta,
  });
}

for (const f of FILLER) {
  const id = f.replace(/\.\w+$/, '');
  const name = `tile_${id}.webp`;
  const meta = await sharp(join(PIC, f)).metadata();
  await sharp(join(PIC, f)).resize({ height: 640 }).webp({ quality: 75 })
    .toFile(join(OUT, name));
  const px = await pixelsOf(join(PIC, f));
  manifest.filler.push({
    id, tile: name, aspect: +(meta.width / meta.height).toFixed(4),
    palette: medianCut(px, 5), accents: accentTones(px, 3),
  });
}

const artFiles = readdirSync(join(ROOT, 'art')).filter(f => f.endsWith('.jpg')).sort();
const step = Math.max(1, Math.floor(artFiles.length / DECOY_COUNT));
for (let i = 0; i < DECOY_COUNT && i * step < artFiles.length; i++) {
  const name = `decoy_${i}.webp`;
  await sharp(join(ROOT, 'art', artFiles[i * step]))
    .resize({ width: 480 }).webp({ quality: 78 }).toFile(join(OUT, name));
  manifest.decoys.push(name + QV);
}

writeFileSync(join(ROOT, 'hero', 'hero-data.json'), JSON.stringify(manifest, null, 2));
console.log('rooms:', manifest.rooms.length, '| filler tiles:', manifest.filler.length,
  '| decoys:', manifest.decoys.length);
for (const r of manifest.rooms)
  console.log(` ${r.id}: palette ${r.palette.join(' ')} | accents ${r.accents.join(' ')} | art ${r.artPalette.join(' ')}`);
