// Colour math + image analysis. The same pipeline analyses room photos and
// artworks, so their palettes are directly comparable.

export function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  switch (max) {
    case r: h = (g - b) / d + (g < b ? 6 : 0); break;
    case g: h = (b - r) / d + 2; break;
    default: h = (r - g) / d + 4;
  }
  return { h: h * 60, s, l };
}

export function rgbToLab(r, g, b) {
  const lin = (v) => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const R = lin(r), G = lin(g), B = lin(b);
  let x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  let y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  let z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  x = f(x); y = f(y); z = f(z);
  return { L: 116 * y - 16, a: 500 * (x - y), b: 200 * (y - z) };
}

export function labDist(p, q) {
  return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
}

export function hueDelta(h1, h2) {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

export function makeColor(r, g, b, weight) {
  return { r, g, b, weight, ...rgbToHsl(r, g, b), lab: rgbToLab(r, g, b) };
}

const HUE_NAMES = [
  [15, 'red'], [40, 'orange'], [65, 'yellow'], [95, 'yellow-green'],
  [150, 'green'], [185, 'teal'], [215, 'sky blue'], [255, 'blue'],
  [290, 'violet'], [330, 'magenta'], [345, 'pink'], [360, 'red'],
];

export function colorName({ h, s, l }) {
  // Low cutoff on purpose: real wall colours (sage, beige) are heavily muted
  // and should still be named as colours, not greys.
  if (s < 0.1) {
    if (l < 0.13) return 'near-black';
    if (l < 0.3) return 'charcoal';
    if (l < 0.6) return 'grey';
    if (l < 0.87) return 'light grey';
    return 'off-white';
  }
  let base = 'red';
  for (const [limit, name] of HUE_NAMES) {
    if (h < limit) { base = name; break; }
  }
  if (l > 0.78) return `pale ${base}`;
  if (l < 0.28) return `deep ${base}`;
  if (s < 0.35) return `muted ${base}`;
  return base;
}

function samplePixels(imageData, maxSamples = 4000) {
  const { data, width, height } = imageData;
  const total = width * height;
  const stride = Math.max(1, Math.floor(total / maxSamples));
  const out = [];
  for (let i = 0; i < total; i += stride) {
    const o = i * 4;
    if (data[o + 3] < 200) continue;
    out.push([data[o], data[o + 1], data[o + 2]]);
  }
  return out;
}

// k-means in Lab space. Centroids seeded from lightness quantiles so results
// are deterministic across runs (stable scores, cacheable profiles).
export function extractPalette(imageData, k = 5) {
  const samples = samplePixels(imageData);
  if (!samples.length) return [makeColor(128, 128, 128, 1)];
  const labs = samples.map(([r, g, b]) => rgbToLab(r, g, b));

  const order = labs.map((_, i) => i).sort((a, b) => labs[a].L - labs[b].L);
  const centroids = [];
  for (let j = 0; j < k; j++) {
    const idx = order[Math.floor(((j + 0.5) / k) * order.length)];
    centroids.push({ ...labs[idx] });
  }

  const assignment = new Array(labs.length).fill(0);
  for (let iter = 0; iter < 12; iter++) {
    for (let i = 0; i < labs.length; i++) {
      let best = 0, bestD = Infinity;
      for (let j = 0; j < k; j++) {
        const d = labDist(labs[i], centroids[j]);
        if (d < bestD) { bestD = d; best = j; }
      }
      assignment[i] = best;
    }
    const sums = Array.from({ length: k }, () => ({ L: 0, a: 0, b: 0, n: 0 }));
    for (let i = 0; i < labs.length; i++) {
      const s = sums[assignment[i]];
      s.L += labs[i].L; s.a += labs[i].a; s.b += labs[i].b; s.n++;
    }
    for (let j = 0; j < k; j++) {
      if (sums[j].n > 0) {
        centroids[j] = { L: sums[j].L / sums[j].n, a: sums[j].a / sums[j].n, b: sums[j].b / sums[j].n };
      }
    }
  }

  const acc = Array.from({ length: k }, () => ({ r: 0, g: 0, b: 0, n: 0 }));
  for (let i = 0; i < samples.length; i++) {
    const a = acc[assignment[i]];
    a.r += samples[i][0]; a.g += samples[i][1]; a.b += samples[i][2]; a.n++;
  }
  const palette = [];
  for (let j = 0; j < k; j++) {
    if (acc[j].n === 0) continue;
    palette.push(makeColor(
      Math.round(acc[j].r / acc[j].n),
      Math.round(acc[j].g / acc[j].n),
      Math.round(acc[j].b / acc[j].n),
      acc[j].n / samples.length
    ));
  }
  palette.sort((a, b) => b.weight - a.weight);
  return palette;
}

// Mean Sobel gradient magnitude, normalised to ~[0,1].
// ~0 = flat wall, 1 = intensely detailed.
export function edgeBusyness(imageData) {
  const { data, width, height } = imageData;
  const gray = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    gray[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
  }
  let sum = 0, n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const gx =
        -gray[i - width - 1] - 2 * gray[i - 1] - gray[i + width - 1] +
        gray[i - width + 1] + 2 * gray[i + 1] + gray[i + width + 1];
      const gy =
        -gray[i - width - 1] - 2 * gray[i - width] - gray[i - width + 1] +
        gray[i + width - 1] + 2 * gray[i + width] + gray[i + width + 1];
      sum += Math.hypot(gx, gy);
      n++;
    }
  }
  return n ? Math.min(1, sum / n / 200) : 0;
}

export function analyzeImage(img, maxDim = 320) {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  return { palette: extractPalette(imageData), busyness: edgeBusyness(imageData) };
}
