// Photoreal ornate frames — production module.
// Builds a 9-slice frame atlas from a photographed frame (frames/src/*): keyed
// silhouette, corner blocks + centre cartouches placed unstretched, rails tiled
// in whole repeats (never stretched), tone applied as a colour filter.
// Atlases build lazily per (frame, tone, aspect-bucket) and cache in memory.
// Curation trail: Sasen picked the 13 (dev/picks/frame-picks-*), tones
// (frame-tones-*) and the Tastemaker exclusions (taste-frame-excludes-*).

const loadImg = (src) => new Promise((res, rej) => {
  const im = new Image();
  im.onload = () => res(im);
  im.onerror = () => rej(new Error('img load: ' + src));
  im.src = src;
});

export const FRAME_TONES = {
  'original':      { sepia: 0,    hue: 0,   sat: 1,    bright: 1 },
  'antique gold':  { sepia: 0.35, hue: 0,   sat: 0.75, bright: 0.8 },
  'honey':         { sepia: 0.45, hue: -5,  sat: 1.1,  bright: 0.85 },
  'bright gold':   { sepia: 0.25, hue: 0,   sat: 0.95, bright: 1.0 },
  'oak':           { sepia: 0.5,  hue: -8,  sat: 0.65, bright: 0.75 },
  'mahogany':      { sepia: 0.5,  hue: -18, sat: 1.1,  bright: 0.45 },
  'cherry':        { sepia: 0.4,  hue: -25, sat: 1.5,  bright: 0.5 },
  'black':         { sepia: 0,    hue: 0,   sat: 0.15, bright: 0.35 },
  'silver':        { sepia: 0,    hue: 0,   sat: 0.1,  bright: 0.85 },
  'blue silver':   { sepia: 0,    hue: 180, sat: 0.3,  bright: 0.72 },
  'whitewash':     { sepia: 0.06, hue: 0,   sat: 0.15, bright: 1.35 },
  'cracked green': { sepia: 0.2,  hue: 55,  sat: 0.5,  bright: 0.55 },
};
export const toneFilter = (t) =>
  `sepia(${t.sepia}) hue-rotate(${t.hue}deg) saturate(${t.sat}) brightness(${t.bright})`;
export const toneKey = (t) => `${t.sepia}|${t.hue}|${t.sat}|${t.bright}`;

// The final curated set. defaultTone = Sasen's saved tones (2026-08-12).
export const ORNATE_FRAMES = [
  { id: 'u_15', name: 'laurel & medallion', src: '/frames/src/u_15.png', patina: 0.35,
    defaultTone: { sepia: 0.25, hue: 0, sat: 0.95, bright: 1 } },
  { id: 'u_16', name: 'carved acanthus', src: '/frames/src/u_16.png', patina: 0.25,
    defaultTone: { sepia: 0.45, hue: -5, sat: 1.1, bright: 0.85 } },
  { id: 'u_17', name: 'louis classic', src: '/frames/src/u_17.png', patina: 0.25, keyThr: 75,
    defaultTone: { sepia: 0, hue: 0, sat: 0.85, bright: 0.95 } },
  { id: 'rp_2', name: 'rope twist', src: '/frames/src/rp_2.jpg', patina: 0.5,
    defaultTone: { sepia: 0.35, hue: 0, sat: 0.75, bright: 0.8 } },
  { id: 'rp_6', name: 'pierced lace', src: '/frames/src/rp_6.jpg', patina: 0.65,
    geom: { cx: 177, cy: 53, ix: 410, iy: 285, centerX: [556, 754], centerY: [545, 760] },
    defaultTone: { sepia: 0.25, hue: 0, sat: 0.95, bright: 1 } },
  { id: 'rp_8', name: 'rococo scroll', src: '/frames/src/rp_8.jpg', patina: 0.35,
    defaultTone: { sepia: 0.25, hue: 0, sat: 0.95, bright: 1 } },
  { id: 'sw_001', name: 'plain gilt', src: '/frames/src/sw_001.jpg', patina: 0.4,
    defaultTone: { sepia: 0.45, hue: -5, sat: 1.1, bright: 0.85 } },
  { id: 'sw_036', name: 'carved band', src: '/frames/src/sw_036.jpg', patina: 0.4,
    defaultTone: { sepia: 0.45, hue: -5, sat: 1.1, bright: 0.85 } },
  { id: 'sw_037', name: 'weathered band', src: '/frames/src/sw_037.jpg', patina: 0.4,
    defaultTone: { sepia: 0.45, hue: -5, sat: 1.1, bright: 0.85 } },
  { id: 'sw_040', name: 'rustic cove', src: '/frames/src/sw_040.jpg', patina: 0.4,
    defaultTone: { sepia: 0.5, hue: -18, sat: 1.1, bright: 0.45 } },
  { id: 'sw_049', name: 'lace cartouche', src: '/frames/src/sw_049.jpg', patina: 0.4,
    defaultTone: { sepia: 0.45, hue: -5, sat: 1.1, bright: 0.85 } },
  { id: 'sw_055', name: 'feathered rope', src: '/frames/src/sw_055.jpg', patina: 0.4,
    defaultTone: { sepia: 0.35, hue: 0, sat: 0.75, bright: 0.8 } },
  { id: 'sw_064', name: 'rococo crest', src: '/frames/src/sw_064.jpg', patina: 0.4,
    defaultTone: { sepia: 0.45, hue: -5, sat: 1.1, bright: 0.85 } },
];
export const ORNATE_BY_ID = Object.fromEntries(ORNATE_FRAMES.map((f) => [f.id, f]));

// Tune-a-Room voting pool: brown classic wood looks only (Sasen 2026-08-12) —
// quiet profiles in oak/mahogany so the frame never competes with the art.
export const TASTE_POOL = [
  { id: 'sw_037', tone: FRAME_TONES['oak'] },
  { id: 'sw_040', tone: FRAME_TONES['oak'] },
  { id: 'rp_2', tone: FRAME_TONES['mahogany'] },
  { id: 'sw_001', tone: FRAME_TONES['mahogany'] },
  { id: 'u_17', tone: FRAME_TONES['oak'] },
];
// Alternatives offered when a voter says "I don't like the frame" — the full
// solid pool at Sasen's tones (their choice is a taste signal).
export const TASTE_ALTERNATIVES = ['u_15', 'u_16', 'u_17', 'rp_2', 'sw_001', 'sw_036', 'sw_037', 'sw_040'];

// ---------------------------------------------------------------------------
// Background keying: the studio backdrop and the frame's own opening are cut to
// transparent. Tone-independent and by far the slowest step, so the result is
// cached per source and shared by every atlas, tone and picker thumbnail.
const keyedCache = new Map();
const keyedPending = new Map();

function keyedSource(cfg) {
  const { src, keyThr = 42 } = cfg;
  if (keyedCache.has(src)) return Promise.resolve(keyedCache.get(src));
  if (!keyedPending.has(src)) {
    keyedPending.set(src, loadImg(src).then((img) => {
      const c = keySource(img, keyThr);
      keyedCache.set(src, c);
      keyedPending.delete(src);
      return c;
    }).catch((e) => { keyedPending.delete(src); throw e; }));
  }
  return keyedPending.get(src);
}

function keySource(img, keyThr) {
  const rc = document.createElement('canvas');
  rc.width = img.width; rc.height = img.height;
  const rx = rc.getContext('2d', { willReadFrequently: true });
  rx.drawImage(img, 0, 0);

  { // key background (native alpha wins; else flood from border+centre seeds)
    const id = rx.getImageData(0, 0, rc.width, rc.height), d = id.data;
    const W = rc.width, H = rc.height;
    let hasAlpha = false;
    for (let p = 3; p < d.length; p += 4 * 97) if (d[p] < 250) { hasAlpha = true; break; }
    if (!hasAlpha) {
      const bgColors = [];
      const ring = [];
      for (let x = 0; x < W; x += 4) ring.push((0 * W + x) * 4, ((H - 1) * W + x) * 4);
      for (let y = 0; y < H; y += 4) ring.push((y * W) * 4, (y * W + W - 1) * 4);
      for (const cand of [[255, 255, 255], [204, 204, 204], [237, 237, 237]]) {
        let hit = 0;
        for (const o of ring) if (Math.abs(d[o] - cand[0]) + Math.abs(d[o + 1] - cand[1]) + Math.abs(d[o + 2] - cand[2]) < keyThr) hit++;
        if (hit / ring.length > 0.02) bgColors.push(cand);
      }
      for (const [cxs, cys] of [[4, 4], [W - 16, 4], [4, H - 16], [W - 16, H - 16], [(W >> 1) - 6, (H >> 1) - 6]]) {
        const patch = rx.getImageData(cxs, cys, 12, 12).data;
        const ch = [[], [], []];
        for (let i = 0; i < patch.length; i += 4) { ch[0].push(patch[i]); ch[1].push(patch[i + 1]); ch[2].push(patch[i + 2]); }
        bgColors.push(ch.map((a) => a.sort((x2, y2) => x2 - y2)[a.length >> 1]));
      }
      const isBg = (p) => {
        const o = p * 4;
        for (const [br, bgc, bb] of bgColors) {
          if (Math.abs(d[o] - br) + Math.abs(d[o + 1] - bgc) + Math.abs(d[o + 2] - bb) < keyThr) return true;
        }
        return false;
      };
      const seen = new Uint8Array(W * H);
      const q = [];
      const push = (p) => { if (!seen[p] && isBg(p)) { seen[p] = 1; q.push(p); } };
      for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
      for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
      const cxm = W >> 1, cym = H >> 1;
      for (let dy2 = -3; dy2 <= 3; dy2++) for (let dx2 = -3; dx2 <= 3; dx2++) push((cym + dy2) * W + cxm + dx2);
      while (q.length) {
        const p = q.pop();
        d[p * 4 + 3] = 0;
        const x = p % W;
        if (x > 0) push(p - 1);
        if (x < W - 1) push(p + 1);
        if (p >= W) push(p - W);
        if (p < W * (H - 1)) push(p + W);
      }
      // enclosed bg pockets (inside loops): key bg-coloured components ≥30px
      const lbl = new Uint8Array(W * H);
      const stack = [];
      for (let p0 = 0; p0 < W * H; p0++) {
        if (lbl[p0] || d[p0 * 4 + 3] === 0 || !isBg(p0)) continue;
        stack.length = 0;
        stack.push(p0);
        lbl[p0] = 1;
        const comp = [];
        while (stack.length) {
          const p = stack.pop();
          comp.push(p);
          const x = p % W;
          for (const np of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p >= W ? p - W : -1, p < W * (H - 1) ? p + W : -1]) {
            if (np >= 0 && !lbl[np] && d[np * 4 + 3] !== 0 && isBg(np)) { lbl[np] = 1; stack.push(np); }
          }
        }
        if (comp.length >= 30) for (const p of comp) d[p * 4 + 3] = 0;
      }
      for (let p = W; p < W * (H - 1); p++) {
        const o = p * 4;
        if (d[o + 3] === 0) continue;
        const x = p % W;
        if ((x > 0 && !d[o - 1]) || (x < W - 1 && !d[o + 7]) || !d[o - W * 4 + 3] || !d[o + W * 4 + 3])
          d[o + 3] = 140;
      }
      rx.putImageData(id, 0, 0);
    }
  }
  return rc;
}

// atlas builder (same algorithm as dev/frame-atlas.js, module form)
async function buildAtlas(cfg, tone, aspect, atlasW = 1200, band = 260) {
  const { patina = 0, geom } = cfg;
  const filter = toneFilter(tone);
  const keyed = await keyedSource(cfg);
  const fade = Math.round(band * 0.18);
  const atlasH = Math.max(2 * band + 180, Math.min(2600, Math.round(atlasW / aspect)));
  const innerX = atlasW - 2 * band, innerY = atlasH - 2 * band;

  // tone is a colour filter over the cached keyed source (never mutate it)
  const rc = document.createElement('canvas');
  rc.width = keyed.width; rc.height = keyed.height;
  const rx = rc.getContext('2d', { willReadFrequently: true });
  rx.filter = filter;
  rx.drawImage(keyed, 0, 0);
  rx.filter = 'none';

  // geometry from the keyed silhouette
  const A = rx.getImageData(0, 0, rc.width, rc.height).data;
  const W = rc.width, H = rc.height;
  const opaque = (x, y) => A[(y * W + x) * 4 + 3] > 100;
  const colTop = new Int32Array(W).fill(-1), rowLeft = new Int32Array(H).fill(-1);
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (opaque(x, y)) { colTop[x] = y; break; }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (opaque(x, y)) { rowLeft[y] = x; break; }
  let L = W, R = 0, T = H, B = 0;
  for (let x = 0; x < W; x++) if (colTop[x] >= 0) { if (x < L) L = x; if (x > R) R = x; }
  for (let y = 0; y < H; y++) if (rowLeft[y] >= 0) { if (y < T) T = y; if (y > B) B = y; }
  const span = R - L, vspan = B - T;
  const mx = (L + R) >> 1, my = (T + B) >> 1;
  const mid = colTop.slice(L + (span * 0.3 | 0), L + (span * 0.7 | 0)).filter((v) => v >= 0).sort((a, b) => a - b);
  const railTopY = mid[mid.length >> 1];
  const bulgeT = (x) => colTop[x] >= 0 && colTop[x] < railTopY - vspan * 0.03;
  let cornerEndX = L + (span * 0.08 | 0);
  for (let x = L; x < L + span * 0.42; x++) if (bulgeT(x)) cornerEndX = x;
  let cA = mx, cB = mx;
  for (let x = L + (span * 0.32 | 0); x <= R - (span * 0.32 | 0); x++) if (bulgeT(x)) { cA = Math.min(cA, x); cB = Math.max(cB, x); }
  const midv = rowLeft.slice(T + (vspan * 0.3 | 0), T + (vspan * 0.7 | 0)).filter((v) => v >= 0).sort((a, b) => a - b);
  const railLeftX = midv[midv.length >> 1];
  const bulgeL = (y) => rowLeft[y] >= 0 && rowLeft[y] < railLeftX - span * 0.03;
  let cornerEndY = T + (vspan * 0.08 | 0);
  for (let y = T; y < T + vspan * 0.42; y++) if (bulgeL(y)) cornerEndY = Math.max(cornerEndY, y);
  let dA = my, dB = my;
  for (let y = T + (vspan * 0.32 | 0); y <= B - (vspan * 0.32 | 0); y++) if (bulgeL(y)) { dA = Math.min(dA, y); dB = Math.max(dB, y); }
  const pad = Math.round(span * 0.015);
  let centerX = (cB > cA + span * 0.02) ? [cA - pad, cB + pad] : [mx - (span * 0.1 | 0), mx + (span * 0.1 | 0)];
  let centerY = (dB > dA + vspan * 0.02) ? [dA - pad, dB + pad] : [my - (vspan * 0.1 | 0), my + (vspan * 0.1 | 0)];
  const lastOpaqueY = (x) => {
    let last = T;
    const lim = T + Math.round(vspan * 0.48);
    for (let y = colTop[x] < 0 ? T : colTop[x]; y < lim; y++) if (opaque(x, y)) last = y;
    return last;
  };
  const lastOpaqueX = (y) => {
    let last = L;
    const lim = L + Math.round(span * 0.48);
    for (let x = rowLeft[y] < 0 ? L : rowLeft[y]; x < lim; x++) if (opaque(x, y)) last = x;
    return last;
  };
  const railColsT = [];
  for (let x = cornerEndX + pad; x < centerX[0] - pad; x += 2) railColsT.push(lastOpaqueY(x));
  railColsT.sort((a, b) => a - b);
  const apT = railColsT.length ? railColsT[railColsT.length >> 1] : T + Math.round(vspan * 0.2);
  const railRowsL = [];
  for (let y = cornerEndY + pad; y < centerY[0] - pad; y += 2) railRowsL.push(lastOpaqueX(y));
  railRowsL.sort((a, b) => a - b);
  const apL = railRowsL.length ? railRowsL[railRowsL.length >> 1] : L + Math.round(span * 0.2);
  let cx = L, cy = T;
  let ix = Math.max(apL + 3, cornerEndX + pad);
  let iy = Math.max(apT + 3, cornerEndY + pad);
  if (geom) ({ cx, cy, ix, iy, centerX, centerY } = { ...{ cx, cy, ix, iy, centerX, centerY }, ...geom });
  const bw = ix - cx, bh = iy - cy;
  const railDepth = Math.min(1, Math.max((apT - cy) / bh, (apL - cx) / bw));
  const maskInset = Math.round(band * Math.min(0.95, railDepth) + band * 0.05);

  const fadeSrcX = Math.round(fade * (bw / band)), fadeSrcY = Math.round(fade * (bh / band));
  const cb = document.createElement('canvas');
  cb.width = cb.height = band + fade;
  const cbx = cb.getContext('2d');
  cbx.imageSmoothingQuality = 'high';
  cbx.drawImage(rc, cx, cy, bw + fadeSrcX, bh + fadeSrcY, 0, 0, band + fade, band + fade);

  const buildEdge = (vertical) => {
    const len = vertical ? innerY : innerX;
    const cross = vertical ? bw : bh;
    const [c0, c1] = vertical ? centerY : centerX;
    const railSrc0 = vertical ? iy : ix;
    const railLen = Math.max(24, c0 - railSrc0);
    const railStart = c0 - railLen;
    const centerLen = Math.min(Math.round(len * 0.55), Math.round((c1 - c0) * (band / cross)));
    const e = document.createElement('canvas');
    e.width = vertical ? band : len;
    e.height = vertical ? len : band;
    const ex2 = e.getContext('2d');
    ex2.imageSmoothingQuality = 'high';
    const natural = railLen * (band / cross);
    const railSpan = Math.max(10, Math.round((len - centerLen) / 2));
    const nTiles = Math.max(1, Math.round(railSpan / natural));
    const tileLen = railSpan / nTiles;
    const drawRun = (mirror) => {
      ex2.save();
      if (mirror) {
        if (vertical) { ex2.translate(0, len); ex2.scale(1, -1); }
        else { ex2.translate(len, 0); ex2.scale(-1, 1); }
      }
      ex2.beginPath();
      if (vertical) ex2.rect(0, 0, band, len / 2 + 1); else ex2.rect(0, 0, len / 2 + 1, band);
      ex2.clip();
      for (let i = 0; i * tileLen < len / 2 + tileLen; i++) {
        const p0 = i * tileLen;
        ex2.save();
        if (i % 2) {
          if (vertical) { ex2.translate(0, p0 * 2 + tileLen); ex2.scale(1, -1); }
          else { ex2.translate(p0 * 2 + tileLen, 0); ex2.scale(-1, 1); }
        }
        if (vertical) ex2.drawImage(rc, cx, railStart, bw, railLen, 0, p0, band, tileLen);
        else ex2.drawImage(rc, railStart, cy, railLen, bh, p0, 0, tileLen, band);
        ex2.restore();
      }
      ex2.restore();
    };
    drawRun(false); drawRun(true);
    {
      const cbW2 = vertical ? band : centerLen, cbH2 = vertical ? centerLen : band;
      const cc = document.createElement('canvas');
      cc.width = cbW2; cc.height = cbH2;
      const ccx = cc.getContext('2d');
      ccx.imageSmoothingQuality = 'high';
      if (vertical) ccx.drawImage(rc, cx, c0, bw, c1 - c0, 0, 0, band, centerLen);
      else ccx.drawImage(rc, c0, cy, c1 - c0, bh, 0, 0, centerLen, band);
      const ramp = Math.min(18, centerLen * 0.12);
      ccx.globalCompositeOperation = 'destination-in';
      const gr2 = vertical ? ccx.createLinearGradient(0, 0, 0, centerLen) : ccx.createLinearGradient(0, 0, centerLen, 0);
      gr2.addColorStop(0, 'rgba(0,0,0,0)');
      gr2.addColorStop(ramp / centerLen, 'rgba(0,0,0,1)');
      gr2.addColorStop(1 - ramp / centerLen, 'rgba(0,0,0,1)');
      gr2.addColorStop(1, 'rgba(0,0,0,0)');
      ccx.fillStyle = gr2;
      ccx.fillRect(0, 0, cbW2, cbH2);
      if (vertical) ex2.drawImage(cc, 0, Math.round((len - centerLen) / 2));
      else ex2.drawImage(cc, Math.round((len - centerLen) / 2), 0);
    }
    ex2.globalCompositeOperation = 'destination-in';
    const gr = vertical ? ex2.createLinearGradient(0, 0, 0, len) : ex2.createLinearGradient(0, 0, len, 0);
    gr.addColorStop(0, 'rgba(0,0,0,0)');
    gr.addColorStop(fade / len, 'rgba(0,0,0,1)');
    gr.addColorStop(1 - fade / len, 'rgba(0,0,0,1)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ex2.fillStyle = gr;
    ex2.fillRect(0, 0, e.width, e.height);
    ex2.globalCompositeOperation = 'source-over';
    return e;
  };
  const ebH = buildEdge(false), ebV = buildEdge(true);

  const c = document.createElement('canvas');
  c.width = atlasW; c.height = atlasH;
  const x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.drawImage(cb, 0, 0);
  x.save(); x.translate(atlasW, 0); x.scale(-1, 1); x.drawImage(cb, 0, 0); x.restore();
  x.save(); x.translate(0, atlasH); x.scale(1, -1); x.drawImage(cb, 0, 0); x.restore();
  x.save(); x.translate(atlasW, atlasH); x.scale(-1, -1); x.drawImage(cb, 0, 0); x.restore();
  x.drawImage(ebH, band, 0);
  x.save(); x.translate(0, atlasH); x.scale(1, -1); x.drawImage(ebH, band, 0); x.restore();
  x.drawImage(ebV, 0, band);
  x.save(); x.translate(atlasW, 0); x.scale(-1, 1); x.drawImage(ebV, 0, band); x.restore();
  x.clearRect(band, band, innerX, innerY);
  if (patina > 0) {
    x.globalCompositeOperation = 'source-atop';
    for (let i = 0; i < 46; i++) {
      const px2 = Math.random() * atlasW, py2 = Math.random() * atlasH;
      const r = band * (0.25 + Math.random() * 0.7);
      const dark = Math.random() < 0.72;
      const a = patina * (dark ? 0.10 + Math.random() * 0.16 : 0.05 + Math.random() * 0.08);
      const g = x.createRadialGradient(px2, py2, 0, px2, py2, r);
      g.addColorStop(0, dark ? `rgba(52,38,20,${a})` : `rgba(226,214,188,${a})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      x.fillStyle = g;
      x.fillRect(px2 - r, py2 - r, 2 * r, 2 * r);
    }
    x.globalCompositeOperation = 'source-over';
  }
  return { canvas: c, band, w: atlasW, h: atlasH, maskInset, railDepth };
}

// ---------------------------------------------------------------------------
// cache + async access. Aspect buckets ~15% wide keep ornament distortion
// invisible while bounding the number of builds.
const cache = new Map();        // key → atlas
const pending = new Map();      // key → Promise
const bucketOf = (aspect) => Math.round(Math.log(Math.max(0.2, Math.min(5, aspect))) / Math.log(1.15));
const bucketAspect = (b) => Math.pow(1.15, b);

export function getAtlas(frameId, tone, aspect, onReady) {
  const cfg = ORNATE_BY_ID[frameId];
  if (!cfg) return null;
  const b = bucketOf(aspect);
  const key = `${frameId}|${toneKey(tone)}|${b}`;
  if (cache.has(key)) return cache.get(key);
  if (!pending.has(key)) {
    const p = buildAtlas(cfg, tone, bucketAspect(b))
      .then((atlas) => { cache.set(key, atlas); pending.delete(key); onReady?.(atlas); return atlas; })
      .catch((e) => { pending.delete(key); console.error('atlas build failed', frameId, e); return null; });
    pending.set(key, p);
  } else if (onReady) {
    pending.get(key).then((a) => a && onReady(a));
  }
  return null;
}
export const atlasReady = (frameId, tone, aspect) =>
  cache.has(`${frameId}|${toneKey(tone)}|${bucketOf(aspect)}`);

// Picker swatch: the same keyed, toned ring that hangs on the wall, scaled down
// with a transparent middle. Never the raw photo, which still carries the
// studio backdrop (white on some sources, black on others).
const thumbCache = new Map();
export function frameThumb(frameId, tone, w = 138, h = 108) {
  const cfg = ORNATE_BY_ID[frameId];
  if (!cfg) return Promise.resolve(null);
  const key = `${frameId}|${toneKey(tone)}|${w}x${h}`;
  if (!thumbCache.has(key)) {
    thumbCache.set(key, buildAtlas(cfg, tone, w / h, 520, 132).then((atlas) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const x = c.getContext('2d');
      x.imageSmoothingQuality = 'high';
      x.drawImage(atlas.canvas, 0, 0, atlas.w, atlas.h, 0, 0, w, h);
      return c.toDataURL('image/png');
    }).catch((e) => { console.error('thumb build failed', frameId, e); return null; }));
  }
  return thumbCache.get(key);
}

// ---------------------------------------------------------------------------
// Procedural mitered wood mouldings — plain, thin, classic. Profile gradients
// run across the band, per-side light factors give the top-lit look, corners
// miter at 45°, directional streaks read as grain. Synchronous + cheap, so the
// Tune-a-Room pool never waits on a build.
const WOOD_LIGHT = { top: 1.22, left: 1.0, right: 0.88, bottom: 0.72 };
const WOOD_PROFILES = {
  'wood-walnut': { name: 'walnut', streak: 0.7, noise: 0.04, profile:
    [[0, '#2e1d10'], [0.07, '#6b4527'], [0.18, '#4a3020'], [0.34, '#7a5636'], [0.42, '#8a6440'],
     [0.52, '#5d3d26'], [0.68, '#3c2716'], [0.8, '#6b4a2c'], [0.9, '#33200f'], [1, '#1d1207']] },
  'wood-oak': { name: 'oak', streak: 0.9, noise: 0.05, profile:
    [[0, '#1a120c'], [0.08, '#4e3a28'], [0.3, '#423020'], [0.58, '#4a3826'], [0.84, '#38281a'], [1, '#20150d']] },
  'wood-espresso': { name: 'espresso', streak: 0.5, noise: 0.03, profile:
    [[0, '#0f0a07'], [0.06, '#33231a'], [0.28, '#261812'], [0.55, '#2c1d15'], [0.82, '#20130d'], [0.94, '#170d08'], [1, '#0a0504']] },
  'wood-mahogany': { name: 'mahogany', streak: 0.6, noise: 0.035, profile:
    [[0, '#200b07'], [0.07, '#6b2f1c'], [0.22, '#4a2015'], [0.48, '#5a2a1a'], [0.72, '#38180e'], [0.9, '#2c130b'], [1, '#1a0a06']] },
  // nine more, so the room editor offers as many woods as ornate golds —
  // same recipe: a profile ramp across the band, streak for grain, noise for tooth
  'wood-cherry': { name: 'cherry', streak: 0.55, noise: 0.035, profile:
    [[0, '#2a0f08'], [0.08, '#8a3d22'], [0.24, '#6e2f1a'], [0.5, '#96482a'], [0.74, '#5c2614'], [0.92, '#3a170c'], [1, '#220d06']] },
  'wood-teak': { name: 'teak', streak: 0.75, noise: 0.045, profile:
    [[0, '#241507'], [0.09, '#7a5522'], [0.3, '#5c3f18'], [0.55, '#8a6228'], [0.78, '#4c3414'], [0.93, '#33220c'], [1, '#1c1206']] },
  'wood-honey': { name: 'honey oak', streak: 0.85, noise: 0.05, profile:
    [[0, '#3a250c'], [0.08, '#a87a34'], [0.28, '#8a6228'], [0.55, '#b8863c'], [0.78, '#7a5522'], [0.92, '#553a15'], [1, '#2c1c09']] },
  'wood-birch': { name: 'birch', streak: 0.95, noise: 0.055, profile:
    [[0, '#4a3a22'], [0.08, '#c8ae7e'], [0.3, '#ab9066'], [0.55, '#d2ba8c'], [0.78, '#9a805a'], [0.93, '#6e5a3c'], [1, '#3c2f1c']] },
  'wood-driftwood': { name: 'driftwood', streak: 0.9, noise: 0.06, profile:
    [[0, '#2c2a26'], [0.08, '#8c867c'], [0.3, '#6e685e'], [0.55, '#9a948a'], [0.78, '#5c564c'], [0.93, '#44403a'], [1, '#26241f']] },
  'wood-ebony': { name: 'ebony', streak: 0.4, noise: 0.025, profile:
    [[0, '#050403'], [0.08, '#1e1a16'], [0.3, '#14110e'], [0.55, '#191512'], [0.8, '#0e0b09'], [1, '#040302']] },
  'wood-rosewood': { name: 'rosewood', streak: 0.6, noise: 0.04, profile:
    [[0, '#1c0a0c'], [0.08, '#5c2430'], [0.26, '#42181f'], [0.52, '#6a2c36'], [0.76, '#38121a'], [0.92, '#280c10'], [1, '#160608']] },
  'wood-ash': { name: 'ash', streak: 0.9, noise: 0.05, profile:
    [[0, '#3a342a'], [0.08, '#b0a488'], [0.3, '#948870'], [0.55, '#beb296'], [0.78, '#807460'], [0.93, '#585040'], [1, '#302a20']] },
  'wood-pine': { name: 'pine', streak: 0.8, noise: 0.055, profile:
    [[0, '#3c2c12'], [0.08, '#b89250'], [0.28, '#96763c'], [0.55, '#c6a05c'], [0.78, '#846632'], [0.92, '#5a441e'], [1, '#30240f']] },
};
export const WOOD_POOL = Object.entries(WOOD_PROFILES).map(([id, p]) => ({ id, name: p.name }));

function shadeHex(hex, f) {
  const v = parseInt(hex.slice(1).length === 3
    ? hex.slice(1).split('').map((c) => c + c).join('') : hex.slice(1), 16);
  const r = Math.min(255, ((v >> 16) & 255) * f), g = Math.min(255, ((v >> 8) & 255) * f),
        b = Math.min(255, (v & 255) * f);
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}

const hexRgb = (hex) => {
  const h = hex.slice(1).length === 3 ? hex.slice(1).split('').map((c) => c + c).join('') : hex.slice(1);
  const v = parseInt(h, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};

// A moulding turned into a 9-slice atlas the same way a photographed frame is,
// so plain wood gets the depth of the gilt frames instead of reading as a flat
// coloured border: an outer arris catching the light, a scooped face, an inner
// bead, and the opening edge dropping into shadow.
const mouldCache = new Map();
export function woodMoulding(genre) {
  if (mouldCache.has(genre.id)) return mouldCache.get(genre.id);
  // stops must stay hex: renderMoulding shades them again for the side light
  const sh = (hex, f) => '#' + hexRgb(hex)
    .map((c) => Math.max(0, Math.min(255, Math.round(c * f))).toString(16).padStart(2, '0')).join('');
  const atlas = renderMoulding({
    streak: genre.grainA ?? 0.45,
    noise: genre.rough ? 0.055 : 0.03,
    grain: genre.grain,
    profile: [
      [0, sh(genre.edge, 0.8)],       // outer edge, turned away from the light
      [0.045, sh(genre.base, 1.12)],  // arris: the brightest line on the frame
      [0.11, sh(genre.base, 1.0)],
      [0.34, sh(genre.base, 0.88)],   // face scooping away
      [0.52, sh(genre.base, 0.78)],
      [0.64, sh(genre.base, 0.84)],
      [0.75, sh(genre.base, 1.06)],   // inner bead picks the light back up
      [0.86, sh(genre.base, 0.86)],
      [0.95, genre.edge],
      [1, sh(genre.edge, 0.6)],       // sight edge dropping into the opening
    ],
  });
  mouldCache.set(genre.id, atlas);
  return atlas;
}

const woodCache = new Map();
export function woodAtlas(id) {
  if (woodCache.has(id)) return woodCache.get(id);
  const spec = WOOD_PROFILES[id];
  if (!spec) return null;
  const atlas = renderMoulding(spec);
  woodCache.set(id, atlas);
  return atlas;
}

function renderMoulding(spec, size = 720, band = 84) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d');
  const clipSide = (s) => {
    x.beginPath();
    if (s === 'top')    { x.moveTo(0, 0); x.lineTo(size, 0); x.lineTo(size - band, band); x.lineTo(band, band); }
    if (s === 'bottom') { x.moveTo(0, size); x.lineTo(size, size); x.lineTo(size - band, size - band); x.lineTo(band, size - band); }
    if (s === 'left')   { x.moveTo(0, 0); x.lineTo(0, size); x.lineTo(band, size - band); x.lineTo(band, band); }
    if (s === 'right')  { x.moveTo(size, 0); x.lineTo(size, size); x.lineTo(size - band, size - band); x.lineTo(size - band, band); }
    x.closePath();
    x.clip();
  };
  for (const s of ['top', 'right', 'bottom', 'left']) {
    x.save();
    clipSide(s);
    const g =
      s === 'top' ? x.createLinearGradient(0, 0, 0, band)
      : s === 'bottom' ? x.createLinearGradient(0, size, 0, size - band)
      : s === 'left' ? x.createLinearGradient(0, 0, band, 0)
      : x.createLinearGradient(size, 0, size - band, 0);
    for (const [pos, col] of spec.profile) g.addColorStop(pos, shadeHex(col, WOOD_LIGHT[s]));
    x.fillStyle = g;
    x.fillRect(0, 0, size, size);
    // grain streaks along the side
    const horiz = s === 'top' || s === 'bottom';
    for (let i = 0; i < 150; i++) {
      const cross = Math.random() * band + (s === 'bottom' || s === 'right' ? size - band : 0);
      const start = Math.random() * size, len = 30 + Math.random() * size * 0.5;
      const a = Math.random() * spec.streak * 0.16;
      // the species' own grain colour where one is given, so oak reads open and
      // maple reads fine rather than every wood getting the same soot streaks
      const dark = spec.grain ? `rgba(${hexRgb(spec.grain).join(',')},${a * 1.3})` : `rgba(0,0,0,${a})`;
      x.strokeStyle = Math.random() < 0.55 ? dark : `rgba(255,214,150,${a * 0.7})`;
      x.lineWidth = 0.6 + Math.random() * 1.3;
      x.beginPath();
      if (horiz) { x.moveTo(start, cross); x.lineTo(start + len, cross + (Math.random() - 0.5) * 3); }
      else { x.moveTo(cross, start); x.lineTo(cross + (Math.random() - 0.5) * 3, start + len); }
      x.stroke();
    }
    x.restore();
  }
  // fine noise over the band
  const id2 = x.getImageData(0, 0, size, size), d = id2.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const n = (Math.random() - 0.5) * 255 * spec.noise;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  x.putImageData(id2, 0, 0);
  return { canvas: c, band, w: size, h: size, url: c.toDataURL('image/png') };
}

// draw the frame ring around an art rect on a canvas (9-slice; single shadow
// pass via an offscreen ring so the silhouette casts one clean shadow)
export function drawFrameRing(ctx, atlas, artX, artY, artW, artH, framePx) {
  const b = atlas.band;
  const oW = Math.round(artW + 2 * framePx), oH = Math.round(artH + 2 * framePx);
  const ring = document.createElement('canvas');
  ring.width = oW; ring.height = oH;
  const r = ring.getContext('2d');
  r.imageSmoothingQuality = 'high';
  const iw = atlas.w - 2 * b, ih = atlas.h - 2 * b;
  const f = framePx;
  r.drawImage(atlas.canvas, 0, 0, b, b, 0, 0, f, f);
  r.drawImage(atlas.canvas, atlas.w - b, 0, b, b, oW - f, 0, f, f);
  r.drawImage(atlas.canvas, 0, atlas.h - b, b, b, 0, oH - f, f, f);
  r.drawImage(atlas.canvas, atlas.w - b, atlas.h - b, b, b, oW - f, oH - f, f, f);
  r.drawImage(atlas.canvas, b, 0, iw, b, f, 0, oW - 2 * f, f);
  r.drawImage(atlas.canvas, b, atlas.h - b, iw, b, f, oH - f, oW - 2 * f, f);
  r.drawImage(atlas.canvas, 0, b, b, ih, 0, f, f, oH - 2 * f);
  r.drawImage(atlas.canvas, atlas.w - b, b, b, ih, oW - f, f, f, oH - 2 * f);
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
  ctx.shadowBlur = Math.max(6, oW * 0.03);
  ctx.shadowOffsetY = Math.max(2, oW * 0.012);
  ctx.drawImage(ring, artX - f, artY - f);
  ctx.restore();
}
