// Turn the submitted room annotations into the Tune-a-Room dataset:
// keep only keep=true rooms, perspective-correct each placement quad against its
// wall plane (regularize to a clean rectangle in wall-space, then re-project),
// write rooms/room-labels.json + a kept-only manifest, and remove dropped files.
//   (dev server running on :8788) node scripts/build-room-labels.mjs
import { writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';

// Read JPEG pixel dimensions from the file header (no decode / no deps).
function jpegSize(buf) {
  let i = 2;
  while (i < buf.length - 8) {
    if (buf[i] !== 0xFF) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}
// Aspect (w/h) of a placement quad in true pixel space, given the image dims.
function quadAspect(place, W, H) {
  const len = (a, b) => Math.hypot((b[0] - a[0]) * W, (b[1] - a[1]) * H);
  const horiz = (len(place[0], place[1]) + len(place[3], place[2])) / 2;
  const vert = (len(place[0], place[3]) + len(place[1], place[2])) / 2;
  return vert ? horiz / vert : 1.3;
}

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const ROOMS = path.join(root, 'rooms');

// --- tiny linear algebra: 4-point homography (DLT) --------------------------
function solve(A, b) { // Gaussian elimination, A is n×n
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c] || 1e-12;
    for (let j = c; j <= n; j++) M[c][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((row) => row[n]);
}
function homography(src, dst) { // maps src[i] -> dst[i]
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [X, Y] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
  }
  const h = solve(A, b);
  return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
}
function apply(H, [x, y]) {
  const X = H[0][0] * x + H[0][1] * y + H[0][2];
  const Y = H[1][0] * x + H[1][1] * y + H[1][2];
  const W = H[2][0] * x + H[2][1] * y + H[2][2] || 1e-12;
  return [X / W, Y / W];
}

const UNIT = [[0, 0], [1, 0], [1, 1], [0, 1]];
function correctPlacement(wall, place) {
  const toImg = homography(UNIT, wall);   // wall-space (u,v) -> image
  const toWall = homography(wall, UNIT);  // image -> wall-space
  const uv = place.map((p) => apply(toWall, p));
  const us = uv.map((p) => p[0]), vs = uv.map((p) => p[1]);
  const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs);
  const rect = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]; // clean rect in wall-space
  return rect.map((p) => apply(toImg, p).map((n) => Math.round(n * 10000) / 10000));
}

const anns = (await (await fetch('http://127.0.0.1:8788/api/room-annotations')).json()).annotations || [];
const kept = anns.filter((a) => a.keep && a.wall?.length === 4 && a.place?.length === 4);
const dropped = anns.filter((a) => !a.keep);

const labels = {};
for (const a of kept) {
  const place = correctPlacement(a.wall, a.place);
  let aspect = 1.3;
  try { const sz = jpegSize(readFileSync(path.join(ROOMS, a.name))); if (sz) aspect = quadAspect(place, sz.w, sz.h); } catch { /* keep default */ }
  labels[a.name] = { wall: a.wall, place, aspect: Math.round(aspect * 1000) / 1000 };
}
writeFileSync(path.join(ROOMS, 'room-labels.json'), JSON.stringify(labels, null, 2));
writeFileSync(path.join(ROOMS, 'manifest.json'), JSON.stringify(kept.map((a) => a.name), null, 2));

// remove dropped room images (and any WSL alt-data-stream files) from the library
for (const a of dropped) {
  for (const f of [a.name, `${a.name}:Zone.Identifier`]) {
    const p = path.join(ROOMS, f);
    if (existsSync(p)) rmSync(p);
  }
}
console.log(`kept ${kept.length} rooms → room-labels.json + manifest.json; removed ${dropped.length} dropped`);
console.log('kept:', kept.map((a) => a.name).join(', '));
