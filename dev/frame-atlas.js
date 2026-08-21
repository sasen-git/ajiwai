// Ornate frame atlas builder — canonical version (frame-picks.html + QA).
// Key properties:
//  · rails TILE in whole repeats (round-fit, mirror-seamed) — never stretch;
//  · centre cartouche + corner blocks placed unstretched;
//  · RAIL DEPTH measured robustly (median of per-column last-opaque scans over
//    the rail zones) — probe walks through pierced frames or into protruding
//    ornament caused the "floating art" / "gap ring" failures;
//  · art overhang derives from rail depth: solid frames → art meets the frame
//    edge exactly; notched frames → art tucks under by the notch depth;
//  · returns QA metrics so a harness can reject bad geometry automatically.
(function () {
  const loadImg = (src) => new Promise((res, rej) => {
    const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('img load: ' + src)); im.src = src;
  });

  async function photoAtlasOrnate(opts) {
    const { src, aspect = 1, band = 320, atlasW = 1600, keyThr = 42, filter = 'none', patina = 0,
            bgColors: bgIn = [[255, 255, 255], [204, 204, 204], [237, 237, 237]] } = opts;
    const bgColors = bgIn.slice();
    const img = await loadImg(src);
    let rc = document.createElement('canvas');
    rc.width = img.width; rc.height = img.height;
    let rx = rc.getContext('2d', { willReadFrequently: true });
    rx.drawImage(img, 0, 0);
    const fade = Math.round(band * 0.18);
    const atlasH = Math.max(2 * band + 220, Math.min(3000, Math.round(atlasW / aspect)));
    const innerX = atlasW - 2 * band, innerY = atlasH - 2 * band;

    // ---- keying: use native alpha when present, else colour-key known bgs +
    // colours sampled from the four image corners
    {
      const id = rx.getImageData(0, 0, rc.width, rc.height), d = id.data;
      const W = rc.width, H = rc.height;
      let hasAlpha = false;
      for (let p = 3; p < d.length; p += 4 * 97) if (d[p] < 250) { hasAlpha = true; break; }
      if (!hasAlpha) {
        // default checker colours only count if they actually appear along the
        // image border — on a black-bg photo a near-white default lets the
        // flood tunnel through the frame's bright gilt highlights
        const ring = [];
        for (let x = 0; x < W; x += 4) { ring.push((0 * W + x) * 4, ((H - 1) * W + x) * 4); }
        for (let y = 0; y < H; y += 4) { ring.push((y * W) * 4, (y * W + W - 1) * 4); }
        const present = (col) => {
          let hit = 0;
          for (const o of ring) if (Math.abs(d[o] - col[0]) + Math.abs(d[o + 1] - col[1]) + Math.abs(d[o + 2] - col[2]) < keyThr) hit++;
          return hit / ring.length > 0.02;
        };
        bgColors.splice(0, bgColors.length, ...bgColors.filter(present));
        // + medians of the 4 corners AND the aperture centre (black-bg frames
        // have a black aperture too)
        for (const [cxs, cys] of [[4, 4], [W - 16, 4], [4, H - 16], [W - 16, H - 16],
                                  [(W >> 1) - 6, (H >> 1) - 6]]) {
          const patch = rx.getImageData(cxs, cys, 12, 12).data;
          const ch = [[], [], []];
          for (let i = 0; i < patch.length; i += 4) { ch[0].push(patch[i]); ch[1].push(patch[i + 1]); ch[2].push(patch[i + 2]); }
          bgColors.push(ch.map(a => a.sort((x2, y2) => x2 - y2)[a.length >> 1]));
        }
        // FLOOD key from border + centre seeds: only bg-connected pixels clear.
        // A global colour key eats dark carving recesses on dark backgrounds
        // (u_16 failure mode); flood keeps interior tones because they are not
        // connected to the background.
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
        // ENCLOSED bg pockets (inside scroll loops — unreachable by the flood):
        // key any remaining bg-coloured component of ≥30px. Tiny bright specks
        // on the carving stay (they are not components of that size).
        if (opts.keyEnclosed !== false) {
          const lbl = new Int32Array(W * H);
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
    if (filter !== 'none') {
      const rc2 = document.createElement('canvas');
      rc2.width = rc.width; rc2.height = rc.height;
      const rx2 = rc2.getContext('2d', { willReadFrequently: true });
      rx2.filter = filter;
      rx2.drawImage(rc, 0, 0);
      rc = rc2; rx = rx2;
      rx.filter = 'none';
    }

    // ---- geometry from the keyed silhouette --------------------------------
    const A = rx.getImageData(0, 0, rc.width, rc.height).data;
    const W = rc.width, H = rc.height;
    const opaque = (x, y) => A[(y * W + x) * 4 + 3] > 100;
    const colTop = new Int32Array(W).fill(-1), rowLeft = new Int32Array(H).fill(-1);
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (opaque(x, y)) { colTop[x] = y; break; }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (opaque(x, y)) { rowLeft[y] = x; break; }
    // bbox from FULL row/column occupancy — deriving B from first-opaque-per-
    // column silently returned "bottom of the top rail" and wrecked every
    // depth measurement downstream
    let L = W, R = 0, T = H, B = 0;
    for (let x = 0; x < W; x++) if (colTop[x] >= 0) { if (x < L) L = x; if (x > R) R = x; }
    for (let y = 0; y < H; y++) if (rowLeft[y] >= 0) { if (y < T) T = y; if (y > B) B = y; }
    const span = R - L, vspan = B - T;
    const mx = (L + R) >> 1, my = (T + B) >> 1;

    // silhouette bulges → corner extent + centre ornament regions
    const mid = colTop.slice(L + (span * 0.3 | 0), L + (span * 0.7 | 0)).filter(v => v >= 0).sort((a, b) => a - b);
    const railTopY = mid[mid.length >> 1];
    const bulgeT = (x) => colTop[x] >= 0 && colTop[x] < railTopY - vspan * 0.03;
    let cornerEndX = L + (span * 0.08 | 0);
    for (let x = L; x < L + span * 0.42; x++) if (bulgeT(x)) cornerEndX = x;
    let cA = mx, cB = mx;
    for (let x = L + (span * 0.32 | 0); x <= R - (span * 0.32 | 0); x++) if (bulgeT(x)) { cA = Math.min(cA, x); cB = Math.max(cB, x); }
    const midv = rowLeft.slice(T + (vspan * 0.3 | 0), T + (vspan * 0.7 | 0)).filter(v => v >= 0).sort((a, b) => a - b);
    const railLeftX = midv[midv.length >> 1];
    const bulgeL = (y) => rowLeft[y] >= 0 && rowLeft[y] < railLeftX - span * 0.03;
    let cornerEndY = T + (vspan * 0.08 | 0);
    for (let y = T; y < T + vspan * 0.42; y++) if (bulgeL(y)) cornerEndY = Math.max(cornerEndY, y);
    let dA = my, dB = my;
    for (let y = T + (vspan * 0.32 | 0); y <= B - (vspan * 0.32 | 0); y++) if (bulgeL(y)) { dA = Math.min(dA, y); dB = Math.max(dB, y); }

    const pad = Math.round(span * 0.015);
    let centerX = (cB > cA + span * 0.02) ? [cA - pad, cB + pad]
      : [mx - (span * 0.1 | 0), mx + (span * 0.1 | 0)];
    let centerY = (dB > dA + vspan * 0.02) ? [dA - pad, dB + pad]
      : [my - (vspan * 0.1 | 0), my + (vspan * 0.1 | 0)];

    // ROBUST rail depth: median of the last-opaque position per rail column
    // (immune to piercing holes and to ornament protrusions at single probes)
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
    for (let x = L + R - (centerX[1] + pad); x < L + R - (cornerEndX + pad); x += 2) railColsT.push(lastOpaqueY(Math.max(L, Math.min(R, x))));
    railColsT.sort((a, b) => a - b);
    const apT = railColsT.length ? railColsT[railColsT.length >> 1] : T + Math.round(vspan * 0.2);
    const railRowsL = [];
    for (let y = cornerEndY + pad; y < centerY[0] - pad; y += 2) railRowsL.push(lastOpaqueX(y));
    railRowsL.sort((a, b) => a - b);
    const apL = railRowsL.length ? railRowsL[railRowsL.length >> 1] : L + Math.round(span * 0.2);

    let cx = L, cy = T;
    let ix = Math.max(apL + 3, cornerEndX + pad);
    let iy = Math.max(apT + 3, cornerEndY + pad);
    if (opts.geom) ({ cx, cy, ix, iy, centerX, centerY } = { ...{ cx, cy, ix, iy, centerX, centerY }, ...opts.geom });
    const bw = ix - cx, bh = iy - cy;
    if (opts.debugGeom) console.log('GEOM', JSON.stringify({ L, T, R, B, apL, apT, cornerEndX, cornerEndY, centerX, centerY, ix, iy, bw, bh, railTopY, railLeftX }));
    const railDepth = Math.min(1, Math.max((apT - cy) / bh, (apL - cx) / bw));
    const maskInset = Math.round(band * Math.min(0.95, railDepth) + band * 0.05);

    // outer straightness of the rails (flared/curvy outers render as blobs)
    const outerVals = [];
    for (let x = cornerEndX + pad; x < centerX[0] - pad; x += 2) if (colTop[x] >= 0) outerVals.push(colTop[x]);
    const oMean = outerVals.reduce((s, v) => s + v, 0) / Math.max(1, outerVals.length);
    const outerStd = Math.sqrt(outerVals.reduce((s, v) => s + (v - oMean) ** 2, 0) / Math.max(1, outerVals.length)) / vspan;

    // ---- corner block with member extensions -------------------------------
    const fadeSrcX = Math.round(fade * (bw / band)), fadeSrcY = Math.round(fade * (bh / band));
    const cb = document.createElement('canvas');
    cb.width = cb.height = band + fade;
    const cbx = cb.getContext('2d');
    cbx.imageSmoothingQuality = 'high';
    cbx.drawImage(rc, cx, cy, bw + fadeSrcX, bh + fadeSrcY, 0, 0, band + fade, band + fade);

    const metrics = { railDepth: +railDepth.toFixed(3), outerStd: +outerStd.toFixed(4),
                      anisotropy: +(bw / bh).toFixed(3), tileDev: 0, coverage: 1 };

    const buildEdge = (vertical) => {
      const len = vertical ? innerY : innerX;
      const cross = vertical ? bw : bh;
      const [c0, c1] = vertical ? centerY : centerX;
      const railSrc0 = vertical ? iy : ix;
      const railLen = Math.max(24, c0 - railSrc0);
      const railStart = c0 - railLen;
      const centerLen = Math.min(Math.round(len * 0.55), Math.round((c1 - c0) * (band / cross)));
      const e = document.createElement('canvas');
      e.width = vertical ? band : len; e.height = vertical ? len : band;
      const ex2 = e.getContext('2d', { willReadFrequently: true });
      ex2.imageSmoothingQuality = 'high';
      const natural = railLen * (band / cross);
      const railSpan = Math.max(10, Math.round((len - centerLen) / 2));
      const nTiles = Math.max(1, Math.round(railSpan / natural));
      const tileLen = railSpan / nTiles;
      metrics.tileDev = Math.max(metrics.tileDev, +Math.abs(tileLen / natural - 1).toFixed(3));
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
      { // centre ornament, alpha-ramped ends over the rails beneath
        const cbW2 = vertical ? band : centerLen, cbH2 = vertical ? centerLen : band;
        const cc = document.createElement('canvas'); cc.width = cbW2; cc.height = cbH2;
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
      // coverage of the band proper (within maskInset cross rows)
      {
        const id2 = ex2.getImageData(0, 0, e.width, e.height).data;
        let op = 0, tot = 0;
        for (let a = (len * 0.1) | 0; a < len * 0.9; a += 3) {
          for (let cI = 4; cI < maskInset - 2; cI += 3) {
            const o = vertical ? ((a * e.width + cI) * 4) : ((cI * e.width + a) * 4);
            tot++;
            if (id2[o + 3] > 100) op++;
          }
        }
        metrics.coverage = Math.min(metrics.coverage, +(op / Math.max(1, tot)).toFixed(3));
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

    const c = document.createElement('canvas'); c.width = atlasW; c.height = atlasH;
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
    return { canvas: c, band, w: atlasW, h: atlasH, maskInset, railDepth, metrics };
  }

  // framed element: art under a frame overlay. Solid frames (railDepth ≥ .86)
  // get zero overhang so art meets the frame edge exactly — no floating, no gap.
  function ornateFramed(artSrc, atlasObj, px, w, h) {
    const el = document.createElement('div');
    el.style.position = 'relative';
    el.style.width = w + 'px'; el.style.height = h + 'px';
    el.style.margin = '0 auto';
    let overhang = Math.round(px * (1 - (atlasObj.maskInset ?? atlasObj.band * 0.9) / atlasObj.band));
    if ((atlasObj.railDepth ?? 1) >= 0.86) overhang = 0;
    overhang = Math.max(0, Math.min(overhang, Math.round(px * 0.35)));
    const art = document.createElement('img');
    art.src = artSrc;
    art.style.position = 'absolute';
    art.style.inset = (px - overhang) + 'px';
    art.style.width = `calc(100% - ${2 * (px - overhang)}px)`;
    art.style.height = `calc(100% - ${2 * (px - overhang)}px)`;
    art.style.objectFit = 'cover';
    const fr = document.createElement('div');
    fr.style.position = 'absolute';
    fr.style.inset = '0';
    fr.style.border = `${px}px solid transparent`;
    fr.style.borderImage = `url(${atlasObj.canvas.toDataURL('image/png')}) ${atlasObj.band} stretch`;
    fr.style.pointerEvents = 'none';
    el.appendChild(art); el.appendChild(fr);
    el.style.filter = 'drop-shadow(0 3px 6px rgba(0,0,0,.3))';
    el.dataset.overhang = overhang;
    return el;
  }

  // tone presets — approximations of classic frame finishes (see the 15-colour
  // reference Sasen supplied); assume warm-gold source material. Each is a CSS
  // filter applied AFTER keying. Slider model: sepia(A) hue-rotate(H) saturate(S)
  // brightness(B) reproduces any preset for per-frame fine-tuning.
  window.FRAME_TONES = {
    'original':     { sepia: 0,    hue: 0,   sat: 1,    bright: 1 },
    'antique gold': { sepia: 0.35, hue: 0,   sat: 0.75, bright: 0.8 },
    'honey':        { sepia: 0.45, hue: -5,  sat: 1.1,  bright: 0.85 },
    'bright gold':  { sepia: 0.25, hue: 0,   sat: 0.95, bright: 1.0 },
    'oak':          { sepia: 0.5,  hue: -8,  sat: 0.65, bright: 0.75 },
    'mahogany':     { sepia: 0.5,  hue: -18, sat: 1.1,  bright: 0.45 },
    'cherry':       { sepia: 0.4,  hue: -25, sat: 1.5,  bright: 0.5 },
    'black':        { sepia: 0,    hue: 0,   sat: 0.15, bright: 0.35 },
    'silver':       { sepia: 0,    hue: 0,   sat: 0.1,  bright: 0.85 },
    'blue silver':  { sepia: 0,    hue: 180, sat: 0.3,  bright: 0.72 },
    'whitewash':    { sepia: 0.06, hue: 0,   sat: 0.15, bright: 1.35 },
    'cracked green':{ sepia: 0.2,  hue: 55,  sat: 0.5,  bright: 0.55 },
  };
  window.toneFilter = (t) =>
    `sepia(${t.sepia}) hue-rotate(${t.hue}deg) saturate(${t.sat}) brightness(${t.bright})`;

  window.photoAtlasOrnate = photoAtlasOrnate;
  window.ornateFramed = ornateFramed;
  window.frameAtlasLoadImg = loadImg;
})();
