// In-browser wall & object detection for uploaded rooms.
// SegFormer-b0 (ADE20K) via onnxruntime-web — everything runs locally in the
// browser; the photo never leaves the device. The runtime (~13MB wasm) and
// model (~15MB) are lazy-loaded the first time a room needs detecting, then
// cached by the browser.

const WALL = 0, FLOOR = 3, CEIL = 5, WINDOW = 8, DOOR = 14;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
const S = 512; // model input

let ortPromise = null;
let sessPromise = null;

function loadOrt() {
  if (!ortPromise) {
    ortPromise = new Promise((res, rej) => {
      if (window.ort) { res(window.ort); return; }
      const s = document.createElement('script');
      s.src = '/vendor/ort.wasm.min.js'; // wasm-only bundle (jsep build exceeds Pages' 25MiB file cap)
      s.onload = () => { window.ort.env.wasm.wasmPaths = '/vendor/'; res(window.ort); };
      s.onerror = () => rej(new Error('detector runtime failed to load'));
      document.head.appendChild(s);
    });
  }
  return ortPromise;
}

function getSession(onProgress) {
  if (!sessPromise) {
    sessPromise = (async () => {
      const ort = await loadOrt();
      onProgress?.('fetching the wall detector (one-time, ~15 MB)…');
      return ort.InferenceSession.create('/models/segformer_b0_ade.onnx',
        { executionProviders: ['wasm'] });
    })();
    sessPromise.catch(() => { sessPromise = null; }); // allow retry after failure
  }
  return sessPromise;
}

// img (loaded HTMLImageElement) → { lines, fgScore } or null when no confident
// wall is found. lines = 4 wall edges as fractions; fgScore = 128×128 float
// map (foreground-minus-background logit margin; >0 means occluding object).
export async function detectRoom(img, onProgress) {
  const ort = await loadOrt();
  const sess = await getSession(onProgress);
  onProgress?.('detecting your wall…');
  // give the hint a frame to paint before the ~2s inference blocks the thread
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));

  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const cx = c.getContext('2d');
  cx.drawImage(img, 0, 0, S, S);
  const px = cx.getImageData(0, 0, S, S).data;
  const data = new Float32Array(3 * S * S);
  for (let i = 0; i < S * S; i++) {
    for (let ch = 0; ch < 3; ch++) {
      data[ch * S * S + i] = (px[i * 4 + ch] / 255 - MEAN[ch]) / STD[ch];
    }
  }
  const out = await sess.run({ pixel_values: new ort.Tensor('float32', data, [1, 3, S, S]) });
  const logits = out.logits; // [1, 150, 128, 128]
  const [, C, H, W] = logits.dims;
  const L = logits.data;

  const seg = new Uint8Array(H * W);
  const fgScore = new Float32Array(H * W);
  for (let i = 0; i < H * W; i++) {
    let best = 0, bv = -1e9, bBg = -1e9, bFg = -1e9;
    for (let k = 0; k < C; k++) {
      const v = L[k * H * W + i];
      if (v > bv) { bv = v; best = k; }
      if (k === WALL || k === FLOOR || k === CEIL || k === WINDOW || k === DOOR) {
        if (v > bBg) bBg = v;
      } else if (v > bFg) bFg = v;
    }
    seg[i] = best;
    fgScore[i] = bFg - bBg;
  }
  const lines = wallLinesFrom(seg, W, H);
  return { lines, fgScore: { w: W, h: H, data: fgScore }, seg };
}

// Derive a starting wall quad from the segmentation: ceiling→wall boundary is
// the top edge, wall→floor the bottom (fitted only where they're visible, so
// furniture doesn't drag the lines), wall column extent gives the sides. The
// user refines the nodes afterwards — this only needs to be close.
function wallLinesFrom(seg, W, H) {
  const ceilY = new Array(W).fill(-1);
  const botY = new Array(W).fill(-1);
  const colWall = new Array(W).fill(0);
  for (let x = 0; x < W; x++) {
    let cBot = -1, wTop = -1, wBot = -1, fTop = -1, n = 0;
    for (let y = 0; y < H; y++) {
      const cls = seg[y * W + x];
      if (cls === CEIL) cBot = y;
      if (cls === WALL) { n++; if (wTop < 0) wTop = y; wBot = y; }
      if (cls === FLOOR && fTop < 0) fTop = y;
    }
    colWall[x] = n;
    // top boundary: below the ceiling if there is one, else the top of the wall
    if (wTop >= 0) ceilY[x] = cBot >= 0 && cBot < wBot ? cBot : wTop;
    // bottom boundary: only where the wall visibly meets the floor (baseboard)
    if (wBot >= 0 && fTop > 0 && Math.abs(fTop - wBot) <= 3) botY[x] = (wBot + fTop) / 2;
  }
  // wall x-extent: columns with a substantial run of wall
  const thr = H * 0.12;
  let x0 = -1, x1 = -1;
  for (let x = 0; x < W; x++) if (colWall[x] >= thr) { if (x0 < 0) x0 = x; x1 = x; }
  if (x0 < 0 || x1 - x0 < W * 0.25) return null; // not enough wall to work with

  const fit = (ys) => {
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let x = x0; x <= x1; x++) {
      const y = ys[x];
      if (y < 0) continue;
      n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
    }
    if (n < 10) return null;
    const d = n * sxx - sx * sx;
    if (Math.abs(d) < 1e-6) return null;
    const m = (n * sxy - sx * sy) / d;
    return { m, c: (sy - m * sx) / n };
  };
  const tf = fit(ceilY), bf = fit(botY);
  const topAt = (x) => Math.max(0, Math.min(0.95, tf ? (tf.m * x + tf.c) / H : 0.03));
  const botAt = (x) => Math.max(0.05, Math.min(1, bf ? (bf.m * x + bf.c) / H : 0.9));
  if (botAt(x0) - topAt(x0) < 0.15 || botAt(x1) - topAt(x1) < 0.15) return null;
  const lx = x0 / W, rx = x1 / W;
  return [
    { x1: lx, y1: topAt(x0), x2: rx, y2: topAt(x1) }, // ceiling / top
    { x1: lx, y1: botAt(x0), x2: rx, y2: botAt(x1) }, // floor / bottom
    { x1: lx, y1: topAt(x0), x2: lx, y2: botAt(x0) }, // left
    { x1: rx, y1: topAt(x1), x2: rx, y2: botAt(x1) }, // right
  ];
}
