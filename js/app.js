import { analyzeImage, makeColor, colorName } from './color.js?v=8';
import { TERMS_VERSION, TERMS_CLAUSES } from './terms-text.js?v=1';
import { pubShows } from './pub-sections.js?v=1';
import { ROOM_POOL_CONSENT_TEXT, ROOM_POOL_CONSENT_VERSION } from './room-consent.js?v=1';
import { LISTING_STATUS_LABEL, MODERATION_FEEDBACK_ITEMS as FEEDBACK_LABEL } from './listing-rules.js?v=1';
import {
  scoreArtwork, frameSpec, resolveVibe, deriveStyles,
  WOOD_TYPES, WOOD_TONES, woodGenre,
} from './scoring.js?v=12';
import { detectRoom } from './walldetect.js?v=2';
import {
  ORNATE_FRAMES, ORNATE_BY_ID, FRAME_TONES, TASTE_ALTERNATIVES,
  WOOD_POOL, woodAtlas, woodMoulding, getAtlas, drawFrameRing, frameThumb,
} from './ornate-frames.js?v=4';
import { openUploadStudio, loadImage as loadImageFile, variant, putMedia } from './upload-studio.js?v=2';
import { openBulkUpload } from './bulk-upload.js?v=1';
import { checkComment, MAX_COMMENT } from './contact-filter.js?v=1';
import { readTags } from './tags.js?v=1';
import {
  MEDIUM_GROUPS, mediumMatches,
  locationHtml, wireLocation, readLocationParts,
} from './art-taxonomy.js?v=2';

const state = {
  catalog: [],    // [{meta, img, profile}]
  room: null,     // {img, profile}
  step: 'upload', // upload | measure | target | results
  calib: null,    // {x1,y1,x2,y2 (canvas fractions), lengthCm}
  target: null,   // {x,y,w,h (canvas fractions), wCm, hCm} — always resizable
  tolerance: 0.25,
  budget: 1500,   // USD; BUDGET_MAX means "no limit"
  vibe: 'auto',
  autoVibe: null,
  roomStyle: 'any',
  drag: null,       // in-progress measure/target drag
  cornerDrag: null, // in-progress resize of the fresh marked space (corner index)
  guideDrag: null,  // in-progress resize of a piece's own selection box {i}
  pieceDrag: null,  // in-progress move of a hung piece {i, moved}
  placed: [],       // hung pieces; each carries snapshot = its own marked space
  selected: null,   // index of the piece being edited in the inline bar
  activePiece: null, // piece whose selection box currently drives the matches
  undoStack: [],    // snapshots of {calib, target, placed, activePiece}
  pieceBoxes: [],   // px boxes of drawn pieces, for hit tests
  guideBoxes: [],   // px boxes of piece selection guides, for corner hit tests
  chipBox: null,    // px box of the hovered piece's "remove" badge
  rulerHit: null,   // px geometry of the drawn ruler (segment + label box)
  hoverPiece: null,
  hoverRuler: null, // 'line' | 'label' | null
  showMarkings: false,
  hoverZone: false,     // pointer is over the marked box / a piece (results)
  targetDrag: null,     // in-progress move of the empty marked rectangle
  markAlpha: 0,     // animated opacity of canvas markings (smooth fade)
  rafQueued: false,
  units: 'imperial',
  walls: [],            // [{lines: [{x1,y1,x2,y2,lengthCm?}], edges: {top,bottom,left,right}|null}]
  activeWall: 0,        // wall currently receiving traced lines
  defining: false,      // wall-definition phase: shading pinned, done/skip pill up
  lineMode: false,      // currently tracing wall edge lines
  wallDrag: null,       // in-progress wall corner drag {ends: [{w, i, end}]} — joined endpoints move together
  wallSeg: null,        // px endpoints of the wall lines, for hit tests
  wallPills: [],        // px boxes of per-line "+ length" pills, for hit tests
  lineEdit: null,       // open inline length editor {kind, w, i, dirty}
  wallPrompted: false,  // "is this wall straight-on?" asked for this photo
  wandNudged: false,    // wand availability flash shown for this photo
  wandAutoOpened: false, // wand auto-opened after the first wall was defined
  wandOffered: [],      // wall indexes already offered object marking
  projectId: null,      // id of the locally-saved project this room belongs to
  mask: null,           // offscreen canvas; alpha = room areas that cover the art
  maskPixels: null,     // room ImageData at mask resolution (wand source)
  maskUsed: false,      // anything selected yet?
  maskMode: null,       // 'wand' | 'brush' | 'erase' while the occlusion bar is open
  maskStroke: false,    // pointer is painting
  maskLast: null,       // last painted point, for continuous strokes
  maskCursor: null,     // px position of the brush cursor ring
  brushSize: 26,        // brush diameter in canvas px
  wandTol: 32,          // wand colour tolerance (0–441 RGB distance)
};

const $ = (id) => document.getElementById(id);

const BUDGET_MAX = 3000;
const fmtPrice = (p) => `$${p.toLocaleString('en-US')}`;

// --- units -------------------------------------------------------------------

const CM_PER_IN = 2.54;
const CM_PER_FT = 30.48;
const isMetric = () => state.units === 'metric';
const trimNum = (s) => s.replace(/\.?0+$/, '');

function fmtDims(wCm, hCm) {
  return isMetric()
    ? `${Math.round(wCm)} × ${Math.round(hCm)} cm`
    : `${Math.round(wCm / CM_PER_IN)} × ${Math.round(hCm / CM_PER_IN)} in`;
}

function fmtSpan(cm) {
  return isMetric()
    ? `${trimNum((cm / 100).toFixed(2))} m`
    : `${trimNum((cm / CM_PER_FT).toFixed(1))} ft`;
}

function fmtDepth(cm) {
  return isMetric()
    ? `${Math.round(cm)} cm`
    : `${Math.round((cm / CM_PER_IN) * 10) / 10} in`;
}

// --- catalog ---------------------------------------------------------------

const CACHE_PREFIX = 'artdeco:profile:v1:';

function cachedProfile(id) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + id);
    if (!raw) return null;
    const p = JSON.parse(raw);
    return { busyness: p.b, palette: p.p.map(([r, g, b, w]) => makeColor(r, g, b, w)) };
  } catch {
    return null;
  }
}

function storeProfile(id, profile) {
  try {
    localStorage.setItem(CACHE_PREFIX + id, JSON.stringify({
      b: profile.busyness,
      p: profile.palette.map((c) => [c.r, c.g, c.b, Math.round(c.weight * 1000) / 1000]),
    }));
  } catch { /* cache is best-effort */ }
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`failed to load ${src}`));
    img.src = src;
  });
}

// Artwork images load on demand (placement / lazy <img> tags), never up front.
function ensureImage(entry) {
  if (entry.img) return Promise.resolve(entry.img);
  return loadImage(entry.meta.image).then((img) => {
    entry.img = img;
    return img;
  });
}

// Restored projects wait on the catalog before re-linking their pieces.
let resolveCatalogReady;
const catalogReady = new Promise((r) => { resolveCatalogReady = r; });

// Startup is two small JSON fetches: profiles ship precomputed
// (scripts/build-profiles.mjs). Anything missing is analysed lazily in the
// background, yielding to the event loop so the UI never blocks.
async function loadCatalog() {
  const statusEl = $('catalog-status');
  let works;
  let profRes = null;
  try {
    let catRes;
    [catRes, profRes] = await Promise.all([
      fetch('data/catalog.json'),
      fetch('data/profiles.json').catch(() => null),
    ]);
    ({ works } = await catRes.json());
  } catch {
    statusEl.textContent =
      'Couldn’t load the catalogue. Is the server running? Refresh to retry; measuring still works.';
    return;
  }
  let shipped = {};
  if (profRes?.ok) {
    try { shipped = (await profRes.json()).profiles ?? {}; } catch { /* optional file */ }
  }

  const hydrate = (p) => ({
    busyness: p.b,
    palette: p.p.map(([r, g, b, w]) => makeColor(r, g, b, w)),
  });
  const missing = [];
  state.catalog = works.map((meta) => {
    meta.styles = deriveStyles(meta);
    const raw = shipped[meta.id];
    const profile = raw ? hydrate(raw) : cachedProfile(meta.id);
    const entry = { meta, img: null, profile };
    if (!profile) missing.push(entry);
    return entry;
  });
  // visibility (not hidden) keeps the line's space — the dropzone must not jump
  statusEl.style.visibility = 'hidden';
  resolveCatalogReady();
  renderGallery();
  if (state.step === 'results') renderMatches();

  for (const entry of missing) {
    try {
      const img = await ensureImage(entry);
      entry.profile = analyzeImage(img, 128);
      storeProfile(entry.meta.id, entry.profile);
    } catch { /* stays unprofiled; matching skips it */ }
    await new Promise((r) => setTimeout(r, 0)); // yield between items
  }
  if (missing.length && state.step === 'results') renderMatches();
}

// --- room upload -------------------------------------------------------------

function handleRoomFile(file, isDemo = false) {
  if (!file || !file.type.startsWith('image/')) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => { startRoomSession(img, isDemo); if (!isDemo) askRoomConsent(img); };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

// On a real room upload, ask (opt-in) whether Ajiwai may use the photo for the
// Tastemaker comparison pool. Default is no — never contribute without a yes.
function askRoomConsent(roomImage) {
  document.querySelector('.consent-pop')?.remove();
  const el = document.createElement('div');
  el.className = 'consent-pop';
  el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);'
    + 'max-width:360px;width:90vw;background:#fff;border:1px solid var(--line,#e4e4e4);'
    + 'border-radius:12px;padding:16px 18px;box-shadow:0 12px 34px rgba(0,0,0,.2);'
    + 'z-index:9999;font-size:.9rem;line-height:1.5;color:#333';
  el.innerHTML = `
    <p style="margin:0 0 12px">${esc(ROOM_POOL_CONSENT_TEXT)}</p>
    <div style="display:flex;gap:.6rem;justify-content:flex-end">
      <button type="button" class="ghost-btn" data-c="no">No thanks</button>
      <button type="button" class="btn small solid go" data-c="yes">Sure, use it</button>
    </div>`;
  document.body.appendChild(el);
  el.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => {
    const yes = b.dataset.c === 'yes';
    state.roomConsent = yes;
    el.remove();
    showFlash(yes ? 'Thank you, this may help others find art they love. ♥' : 'Understood. Your room stays private.');
    if (yes) submitRoomToPool(roomImage);
  }));
}

// On a yes, ship a downscaled copy to the pool. Fire-and-forget: a failure
// here must never interrupt the matching flow the user came for.
function submitRoomToPool(img) {
  try {
    if (!img) return;
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
    const c = document.createElement('canvas');
    c.width = Math.round((img.naturalWidth || img.width) * scale);
    c.height = Math.round((img.naturalHeight || img.height) * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    c.toBlob((blob) => {
      if (!blob) return;
      fetch('/api/room-pool', {
        method: 'POST', body: blob,
        headers: {
          'x-ajiwai-room-consent': 'yes',
          'x-ajiwai-room-consent-version': ROOM_POOL_CONSENT_VERSION,
        },
      }).catch(() => {});
    }, 'image/jpeg', 0.85);
  } catch { /* pool is best-effort */ }
}

// A fresh session from a loaded image — used by uploads and the Rooms page.
function startRoomSession(img, isDemo = false) {
  {
    {
      state.room = { img, profile: analyzeImage(img, 320) };
      state.isDemo = isDemo;
      state.demoWizard = null;
      state.autoVibe = resolveVibe(state.room.profile);
      state.calib = null;
      state.target = null;
      state.placed = [];
      state.selected = null;
      state.activePiece = null;
      state.hoverPiece = null;
      state.undoStack = [];
      state.walls = [];
      state.activeWall = 0;
      state.defining = false;
      state.wallPrompted = false;
      state.wandNudged = false;
      state.wandAutoOpened = false;
      state.wandOffered = [];
      state.projectId = null;
      state.lineEdit = null;
      state.mask = null;
      state.maskPixels = null;
      state.maskUsed = false;
      renderPieceBar();
      setStep('measure');
      renderAnalysisStrip();
      renderVibeControl();
    }
  }
}

// --- steps ---------------------------------------------------------------------

const STEP_COPY = {
  measure: 'drag along a stretch of wall you know the length of: a doorway, a sofa, the full wall',
  target: 'drag a rectangle where the art should hang',
  results: '',
};

// Additional-wall tracing: still baking — live on localhost only while it's
// iterated on; production stays single-wall.
const DEV_MULTIWALL = ['localhost', '127.0.0.1'].includes(location.hostname);

function refreshOverlays() {
  $('remeasure-btn').hidden = !(state.step === 'results' && !state.calib);
  $('add-piece').hidden = !(state.step === 'results' && state.calib);
  $('show-markings').hidden = !(state.step === 'results' || state.step === 'target');
  $('undo-btn').hidden = state.step === 'upload' || !state.undoStack.length;
  $('download-btn').hidden = !(state.step === 'results' && state.placed.length);
  if ($('download-btn').hidden) $('dl-wrap').classList.remove('open');
  $('save-btn').hidden = state.step !== 'results';
  $('submit-demo-room').hidden = !(IS_LOCAL && state.step === 'results' && state.placed.length);
  // the wizard owns wall geometry — no tracing tools while it runs; in prod the
  // demo's wall comes from the wizard, so tracing stays hidden there too
  $('mark-wall').hidden = !!state.demoWizard || (state.isDemo && !DEV_MULTIWALL)
    || !(state.step === 'target' || state.step === 'results'
      || (state.step === 'measure' && (state.wallPrompted || state.defining
        || state.walls.length > 0)));
  $('mask-btn').hidden = !(state.step === 'target' || state.step === 'results');
  $('add-wall').hidden = !DEV_MULTIWALL || !!state.demoWizard
    || !((state.step === 'target' || state.step === 'results')
      && anyWallReady() && !state.defining);
  $('mark-wall').classList.toggle('active',
    state.lineMode || state.walls.some((w) => w.lines.length));
  $('add-wall').classList.toggle('active', state.defining && state.activeWall > 0);
  $('mark-wall').title = state.lineMode
    ? 'Stop tracing wall edges'
    : 'Trace the wall edges (angled walls)';
}

// Snapshot the mutable layout state so the toolbar's undo can restore it.
// Mask-mutating ops pass {mask: true} so their pixels are restorable too —
// copying the mask on every snapshot would be far too heavy.
function pushUndo(opts) {
  let maskSnap = null;
  if (opts?.mask) {
    if (state.mask && state.maskUsed) {
      const c2 = document.createElement('canvas');
      c2.width = state.mask.width;
      c2.height = state.mask.height;
      c2.getContext('2d').drawImage(state.mask, 0, 0);
      maskSnap = { canvas: c2 };
    } else {
      maskSnap = { empty: true };
    }
  }
  state.undoStack.push({
    calib: state.calib ? { ...state.calib } : null,
    target: state.target ? { ...state.target } : null,
    walls: state.walls.map((w) => ({ lines: w.lines.map((l) => ({ ...l })), edges: null })),
    activeWall: state.activeWall,
    maskSnap,
    placed: state.placed.map((p) => ({ ...p, snapshot: { ...p.snapshot } })),
    activePiece: state.activePiece,
  });
  if (state.undoStack.length > 30) state.undoStack.shift();
  refreshOverlays();
}

// The size that currently drives the match list: a freshly drawn rectangle,
// or the selection box of the piece being worked on.
function activeSnapshot() {
  if (state.target) return state.target;
  if (state.activePiece != null && state.placed[state.activePiece]) {
    return state.placed[state.activePiece].snapshot;
  }
  return null;
}

function setStep(step) {
  state.step = step;
  if (step === 'measure' || step === 'upload') {
    if (state.maskMode) setMaskMode(null);
    state.defining = false;
    if (state.lineMode) setLineMode(false);
    updateWallDonePill();
  }
  $('dropzone').hidden = step !== 'upload';
  $('demo-hint').hidden = step !== 'upload';
  if (step !== 'upload') $('rooms-link-wrap').hidden = true;
  $('workspace').hidden = step === 'upload';
  $('results-section').hidden = step !== 'results';
  hidePopovers();

  if (step !== 'upload') {
    let hint = STEP_COPY[step];
    if (step === 'target' && anyWallReady()) {
      hint = 'wall marked: drag a rectangle where the art should hang';
    }
    setHint(hint);
    $('workspace-actions').hidden = false;
    refreshOverlays();
    $('work-canvas').style.cursor =
      step === 'measure' || step === 'target' ? 'crosshair' : 'default';
    drawWorkspace();
  }
  if (step === 'target') revealWand();
  if (step === 'results') {
    renderMatches();
    $('results-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function hidePopovers() {
  $('wall-pop').hidden = true;
  $('find-cta').hidden = true;
  $('demo-height').hidden = true;
  $('demo-approve').hidden = true;
  state.pendingTarget = null;
  cancelLineEdit();
}

// --- workspace canvas -------------------------------------------------------------

function canvasScale() {
  const room = state.room.img;
  // fit inside a width AND height budget so tall photos never force scrolling
  const maxW = Math.min(1058, $('work-wrap').parentElement.clientWidth - 2);
  const maxH = Math.min(736, Math.max(400, Math.round(window.innerHeight * 0.78)));
  const s = Math.min(maxW / room.naturalWidth, maxH / room.naturalHeight);
  return {
    w: Math.max(1, Math.round(room.naturalWidth * s)),
    h: Math.max(1, Math.round(room.naturalHeight * s)),
  };
}


function pxPerCm(canvasW, canvasH) {
  const c = state.calib;
  const len = Math.hypot((c.x2 - c.x1) * canvasW, (c.y2 - c.y1) * canvasH);
  return len / c.lengthCm;
}

// Anisotropic scale from measured lines. The vertical scale is clamped to a
// sane band around the horizontal one — real camera perspective is mild, and
// a stray typed length shouldn't squash artwork into a sliver.
function clampPpc(x, y) {
  return { x, y: Math.min(2 * x, Math.max(0.5 * x, y)) };
}

function scanLinesPpc(lines, W, H, acc) {
  for (const ln of lines) {
    if (!ln.lengthCm) continue;
    const dx = (ln.x2 - ln.x1) * W, dy = (ln.y2 - ln.y1) * H;
    const p = Math.hypot(dx, dy) / ln.lengthCm;
    if (Math.abs(dx) >= Math.abs(dy)) acc.x = acc.x ?? p;
    else acc.y = acc.y ?? p;
  }
  return acc;
}

// Global scale (no wall context): the ruler plus any measured line.
function ppcXY(W, H) {
  const base = pxPerCm(W, H);
  const acc = { x: null, y: null };
  for (const wall of state.walls) scanLinesPpc(wall.lines, W, H, acc);
  return clampPpc(acc.x ?? base, acc.y ?? acc.x ?? base);
}

// Per-wall scale: only THIS wall's measured lines refine it, so walls never
// affect each other's pieces. Falls back to the ruler.
function ppcFor(wall, W, H) {
  const base = pxPerCm(W, H);
  const acc = scanLinesPpc(wall.lines, W, H, { x: null, y: null });
  return clampPpc(acc.x ?? base, acc.y ?? acc.x ?? base);
}

// Everything a piece/rect needs to size itself at a spot: the scale of its
// own wall and the perspective factor there. noSkew opts out entirely.
function sizingFor(xf, yf, noSkew, W, H) {
  const wall = noSkew ? null : wallForPoint(xf, yf);
  const pcm = wall ? ppcFor(wall, W, H) : ppcXY(W, H);
  let k = 1;
  const e = wall?.edges;
  if (e?.top && e?.bottom) {
    const span = (x) => (wallYat(e.bottom, x) - wallYat(e.top, x)) * H;
    const ref = span(wallRefX(wall));
    const here = span(xf);
    // both must be real, positive spans; referencing another wall's ruler x
    // extrapolates this wall past its vanishing point, where the ratio explodes
    if (ref >= 8 && here >= 8) k = Math.min(4, Math.max(0.25, here / ref));
  }
  return { pcm, k, wall };
}

// Where a wall's scale was actually established: its own measured line, else
// the ruler when it falls on this wall, else the middle of what was traced.
function wallRefX(wall) {
  const measured = wall.lines.find((l) => l.lengthCm);
  if (measured) return (measured.x1 + measured.x2) / 2;
  const xs = wall.lines.flatMap((l) => [l.x1, l.x2]);
  if (!xs.length) return 0.5;
  const lo = Math.min(...xs), hi = Math.max(...xs);
  if (state.calib) {
    const cx = (state.calib.x1 + state.calib.x2) / 2;
    if (cx >= lo && cx <= hi) return cx;
  }
  return (lo + hi) / 2;
}

function dashedStroke(ctx, color = '#eaeaea') {
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 3;
}

// Returns px geometry for hit-testing (segment + label box).
function drawRuler(ctx, W, H, seg, labelText, highlightLabel) {
  const x1 = seg.x1 * W, y1 = seg.y1 * H, x2 = seg.x2 * W, y2 = seg.y2 * H;
  ctx.save();
  dashedStroke(ctx);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  const ang = Math.atan2(y2 - y1, x2 - x1) + Math.PI / 2;
  const t = 9;
  ctx.setLineDash([]);
  for (const [px, py] of [[x1, y1], [x2, y2]]) {
    ctx.beginPath();
    ctx.moveTo(px - Math.cos(ang) * t, py - Math.sin(ang) * t);
    ctx.lineTo(px + Math.cos(ang) * t, py + Math.sin(ang) * t);
    ctx.stroke();
  }

  let labelBox = null;
  if (labelText) {
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    ctx.font = '13px Georgia, serif';
    const tw = ctx.measureText(labelText).width;
    labelBox = { x: mx - tw / 2 - 7, y: my - 24, w: tw + 14, h: 21 };
    ctx.shadowBlur = 0;
    ctx.fillStyle = highlightLabel ? 'rgba(100, 100, 100, 0.92)' : 'rgba(19, 19, 19, 0.82)';
    ctx.fillRect(labelBox.x, labelBox.y, labelBox.w, labelBox.h);
    ctx.fillStyle = '#eaeaea';
    ctx.textAlign = 'center';
    ctx.fillText(labelText, mx, my - 9);
  }
  ctx.restore();
  return { seg: { x1, y1, x2, y2 }, label: labelBox };
}

function drawTargetRect(ctx, W, H, rect, labelText) {
  const x = rect.x * W, y = rect.y * H, w = rect.w * W, h = rect.h * H;
  ctx.save();
  ctx.fillStyle = 'rgba(234, 234, 234, 0.14)';
  ctx.fillRect(x, y, w, h);
  dashedStroke(ctx);
  ctx.strokeRect(x, y, w, h);
  if (labelText) {
    ctx.setLineDash([]);
    ctx.font = '13px Georgia, serif';
    const tw = ctx.measureText(labelText).width;
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(19, 19, 19, 0.82)';
    ctx.fillRect(x + w / 2 - tw / 2 - 7, y + h / 2 - 11, tw + 14, 21);
    ctx.fillStyle = '#eaeaea';
    ctx.textAlign = 'center';
    ctx.fillText(labelText, x + w / 2, y + h / 2 + 4);
  }
  ctx.restore();
}

function targetCorners(rect, W, H) {
  const x = rect.x * W, y = rect.y * H, w = rect.w * W, h = rect.h * H;
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
}

function drawHandleSquares(ctx, corners) {
  ctx.save();
  for (const [x, y] of corners) {
    ctx.fillStyle = '#eaeaea';
    ctx.strokeStyle = 'rgba(19, 19, 19, 0.75)';
    ctx.lineWidth = 1;
    ctx.fillRect(x - 4, y - 4, 8, 8);
    ctx.strokeRect(x - 4.5, y - 4.5, 9, 9);
  }
  ctx.restore();
}

function drawHandles(ctx, W, H, rect) {
  drawHandleSquares(ctx, targetCorners(rect, W, H));
}

// A piece's selection box: dashed rect around the piece (its own marked
// space), corner handles, and the size shown in a pill beneath it.
function guideDims(piece, W, H) {
  const { pcm, k } = sizingFor(piece.x, piece.y, !!piece.noSkew, W, H);
  const swap = (((piece.rot || 0) % 180) + 180) % 180 === 90;
  return {
    gw: (swap ? piece.snapshot.hCm : piece.snapshot.wCm) * pcm.x * k,
    gh: (swap ? piece.snapshot.wCm : piece.snapshot.hCm) * pcm.y * k,
    swap,
  };
}

function drawPieceGuide(ctx, W, H, piece, i) {
  const { gw, gh } = guideDims(piece, W, H);
  const cx = piece.x * W, cy = piece.y * H;
  const box = state.pieceBoxes.find((b) => b.i === i);
  const covered = box && gw <= box.bw + 2 && gh <= box.bh + 2;

  ctx.save();
  dashedStroke(ctx, covered ? '#989898' : '#eaeaea');
  ctx.strokeRect(cx - gw / 2, cy - gh / 2, gw, gh);
  ctx.restore();

  const corners = [
    [cx - gw / 2, cy - gh / 2], [cx + gw / 2, cy - gh / 2],
    [cx + gw / 2, cy + gh / 2], [cx - gw / 2, cy + gh / 2],
  ];
  drawHandleSquares(ctx, corners);

  // size pill beneath the box
  const label = `≈ ${fmtDims(piece.snapshot.wCm, piece.snapshot.hCm)}`;
  ctx.save();
  ctx.font = '13px Georgia, serif';
  const tw = ctx.measureText(label).width;
  const ly = cy + gh / 2 + 9;
  ctx.fillStyle = 'rgba(19, 19, 19, 0.82)';
  ctx.fillRect(cx - tw / 2 - 7, ly, tw + 14, 21);
  ctx.fillStyle = '#eaeaea';
  ctx.textAlign = 'center';
  ctx.fillText(label, cx, ly + 15);
  ctx.restore();

  state.guideBoxes.push({ i, cx, cy, gw, gh });
}

// Dashed guide centred on a hung piece: the original selection size, rotated
// with the piece. Yellow when the framed piece fully covers it.
function drawGuideRect(ctx, cx, cy, wPx, hPx, rot, color) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((rot * Math.PI) / 180);
  dashedStroke(ctx, color);
  ctx.strokeRect(-wPx / 2, -hPx / 2, wPx, hPx);
  ctx.restore();
}

function drawXBadge(ctx, x, y) {
  ctx.save();
  ctx.fillStyle = 'rgba(19, 19, 19, 0.85)';
  ctx.beginPath();
  ctx.arc(x, y, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#eaeaea';
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - 4, y - 4);
  ctx.lineTo(x + 4, y + 4);
  ctx.moveTo(x + 4, y - 4);
  ctx.lineTo(x - 4, y + 4);
  ctx.stroke();
  ctx.restore();
}

function drawPieceHover(ctx, box) {
  ctx.save();
  ctx.translate(box.cx, box.cy);
  ctx.rotate((box.rot * Math.PI) / 180);
  ctx.fillStyle = 'rgba(196, 196, 196, 0.4)';
  ctx.fillRect(-box.outerW / 2, -box.outerH / 2, box.outerW, box.outerH);
  ctx.restore();

  // × badge at the top-left corner removes the piece
  const bx = box.cx - box.bw / 2;
  const by = box.cy - box.bh / 2;
  drawXBadge(ctx, bx, by);
  return { x: bx, y: by };
}

function normRect(a, b) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
}

function rectCm(rect, W, H) {
  const { pcm, k } = sizingFor(rect.x + rect.w / 2, rect.y + rect.h / 2, false, W, H);
  return { wCm: (rect.w * W) / (pcm.x * k), hCm: (rect.h * H) / (pcm.y * k) };
}

function drawWorkspace() {
  if (!state.room) return;
  const canvas = $('work-canvas');
  const { w: W, h: H } = canvasScale();
  canvas.width = W;
  canvas.height = H;
  // pin the display size so overlays anchor to the photo, not the page width
  canvas.style.width = `${W}px`;
  $('work-wrap').style.width = `${W}px`;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(state.room.img, 0, 0, W, H);

  // hung pieces (need a calibration to render at true size)
  state.pieceBoxes = [];
  if (state.calib) {
    state.placed.forEach((piece, i) => {
      const box = drawPieceOnWall(ctx, W, H, piece);
      if (box) state.pieceBoxes.push({ i, ...box });
    });
  }

  // room bits marked as foreground sit back on top of the art
  drawOcclusion(ctx, W, H);

  // demo: pulse the auto-detected objects a few times before they settle carved —
  // only the parts INSIDE the wall boundary flash (the lines define what counts)
  if (state.demoFlash && state.mask) {
    const fc = scratchCtx('flash', W, H);
    fc.clearRect(0, 0, W, H);
    fc.drawImage(state.mask, 0, 0, W, H);
    fc.save();
    fc.beginPath();
    if (traceAllWallQuads(fc, W, H)) {
      fc.globalCompositeOperation = 'destination-in';
      fc.fill();
    }
    fc.restore();
    fc.globalCompositeOperation = 'source-in';
    fc.fillStyle = '#00a2ff';
    fc.fillRect(0, 0, W, H);
    fc.globalCompositeOperation = 'source-over';
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.drawImage(fc.canvas, 0, 0);
    ctx.restore();
  }

  // selected piece gets a quiet accent outline while the bar is open —
  // warped along with the piece when it tracks a wall
  if (state.selected != null) {
    const box = state.pieceBoxes.find((b) => b.i === state.selected);
    const piece = state.placed[state.selected];
    if (box && piece) {
      const wall = piece.noSkew ? null : wallForPoint(piece.x, piece.y);
      ctx.save();
      ctx.strokeStyle = '#646464';
      ctx.lineWidth = 2;
      if (wall?.edges?.top && wall?.edges?.bottom) {
        const hw = box.bw / 2 + 3, hh = box.bh / 2 + 3;
        const corners = [
          [box.cx - hw, box.cy - hh], [box.cx + hw, box.cy - hh],
          [box.cx + hw, box.cy + hh], [box.cx - hw, box.cy + hh],
        ].map(([x, y]) => warpPointForPiece(piece, wall, x, y, W, H));
        ctx.beginPath();
        ctx.moveTo(corners[0].x, corners[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x, corners[i].y);
        ctx.closePath();
        ctx.stroke();
      } else {
        ctx.translate(box.cx, box.cy);
        ctx.rotate((box.rot * Math.PI) / 180);
        ctx.strokeRect(-box.outerW / 2 - 3, -box.outerH / 2 - 3,
          box.outerW + 6, box.outerH + 6);
      }
      ctx.restore();
    }
  }

  // markings fade smoothly rather than popping in and out. In results AND
  // target they stay hidden until an edit is active or the eye toggle is on —
  // walls persist; the eye is the master switch for seeing/editing them.
  const desired = ((state.step !== 'results' && state.step !== 'target')
    || state.selected != null
    || state.showMarkings
    || state.hoverZone
    || state.lineMode
    || state.defining
    || state.maskMode
    || state.wallDrag
    || state.targetDrag
    || state.cornerDrag != null
    || state.guideDrag
    || state.pieceDrag) ? 1 : 0;
  if (Math.abs(state.markAlpha - desired) > 0.02) {
    state.markAlpha += Math.sign(desired - state.markAlpha) * 0.14;
    state.markAlpha = Math.max(0, Math.min(1, state.markAlpha));
    if (!state.rafQueued) {
      state.rafQueued = true;
      requestAnimationFrame(() => {
        state.rafQueued = false;
        drawWorkspace();
      });
    }
  } else {
    state.markAlpha = desired;
  }

  state.rulerHit = null;
  state.guideBoxes = [];
  // ruler + wall lines are heavier furniture: only while defining walls or
  // when the eye toggle is on — a plain hover shows just the piece dashes
  const fullMarks = state.showMarkings || state.lineMode || state.defining
    || state.wallDrag != null;
  if (state.markAlpha > 0.02) {
    ctx.save();
    ctx.globalAlpha = state.markAlpha;
    if (state.calib) {
      if (fullMarks) {
        state.rulerHit = drawRuler(ctx, W, H, state.calib,
          fmtSpan(state.calib.lengthCm), state.hoverRuler === 'label');
        if (state.hoverRuler === 'line') {
          const s = state.rulerHit.seg;
          drawXBadge(ctx, (s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2);
        }
      }
      // every hung piece carries its own resizable selection box
      state.placed.forEach((piece, k) => drawPieceGuide(ctx, W, H, piece, k));
    }
    drawWallShade(ctx, W, H);
    if (fullMarks) {
      drawWallLines(ctx, W, H);
    } else {
      state.wallSeg = null;
      state.wallPills = [];
    }
    // a freshly drawn rectangle, not yet consumed by a piece
    if (state.target) {
      drawTargetRect(ctx, W, H, state.target,
        state.calib ? `≈ ${fmtDims(state.target.wCm, state.target.hCm)}` : null);
      if (state.step === 'results') drawHandles(ctx, W, H, state.target);
    }
    ctx.restore();
  }

  // in-flight geometry awaiting a length / confirmation stays visible
  if (state.pendingCalib) drawRuler(ctx, W, H, state.pendingCalib, null, false);
  if (state.pendingTarget) {
    drawTargetRect(ctx, W, H, state.pendingTarget,
      `≈ ${fmtDims(state.pendingTarget.wCm, state.pendingTarget.hCm)}`);
  }

  state.chipBox = null;
  if (state.hoverPiece != null) {
    const box = state.pieceBoxes.find((b) => b.i === state.hoverPiece);
    if (box) state.chipBox = drawPieceHover(ctx, box);
  }

  const d = state.drag;
  if (d) {
    if (d.line) {
      ctx.save();
      dashedStroke(ctx, '#bdbdbd');
      ctx.beginPath();
      ctx.moveTo(d.start.x * W, d.start.y * H);
      ctx.lineTo(d.cur.x * W, d.cur.y * H);
      ctx.stroke();
      ctx.restore();
    } else if (state.step === 'measure') {
      drawRuler(ctx, W, H, { x1: d.start.x, y1: d.start.y, x2: d.cur.x, y2: d.cur.y }, null, false);
    } else if (state.step === 'target' && state.calib) {
      const rect = normRect(d.start, d.cur);
      const { wCm, hCm } = rectCm(rect, W, H);
      drawTargetRect(ctx, W, H, rect, `≈ ${fmtDims(wCm, hCm)}`);
    }
  }

  // brush cursor ring while painting the occlusion mask
  if (state.maskMode && state.maskMode !== 'wand' && state.maskCursor) {
    ctx.save();
    ctx.strokeStyle = state.maskMode === 'brush' ? '#eaeaea' : 'rgba(0, 0, 246, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(state.maskCursor.x, state.maskCursor.y, state.brushSize / 2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

// --- ruler editing -----------------------------------------------------------------

// --- inline length editor — a dark pill right on the line -------------------------

// kind: 'calib-new' (fresh scale ruler) | 'calib' (edit the ruler) | 'wall' (a line)
// ref: {w, i} for wall lines, null otherwise
function openLineEdit(kind, ref, xPx, yPx, valueCm) {
  const ed = $('line-edit');
  const inp = $('line-edit-input');
  state.lineEdit = { kind, ...(ref ?? {}), dirty: false };
  const canvas = $('work-canvas');
  const s = canvas.clientWidth / canvas.width;
  ed.style.left = `${canvas.offsetLeft + xPx * s}px`;
  ed.style.top = `${canvas.offsetTop + yPx * s}px`;
  if (valueCm) {
    const v = isMetric() ? valueCm / 100 : valueCm / CM_PER_FT;
    inp.value = trimNum(v.toFixed(2));
    inp.dataset.touched = '1';
  } else if (!inp.dataset.touched) {
    // default 9 ft for a normal span; 8 ft for a steep line (floor-to-ceiling)
    let ft = 9;
    if (kind === 'wall' && ref) {
      const ln = state.walls[ref.w]?.lines[ref.i];
      if (ln && Math.abs(ln.y2 - ln.y1) > Math.abs(ln.x2 - ln.x1)) ft = 8;
    }
    inp.value = isMetric() ? (ft * 0.3048).toFixed(2) : String(ft);
  }
  ed.hidden = false;
  ed.style.animation = 'none';
  void ed.offsetWidth;
  ed.style.animation = '';
  inp.focus({ preventScroll: true });
  inp.select();
}

function cancelLineEdit() {
  if (!state.lineEdit) return;
  const wasNew = state.lineEdit.kind === 'calib-new';
  state.lineEdit = null;
  $('line-edit').hidden = true;
  if (wasNew) {
    state.pendingCalib = null; // fresh ruler abandoned — same as redraw
    if (state.room) drawWorkspace();
  }
}

function commitLineEdit() {
  const le = state.lineEdit;
  if (!le) return;
  const v = Number($('line-edit-input').value);
  const [lo, hi] = isMetric() ? [0.2, 20] : [0.5, 65];
  if (!(v >= lo && v <= hi)) { cancelLineEdit(); return; }
  const lengthCm = v * (isMetric() ? 100 : CM_PER_FT);
  state.lineEdit = null;
  $('line-edit').hidden = true;

  if (le.kind === 'wall') {
    const line = state.walls[le.w]?.lines[le.i];
    if (line && line.lengthCm !== lengthCm) {
      pushUndo();
      line.lengthCm = lengthCm;
      if (line.fromRuler) state.calib.lengthCm = lengthCm; // stay in sync
      renderPieceBar();
      if (state.step === 'results') renderMatches();
    }
    updateWallDonePill();
    drawWorkspace();
    return;
  }
  if (le.kind === 'calib') {
    if (state.calib.lengthCm !== lengthCm) {
      pushUndo();
      state.calib.lengthCm = lengthCm;
      renderPieceBar();
      if (state.step === 'results') renderMatches();
    }
    drawWorkspace();
    return;
  }
  // calib-new: the scale is set — move the flow forward
  if (!state.pendingCalib) return;
  pushUndo();
  state.calib = { ...state.pendingCalib, lengthCm };
  state.pendingCalib = null;
  afterScaleSet();
}

// After the scale is set: continue, or — if the ruler was drawn at a
// noticeable slope — first ask whether the wall is straight-on.
function proceedAfterScale() {
  if (state.target) {
    // rescale the marked space's real size; hung pieces keep their true cm
    const { w: W, h: H } = canvasScale();
    const { wCm, hCm } = rectCm(state.target, W, H);
    state.target.wCm = wCm;
    state.target.hCm = hCm;
    setStep('results');
  } else {
    setStep('target');
  }
}

function afterScaleSet() {
  if (state.wallPrompted || state.walls.length || state.target) {
    proceedAfterScale();
    return;
  }
  if (state.isDemo) {
    loadDemoAutoDetect(); // precomputed wall + occlusion, no manual tracing
    return;
  }
  uploadAutoDetect(); // live in-browser detection; falls back to the manual flow
}

// The original manual path: ask about the wall angle, then trace edges by hand.
function manualWallPrompt() {
  const { w: W, h: H } = canvasScale();
  const dx = Math.abs((state.calib.x2 - state.calib.x1) * W);
  const dy = Math.abs((state.calib.y2 - state.calib.y1) * H);
  state.wallPrompted = true;
  refreshOverlays();
  flashBtn('mark-wall');
  if (dx > 1 && dy / dx > 0.12) {
    // clearly sloped ruler — ask before assuming
    $('wall-pop').hidden = false;
    drawWorkspace();
    return;
  }
  // flat ruler: still encourage tracing the floor & edges for better placement
  enterDefining();
}

// Demo room: skip manual wall-tracing/targeting — load the precomputed SegFormer
// wall + occlusion (data/demo-livingroom.json) so art auto-lands behind the
// furniture. Falls back to the manual flow if the assets are unavailable.
async function loadDemoAutoDetect() {
  let cfg;
  try { cfg = await (await fetch('/data/demo-livingroom.json', { cache: 'no-store' })).json(); }
  catch { proceedAfterScale(); return; }
  // 1) occlusion mask -> state.mask (objects that carve out of the wall shade)
  try {
    const mimg = await new Promise((res, rej) => {
      const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = cfg.mask;
    });
    const m = ensureMask();
    const mctx = m.getContext('2d');
    mctx.clearRect(0, 0, m.width, m.height);
    mctx.drawImage(mimg, 0, 0, m.width, m.height);
    state.maskPixels = null;
    state.maskUsed = false; // keep the objects PART of the wall shade until approved (carved after the flash)
  } catch { /* mask missing — art still places, just not occluded */ }
  // 2) build a real WALL as a constrained quad (top/bottom/left/right) so it's
  //    the ONE main wall — not the angled return — with draggable corner nodes.
  //    cfg.wallLines (hand-aligned via the localhost "copy wall" button) wins.
  const topY = 0.045, botY = cfg.floorY ?? 0.72, lx = 0.02, rx = 0.85;
  const lines = Array.isArray(cfg.wallLines) && cfg.wallLines.length
    ? cfg.wallLines.map((l) => ({ ...l }))
    : [
      { x1: lx, y1: topY, x2: rx, y2: topY },  // ceiling / top
      { x1: lx, y1: botY, x2: rx, y2: botY },   // floor / bottom
      { x1: lx, y1: topY, x2: lx, y2: botY },   // left edge
      { x1: rx, y1: topY, x2: rx, y2: botY },   // right edge (before the return)
    ];
  startWallWizard(lines);
}

// Live detection for USER-UPLOADED rooms: SegFormer runs entirely in the
// browser (the photo never leaves the device), then the same wizard the demo
// uses takes over. Any failure falls back to the manual tracing flow.
async function uploadAutoDetect() {
  try {
    const det = await Promise.race([
      detectRoom(state.room.img, setHint),
      new Promise((_, rej) => setTimeout(() => rej(new Error('detection timed out')), 120000)),
    ]);
    if (!det || !det.lines) { manualWallPrompt(); return; }
    fillMaskFromScore(det.fgScore);
    startWallWizard(det.lines);
  } catch (err) {
    console.warn('wall auto-detect unavailable:', err);
    manualWallPrompt();
  }
}

// Foreground score map (128×128, >0 = occluding object) → the occlusion mask
// canvas: upscale the score smoothly, then threshold, for clean soft-ish edges.
function fillMaskFromScore(fs) {
  const m = ensureMask();
  const sc = document.createElement('canvas');
  sc.width = fs.w; sc.height = fs.h;
  const sid = sc.getContext('2d').createImageData(fs.w, fs.h);
  for (let i = 0; i < fs.w * fs.h; i++) {
    const v = Math.max(0, Math.min(255, 128 + fs.data[i] * 28));
    sid.data[i * 4] = v; sid.data[i * 4 + 1] = v; sid.data[i * 4 + 2] = v;
    sid.data[i * 4 + 3] = 255;
  }
  sc.getContext('2d').putImageData(sid, 0, 0);
  const up = document.createElement('canvas');
  up.width = m.width; up.height = m.height;
  const uc = up.getContext('2d');
  uc.imageSmoothingEnabled = true;
  uc.drawImage(sc, 0, 0, m.width, m.height);
  const px = uc.getImageData(0, 0, m.width, m.height);
  const out = uc.createImageData(m.width, m.height);
  for (let i = 0; i < m.width * m.height; i++) {
    out.data[i * 4 + 3] = px.data[i * 4] > 128 ? 255 : 0;
  }
  const tmp = document.createElement('canvas');
  tmp.width = m.width; tmp.height = m.height;
  tmp.getContext('2d').putImageData(out, 0, 0);
  const mctx = m.getContext('2d');
  mctx.clearRect(0, 0, m.width, m.height);
  mctx.drawImage(tmp, 0, 0);
  state.maskPixels = null;
  state.maskUsed = false; // carved after the flash, exactly like the demo
}

// Shared wizard entry (demo + uploads): wall in place, heights pre-filled,
// stage 1 = fit the nodes + confirm heights via the top-left green ✓.
function startWallWizard(lines) {
  // side edges carry the wall height, pre-filled at 8 ft (click a pill to edit) —
  // they feed the px/cm scale, so the height genuinely calibrates vertical size
  const preHeightCm = isMetric() ? 240 : 8 * CM_PER_FT;
  for (const l of lines) {
    if (Math.abs(l.y2 - l.y1) > Math.abs(l.x2 - l.x1)) l.lengthCm = l.lengthCm ?? preHeightCm;
  }
  state.walls = [{ lines, edges: null }];
  $('demo-copy-wall').hidden = !['localhost', '127.0.0.1'].includes(location.hostname);
  state.activeWall = 0;
  state.wallPrompted = true;
  state.wandNudged = true;      // suppress the "select an object" nudge during the wizard
  deriveWallEdges(0);
  state.demoWizard = 'height';
  setMarkings(true);
  state.target = null;
  setStep('target');
  setHint('wall auto-detected: drag the nodes to fit; heights are pre-filled at 8 ft (click to change)');
  $('demo-height').hidden = false;
  updateWallDonePill();         // the green ✓ at the top advances the wizard
  drawWorkspace();
}

// Stage 2: heights confirmed (read off the side edges) → flash the objects.
function demoHeightDone() {
  const steeps = (state.walls[0]?.lines ?? [])
    .filter((l) => Math.abs(l.y2 - l.y1) > Math.abs(l.x2 - l.x1))
    .sort((a, b) => (a.x1 + a.x2) - (b.x1 + b.x2));
  state.wallHeightCm = { left: steeps[0]?.lengthCm ?? null, right: steeps[1]?.lengthCm ?? null };
  $('demo-height').hidden = true;
  state.demoWizard = 'objects';
  setHint('objects detected on the wall: done ✓ and they’ll be subtracted');
  updateWallDonePill();
  $('demo-approve').hidden = false; // accept is available immediately
  flashDemoObjects(() => {
    if (state.demoWizard !== 'objects') return; // already accepted mid-flash
    state.maskUsed = true;  // flash over → objects stay carved out of the shade
    clampMaskToWall();      // ...only the parts inside the wall boundary
    setMaskMode('erase');   // open the tuck-behind tools, eraser pre-selected
    setHint('refine the subtraction: eraser removes blue off objects, brush paints wall back; ✓ when done');
    drawWorkspace();
  });
}

// The eye toggle in one place, button state included.
function setMarkings(on) {
  state.showMarkings = on;
  $('show-markings').classList.toggle('active', on);
  drawWorkspace();
}

// Stage 3: approve → subtraction saved. The wall PERSISTS (the eye reveals it
// again for edits / more walls) — a handoff pulse ties the eye to the marks,
// then the image clears and the user draws where the art should hang.
function demoApproveDone() {
  $('demo-approve').hidden = true;
  if (state.maskMode) setMaskMode(null); // close the tuck-behind tools
  if (state.demoFlashIv) { clearInterval(state.demoFlashIv); state.demoFlashIv = null; }
  state.demoFlash = false;
  state.demoWizard = null;
  state.maskUsed = true;        // objects now subtracted (occlusion active)
  clampMaskToWall();            // ...but only the parts inside the wall boundary
  state.target = null;
  updateWallDonePill();
  setStep('target');
  demoEyeHandoff();
}

// Pulse the markings and the eye together (they're connected), leave a short
// note over the eye, then settle on the clean image + the draw prompt.
function demoEyeHandoff() {
  const bar = $('workspace-actions');
  bar.classList.add('attn'); // keep the toolbar visible for the tip
  showEyeTip('click the eye to see and adjust your wall anytime');
  setHint('your wall is saved; the eye brings it back anytime');
  let n = 0;
  const iv = setInterval(() => {
    n += 1;
    setMarkings(n % 2 === 0); // off / on / off / on / off
    if (n >= 5) {
      clearInterval(iv);
      setHint('now draw a rectangle over where you want a piece');
    }
  }, 380);
  setTimeout(() => bar.classList.remove('attn'), 6800);
}

// A small transient note anchored under the eye icon.
function showEyeTip(text) {
  const eye = $('show-markings');
  const wrap = $('work-wrap');
  if (!eye || eye.hidden || !wrap) return;
  const tip = document.createElement('div');
  tip.className = 'eye-tip';
  tip.textContent = text;
  wrap.appendChild(tip);
  const er = eye.getBoundingClientRect();
  const wr = wrap.getBoundingClientRect();
  tip.style.top = `${er.bottom - wr.top + 10}px`;
  tip.style.right = `${Math.max(4, wr.right - er.right - 10)}px`;
  requestAnimationFrame(() => tip.classList.add('show'));
  setTimeout(() => {
    tip.classList.remove('show');
    setTimeout(() => tip.remove(), 450);
  }, 6200);
}

// Flash the auto-detected objects ~3×, then call onDone.
function flashDemoObjects(onDone) {
  if (!state.mask) { onDone?.(); return; }
  let n = 0;
  state.demoFlash = true;
  state.demoFlashIv = setInterval(() => {
    state.demoFlash = !state.demoFlash;
    n += 1;
    drawWorkspace();
    if (n >= 6) { // 3 on/off cycles
      clearInterval(state.demoFlashIv);
      state.demoFlashIv = null;
      state.demoFlash = false;
      drawWorkspace();
      onDone?.();
    }
  }, 300);
}

function showFindCta() {
  const t = state.pendingTarget;
  if (!t) return;
  $('find-size').textContent = `this space fits ≈ ${fmtDims(t.wCm, t.hCm)}`;
  const cta = $('find-cta');
  cta.hidden = false;
  cta.style.animation = 'none';
  void cta.offsetWidth;
  cta.style.animation = '';
}

function deleteCalib() {
  pushUndo();
  state.calib = null;
  state.hoverRuler = null;
  hidePopovers();
  refreshOverlays();
  drawWorkspace();
}

// --- wall perspective -------------------------------------------------------------

// shared offscreen canvases for the warp + occlusion passes
const scratch = {};
function scratchCtx(name, W, H) {
  let c = scratch[name];
  if (!c) c = scratch[name] = document.createElement('canvas');
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  return c.getContext('2d');
}

// y (fraction) of a wall line at fractional x — lines extend indefinitely
function wallYat(line, x) {
  const dx = line.x2 - line.x1;
  if (Math.abs(dx) < 1e-6) return line.y1;
  return line.y1 + ((x - line.x1) * (line.y2 - line.y1)) / dx;
}

function setHint(text) {
  const el = $('step-hint');
  el.textContent = text || '';
  el.hidden = !text;
  // re-trigger the rise animation so new copy arrives softly
  el.style.animation = 'none';
  void el.offsetWidth;
  el.style.animation = '';
}

// A soft double-blink that announces a tool which just became available.
function flashBtn(id) {
  const b = $(id);
  b.classList.remove('flash');
  void b.offsetWidth;
  b.classList.add('flash');
  b.addEventListener('animationend', () => b.classList.remove('flash'), { once: true });
}

function revealWand() {
  if (state.wandNudged || $('mask-btn').hidden) return;
  state.wandNudged = true;
  flashBtn('mask-btn');
  const n = $('wand-nudge');
  n.hidden = false;
  n.classList.remove('fade-out');
  clearTimeout(revealWand._t);
  revealWand._t = setTimeout(() => {
    n.classList.add('fade-out');
    setTimeout(() => { n.hidden = true; }, 700);
  }, 6000);
}

// Sort the drawn lines into wall edges. Flat-ish lines are ceiling/floor
// (highest = ceiling, lowest = floor); steep lines are corner edges (left/right
// of the wall centre). Extra in-between lines are kept visible but unused.
// Each wall gets its own accent so multiple walls read at a glance.
const WALL_STYLES = [
  { solid: '#0000f6', line: '#bdbdbd' },
  { solid: '#8a3ffc', line: '#cdb7f5' },
  { solid: '#2a7f00', line: '#b3d6a2' },
];
const wallStyle = (w) => WALL_STYLES[w % WALL_STYLES.length];

const activeW = () => state.walls[state.activeWall] ?? null;

function deriveWallEdges(wi = state.activeWall) {
  const wall = state.walls[wi];
  if (!wall) return null;
  const flats = [], steeps = [];
  for (const ln of wall.lines) {
    (Math.abs(ln.y2 - ln.y1) > Math.abs(ln.x2 - ln.x1) ? steeps : flats).push(ln);
  }
  const midY = (l) => (l.y1 + l.y2) / 2;
  const midX = (l) => (l.x1 + l.x2) / 2;
  flats.sort((a, b) => midY(a) - midY(b));
  steeps.sort((a, b) => midX(a) - midX(b));
  const e = { top: null, bottom: null, left: null, right: null };
  if (flats.length === 1) {
    // a lone flat line low in the photo is a floor, not a ceiling
    if (midY(flats[0]) > 0.55) e.bottom = flats[0];
    else e.top = flats[0];
  } else if (flats.length >= 2) {
    e.top = flats[0];
    e.bottom = flats[flats.length - 1];
  }
  const cx = e.top ? midX(e.top) : e.bottom ? midX(e.bottom) : 0.5;
  for (const v of steeps) {
    if (midX(v) <= cx) e.left = v;        // rightmost steep line left of centre wins
    else if (!e.right) e.right = v;       // leftmost steep line right of centre wins
  }
  wall.edges = wall.lines.length ? e : null;
  clampMaskToWall();
  updateWallDonePill(); // satisfaction can change on any geometry edit
  return e;
}

// Walls that never got a line (skipped, abandoned) would shift colours and
// confuse the done pill — drop them whenever a defining session ends.
function pruneEmptyWalls() {
  state.walls = state.walls.filter((w) => w.lines.length);
  state.activeWall = Math.min(state.activeWall, Math.max(0, state.walls.length - 1));
}

function deriveAllWalls() {
  state.walls.forEach((_, i) => deriveWallEdges(i));
}

// Enough wall to place art with confidence: two edges, at least one flat.
function wallSatisfiedW(wall) {
  const e = wall?.edges;
  return !!(e && wall.lines.length >= 2 && (e.top || e.bottom));
}

function wallSatisfied() {
  return wallSatisfiedW(activeW());
}

function anyWallReady() {
  return state.walls.some((w) => wallSatisfiedW(w));
}

function anyWallSkews() {
  return state.walls.some((w) => w.edges?.top && w.edges?.bottom);
}

// The wall whose region contains a point — decides which perspective a piece
// follows when several walls are marked. When quads overlap (edges left
// untraced extend to the photo border), the smallest containing quad wins:
// it is the most specifically-defined wall there.
function pointInQuad(q, x, y) {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const a = q[i], b = q[j];
    if ((a.y > y) !== (b.y > y)
      && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function quadArea(q) {
  let s = 0;
  for (let i = 0, j = 3; i < 4; j = i++) s += (q[j].x + q[i].x) * (q[j].y - q[i].y);
  return Math.abs(s / 2);
}

// A usable wall quad is convex — bowties from odd edge classifications would
// otherwise "contain" random regions of the photo and hijack placement.
function quadConvex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (!cr) continue;
    if (!sign) sign = Math.sign(cr);
    else if (Math.sign(cr) !== sign) return false;
  }
  return true;
}

function wallForPoint(xf, yf) {
  let best = null, bestArea = Infinity;
  for (const wall of state.walls) {
    const q = wallQuadPoints(wall);
    if (!q || !quadConvex(q) || !pointInQuad(q, xf, yf)) continue;
    const area = quadArea(q);
    if (area < bestArea) { best = wall; bestArea = area; }
  }
  return best;
}

function setLineMode(on) {
  state.lineMode = !!on;
  if (on && state.maskMode) setMaskMode(null);
  const wall = activeW();
  if (on) {
    setHint(wall?.lines.length
      ? 'trace another edge: ceiling, floor or a corner; hover a pill to type its real length'
      : 'trace the wall’s edges (the floor, the ceiling, corners) for better placement');
  } else if (state.step === 'target') {
    setHint(anyWallReady()
      ? 'wall marked: drag a rectangle where the art should hang'
      : STEP_COPY.target);
  } else if (state.step === 'measure') {
    setHint(state.defining ? '' : STEP_COPY.measure);
  } else {
    setHint('');
  }
  $('work-canvas').style.cursor =
    (on || state.step === 'measure' || state.step === 'target') ? 'crosshair' : 'default';
  refreshOverlays();
  updateWallDonePill();
  drawWorkspace();
}

// The floating done/skip pill while walls are being defined.
function updateWallDonePill() {
  const pill = $('wall-done');
  const btn = $('wall-done-btn');
  // one Done, always top-left: wizard stages and piece editing both use it
  const showReady = () => {
    if (pill.hidden || btn.dataset.ready !== 'true') {
      btn.textContent = 'done ✓';
      btn.classList.add('ready');
      btn.dataset.ready = 'true';
      pill.hidden = false;
    }
  };
  if (state.demoWizard) { showReady(); return; }
  if (!state.defining) {
    // piece bar open, or mask tools open — the pill finishes either
    if (state.selected != null || state.maskMode) { showReady(); return; }
    pill.hidden = true;
    return;
  }
  const ready = wallSatisfied();
  const label = ready ? 'done ✓' : 'skip for now';
  if (pill.hidden || btn.dataset.ready !== String(ready)) {
    btn.textContent = label;
    btn.classList.toggle('ready', ready);
    btn.dataset.ready = String(ready);
    pill.hidden = false;
    pill.style.animation = 'none';
    void pill.offsetWidth;
    pill.style.animation = '';
  }
}

// Begin (or resume) defining walls; kind 'new' appends a fresh wall.
function enterDefining(kind) {
  if (kind !== 'new') pruneEmptyWalls();
  if (kind === 'new' || !state.walls.length) {
    pushUndo();
    state.walls.push({ lines: [], edges: null });
    state.activeWall = state.walls.length - 1;
    state.wandNudged = false;   // a new wall re-arms the "mark objects" flash
  } else {
    // resume the most recent real wall
    state.activeWall = state.walls.length - 1;
  }
  state.defining = true;
  setLineMode(true);
}

function finishDefining() {
  state.defining = false;
  pruneEmptyWalls();
  deriveAllWalls();
  setLineMode(false);
  setMarkings(true); // freshly traced walls stay visible until the eye hides them
  updateWallDonePill();
  refreshOverlays();
  renderPieceBar();
  if (state.step === 'measure') proceedAfterScale();
  else {
    revealWand();
    drawWorkspace();
  }
  // straight into marking objects in front — ✓ skips it in one click
  // every wall gets the offer once — a second wall needs its own objects
  // marked, and before this it silently never asked again
  const wi = state.activeWall;
  if (!state.wandOffered.includes(wi) && anyWallReady()
    && (state.step === 'target' || state.step === 'results')) {
    state.wandOffered.push(wi);
    state.wandAutoOpened = true;
    setMaskMode('wand');
  }
}

function lineIntersectF(a, b) {
  const den = (a.x1 - a.x2) * (b.y1 - b.y2) - (a.y1 - a.y2) * (b.x1 - b.x2);
  if (Math.abs(den) < 1e-9) return null;
  const t = ((a.x1 - b.x1) * (b.y1 - b.y2) - (a.y1 - b.y1) * (b.x1 - b.x2)) / den;
  return { x: a.x1 + t * (a.x2 - a.x1), y: a.y1 + t * (a.y2 - a.y1) };
}

// A wall's region as a fractional quad, confined by whichever edges have been
// traced (canvas edges stand in for missing ones).
function wallQuadPoints(wall) {
  const e = wall?.edges;
  if (!e || !(e.top || e.bottom)) return null;
  const topL = e.top ?? { x1: 0, y1: 0, x2: 1, y2: 0 };
  const botL = e.bottom ?? { x1: 0, y1: 1, x2: 1, y2: 1 };

  // How much wall is left at x: ceiling to floor. On a receding wall these two
  // lines converge and eventually cross — past that point the wall has
  // vanished. An untraced side falls back to the canvas edge, which on a side
  // wall often sits at or beyond the crossing; the quad folds into a bow-tie
  // and art warps into a streak across the photo. Keep fallback sides short of
  // it (a traced corner is trusted as drawn).
  const span = (x) => wallYat(botL, x) - wallYat(topL, x);
  const xs = [
    ...(e.top ? [topL.x1, topL.x2] : []),
    ...(e.bottom ? [botL.x1, botL.x2] : []),
  ];
  const anchor = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0.5;
  const s0 = span(anchor);
  const safeX = (x) => {
    if (!(Math.abs(s0) > 1e-6)) return x;
    const sx = span(x);
    // still a quarter of the wall's height here: fine as is
    if (Math.sign(sx) === Math.sign(s0) && Math.abs(sx) >= Math.abs(s0) * 0.25) return x;
    const denom = sx - s0;               // span is linear in x
    if (Math.abs(denom) < 1e-9) return x;
    const t = (Math.sign(s0) * Math.abs(s0) * 0.25 - s0) / denom;
    return anchor + Math.max(0, Math.min(1, t)) * (x - anchor);
  };
  const vline = (x) => ({ x1: x, y1: 0, x2: x, y2: 1 });
  const leftL = e.left ?? vline(safeX(0));
  const rightL = e.right ?? vline(safeX(1));

  const tl = lineIntersectF(topL, leftL), tr = lineIntersectF(topL, rightL);
  const br = lineIntersectF(botL, rightL), bl = lineIntersectF(botL, leftL);
  if (!tl || !tr || !br || !bl) return null;
  const quad = [tl, tr, br, bl];
  // a folded or hairline quad would smear; flat art is the better failure
  return quadIsSane(quad) ? quad : null;
}

// Convex, wound consistently, and with real area — the shape a wall plane can
// actually project to.
function quadIsSane(q) {
  let area = 0, sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    area += a.x * b.y - b.x * a.y;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-9) continue;
    const s = Math.sign(cross);
    if (!sign) sign = s;
    else if (s !== sign) return false;      // reflex corner: bow-tie
  }
  return Math.abs(area / 2) > 2e-4;
}

// --- true wall perspective (4-point homography, shared with Tune-a-Room) ------------
// A wall's projective frame: quad(px) ⇄ a rectified flat rectangle. Pieces are
// axis-aligned rectangles in the rectified frame, so on screen they converge
// exactly with the wall — both vertically AND horizontally.
function wallProjection(wall, W, H) {
  const q = wallQuadPoints(wall);
  if (!q) return null;
  const Q = q.map((p) => [p.x * W, p.y * H]); // TL TR BR BL in px
  const len = (a, b) => Math.hypot(Q[b][0] - Q[a][0], Q[b][1] - Q[a][1]);
  const Wr = Math.max(8, (len(0, 1) + len(3, 2)) / 2);
  const Hr = Math.max(8, (len(0, 3) + len(1, 2)) / 2);
  const RECT = [[0, 0], [Wr, 0], [Wr, Hr], [0, Hr]];
  return { toRect: homographyFor(Q, RECT), toScreen: homographyFor(RECT, Q) };
}

// Warp a rectangular region of a source canvas onto an arbitrary quad with a
// homography, drawn as an N×N mesh of affine triangles (no dependencies).
function drawWarpedQuad(ctx, src, srcRect, dstQuad, N = 7) {
  const [sx0, sy0, sw, sh] = srcRect;
  const srcQ = [[sx0, sy0], [sx0 + sw, sy0], [sx0 + sw, sy0 + sh], [sx0, sy0 + sh]];
  const Hm = homographyFor(srcQ, dstQuad);
  const P = [];
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const sx = sx0 + (sw * i) / N, sy = sy0 + (sh * j) / N;
      P.push({ sx, sy, d: applyH(Hm, [sx, sy]) });
    }
  }
  const at = (i, j) => P[j * (N + 1) + i];
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = at(i, j), b = at(i + 1, j), c = at(i + 1, j + 1), d = at(i, j + 1);
      warpTri(ctx, src, a, b, d);
      warpTri(ctx, src, b, c, d);
    }
  }
}

// Affine-map one textured triangle (source canvas coords → screen), clipped.
function warpTri(ctx, src, p0, p1, p2) {
  const den = p0.sx * (p1.sy - p2.sy) + p1.sx * (p2.sy - p0.sy) + p2.sx * (p0.sy - p1.sy);
  if (Math.abs(den) < 1e-9) return;
  const [x0, y0] = p0.d, [x1, y1] = p1.d, [x2, y2] = p2.d;
  const a = (x0 * (p1.sy - p2.sy) + x1 * (p2.sy - p0.sy) + x2 * (p0.sy - p1.sy)) / den;
  const b = (y0 * (p1.sy - p2.sy) + y1 * (p2.sy - p0.sy) + y2 * (p0.sy - p1.sy)) / den;
  const c = (x0 * (p2.sx - p1.sx) + x1 * (p0.sx - p2.sx) + x2 * (p1.sx - p0.sx)) / den;
  const d = (y0 * (p2.sx - p1.sx) + y1 * (p0.sx - p2.sx) + y2 * (p1.sx - p0.sx)) / den;
  const e = x0 - a * p0.sx - c * p0.sy;
  const f = y0 - b * p0.sx - d * p0.sy;
  // grow the triangle a hair around its centroid so mesh seams don't show
  const gx = (x0 + x1 + x2) / 3, gy = (y0 + y1 + y2) / 3;
  const G = 1.012;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(gx + (x0 - gx) * G, gy + (y0 - gy) * G);
  ctx.lineTo(gx + (x1 - gx) * G, gy + (y1 - gy) * G);
  ctx.lineTo(gx + (x2 - gx) * G, gy + (y2 - gy) * G);
  ctx.closePath();
  ctx.clip();
  ctx.setTransform(a, b, c, d, e, f);
  ctx.drawImage(src, 0, 0);
  ctx.restore();
}

// Keep a rectangle (fractions) inside ONE wall's quad — the wall is passed in
// (anchored per gesture) so bounds never flip-flop mid-drag. keepSize slides it
// back into bounds instead of shrinking (used while dragging a fixed-size box).
function clampRectToQuad(rect, wall, keepSize = false) {
  const q = wall && wallQuadPoints(wall);
  if (!q || !quadConvex(q)) return rect;
  const yAt = (a, b, x) => a.y + ((b.y - a.y) * (x - a.x)) / ((b.x - a.x) || 1e-9);
  const xAt = (a, b, y) => a.x + ((b.x - a.x) * (y - a.y)) / ((b.y - a.y) || 1e-9);
  let { x, y, w, h } = rect;
  for (let pass = 0; pass < 2; pass++) {
    const top = Math.max(yAt(q[0], q[1], x), yAt(q[0], q[1], x + w));
    const bot = Math.min(yAt(q[3], q[2], x), yAt(q[3], q[2], x + w));
    const left = Math.max(xAt(q[0], q[3], y), xAt(q[0], q[3], y + h));
    const right = Math.min(xAt(q[1], q[2], y), xAt(q[1], q[2], y + h));
    if (right - left < 0.02 || bot - top < 0.02) return rect; // degenerate — leave it
    if (keepSize) {
      x = Math.min(Math.max(x, left), Math.max(left, right - w));
      y = Math.min(Math.max(y, top), Math.max(top, bot - h));
      w = Math.min(w, right - left);
      h = Math.min(h, bot - top);
    } else {
      const nx1 = Math.max(x, left), ny1 = Math.max(y, top);
      const nx2 = Math.min(x + w, right), ny2 = Math.min(y + h, bot);
      x = nx1; y = ny1; w = Math.max(0.01, nx2 - nx1); h = Math.max(0.01, ny2 - ny1);
    }
  }
  return { ...rect, x, y, w, h };
}

function traceWallQuad(ctx2, w, h, wall) {
  const q = wallQuadPoints(wall);
  if (!q) return false;
  ctx2.moveTo(q[0].x * w, q[0].y * h);
  for (let i = 1; i < 4; i++) ctx2.lineTo(q[i].x * w, q[i].y * h);
  ctx2.closePath();
  return true;
}

// One path holding every wall's quad — for mask clipping.
function traceAllWallQuads(ctx2, w, h) {
  ctx2.beginPath();
  let any = false;
  for (const wall of state.walls) any = traceWallQuad(ctx2, w, h, wall) || any;
  return any;
}

// Shading over each marked wall, in its own accent. Pinned while defining and
// while the wand is out; afterwards only when markings are explicitly shown.
// Solid colours land on a scratch layer first (latest wall wins overlaps) so
// shades never stack dark — and anything wand-marked as "in front" is carved
// out of the shade, which is exactly the feedback the wand needs.
function drawWallShade(ctx, W, H) {
  if (!(state.defining || state.lineMode || state.showMarkings || state.maskMode)) return;
  if (!state.walls.length) return;
  const sc = scratchCtx('shade', W, H);
  sc.clearRect(0, 0, W, H);
  let any = false;
  // newest first, oldest last: where quads overlap, the OLDER wall's shading
  // wins untouched. In-progress walls show their lines only (no half-formed
  // quad sprawling across the photo).
  for (let wi = state.walls.length - 1; wi >= 0; wi--) {
    const wall = state.walls[wi];
    if (!wallSatisfiedW(wall)) continue;
    sc.beginPath();
    if (traceWallQuad(sc, W, H, wall)) {
      sc.fillStyle = wallStyle(wi).solid;
      sc.fill();
      any = true;
    }
  }
  if (!any) return;
  if (state.mask && state.maskUsed) {
    sc.save();
    sc.globalCompositeOperation = 'destination-out';
    sc.drawImage(state.mask, 0, 0, W, H);
    sc.restore();
  }
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.drawImage(sc.canvas, 0, 0);
  ctx.restore();
}

// Occluders outside every wall are irrelevant — nothing hangs there. Trim the
// mask whenever wall geometry changes.
function clampMaskToWall() {
  if (!state.mask || !state.maskUsed || !state.walls.length) return;
  const m = state.mask;
  const mctx = m.getContext('2d');
  mctx.save();
  if (traceAllWallQuads(mctx, m.width, m.height)) {
    mctx.globalCompositeOperation = 'destination-in';
    mctx.fill();
  }
  mctx.restore();
}

// Dashed wall lines (tinted per wall), draggable endpoints, and a "+ length"
// pill per line for real-world accuracy.
function drawWallLines(ctx, W, H) {
  state.wallSeg = null;
  state.wallPills = [];
  if (!state.walls.length) return;
  const pts = [];
  const pills = [];
  state.walls.forEach((wall, wi) => {
    ctx.save();
    for (const line of wall.lines) {
      // draw the traced stretch itself (with a short overshoot), not an
      // infinite extension — extended lines read as cuts through other walls
      dashedStroke(ctx, wallStyle(wi).line);
      ctx.setLineDash([3, 7]);
      ctx.beginPath();
      const x1 = line.x1 * W, y1 = line.y1 * H;
      const x2 = line.x2 * W, y2 = line.y2 * H;
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const ux = (x2 - x1) / len, uy = (y2 - y1) / len;
      const over = 26;
      ctx.moveTo(x1 - ux * over, y1 - uy * over);
      ctx.lineTo(x2 + ux * over, y2 + uy * over);
      ctx.stroke();
    }
    ctx.restore();
    wall.lines.forEach((line, i) => {
      pts.push({ w: wi, i, end: 1, x: line.x1 * W, y: line.y1 * H });
      pts.push({ w: wi, i, end: 2, x: line.x2 * W, y: line.y2 * H });
      // auto-detected walls stay quiet (heights only — the ruler covers width):
      // always for the demo wall, during the wizard for uploads. User-traced
      // walls get length pills on every edge.
      const steep = Math.abs(line.y2 - line.y1) > Math.abs(line.x2 - line.x1);
      if (!line.fromRuler && (steep || wi > 0 || (!state.isDemo && !state.demoWizard))) {
        pills.push({ w: wi, i, line });
      }
    });
  });
  // coincident endpoints (shared corners) render as ONE node, not a stack
  const nodes = [];
  for (const p of pts) {
    if (!nodes.some((q) => Math.hypot(q[0] - p.x, q[1] - p.y) <= 10)) nodes.push([p.x, p.y]);
  }
  drawHandleSquares(ctx, nodes);
  state.wallSeg = pts;

  // length pills at the midpoints
  ctx.save();
  ctx.font = '12px Georgia, serif';
  for (const { w: wi, i, line } of pills) {
    const mx = ((line.x1 + line.x2) / 2) * W;
    const my = ((line.y1 + line.y2) / 2) * H;
    const text = line.lengthCm ? fmtSpan(line.lengthCm) : '+ length';
    const tw = ctx.measureText(text).width;
    const box = { x: mx - tw / 2 - 7, y: my + 8, w: tw + 14, h: 19 };
    ctx.fillStyle = line.lengthCm ? 'rgba(19, 19, 19, 0.82)' : 'rgba(19, 19, 19, 0.55)';
    ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.fillStyle = '#eaeaea';
    ctx.textAlign = 'center';
    ctx.fillText(text, mx, box.y + 14);
    state.wallPills.push({ wi, i, ...box }); // box's w/h are its px size
  }
  ctx.restore();
}

// Draw a piece warped to track its wall: verticals stay vertical, and every
// column is squeezed to the wall's local height, so the top and bottom edges
// converge exactly as the ceiling and floor lines do. The piece renders
// unskewed at its centre column; the warp is exact there.
function drawPieceOnWall(ctx, W, H, piece) {
  const wall = piece.noSkew ? null : wallForPoint(piece.x, piece.y);
  const proj = wall ? wallProjection(wall, W, H) : null;
  if (!proj) return drawFramedArt(ctx, W, H, piece);
  // draw flat at the right size for its centre, then seat it on the wall plane
  const octx = scratchCtx('warp', W, H);
  octx.clearRect(0, 0, W, H);
  const box = drawFramedArt(octx, W, H, piece);
  if (!box) return null;
  const c = [box.cx, box.cy];
  const cr = applyH(proj.toRect, c);
  // local rectified scale at the centre (size there is already correct)
  const dx = applyH(proj.toRect, [c[0] + 1, c[1]]);
  const dy = applyH(proj.toRect, [c[0], c[1] + 1]);
  const sx = Math.hypot(dx[0] - cr[0], dx[1] - cr[1]);
  const sy = Math.hypot(dy[0] - cr[0], dy[1] - cr[1]);
  if (!(sx > 1e-6 && sy > 1e-6)) { ctx.drawImage(octx.canvas, 0, 0); return box; }
  const pad = Math.max(26, box.outerW * 0.1); // include the drop shadow
  const hw = box.bw / 2 + pad, hh = box.bh / 2 + pad;
  // the piece is an upright rectangle in the rectified wall frame
  const dst = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([ox, oy]) =>
    applyH(proj.toScreen, [cr[0] + ox * sx, cr[1] + oy * sy]));
  drawWarpedQuad(ctx, octx.canvas, [c[0] - hw, c[1] - hh, 2 * hw, 2 * hh], dst);
  return box;
}

// Map a point through a piece's wall warp — used to outline skewed pieces.
function warpPointForPiece(piece, wall, xPx, yPx, W, H) {
  const proj = wallProjection(wall, W, H);
  if (!proj) return { x: xPx, y: yPx };
  const c = [piece.x * W, piece.y * H];
  const cr = applyH(proj.toRect, c);
  const dx = applyH(proj.toRect, [c[0] + 1, c[1]]);
  const dy = applyH(proj.toRect, [c[0], c[1] + 1]);
  const sx = Math.hypot(dx[0] - cr[0], dx[1] - cr[1]);
  const sy = Math.hypot(dy[0] - cr[0], dy[1] - cr[1]);
  if (!(sx > 1e-6 && sy > 1e-6)) return { x: xPx, y: yPx };
  const d = applyH(proj.toScreen, [cr[0] + (xPx - c[0]) * sx, cr[1] + (yPx - c[1]) * sy]);
  return { x: d[0], y: d[1] };
}

// --- occlusion mask ----------------------------------------------------------------
// An offscreen alpha mask marks room areas (couch, plants…) that sit in front
// of the art; those pixels are re-drawn on top of the hung pieces.

function ensureMask() {
  if (state.mask) return state.mask;
  const img = state.room.img;
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const s = Math.min(1, 1400 / Math.max(iw, ih));
  const mc = document.createElement('canvas');
  mc.width = Math.max(1, Math.round(iw * s));
  mc.height = Math.max(1, Math.round(ih * s));
  state.mask = mc;
  state.maskPixels = null;
  return mc;
}

function maskPixels() {
  if (state.maskPixels) return state.maskPixels;
  const m = ensureMask();
  const c = document.createElement('canvas');
  c.width = m.width;
  c.height = m.height;
  const cc = c.getContext('2d', { willReadFrequently: true });
  cc.drawImage(state.room.img, 0, 0, m.width, m.height);
  state.maskPixels = cc.getImageData(0, 0, m.width, m.height);
  return state.maskPixels;
}

// Magic wand: flood-select everything connected to the click whose colour is
// within tolerance of the (3×3-averaged) seed. Adds the region to the mask.
function wandSelect(fx, fy) {
  const m = ensureMask();
  const { width: mw, height: mh, data } = maskPixels();
  const sx = Math.min(mw - 1, Math.max(0, Math.round(fx * mw)));
  const sy = Math.min(mh - 1, Math.max(0, Math.round(fy * mh)));
  const idx = (x, y) => (y * mw + x) * 4;
  let sr = 0, sg = 0, sb = 0, n = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = sx + dx, y = sy + dy;
      if (x < 0 || y < 0 || x >= mw || y >= mh) continue;
      const i = idx(x, y);
      sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; n++;
    }
  }
  sr /= n; sg /= n; sb /= n;
  const tol2 = state.wandTol * state.wandTol;
  const seen = new Uint8Array(mw * mh);
  const out = new Uint8ClampedArray(mw * mh * 4);
  const qx = new Int32Array(mw * mh);
  const qy = new Int32Array(mw * mh);
  let head = 0, tail = 0;
  qx[tail] = sx; qy[tail] = sy; tail++;
  seen[sy * mw + sx] = 1;
  while (head < tail) {
    const x = qx[head], y = qy[head];
    head++;
    const i = idx(x, y);
    const dr = data[i] - sr, dg = data[i + 1] - sg, db = data[i + 2] - sb;
    if (dr * dr + dg * dg + db * db > tol2) continue;
    out[i + 3] = 255;
    if (x + 1 < mw && !seen[y * mw + x + 1]) { seen[y * mw + x + 1] = 1; qx[tail] = x + 1; qy[tail] = y; tail++; }
    if (x - 1 >= 0 && !seen[y * mw + x - 1]) { seen[y * mw + x - 1] = 1; qx[tail] = x - 1; qy[tail] = y; tail++; }
    if (y + 1 < mh && !seen[(y + 1) * mw + x]) { seen[(y + 1) * mw + x] = 1; qx[tail] = x; qy[tail] = y + 1; tail++; }
    if (y - 1 >= 0 && !seen[(y - 1) * mw + x]) { seen[(y - 1) * mw + x] = 1; qx[tail] = x; qy[tail] = y - 1; tail++; }
  }
  const tmp = document.createElement('canvas');
  tmp.width = mw;
  tmp.height = mh;
  tmp.getContext('2d').putImageData(new ImageData(out, mw, mh), 0, 0);
  const mctx = m.getContext('2d');
  mctx.save();
  if (traceAllWallQuads(mctx, mw, mh)) mctx.clip();
  mctx.drawImage(tmp, 0, 0);
  mctx.restore();
  state.maskUsed = true;
}

function maskPaint(fx, fy, erase) {
  const m = ensureMask();
  const mctx = m.getContext('2d');
  const { w: W } = canvasScale();
  const r = Math.max(1, (state.brushSize / 2) * (m.width / W));
  mctx.save();
  // strokes only count on the walls — beyond them nothing hangs anyway
  if (!erase && traceAllWallQuads(mctx, m.width, m.height)) mctx.clip();
  mctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  mctx.fillStyle = '#000';
  mctx.beginPath();
  mctx.arc(fx * m.width, fy * m.height, r, 0, Math.PI * 2);
  mctx.fill();
  mctx.restore();
  if (!erase) state.maskUsed = true;
}

function maskClear() {
  if (state.mask) {
    state.mask.getContext('2d').clearRect(0, 0, state.mask.width, state.mask.height);
  }
  state.maskUsed = false;
}

function setMaskMode(mode) {
  state.maskMode = mode;
  // the top-left "done ✓" pill is the ONE finish button everywhere — the mask
  // panel never shows its own checkmark
  $('mask-ok').hidden = true;
  updateWallDonePill();
  const wrap = $('mask-wrap');
  wrap.classList.toggle('open', !!mode);
  wrap.classList.toggle('sizing', mode === 'brush' || mode === 'erase');
  wrap.classList.toggle('wanding', mode === 'wand');
  $('mask-btn').classList.toggle('active', !!mode);
  $('mask-brush').classList.toggle('active', mode === 'brush');
  $('mask-erase').classList.toggle('active', mode === 'erase');
  if (mode) {
    $('wand-nudge').hidden = true;
    setHint(mode === 'wand'
      ? 'click objects in front of the wall: the shade lifts off them; ✓ when finished'
      : mode === 'brush' ? 'paint the wall shade back where art may hang'
        : 'erase the shade off objects that sit in front');
  } else if (state.step === 'target') {
    setHint(anyWallReady()
      ? 'wall marked: drag a rectangle where the art should hang'
      : STEP_COPY.target);
  } else {
    setHint(state.step !== 'results' ? (STEP_COPY[state.step] ?? '') : '');
  }
  $('work-canvas').style.cursor = mode
    ? (mode === 'wand' ? 'crosshair' : 'none')
    : (state.step === 'measure' || state.step === 'target' ? 'crosshair' : 'default');
  state.maskCursor = null;
  state.maskStroke = false;
  drawWorkspace();
}

// Re-draw the masked room pixels over the hung pieces; while editing, tint
// the protected areas so the selection is visible.
function drawOcclusion(ctx, W, H) {
  if (!state.mask || !state.maskUsed) return;
  const c = scratchCtx('occ', W, H);
  c.clearRect(0, 0, W, H);
  c.drawImage(state.mask, 0, 0, W, H);
  c.globalCompositeOperation = 'source-in';
  c.drawImage(state.room.img, 0, 0, W, H);
  c.globalCompositeOperation = 'source-over';
  ctx.drawImage(c.canvas, 0, 0);
}

// --- accounts ------------------------------------------------------------------------
// "Continue with Google" → /api verifies the token, sets an httpOnly session
// cookie, and first-time users answer buyer / artist / both.

const GOOGLE_CLIENT_ID =
  '261059103696-ful2f25e1g4aht1mvamauhacnug8jknd.apps.googleusercontent.com';

let account = null;

// Replace the signed-in account from an /api response. isAdmin is decided
// server-side from the email allowlist; if a response ever comes back without
// it (a plain profile shape), keep the flag we already hold rather than
// silently demoting ourselves and hiding the backstage tab until a reload.
// /api/me is fetched once at boot, and every account-gated view waits on this
// before deciding whether someone is signed in. Without it, landing straight on
// /app?tab=saved raced the fetch: account was still null, so the view bounced
// away and threw the sign-in modal at someone already signed in. The header on
// /about, /faq and /privacy links to exactly those deep tabs, so the race was
// the normal way in, not an edge case.
let markAccountReady;
const accountReady = new Promise((resolve) => { markAccountReady = resolve; });

function setAccount(user) {
  if (user && account?.id === user.id && user.isAdmin === undefined) {
    user.isAdmin = account.isAdmin;
  }
  account = user;
  if (user && !user.demo) {
    try { sessionStorage.removeItem('ajw_demo'); sessionStorage.removeItem('ajw_demo_studio'); } catch { /* ok */ }
  }
  return account;
}

function requireReal() {
  if (account?.demo) { openAuthPop(); return false; }
  return true;
}

function renderAccount() {
  $('signin-btn').hidden = !!account;
  $('account-name').hidden = !account;
  $('signout-btn').hidden = !account;
  $('studio-btn').hidden = !account?.roles.includes('artist');

  $('admin-btn').hidden = !account?.isAdmin;
  // These three are also decided by paintButtons in js/header.js, which is what
  // every other page uses. This function runs last on /app (module vs classic
  // script) so it wins here. Same predicates, written two ways; keep them in
  // step or a rule changed in one place silently applies on four pages and not
  // this one, which is exactly how the hero page's gear went wrong.
  $('saved-btn').hidden = true; // saves live in the Studio / profile now
  $('orders-btn').hidden = !account || !!account.demo;
  // Real artists find settings inside the Studio; the header gear is for
  // buyers and the demo (view-only there).
  // The gear is for buyers. Artists find settings inside the Studio, and the
  // demo account is an artist, so it does not get one either: it used to,
  // because this asked "not demo AND artist" rather than "a buyer".
  // MUST MATCH js/header.js paintButtons; see the note on window.ajwHdr.
  $('settings-btn').hidden = !account || account.demo || account.roles.includes('artist');
  if (account) $('signin-hint')?.classList.remove('show'); // signed in — nudge no longer needed
  if (account) $('account-name').textContent = account.name || account.email;
  // keep the pre-paint header cache current, so the next page load renders
  // this exact row before first paint instead of assembling it afterwards
  window.ajwHdr?.sync(account, !!account?.demo);
  loadNotifications();
  renderSavedRooms();
}

let authCloseTimer = null;

// #auth-pop fades in on the .open class. Clearing `hidden` alone leaves a
// full-screen overlay sitting at opacity 0 that still swallows every click,
// which reads as the whole page freezing — and that is exactly what "edit
// basics" did. Every caller goes through here so none can half-reveal it.
function showAuthPop() {
  clearTimeout(authCloseTimer);          // reopening mid-fade must not re-hide
  // The demo nudge points AT the sign-in button, so once the card it opens is
  // on screen the nudge has done its job and is only in the way: on a phone it
  // sat on top of the card. It does not come back when the card closes; a
  // second showing would be nagging, and the timer below only ever fires once.
  $('signin-hint')?.classList.remove('show');
  $('auth-pop').hidden = false;
  // next frame, so the browser has a painted "closed" state to animate from
  requestAnimationFrame(() => $('auth-pop').classList.add('open'));
  document.body.classList.add('modal-open');
}

function openAuthPop() {
  showAuthPop();
  const real = account && !account.demo; // a demo account still needs to sign in for real
  const needsOnboard = real && !account.roles.length;
  $('auth-signin').hidden = real;
  if (needsOnboard) startWizard('onboard');
  else $('wizard').hidden = true;
  if (!real) mountGoogleButton();
}

function closeAuthPop() {
  const pop = $('auth-pop');
  pop.classList.remove('open');
  document.body.classList.remove('modal-open');
  clearTimeout(authCloseTimer);
  authCloseTimer = setTimeout(() => {
    pop.hidden = true;
    $('wizard').hidden = true;
  }, 200);                                // matches the CSS fade
}

let inviteCode = sessionStorage.getItem('ajw_invite') || '';

// Email sign-in: a 6-digit code, for artists who don't use Google. The invite
// code still gates account creation, so this cannot be used to mail strangers.
function wireEmailSignIn() {
  const err = (m) => { $('email-error').textContent = m || ''; };
  const post = async (payload) => {
    const r = await fetch('/api/auth/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, inviteCode: currentInvite() }),
    });
    return { ok: r.ok, data: await r.json().catch(() => ({})) };
  };

  $('email-go').addEventListener('click', async () => {
    const email = $('email-input').value.trim();
    if (!email) return err('enter your email address');
    err('');
    $('email-go').disabled = true;
    $('email-go').textContent = 'sending…';
    const { ok, data } = await post({ step: 'send', email });
    $('email-go').disabled = false;
    $('email-go').textContent = 'email me a code';
    if (!ok) return err(data.message || data.error || 'could not send that code');
    $('email-step-send').hidden = true;
    $('email-step-verify').hidden = false;
    $('email-sent-note').textContent = data.devCode
      ? `dev mode: your code is ${data.devCode}`
      : `we sent a 6-digit code to ${email}`;
    $('email-code').focus();
  });

  $('email-verify').addEventListener('click', async () => {
    const email = $('email-input').value.trim();
    const code = $('email-code').value.trim();
    if (!code) return err('enter the code from your email');
    err('');
    $('email-verify').disabled = true;
    const { ok, data } = await post({ step: 'verify', email, code });
    $('email-verify').disabled = false;
    if (!ok) return err(data.message || data.error || 'that code didn’t work');
    try { sessionStorage.removeItem('ajw_invite'); } catch { /* ok */ }
    finishSignIn(data.user);
  });

  $('email-restart').addEventListener('click', () => {
    $('email-step-verify').hidden = true;
    $('email-step-send').hidden = false;
    $('email-code').value = '';
    err('');
  });

  for (const id of ['email-input', 'email-code']) {
    $(id).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      $(id === 'email-input' ? 'email-go' : 'email-verify').click();
    });
  }
}

// The invite code gates ACCOUNT CREATION on the server, not sign-in. Returning
// users have no code to type (theirs was single-use and already spent), so the
// sign-in buttons are always available and the code field is a quiet extra step
// for newcomers. Hiding the buttons until a code was entered locked out every
// existing artist.
function applyInviteGate() {
  $('gsi-button').style.display = 'flex';
  const alt = $('email-alt');
  if (alt) alt.hidden = false;
  const ok = $('invite-ok');
  if (ok) {
    ok.hidden = !inviteCode;
    ok.textContent = inviteCode ? `code ${inviteCode} applied` : '';
  }
}

// Whatever the user has typed, even if they never pressed "apply".
const currentInvite = () => inviteCode || ($('invite-input')?.value || '').trim();

// Google's identity script is `async defer`, so whether its button can be drawn
// the instant the card opens is a race with the network. initialize() is the
// half that does not need the card, so it is done as soon as the script lands
// and the open path is left with renderButton alone, which is synchronous.
// That is the difference between a card that opens complete and one that opens
// with a gap and fills it a moment later.
let gsiReady = false;
function initGoogle() {
  if (gsiReady) return true;
  const g = window.google?.accounts?.id;
  if (!g) return false;
  g.initialize({ client_id: GOOGLE_CLIENT_ID, callback: onGoogleCredential });
  gsiReady = true;
  return true;
}

// Poll for the script from page load rather than from the tap. Backs off, and
// gives up after ~20s: past that the script is not coming, and the email path
// below is a complete way in on its own.
function warmGoogle(waited = 0) {
  if (initGoogle() || waited > 20000) return;
  const step = waited < 2000 ? 60 : 400;
  setTimeout(() => warmGoogle(waited + step), step);
}

function mountGoogleButton() {
  if ($('auth-pop').hidden) return; // stop retrying once the modal closes
  applyInviteGate();
  if (mountGoogleButton._mounted) return;
  if (!initGoogle()) { setTimeout(mountGoogleButton, 60); return; } // still loading
  // The CSS fades in whatever this injects, so a late script still arrives
  // gently and the button is never dependent on JS to become visible.
  window.google.accounts.id.renderButton($('gsi-button'),
    { theme: 'outline', size: 'large', shape: 'pill', text: 'continue_with' });
  mountGoogleButton._mounted = true;
}

async function onGoogleCredential(resp) {
  // Google has signed the person in by this point; everything below is our own
  // exchange. It used to fail silently, which looked exactly like the button
  // doing nothing — on a static dev server there is no /api at all.
  const err = $('invite-error');
  let r;
  try {
    r = await fetch('/api/auth/google', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ credential: resp.credential, inviteCode: currentInvite() }),
    });
  } catch {
    err.textContent = 'could not reach ajiwai to finish signing in. check your connection';
    return;
  }
  if (!r.ok) {
    const d = await r.json().catch(() => ({}));
    if (d.error === 'invite_required') {
      sessionStorage.removeItem('ajw_invite');
      inviteCode = '';
      applyInviteGate();
      err.textContent = d.message || 'that code didn’t work, check it and try again';
      $('invite-input')?.focus();
      return;
    }
    err.textContent = d.message || d.error
      || `signing in failed (${r.status}). please try again`;
    return;
  }
  err.textContent = '';
  finishSignIn((await r.json()).user);
}

// Shared by Google and email sign-in: adopt the account, then either send a
// brand-new user into onboarding or just close the modal.
function finishSignIn(user) {
  setAccount(user);
  renderAccount();
  loadLikes();
  if (account && !account.roles.length) {
    $('auth-signin').hidden = true;
    startWizard('onboard');
  } else {
    closeAuthPop();
  }
}

// Local-only dev sign-in via DEV_FAKE_AUTH (never set in production, so the
// server ignores devEmail there). No real email or invite code is embedded here.
async function devLogin(email) {
  const r = await fetch('/api/auth/google', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ devEmail: email }),
  }).catch(() => null);
  if (!r || !r.ok) return false;
  setAccount((await r.json()).user);
  renderAccount();
  loadLikes();
  if (account && !account.roles.length) {
    $('auth-signin').hidden = true;
    startWizard('onboard');
  } else {
    closeAuthPop();
  }
  return true;
}

function crownAvatar() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#111'; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#f7c948';
  g.beginPath();
  g.moveTo(48, 176); g.lineTo(48, 112); g.lineTo(88, 148); g.lineTo(128, 84);
  g.lineTo(168, 148); g.lineTo(208, 112); g.lineTo(208, 176); g.closePath();
  g.fill();
  return c.toDataURL('image/png');
}

function enterDemo(restore = false) {
  account = demoAccount();
  try { sessionStorage.setItem('ajw_demo', '1'); } catch { /* private mode */ }
  likedSet.clear();
  DEMO_LIKES.forEach((id) => likedSet.add(id));
  document.querySelectorAll('.tab, #saved-btn, #account-name')
    .forEach((t) => { t.title = 'demo view'; });
  renderAccount();
  if (!restore) {
    closeAuthPop();
    switchTab('profile');
  }
}

function demoAccount() {
  return {
    demo: true,
    id: 'demo-vangogh',
    name: 'Vincent van Gogh',
    artistDisplay: 'Vincent van Gogh',
    email: 'demo@ajiw.ai',
    roles: ['buyer', 'artist'],
    avatar: 'demo-art/vg-avatar.webp',
    pronouns: 'he/him',
    city: 'Arles', showCity: true, country: 'France',
    bio: 'I want to touch people with my art. I want them to say \u2018he feels deeply, he feels tenderly\u2019.',
    tags: ['Post-Impressionist', 'Thick impasto', 'Complementary colour', 'Japonisme',
      'Night skies', 'Peasant life', 'Cypresses & wheatfields', 'Ten years of painting'],
    identity: {},
    practice: { years: 'Painting since 1880', commissions: false },
    prefs: {}, publicProfile: true,
    pubSections: { likes: true, follows: true },
  };
}

// What he liked, and what it says about him: Rembrandt (his measure of depth),
// a vanitas skull and a dusk landscape (the melancholy he painted through),
// Gethsemane and a Madonna (the preacher he was before he was a painter),
// a mother by the sea and a cradle (the family he never had), two Japanese
// landscapes (the prints he collected by the hundred), Gauguin (nine weeks in
// the yellow house), Courbet's sea, flowers, and labour under the moon.
const DEMO_LIKES = ['437397', '435904', '442488', '437175', '438954',
  '11981', '13223', '49079', '72416', '437999', '436021', '436293', '39557'];

// data/vangogh.json - his storefront and the artists he really followed
let vgDemo = null;
async function loadVanGogh() {
  if (!vgDemo) {
    try { vgDemo = await (await fetch('data/vangogh.json')).json(); }
    catch { vgDemo = { works: [], follows: [] }; }
  }
  return vgDemo;
}

function demoFollowing(dir = []) {
  // real accounts first: Rembrandt, whom he called unfathomable; Shik\u014d for
  // the Japanese prints that changed his palette; Courbet for painting the poor
  const cards = ['seed-rembrandt', 'seed-shiko', 'seed-courbet']
    .map((id) => dir.find((c) => c.id === id)).filter(Boolean);
  for (const f of vgDemo?.follows ?? []) {
    cards.push({ id: f.id, name: f.name, location: f.location, pronouns: '', age: '',
      fullName: '', bio: f.bio, avatar: f.avatar, tags: f.tags, identity: [] });
  }
  return cards;
}

// a demo listing, opened from the storefront or the studio
function openDemoWork(w) {
  openArtPop({
    kind: 'listing', id: `demo-${w.id}`, title: w.title,
    artistId: 'demo-vangogh',
    artistName: 'Vincent van Gogh', image: w.image,
    priceCents: w.priceCents, widthCm: w.widthCm, heightCm: w.heightCm,
    styles: ['Post-Impressionist'], medium: w.medium,
    listing: { workType: 'original', framed: 'unframed', humanMade: true,
      year: w.year, medium: w.medium, shipFrom: w.place,
      leadTime: w.sold ? 'sold - no longer available' : 'demo listing',
      description: w.note },
  });
}

async function initAccount() {
  try {
    const r = await fetch('/api/me');
    if (!r.ok) throw new Error('no api');
    setAccount((await r.json()).user);
  } catch { /* static dev server or offline — fall through */ }
  if (!account && sessionStorage.getItem('ajw_demo') === '1') {
    enterDemo(true); // demo view survives navigation and reloads
    markAccountReady();
    const boot = new URLSearchParams(location.search).get('tab');
    if (boot) switchTab(boot); // re-render the requested view as the demo user
    return;
  }
  markAccountReady();   // signed in or genuinely signed out: either is an answer
  if (!account) { renderAccount(); return; }
  // Everyone who joined before the rules existed has still not agreed to them,
  // and they will never walk through onboarding again to be asked. So they are
  // asked once, here, on the next visit. Not the demo account: it is a tour,
  // not a person, and it cannot agree to anything.
  //
  // A wizard opened from init cannot be dismissed into a half-signed state,
  // because the step refuses to advance until the three are ticked and there is
  // nothing behind it to do instead.
  if (!account.demo && !account.termsAt) {
    startWizard('terms');
  }
  if (account.prefs?.pins) {
    adoptPins(account.prefs.pins);
    try { localStorage.setItem('ajw_pins', JSON.stringify(account.prefs.pins)); } catch { /* fine */ }
  } else {
    try { adoptPins(JSON.parse(localStorage.getItem('ajw_pins') || 'null')); } catch { /* none */ }
  }
  // The account's saved Explore filter outranks the device's, so the selection
  // follows the person to a new machine rather than the machine's last visitor.
  if (account.prefs?.explore?.mediums && adoptMediumSel(account.prefs.explore.mediums)) {
    try { localStorage.setItem('ajw_mediums',
      JSON.stringify(account.prefs.explore.mediums)); } catch { /* fine */ }
    renderExplore();
  }
  // Warm the slow one now, in the background, so the Studio opens instantly
  // later. Returning from Stripe onboarding always asks again.
  if (account.roles?.includes('artist')) {
    loadConnect({ fresh: new URLSearchParams(location.search).has('connect') });
  }
  try {
    renderAccount();
    await loadLikes();
    if (state.catalog.length) renderGallery(); // hearts reflect loaded likes
    // Signed in but never answered buyer/artist. The comment always said
    // "once" but this ran on EVERY page load, so a user without a role got the
    // modal thrown at them on every refresh. Ask once per browser session; the
    // sign-in button and profile still lead back to it any time.
    if (account && !account.roles.length) {
      // Keyed to the account and kept in localStorage, so it survives closing
      // the tab. sessionStorage only lasted the tab, and if storage throws
      // (Safari private browsing) we now assume ALREADY ASKED rather than
      // showing the modal on every single load, which is the failure the old
      // code had. Sign-in and profile still lead back here whenever they want.
      const key = `ajw_role_asked_${account.id}`;
      let asked = true;
      try { asked = localStorage.getItem(key) === '1'; } catch { /* keep true */ }
      if (!asked) {
        try { localStorage.setItem(key, '1'); } catch { /* ignore */ }
        openAuthPop();
      }
    }
    // returning from Stripe payout onboarding — drop them back in the Studio
    if (pendingStudioReturn && account?.roles?.includes('artist')) {
      pendingStudioReturn = false;
      switchTab('studio');
    }
    // returning from a completed checkout — show their orders
    if (pendingOrdersReturn && account) {
      pendingOrdersReturn = false;
      switchTab('orders');
    }
  } catch { /* offline — ignore */ }
}

function initAuthUi() {
  $('signin-btn').addEventListener('click', openAuthPop);
  $('invite-go').addEventListener('click', async () => {
    const code = $('invite-input').value.trim();
    if (!code) return;
    // Local-only dev sign-in: on localhost, enter an email to fake-auth as it.
    // Ships no real email/invite code; the server honours devEmail only when
    // DEV_FAKE_AUTH=1 (never in production), so this is inert on the live site.
    if (['localhost', '127.0.0.1'].includes(location.hostname) && code.includes('@')) {
      $('invite-error').textContent = '';
      if (!(await devLogin(code))) $('invite-error').textContent = 'dev login unavailable here';
      return;
    }
    inviteCode = code.toUpperCase();
    sessionStorage.setItem('ajw_invite', inviteCode);
    $('invite-error').textContent = '';
    applyInviteGate();
  });
  $('invite-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('invite-go').click();
  });
  wireEmailSignIn();
  $('demo-view-btn').addEventListener('click', () => enterDemo());
  $('auth-close').addEventListener('click', closeAuthPop);
  $('signout-btn').addEventListener('click', async () => {
    if (account?.demo) {
      account = null;
      try { sessionStorage.removeItem('ajw_demo'); sessionStorage.removeItem('ajw_demo_studio'); } catch { /* ok */ }
      likedSet.clear();
      document.querySelectorAll('.tab, #saved-btn, #account-name')
        .forEach((t) => { t.title = ''; });
      renderAccount();
      switchTab('match');
      return;
    }
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    account = null;
    likedSet.clear();
    renderAccount();
    switchTab('match');
  });
  // The pre-paint preview (js/header.js) has already painted the header from
  // the last known state. Eagerly repainting signed-out here clobbered it: on
  // every signed-in load the tabs took three positions in ~150ms — preview,
  // this signed-out paint, then the resolved account. initAccount repaints as
  // soon as /api/me settles either way; the eager call remains only for a page
  // that somehow loads without header.js, where it is still the gating.
  if (!window.ajwHdr) renderAccount();
  $('account-name').addEventListener('click', () => switchTab('profile'));
  // The nudge's pill looks like a button, so it is one: clicking it opens the
  // same card the arrow points at. Without this it would be the one thing on
  // the page that looks pressable and is not.
  document.querySelector('#signin-hint .sh-text')
    ?.addEventListener('click', () => openAuthPop());
  warmGoogle();   // so the sign-in card opens complete rather than filling in
  initAccount();
}

// --- profile wizard -------------------------------------------------------------------
// Onboarding in gentle chunks: Basics → About your practice → Identity &
// background → Featured tags (artists), or Basics → Preferences (buyers).
// Everything skippable except name + profile photo; every sensitive field
// carries its own visibility control.

const OPTS = {
  pronouns: ['', 'She/her', 'He/him', 'They/them', 'Any pronouns', 'Custom', 'Prefer not to say'],
  years: ['', 'Less than 1 year', '1–3 years', '4–7 years', '8–15 years', '15+ years', 'Lifelong practice'],
  types: ['Painting', 'Drawing', 'Photography', 'Printmaking', 'Illustration', 'Collage',
    'Mixed media', 'Digital art', 'Textile and fiber art', 'Calligraphy', 'Graphic art',
    'Street art and murals', 'Other'],
  styles: ['Abstract', 'Figurative', 'Realist', 'Classical', 'Contemporary', 'Minimalist',
    'Expressionist', 'Surrealist', 'Conceptual', 'Documentary', 'Geometric',
    'Folk or traditional', 'Pop art', 'Landscape', 'Portraiture', 'Still life', 'Other'],
  training: ['', 'Professionally trained', 'Self-taught', 'Both'],
  // Separate from training on purpose: "self-taught" answers how someone
  // learned, not how far along they are, and a self-taught artist can be
  // twenty years in while a trained one is still in school.
  stage: ['', 'Student', 'Recent graduate', 'Emerging', 'Mid-career',
    'Established', 'Returning to practice'],
  // No `offering`. Ajiwai lists original work only for now, so "Originals /
  // Prints / Both" was a question with one true answer, asked of every artist
  // and every buyer. Removed rather than reduced to a single option: a select
  // you cannot answer wrongly is furniture.
  languages: ['English', 'French', 'Spanish', 'Portuguese', 'German', 'Italian',
    'Dutch', 'Swedish', 'Polish', 'Russian', 'Ukrainian', 'Turkish', 'Greek',
    'Arabic', 'Hebrew', 'Farsi', 'Hindi', 'Urdu', 'Bengali', 'Tamil', 'Punjabi',
    'Mandarin', 'Cantonese', 'Japanese', 'Korean', 'Vietnamese', 'Thai',
    'Tagalog', 'Indonesian', 'Malay', 'Swahili', 'Amharic', 'Yoruba', 'Igbo',
    'Hausa', 'Somali', 'Tigrinya', 'Haitian Creole', 'American Sign Language'],
  price: ['', 'Under $100', '$100–500', '$500–2,000', '$2,000–10,000', '$10,000+'],
  ethnicity: ['Black or African descent', 'East Asian', 'South Asian', 'Southeast Asian',
    'Middle Eastern or North African', 'Indigenous', 'Latino/a/e or Hispanic',
    'Pacific Islander', 'White or European descent', 'Multiracial or multiethnic',
    'Prefer not to say'],
  gender: ['Woman', 'Man', 'Nonbinary', 'Genderqueer', 'Genderfluid', 'Agender',
    'Two-Spirit', 'Transgender', 'Prefer not to say'],
  communities: ['LGBTQ+', 'Disabled or chronically ill', 'Neurodivergent', 'Indigenous',
    'Immigrant', 'First-generation', 'Refugee or diaspora', 'Veteran', 'Caregiver'],
  tagIdeas: ['Self-taught', 'Contemporary painter', 'Abstract artist', 'Film photographer',
    'Diaspora art', 'Nature-inspired', 'Sustainable materials', 'Emerging artist',
    'Original works', 'LGBTQ+ artist', 'Black-owned studio'],
};

// Stored as a comma-separated string for both languages and links, which is
// what every reader of these fields already expects. Only the EDITOR changes.
const splitList = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const VIS_SELECT = (id, val) => `
  <select class="vis-pick" id="${id}">
    <option value="show"${val === 'show' ? ' selected' : ''}>show on my profile</option>
    <option value="discover"${val === 'discover' ? ' selected' : ''}>discovery only, not displayed</option>
    <option value="private"${val === 'private' || !val ? ' selected' : ''}>keep completely private</option>
  </select>`;

// The facts about an artist: the same plain lines they always were, with the
// longer half behind a small expand.
//
// Public details stay unboxed: on a dressed room a second card would stop
// inheriting the room's ink and could go dark on dark. The owner's plain-paper
// header is the deliberate exception, with this disclosure inside its one
// management surface rather than layered over an artist-selected wall.
function detailsPanel(card, p, { owner = false } = {}) {
  const langs = splitList(card.languages);
  const links = splitList(card.links).map(normaliseLink).filter((r) => r.url).slice(0, LINK_MAX);

  // Languages and the relationship counts stay in the introduction. Everything
  // that describes the PRACTICE moves into the panel, laid out as two tracks:
  // the artist's own words on the left, the checkable facts on the right.
  // Following design_handoff_artist_details option 1b, in this site's own type
  // and wall colours rather than the prototype's palette.
  const intro = langs.length
    ? `<p class="av-langs" data-vis="languages">${esc(langs.join(' · '))}</p>` : '';

  // A field with no data hides its label rather than rendering an empty row.
  const field = (label, value, vis) => (String(value ?? '').trim()
    ? `<div class="ad-field"${vis ? ` data-vis="${vis}"` : ''}>
         <span class="ad-label">${esc(label)}</span>
         <span class="ad-value">${esc(value)}</span>
       </div>`
    : '');

  // left track: what they wrote
  const narrative = [
    field('themes explored', p.themes, 'themes'),
    field('inspiration', p.inspiration, 'inspiration'),
    links.length
      ? `<p class="av-links" data-vis="links">${links.map((r) =>
        `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer nofollow">${esc(r.host)}</a>`).join('')}</p>`
      : '',
  ].filter(Boolean).join('');

  // right track: the facts, label and value, in the handoff's order
  const facts = [
    field('medium', (p.types ?? []).join(' · '), 'medium'),
    field('training', p.training, 'training'),
    field('experience', p.years, 'experience'),
    field('materials', p.materials, 'materials'),
    field('generation', card.age ? String(card.age).replace(/^Born in (the )?/, '') : '', 'generation'),
  ].filter(Boolean).join('');

  // Owners always keep the disclosure available because its last row contains
  // the existing visibility menu. A sparse profile still needs a way to bring
  // a hidden field back; visitors do not get an empty disclosure.
  if (!narrative && !facts && !owner) return { intro, disclosure: '' };
  return {
    intro,
    disclosure: `<details class="av-more">
      <summary><span>artist details</span><span class="av-more-mark" aria-hidden="true"></span></summary>
      <div class="ad-details-body">
        <div class="ad-grid">
          ${narrative ? `<div class="ad-track ad-narrative">${narrative}</div>` : '<div></div>'}
          ${facts ? `<div class="ad-track ad-facts">${facts}</div>` : ''}
        </div>
        ${owner ? '<div class="ad-visibility-row"><span class="av-visibility-slot"></span></div>' : ''}
      </div>
    </details>`,
  };
}

// Deciding what the storefront shows, from one control on it.
//
// The first version put a small switch on each block, revealed on hover. It
// looked tidy and was close to unusable: the switch sat a few pixels outside
// its block, so reaching for it crossed a gap where neither the block nor the
// button was under the cursor, the hover dropped, and the thing you were
// aiming at faded as you arrived. A control you have to outrun is not a
// control.
//
// So there is one, in the panel the fields live in, and it stays put. It lists
// every block with a checkbox, which also answers a question the hover version
// could not: what CAN be hidden. You had to find each one by sweeping the page.
const VIS_LABEL = {
  bio: 'Bio', tags: 'Tags', languages: 'Languages', links: 'Links',
  themes: 'Statement', inspiration: 'Inspiration', medium: 'Medium',
  training: 'Training', experience: 'Experience', materials: 'Materials',
  generation: 'Generation',
};

function wireStorefrontVisibility(av, card) {
  // Option 2b keeps the owner control with the artist-detail fields it governs.
  // The owner can still see every hidden field at reduced opacity while this
  // disclosure is open, and the persisted visibility behavior is unchanged.
  const panel = av.querySelector('.av-more');
  const hidden = new Set(card.hidden ?? []);
  // the panel's own order, so the list reads like the page it controls
  const keys = ['bio', 'tags', 'languages', 'links',
    'themes', 'inspiration', 'medium', 'training', 'experience', 'materials', 'generation'];

  // fade what is hidden, so the owner can see what a visitor cannot
  const paintBlocks = () => {
    for (const block of av.querySelectorAll('[data-vis]')) {
      block.classList.add('vis-block');
      block.classList.toggle('vis-off', hidden.has(block.dataset.vis));
    }
  };
  paintBlocks();
  const wrap = document.createElement('div');
  wrap.className = 'vis-menu';
  wrap.innerHTML = `
    <button type="button" class="vis-open" aria-expanded="false">
      shown in artist details <span class="vis-caret" aria-hidden="true">\u2304</span></button>
    <div class="vis-pop" hidden>
      <p class="vis-head">Visitors see what is ticked.</p>
      <p class="vis-group">Introduction</p>
      ${keys.map((k, i) => `${i === 4 ? '<p class="vis-group">Artist details</p>' : ''}
        <label class="vis-item"><input type="checkbox" data-k="${k}"
        ${hidden.has(k) ? '' : 'checked'}> ${esc(VIS_LABEL[k])}</label>`).join('')}
      <p class="vis-foot" hidden>saved</p>
    </div>`;
  // Owner mode has a dedicated full-width row at the foot of artist details.
  // Older markup still gets the safe after-panel fallback.
  const slot = av.querySelector('.av-visibility-slot');
  if (slot) slot.appendChild(wrap);
  else if (panel) panel.insertAdjacentElement('afterend', wrap);
  else return;

  const pop = wrap.querySelector('.vis-pop');
  const open = wrap.querySelector('.vis-open');
  const foot = wrap.querySelector('.vis-foot');
  const setOpen = (on) => {
    pop.hidden = !on;
    open.setAttribute('aria-expanded', String(on));
  };
  open.addEventListener('click', (e) => { e.preventDefault(); setOpen(pop.hidden); });
  // clicking away closes it; clicking inside must not
  document.addEventListener('click', (e) => {
    if (!pop.hidden && !wrap.contains(e.target)) setOpen(false);
  });
  // and Escape, like every other panel. The global sweep cannot see this one:
  // it matches ids ending in -pop and this is a class on a div.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) { setOpen(false); open.focus(); }
  });

  pop.addEventListener('change', async (e) => {
    const box = e.target.closest('input[data-k]');
    if (!box) return;
    const key = box.dataset.k;
    const show = box.checked;
    box.disabled = true;
    // ONE key. The server lays it over what is stored (js/pub-sections.js), so
    // this cannot decide anything about the others.
    const r = await fetch('/api/profile', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ section: 'privacy', [key]: show }),
    }).catch(() => null);
    box.disabled = false;
    if (!r || !r.ok) {
      box.checked = !show;
      showFlash('could not save that, try again');
      return;
    }
    setAccount((await r.json()).user);
    if (show) hidden.delete(key); else hidden.add(key);
    paintBlocks();
    foot.hidden = false;
    clearTimeout(wrap._t);
    wrap._t = setTimeout(() => { foot.hidden = true; }, 2400);
  });
}

// The storefront's version of the same links: real anchors, labelled by host.
// They were collected at signup, stored, and sent to the client on the artist
// card, and then never rendered by anything, which is why nobody could tell
// where they went. They went nowhere.
//
// rel carries noopener (the new tab must not get a handle on ours), noreferrer
// and nofollow (an artist's storefront is not a place to sell SEO from).
function storefrontLinks(raw) {
  const rows = splitList(raw).map(normaliseLink).filter((r) => r.url).slice(0, LINK_MAX);
  if (!rows.length) return '';
  return `<p class="av-links" data-vis="links">${rows.map((r) =>
    `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer nofollow">${esc(r.host)}</a>`)
    .join('')}</p>`;
}

// Links, one per box, with a new empty box appearing as you fill the last one.
//
// They used to be one comma-separated field, which had two problems. Nobody
// could tell where the links went afterwards, because a single string is hard
// to render as anything but a single string; and "instagram.com/me,
// mysite.com" is indistinguishable from a sentence, so nothing could safely
// turn it into an anchor. One box per link makes each one a thing that can be
// checked, labelled by its host, and linked.
const LINK_MAX = 6;

// Accepts what people actually type: "mysite.com", "www.mysite.com/x",
// "https://mysite.com". Anything without a dot-and-suffix is not a link, and
// javascript: and data: are never one no matter how they are written.
function normaliseLink(raw) {
  const v = String(raw || '').trim();
  if (!v) return { empty: true };
  if (/^(javascript|data|vbscript):/i.test(v)) return { error: 'that is not a web address' };
  const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  let u;
  try { u = new URL(withScheme); } catch { return { error: 'that does not look like a link' }; }
  if (!/^[^.\s]+(\.[^.\s]+)+$/.test(u.hostname)) return { error: 'that does not look like a link' };
  return { url: u.href, host: u.hostname.replace(/^www\./, '') };
}

const linkFieldsRow = (id, values = []) => `
  <div class="link-fields" id="${id}">
    ${[...values, ''].slice(0, LINK_MAX).map((v) => `
      <div class="lf-row">
        <input class="lf-input" type="url" inputmode="url" maxlength="200"
          placeholder="instagram.com/you" value="${esc(v)}">
        <span class="lf-host"></span>
        <button type="button" class="lf-x" aria-label="remove link">\u00d7</button>
      </div>`).join('')}
  </div>`;

const readLinkFields = (id) => [...document.querySelectorAll(`#${id} .lf-input`)]
  .map((i) => normaliseLink(i.value))
  .filter((r) => r.url).map((r) => r.url);

// null when every box is empty or valid; the first complaint otherwise
const validateLinkFields = (id) => {
  for (const i of document.querySelectorAll(`#${id} .lf-input`)) {
    const r = normaliseLink(i.value);
    if (r.error) return `${r.error}: ${i.value.trim().slice(0, 40)}`;
  }
  return null;
};

function wireLinkFields(id) {
  const box = document.getElementById(id);
  if (!box) return;
  const rows = () => [...box.querySelectorAll('.lf-row')];

  const paint = () => {
    rows().forEach((row) => {
      const input = row.querySelector('.lf-input');
      const host = row.querySelector('.lf-host');
      const r = normaliseLink(input.value);
      row.classList.toggle('lf-bad', !!r.error);
      // the host is the confirmation: you typed something and we understood
      // which site it points at, before you have saved anything
      host.textContent = r.host || '';
      row.querySelector('.lf-x').hidden = rows().length <= 1 && r.empty;
    });
    // one empty box waiting at the end, and never more than one
    const list = rows();
    const empties = list.filter((r) => !r.querySelector('.lf-input').value.trim());
    if (!empties.length && list.length < LINK_MAX) addRow();
    else empties.slice(0, -1).forEach((r) => { if (r !== document.activeElement?.closest('.lf-row')) r.remove(); });
  };

  const addRow = () => {
    const row = document.createElement('div');
    row.className = 'lf-row';
    row.innerHTML = `<input class="lf-input" type="url" inputmode="url" maxlength="200"
        placeholder="another link" value="">
      <span class="lf-host"></span>
      <button type="button" class="lf-x" aria-label="remove link">\u00d7</button>`;
    box.appendChild(row);
  };

  box.addEventListener('input', paint);
  box.addEventListener('click', (e) => {
    if (!e.target.closest('.lf-x')) return;
    if (rows().length > 1) e.target.closest('.lf-row').remove();
    else e.target.closest('.lf-row').querySelector('.lf-input').value = '';
    paint();
  });
  paint();
}

// A row of things you add one at a time: pick from a list (or type your own),
// and each one becomes a removable pill. Used for languages, where a single
// free-text box meant "English, french,Spanish " arrived as one string nobody
// could search, filter or translate.
//
// The value lives in the DOM as pills rather than in a variable, so re-rendering
// a wizard step cannot lose what was already added.
const multiAddRow = (id, options, selected = [], placeholder = 'add another…') => `
  <div class="multi-add" id="${id}">
    <div class="ma-pills">${selected.map((v) => `
      <span class="ma-pill" data-v="${esc(v)}">${esc(v)}<button type="button"
        class="ma-x" aria-label="remove ${esc(v)}">\u00d7</button></span>`).join('')}</div>
    <div class="ma-add">
      <select class="ma-pick">
        <option value="">${esc(placeholder)}</option>
        ${options.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}
        <option value="__other">something else…</option>
      </select>
      <input class="ma-other" type="text" maxlength="40" placeholder="type it" hidden>
    </div>
  </div>`;

// Reads what is in the pills, in the order they were added.
const readMultiAdd = (id) => [...document.querySelectorAll(`#${id} .ma-pill`)]
  .map((p) => p.dataset.v).filter(Boolean);

function wireMultiAdd(id) {
  const box = document.getElementById(id);
  if (!box) return;
  const pills = box.querySelector('.ma-pills');
  const pick = box.querySelector('.ma-pick');
  const other = box.querySelector('.ma-other');

  const add = (raw) => {
    const v = String(raw || '').trim().slice(0, 40);
    if (!v) return;
    // case-insensitive, so "french" cannot join "French" in the same list
    const have = readMultiAdd(id).map((x) => x.toLowerCase());
    if (have.includes(v.toLowerCase())) return;
    const pill = document.createElement('span');
    pill.className = 'ma-pill';
    pill.dataset.v = v;
    pill.innerHTML = `${esc(v)}<button type="button" class="ma-x" aria-label="remove">\u00d7</button>`;
    pills.appendChild(pill);
  };

  pick.addEventListener('change', () => {
    if (pick.value === '__other') {
      other.hidden = false;
      other.focus();
    } else if (pick.value) {
      add(pick.value);
    }
    if (pick.value !== '__other') pick.value = '';
  });
  const commitOther = () => {
    add(other.value);
    other.value = '';
    other.hidden = true;
    pick.value = '';
  };
  other.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitOther(); }
    if (e.key === 'Escape') { other.value = ''; other.hidden = true; pick.value = ''; }
  });
  other.addEventListener('blur', commitOther);
  // delegated, so pills added after wiring still remove themselves
  pills.addEventListener('click', (e) => {
    const x = e.target.closest('.ma-x');
    if (x) x.closest('.ma-pill').remove();
  });
}

const chipRow = (id, options, selected = [], customVal = '') => `
  <div class="chips" id="${id}">
    ${options.map((o) => `<button type="button" class="wchip${selected.includes(o) ? ' on' : ''}"
      data-v="${esc(o)}">${esc(o)}</button>`).join('')}
    <input type="text" class="wchip-custom" placeholder="add your own…" maxlength="60"
      value="${esc(customVal)}">
  </div>`;

const readChips = (id) => ({
  values: [...document.querySelectorAll(`#${id} .wchip.on`)].map((b) => b.dataset.v),
  custom: document.querySelector(`#${id} .wchip-custom`)?.value.trim() ?? '',
});

const selectRow = (id, options, val) => `
  <select id="${id}">${options.map((o) =>
    `<option value="${esc(o)}"${o === val ? ' selected' : ''}>${o || '—'}</option>`).join('')}</select>`;

const wiz = { steps: [], idx: 0, role: null, edit: false };

// The house rules, agreed once, before anything else.
//
// It is the first step of onboarding and it is NOT in editButtons, so it never
// reappears as a settings panel. Three of the four are conditions of being
// here; the fourth is a real choice and defaults to no, because an opt-in that
// starts ticked is not one.
//
// The wording lives in js/terms-text.js, which the Worker also imports and
// hashes. Rendering from that data rather than from a copy here is what makes
// the stored digest a record of what was actually on screen.
function termsStep() {
  return {
    key: 'terms',
    title: 'Before you start',
    sub: 'The short version of how this place works. All three are needed to continue.',
    html: `
      <div class="wz-terms">
        ${TERMS_CLAUSES.map((c) => `
        <label class="tm-row${c.required ? '' : ' tm-optional'}">
          <input type="checkbox" id="tm-${esc(c.key)}">
          <span><b>${esc(c.title)}</b>${esc(c.body)}</span></label>`).join('')}
        <p class="tm-out">Not for you? <button type="button" id="tm-signout">sign out</button></p>
      </div>`,
    mount() {
      const need = TERMS_CLAUSES.filter((c) => c.required).map((c) => `tm-${c.key}`);
      const sync = () => {
        const ok = need.every((id) => $(id).checked);
        const btn = $('wz-next');
        if (btn) btn.disabled = !ok;
      };
      need.forEach((id) => $(id).addEventListener('change', sync));
      $('tm-signout')?.addEventListener('click', async () => {
        await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
        location.href = '/';
      });
      sync();
    },
    validate() {
      const missing = TERMS_CLAUSES.filter((c) => c.required && !$(`tm-${c.key}`).checked);
      if (missing.length) return 'all three are needed to continue';
      return null;
    },
    collect: () => ({
      section: 'terms',
      version: TERMS_VERSION,
      // keyed by clause, so adding a clause to terms-text.js needs no change here
      clauses: Object.fromEntries(TERMS_CLAUSES.map((c) => [c.key, $(`tm-${c.key}`).checked])),
    }),
    skippable: false,
  };
}

function wizardSteps(role) {
  const a = account ?? {};
  // asked once, ever
  const isArtist = role !== 'buyer';
  // Someone who chose BOTH is a buyer too, and used to get no preferences step
  // at all: role was 'both', isArtist was true, and the step was gated on the
  // artist branch's else. The "preferences" button then opened a wizard with
  // zero steps and closed itself, which is what made it look like a fake button.
  const isBuyer = role !== 'artist';
  const steps = [];
  if (!a.termsAt) steps.push(termsStep());

  steps.push({
    key: 'basics',
    title: 'Basics',
    sub: 'Just enough to say hello. Anything marked * is needed to finish.',
    html: `
      <div class="wz-photo">
        <canvas id="wz-avatar-cv" width="120" height="120"></canvas>
        <div class="wz-photo-side">
          <label class="btn small" for="wz-avatar">${a.avatar ? 'change photo' : 'add a profile photo *'}</label>
          <input type="file" id="wz-avatar" accept="image/*" hidden>
          <p class="wz-hint" id="wz-avatar-hint">${a.avatar ? 'drag the photo to reposition' : ''}</p>
        </div>
      </div>
      <div class="fld"><label>${isArtist ? 'display name *' : 'name *'}</label>
        <input id="wz-name" maxlength="80" value="${esc(isArtist ? (a.artistDisplay || a.name) : a.name)}"></div>
      ${isArtist ? `
      <div class="fld"><label>full legal name <span class="opt">kept private unless shown</span></label>
        <div class="fld-row"><input id="wz-fullname" maxlength="120" value="${esc(a.fullName)}">
        <label class="mini-toggle"><input type="checkbox" id="wz-showfull"${a.showFullName ? ' checked' : ''}> show</label></div></div>` : ''}
      <div class="fld"><label>pronouns <span class="opt">optional</span></label>
        ${selectRow('wz-pronouns', OPTS.pronouns,
    OPTS.pronouns.includes(a.pronouns) ? a.pronouns : (a.pronouns ? 'Custom' : ''))}
        <input id="wz-pronouns-custom" maxlength="40" placeholder="your pronouns"
          value="${esc(OPTS.pronouns.includes(a.pronouns) ? '' : a.pronouns)}"
          ${OPTS.pronouns.includes(a.pronouns) || !a.pronouns ? 'hidden' : ''}></div>
      ${isArtist ? `
      <div class="fld"><label>date of birth * <span class="opt">for age verification, never shown as a date</span></label>
        <div class="fld-row"><input type="date" id="wz-dob" value="${esc(a.dob)}">
        <select id="wz-showage">
          <option value="private"${a.showAge === 'private' || !a.showAge ? ' selected' : ''}>keep private</option>
          <option value="range"${a.showAge === 'range' || a.showAge === 'decade' ? ' selected' : ''}>show the decade</option>
          <option value="year"${a.showAge === 'year' ? ' selected' : ''}>show the year</option>
        </select></div>
        <p class="wz-hint" id="wz-age-eg"></p></div>` : ''}
      <div class="fld"><label>location * <span class="opt">city and country</span></label>
        ${locationHtml({ id: 'wz-loc', value: [a.city, a.country].filter(Boolean).join(', ') })}</div>
      <div class="fld"><label>short bio <span class="opt">up to 500 characters</span></label>
        <textarea id="wz-bio" rows="3" maxlength="500">${esc(a.bio)}</textarea></div>
      <div class="fld"><label>website &amp; social links <span class="opt">one per box</span></label>
        ${linkFieldsRow('wz-links', splitList(a.links))}
        <p class="wz-hint">these appear on your storefront under your name; each one becomes a link.</p></div>
      <div class="fld"><label>languages spoken <span class="opt">add as many as you like</span></label>
        ${multiAddRow('wz-langs', OPTS.languages, splitList(a.languages), 'add a language…')}</div>
      ${!isArtist ? `<label class="mini-toggle"><input type="checkbox" id="wz-public"${a.publicProfile !== false ? ' checked' : ''}> show my profile publicly</label>` : ''}`,
    mount() {
      wireLocation('wz-loc');
      wireMultiAdd('wz-langs');
      wireLinkFields('wz-links');
      wiz.avatar = a.avatar || '';
      const cv = $('wz-avatar-cv');
      const cx = cv.getContext('2d');
      const S = 120;
      let img = null;
      let off = { x: 0, y: 0 };
      let scale = 1;
      const paint = () => {
        cx.clearRect(0, 0, S, S);
        cx.save();
        cx.beginPath();
        cx.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2);
        cx.clip();
        if (img) cx.drawImage(img, off.x, off.y, img.width * scale, img.height * scale);
        else { cx.fillStyle = '#e1e1e1'; cx.fillRect(0, 0, S, S); }
        cx.restore();
      };
      const clampOff = () => {
        off.x = Math.min(0, Math.max(S - img.width * scale, off.x));
        off.y = Math.min(0, Math.max(S - img.height * scale, off.y));
      };
      const bake = () => {
        if (!img) return;
        const O = 512;
        const k = O / S;
        const c = document.createElement('canvas');
        c.width = c.height = O;
        c.getContext('2d').drawImage(img, off.x * k, off.y * k,
          img.width * scale * k, img.height * scale * k);
        wiz.avatar = c.toDataURL('image/jpeg', 0.86);
      };
      const setImg = (image) => {
        img = image;
        scale = Math.max(S / img.width, S / img.height);
        off = { x: (S - img.width * scale) / 2, y: (S - img.height * scale) / 2 };
        paint();
        bake();
        $('wz-avatar-hint').textContent = 'drag the photo to reposition';
      };
      paint();
      if (a.avatar) {
        const im = new Image();
        im.onload = () => { img = im; scale = Math.max(S / im.width, S / im.height); off = { x: (S - im.width * scale) / 2, y: (S - im.height * scale) / 2 }; paint(); };
        im.src = a.avatar;
      }
      $('wz-avatar').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const im = new Image();
        im.onload = () => setImg(im);
        im.src = URL.createObjectURL(file);
      });
      let dragging = null;
      cv.addEventListener('pointerdown', (e) => {
        if (!img) return;
        dragging = { x: e.clientX, y: e.clientY };
        cv.setPointerCapture(e.pointerId);
      });
      cv.addEventListener('pointermove', (e) => {
        if (!dragging || !img) return;
        off.x += e.clientX - dragging.x;
        off.y += e.clientY - dragging.y;
        dragging = { x: e.clientX, y: e.clientY };
        clampOff();
        paint();
      });
      cv.addEventListener('pointerup', () => { dragging = null; bake(); });
      // Say what the choice will actually read as. "show age range" gave no clue
      // whether that meant 30-40, "thirties", or something else.
      const ageEg = () => {
        const el = $('wz-age-eg');
        if (!el) return;
        const y = Number(String($('wz-dob').value).slice(0, 4));
        const mode = $('wz-showage').value;
        if (!y || mode === 'private') { el.textContent = mode === 'private' ? 'nothing about your age appears' : ''; return; }
        el.textContent = mode === 'year'
          ? `your page will say "Born in ${y}"`
          : `your page will say "Born in the ${Math.floor(y / 10) * 10}s"`;
      };
      $('wz-dob')?.addEventListener('input', ageEg);
      $('wz-showage')?.addEventListener('change', ageEg);
      ageEg();
      $('wz-pronouns').addEventListener('change', () => {
        $('wz-pronouns-custom').hidden = $('wz-pronouns').value !== 'Custom';
        if (!$('wz-pronouns-custom').hidden) $('wz-pronouns-custom').focus();
      });
    },
    validate() {
      if (!$('wz-name').value.trim()) return 'a display name is required';
      if (!wiz.avatar) return 'a profile photo is required';
      // Age and place are asked of everyone now. The date is never shown as a
      // date (the storefront shows a range, a year, or nothing, by their own
      // choice), and the city can be hidden while still being known.
      if (!$('wz-dob').value) return 'a date of birth is required';
      const age = Math.floor((Date.now() - new Date($('wz-dob').value)) / 31557600000);
      if (!(age >= 13)) return 'you must be at least 13 to use ajiwai';
      if (age > 120) return 'please check that date of birth';
      const loc = readLocationParts('wz-loc');
      if (!loc.country) return 'country is required';
      if (!loc.city) return 'city is required (you can hide it below)';
      return validateLinkFields('wz-links');
    },
    collect() {
      return {
        section: 'basics',
        avatar: wiz.avatar,
        displayName: $('wz-name').value,
        fullName: isArtist ? $('wz-fullname').value : '',
        showFullName: isArtist ? $('wz-showfull').checked : false,
        pronouns: $('wz-pronouns').value === 'Custom'
          ? $('wz-pronouns-custom').value.trim()
          : $('wz-pronouns').value,
        dob: isArtist ? $('wz-dob').value : '',
        showAge: isArtist ? $('wz-showage').value : 'private',
        city: readLocationParts('wz-loc').city,
        showCity: true,
        country: readLocationParts('wz-loc').country,
        bio: $('wz-bio').value,
        links: readLinkFields('wz-links').join(', '),
        languages: readMultiAdd('wz-langs').join(', '),
        publicProfile: isArtist ? true : $('wz-public').checked,
      };
    },
    skippable: false,
  });

  if (isArtist) {
    const p = a.practice ?? {};
    steps.push({
      key: 'practice',
      title: 'About your practice',
      sub: 'This is what a visitor reads before they look at anything. Anything marked * is needed to finish.',
      html: `
        <div class="fld"><label>how long have you been making art?</label>
          ${selectRow('wz-years', OPTS.years, p.years)}</div>
        <div class="fld"><label>which types of art do you create? *</label>
          ${chipRow('wz-types', OPTS.types, p.types ?? [])}</div>
        <div class="fld"><label>materials or techniques *</label>
          <input id="wz-materials" maxlength="240"
            placeholder="oil, film photography, linocut…" value="${esc(p.materials)}"></div>
        <div class="fld"><label>how would you describe your work? *</label>
          ${chipRow('wz-styles', OPTS.styles, p.styles ?? [])}</div>
        <div class="fld"><label>themes you explore *
          <span class="opt">this becomes the statement on your storefront</span></label>
          <textarea id="wz-themes" class="wz-sentence" rows="3" maxlength="240">${esc(p.themes)}</textarea></div>
        <div class="fld"><label>where do you find inspiration?</label>
          <textarea id="wz-inspo" class="wz-sentence" rows="2" maxlength="240">${esc(p.inspiration)}</textarea></div>
        <div class="fld-row">
          <div class="fld"><label>training *</label>${selectRow('wz-training', OPTS.training, p.training)}</div>
          <div class="fld"><label>where you are * <span class="opt">in your practice</span></label>${selectRow('wz-stage', OPTS.stage, p.stage)}</div>
          <div class="fld"><label>typical price range</label>${selectRow('wz-price', OPTS.price, p.priceRange)}</div>
        </div>
        <label class="mini-toggle ai-confirm"><input type="checkbox" id="wz-ai"${p.aiConfirm ? ' checked' : ''}>
          I confirm the artwork I upload is my original work and is not primarily generated using generative AI.</label>`,
      mount() { wireChips('wz-types'); wireChips('wz-styles'); },
      validate() {
        // The storefront's whole first impression is built from these, and an
        // empty one reads as an abandoned page rather than a quiet one. The
        // freeform boxes ask for a real answer rather than a character: two
        // words is a themes field filled in, "x" is a themes field escaped.
        if (!readChips('wz-types').values.length) return 'pick at least one type of art';
        if ($('wz-materials').value.trim().length < 3) return 'what do you work in? a word or two is plenty';
        if (!readChips('wz-styles').values.length) return 'pick at least one way to describe your work';
        if ($('wz-themes').value.trim().length < 3) return 'what do you keep coming back to?';
        if (!$('wz-training').value) return 'how did you learn?';
        if (!$('wz-stage').value) return 'where are you in your practice?';
        return null;
      },
      collect() {
        return {
          section: 'practice',
          years: $('wz-years').value,
          types: readChips('wz-types').values,
          materials: $('wz-materials').value,
          styles: readChips('wz-styles').values,
          themes: $('wz-themes').value,
          inspiration: $('wz-inspo').value,
          training: $('wz-training').value,
          stage: $('wz-stage').value,
          priceRange: $('wz-price').value,
          aiConfirm: $('wz-ai').checked,
        };
      },
      skippable: false,
    });

    const idn = a.identity ?? {};
    steps.push({
      key: 'identity',
      title: 'Identity & background',
      sub: 'Share only what feels meaningful to you. These answers are optional, and you control what appears publicly.',
      html: `
        <div class="fld"><label>ethnicity or cultural background</label>
          ${chipRow('wz-eth', OPTS.ethnicity, idn.ethnicity?.values ?? [], idn.ethnicity?.custom ?? '')}
          <p class="wz-hint">the box above welcomes something more specific: Eritrean, Métis, Korean Canadian…</p>
          ${VIS_SELECT('wz-eth-vis', idn.ethnicity?.vis)}</div>
        <div class="fld"><label>gender</label>
          ${chipRow('wz-gen', OPTS.gender, idn.gender?.values ?? [], idn.gender?.custom ?? '')}
          ${VIS_SELECT('wz-gen-vis', idn.gender?.vis)}</div>
        <div class="fld"><label>communities you'd like represented on your profile</label>
          ${chipRow('wz-com', OPTS.communities, idn.communities?.values ?? [], idn.communities?.custom ?? '')}
          ${VIS_SELECT('wz-com-vis', idn.communities?.vis)}</div>`,
      mount() { wireChips('wz-eth'); wireChips('wz-gen'); wireChips('wz-com'); },
      validate: () => null,
      collect() {
        return {
          section: 'identity',
          ethnicity: { ...readChips('wz-eth'), vis: $('wz-eth-vis').value },
          gender: { ...readChips('wz-gen'), vis: $('wz-gen-vis').value },
          communities: { ...readChips('wz-com'), vis: $('wz-com-vis').value },
        };
      },
      skippable: true,
    });

    steps.push({
      key: 'tags',
      title: 'Featured tags',
      sub: 'Up to five, shown right under your name. Pick a few, add up to two of your own.',
      html: `
        ${chipRow('wz-tags', OPTS.tagIdeas, (a.tags ?? []).filter((t) => OPTS.tagIdeas.includes(t)))}
        <input id="wz-tag-custom2" class="wz-extra-tag" maxlength="40" placeholder="one more custom tag…"
          value="${esc((a.tags ?? []).filter((t) => !OPTS.tagIdeas.includes(t))[1] ?? '')}">
        <p class="wz-hint" id="wz-tag-count"></p>`,
      mount() {
        const custom1 = (a.tags ?? []).filter((t) => !OPTS.tagIdeas.includes(t))[0] ?? '';
        document.querySelector('#wz-tags .wchip-custom').value = custom1;
        wireChips('wz-tags', () => countTags());
        const countTags = () => {
          const n = collectTags().length;
          $('wz-tag-count').textContent = `${n} / 5 selected`;
        };
        const collectTags = () => {
          const c = readChips('wz-tags');
          return [...c.values, c.custom, $('wz-tag-custom2').value.trim()]
            .filter(Boolean).slice(0, 5);
        };
        wiz.collectTags = collectTags;
        countTags();
        document.querySelector('#wz-tags .wchip-custom').addEventListener('input', countTags);
        $('wz-tag-custom2').addEventListener('input', countTags);
      },
      validate: () => null,
      collect: () => ({ section: 'tags', tags: wiz.collectTags() }),
      skippable: true,
    });
  }

  if (isBuyer) {
    const pf = a.prefs ?? {};
    steps.push({
      key: 'prefs',
      title: 'Your taste',
      sub: 'Optional, never shown publicly. It quietly improves your matches.',
      html: `
        <div class="fld"><label>types of art you're drawn to</label>
          ${chipRow('wz-ptypes', OPTS.types, pf.types ?? [])}</div>
        <div class="fld"><label>styles you gravitate toward</label>
          ${chipRow('wz-pstyles', OPTS.styles, pf.styles ?? [])}</div>
        <div class="fld"><label>colors you tend to like</label>
          <input id="wz-pcolors" maxlength="160" value="${esc(pf.colors)}"></div>
        <div class="fld"><label>price range</label>${selectRow('wz-pprice', OPTS.price, pf.priceRange)}</div>
        <label class="mini-toggle"><input type="checkbox" id="wz-pcomm"${pf.commissions ? ' checked' : ''}> open to commissioning work</label>
        <div class="fld"><label>artist communities you'd especially like to support</label>
          <input id="wz-psupport" maxlength="240" value="${esc(pf.support)}"></div>`,
      mount() { wireChips('wz-ptypes'); wireChips('wz-pstyles'); },
      validate: () => null,
      collect() {
        return {
          section: 'prefs',
          types: readChips('wz-ptypes').values,
          styles: readChips('wz-pstyles').values,
          colors: $('wz-pcolors').value,
          priceRange: $('wz-pprice').value,
          commissions: $('wz-pcomm').checked,
          support: $('wz-psupport').value,
        };
      },
      skippable: true,
    });
  }
  return steps;
}

function wireChips(id, onToggle) {
  document.querySelectorAll(`#${id} .wchip`).forEach((b) =>
    b.addEventListener('click', () => {
      b.classList.toggle('on');
      onToggle?.();
    }));
}

function resizeToDataUrl(file, size) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, size / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s);
      c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.src = URL.createObjectURL(file);
  });
}

// mode: 'onboard' (role question first, then all chunks) or a single step key
// for edits from the profile page.
// The same edit controls wherever a person is looking at their own profile.
// They used to exist only on the Profile tab, so an artist working in the
// Studio had to leave it to change their own name, bio or photo.
function editButtons(a) {
  const edits = [['basics', 'edit basics']];
  if (a.roles.includes('artist')) {
    edits.push(['practice', 'your practice'], ['identity', 'identity & background'], ['tags', 'tags']);
  }
  if (a.roles.includes('buyer')) edits.push(['prefs', 'preferences']);
  return edits.map(([key, label]) => {
    const b = document.createElement('button');
    b.className = 'ghost-btn';
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', () => startWizard(key));
    return b;
  });
}

// Your own photo is always a way to change it. The Basics step opens with the
// photo control at the top, so this lands exactly where you meant to go.
function wireAvatarClick(el) {
  if (!el || account?.demo) return;
  el.classList.add('avatar-editable');
  el.title = 'Change your photo';
  el.addEventListener('click', () => startWizard('basics'));
}

function startWizard(mode) {
  showAuthPop();
  $('auth-signin').hidden = true;
  $('wizard').hidden = false;
  wiz.edit = mode !== 'onboard';
  if (mode === 'onboard') {
    renderRoleStep();
  } else {
    // 'both' matters here: collapsing it to 'artist' hides the buyer steps from
    // exactly the people who chose to be both.
    wiz.role = account.roles.includes('artist')
      ? (account.roles.includes('buyer') ? 'both' : 'artist')
      : 'buyer';
    wiz.steps = wizardSteps(wiz.role).filter((s) => s.key === mode);
    wiz.idx = 0;
    renderWizardStep();
  }
}

function renderRoleStep() {
  $('wizard').innerHTML = `
    <p class="auth-title">how will you use ajiwai?</p>
    <div class="role-cards">
      <button type="button" data-role="buyer"><b>buyer</b><span>find art that fits your space</span></button>
      <button type="button" data-role="artist"><b>artist</b><span>show and sell your work</span></button>
      <button type="button" data-role="both"><b>both</b><span>collect and create</span></button>
    </div>`;
  document.querySelectorAll('.role-cards button').forEach((btn) =>
    btn.addEventListener('click', async (e) => {
      const role = e.currentTarget.dataset.role;
      const roles = role === 'both' ? ['buyer', 'artist'] : [role];
      const r = await fetch('/api/profile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ section: 'roles', roles }),
      });
      if (!r.ok) return;
      setAccount((await r.json()).user);
      renderAccount();
      wiz.role = role;
      wiz.steps = wizardSteps(role);
      wiz.idx = 0;
      renderWizardStep();
    }));
}

function renderWizardStep() {
  const step = wiz.steps[wiz.idx];
  if (!step) {
    closeAuthPop();
    // Refresh whatever is on screen. Editing basics from the Studio used to
    // leave the storefront showing the old name and photo until you navigated
    // away and back, which reads as the save not having worked.
    if (!$('profile-view').hidden) renderProfile();
    if (!$('studio-view').hidden) renderStudio();
    return;
  }
  const dots = wiz.steps.length > 1
    ? `<div class="wz-dots">${wiz.steps.map((_, i) =>
      `<span class="${i === wiz.idx ? 'on' : i < wiz.idx ? 'done' : ''}"></span>`).join('')}</div>`
    : '';
  $('wizard').innerHTML = `
    ${dots}
    <p class="auth-title">${step.title}</p>
    <p class="wz-sub">${step.sub}</p>
    <div class="wz-body">${step.html}</div>
    <p class="wz-error" id="wz-error"></p>
    <div class="wz-nav">
      <div class="wz-nav-left">
        ${wiz.idx > 0 && !wiz.edit ? '<button type="button" class="ghost-btn" id="wz-back">\u2190 back</button>' : ''}
        ${step.skippable && !wiz.edit ? '<button type="button" class="ghost-btn" id="wz-skip">skip for now</button>' : ''}
      </div>
      <button type="button" class="btn small solid go" id="wz-next">
        ${wiz.edit || wiz.idx === wiz.steps.length - 1 ? 'done ✓' : 'continue'}</button>
    </div>`;
  // The rules are a gate, so the X comes off: dismissing it would mean using
  // the site without agreeing, which is the one thing this step exists to
  // prevent. Nobody is trapped, though. Signing out is offered right there,
  // and that is the honest pair of options: agree, or leave.
  // ONE expression governs both doors. Hiding the X alone left Escape working,
  // so the step that exists to be unskippable was skippable by one keypress —
  // and b7981e6's own note said a modal that must not close on Escape "has to
  // say so". This is it saying so, declaratively, next to the other half:
  // separate statements in separate places is how the two drift apart, which is
  // the shape we have now found five times in a day. (ajiwai-ea's catch.)
  const locked = step.key === 'terms';
  const closeX = $('auth-close');
  if (closeX) closeX.hidden = locked;
  $('auth-pop')?.toggleAttribute('data-nodismiss', locked);
  step.mount?.();
  $('wz-next').addEventListener('click', async () => {
    const err = step.validate();
    if (err) { $('wz-error').textContent = err; return; }
    const payload = step.collect();
    const r = await fetch('/api/profile', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!r.ok) {
      $('wz-error').textContent = (await r.json().catch(() => ({}))).error ?? 'something went wrong';
      return;
    }
    setAccount((await r.json()).user);
    renderAccount();
    wiz.idx += 1;
    renderWizardStep();
  });
  $('wz-skip')?.addEventListener('click', () => {
    wiz.idx += 1;
    renderWizardStep();
  });
  // Back SAVES FIRST, then goes back.
  //
  // Completed steps were already saved when you pressed continue, so those came
  // back filled in. The step you are standing on was not, so anything typed on
  // it since arriving was thrown away by the trip backwards, which is the one
  // moment a person is most likely to have typed something they care about.
  //
  // It saves without validating on purpose: back is not "finish this", so a
  // half-answered step must still be allowed to keep its half. The server takes
  // partial sections happily (every field is clipped and defaulted), and
  // validation still runs on the way forward. If the save fails we go back
  // anyway rather than trapping someone behind a network error.
  $('wz-back')?.addEventListener('click', async () => {
    const back = $('wz-back');
    back.disabled = true;
    try {
      const r = await fetch('/api/profile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(step.collect()),
      });
      if (r.ok) { setAccount((await r.json()).user); renderAccount(); }
    } catch { /* offline: the trip back still has to work */ }
    back.disabled = false;
    wiz.idx = Math.max(0, wiz.idx - 1);
    wiz.steps = wizardSteps(wiz.role);      // rebuild against the saved account
    renderWizardStep();
  });
  $('wizard').scrollTop = 0;
}

// --- profile page ---------------------------------------------------------------------

const likedSet = new Set();

let likedOrder = [];

async function loadLikes() {
  if (!account) return;
  try {
    const d = await (await fetch('/api/likes')).json();
    likedSet.clear();
    likedOrder = d.likes.map(String);   // newest-first, straight from the API
    d.likes.forEach((id) => likedSet.add(String(id)));
  } catch { /* offline */ }
}

async function toggleLike(workId, btn) {
  if (!account || !requireReal()) { if (!account) openAuthPop(); return; }
  const r = await fetch('/api/likes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workId }),
  });
  if (!r.ok) return;
  const { liked } = await r.json();
  if (liked) likedSet.add(workId);
  else likedSet.delete(workId);
  btn?.classList.toggle('on', liked);
  if (!$('profile-view').hidden) renderProfileLikes();
}

function heartBtn(workId) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `heart${likedSet.has(workId) ? ' on' : ''}`;
  b.title = 'Like';
  b.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" stroke-width="1.8" '
    + 'stroke-linejoin="round" aria-hidden="true"><path d="M12 20s-7-4.5-9-9c-1.2-2.8.6-6 '
    + '3.7-6 2 0 3.6 1.2 5.3 3.4C13.7 6.2 15.3 5 17.3 5c3.1 0 4.9 3.2 3.7 6-2 4.5-9 9-9 9z"/></svg>';
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleLike(workId, b);
  });
  return b;
}

function artistCardEl(card, isFollowing, showFollow = true) {
  const el = document.createElement('div');
  el.className = 'artist-card';
  const line = [card.location, card.pronouns, card.age].filter(Boolean).join(' · ');
  const tags = [...card.identity, ...card.tags].slice(0, 5);
  el.innerHTML = `
    ${card.avatar ? `<img src="${esc(card.avatar)}" alt="">` : '<div class="ac-blank"></div>'}
    <div class="ac-body">
      <b>${esc(card.name)}</b>${card.fullName ? `<span class="ac-full">${esc(card.fullName)}</span>` : ''}
      ${line ? `<span class="ac-line">${esc(line)}</span>` : ''}
      ${tags.length ? `<span class="ac-tags">${tags.map((t) => `<i>${esc(t)}</i>`).join('')}</span>` : ''}
      ${card.bio ? `<p class="ac-bio">${esc(card.bio)}</p>` : ''}
    </div>
    ${showFollow ? `<button type="button" class="btn small ac-follow${isFollowing ? ' solid' : ''}">
      ${isFollowing ? 'following ✓' : 'follow'}</button>` : ''}`;
  el.querySelector('.ac-follow')?.addEventListener('click', async (e) => {
    if (!account) { openAuthPop(); return; }
    const r = await fetch('/api/follows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ artistId: card.id }),
    });
    if (!r.ok) return;
    const { following } = await r.json();
    e.target.classList.toggle('solid', following);
    e.target.textContent = following ? 'following ✓' : 'follow';
  });
  return el;
}

function renderProfileLikes() {
  const grid = $('pf-likes');
  const items = exploreItemsAll().filter((it) => likedSet.has(it.id));
  if (!items.length) {
    grid.innerHTML = '<p class="pf-empty">nothing yet: tap the ♥ on any piece in Explore</p>';
    return;
  }
  grid.replaceChildren(...items.map((it, _i) => {
    const fig = document.createElement('figure');
    fig.className = 'gallery-item';
    fig.innerHTML = artImgTag(it.image, it.title, it, _i);
    fig.appendChild(heartBtn(it.id));
    fig.addEventListener('click', () => openArtPop(it));
    return fig;
  }));
}

async function renderProfile() {
  await accountReady;
  if (!account) { switchTab('gallery'); openAuthPop(); return; }
  // An artist's profile IS their storefront now — the exhibition, not the
  // backstage. The demo goes straight to the visitor view of Vincent's room.
  if (account.demo) { openArtistView('demo-vangogh'); return; }
  if (account.roles.includes('artist')) { openArtistView(account.id); return; }
  if (account.demo) {
    $('pf-edits').replaceChildren();
    const vg = await loadVanGogh();
    let sale = document.getElementById('pf-demo-sale');
    if (!sale) {
      sale = document.createElement('div');
      sale.id = 'pf-demo-sale';
      sale.className = 'pf-section';
      $('profile-head').after(sale);
    }
    const live = vg.works.filter((w) => !w.sold);
    const sold = vg.works.filter((w) => w.sold);
    sale.innerHTML = `<h3>works for sale
      <span class="pf-note">${live.length} available \u00b7 ${sold.length} sold \u00b7 demo listings, not purchasable</span></h3>`;
    const grid = document.createElement('div');
    grid.className = 'pf-likes-grid';
    grid.replaceChildren(...[...live, ...sold].map((w, _i) => {
      const fig = document.createElement('figure');
      fig.className = 'gallery-item' + (w.sold ? ' demo-sold' : '');
      fig.innerHTML = `${artImgTag(w.image, w.title, w, _i)}
        ${w.sold ? '<span class="demo-sold-tag">sold</span>' : ''}
        <figcaption><strong>${esc(w.title)}</strong>
        <span>${esc(w.year)} \u00b7 ${esc(fmtDims(w.widthCm, w.heightCm))}</span>
        <span class="demo-price">${w.sold ? 'sold' : '$' + (w.priceCents / 100).toLocaleString('en-US')}</span></figcaption>`;
      fig.addEventListener('click', () => openDemoWork(w));
      return fig;
    }));
    sale.appendChild(grid);
  } else {
    document.getElementById('pf-demo-sale')?.remove();
  }
  const a = account;
  $('pf-avatar').src = a.avatar || '';
  wireAvatarClick($('pf-avatar'));
  const isArtist = a.roles.includes('artist');
  $('pf-name').textContent = (isArtist ? a.artistDisplay : '') || a.name || a.email;
  const line = [
    a.showCity && a.city ? [a.city, a.country].filter(Boolean).join(', ') : a.country,
    a.pronouns && a.pronouns !== 'Prefer not to say' ? a.pronouns : '',
    a.roles.map((r) => (r === 'buyer' ? 'collector' : 'artist')).join(' & '),
  ].filter(Boolean).join(' · ');
  $('pf-line').textContent = line;
  const shownIdentity = [];
  for (const key of ['ethnicity', 'gender', 'communities']) {
    const f = a.identity?.[key];
    if (f?.vis === 'show') {
      shownIdentity.push(...(f.values ?? []).filter((v) => v !== 'Prefer not to say'));
      if (f.custom) shownIdentity.push(f.custom);
    }
  }
  const tags = [...shownIdentity, ...(a.tags ?? [])].slice(0, 8);
  $('pf-tags').innerHTML = tags.map((t) => `<i>${esc(t)}</i>`).join('');
  if (account.demo) {
    $('pf-bio').innerHTML = '<span style="color:#0000f6;font-weight:600;font-size:.85rem;display:block;margin-bottom:.3rem">Demo artist account</span>'
      + esc(a.bio || '');
  } else {
    $('pf-bio').textContent = a.bio || '';
  }
  if (!account.demo) $('pf-edits').replaceChildren(...editButtons(a));

  await catalogReady;
  renderProfileLikes();

  // rooms saved on this device (the demo account ships with one arranged room)
  let recs = [];
  try { recs = (await projectTx('readonly', (s) => s.getAll())) ?? []; } catch { /* idb blocked */ }
  recs.sort((x, y) => y.savedAt - x.savedAt);
  if (account.demo) {
    const arranged = await loadDemoRoom();
    if (arranged) recs = [arranged, ...recs];
  }
  $('pf-rooms').innerHTML = '';
  if (!recs.length) {
    $('pf-rooms').innerHTML = '<p class="pf-empty">no saved rooms on this device yet</p>';
  } else {
    $('pf-rooms').className = '';
    const wrap = document.createElement('div');
    wrap.id = 'pf-rooms-grid';
    wrap.replaceChildren(...recs.map((rec) => {
      const card = document.createElement('div');
      card.className = 'saved-card';
      card.innerHTML = `<img src="${rec.thumb}" alt="saved room" decoding="async" style="aspect-ratio: 4 / 3">
        <span class="saved-date">${new Date(rec.savedAt).toLocaleDateString(undefined,
          { month: 'short', day: 'numeric' })} · ${rec.data.placed.length} piece${rec.data.placed.length === 1 ? '' : 's'}</span>`;
      card.addEventListener('click', () => { switchTab('match'); restoreProject(rec); });
      return card;
    }));
    $('pf-rooms').appendChild(wrap);
  }

  // following + discover
  try {
    const dir = await (await fetch('/api/artists')).json();
    const fol = account.demo
      ? { following: demoFollowing(dir.artists) }
      : await (await fetch('/api/follows')).json();
    const followingIds = new Set(fol.following.map((c) => c.id));
    $('pf-following').replaceChildren(...(fol.following.length
      ? fol.following.map((c) => artistCardEl(c, true, !account.demo))
      : [Object.assign(document.createElement('p'),
        { className: 'pf-empty', textContent: 'not following anyone yet' })]));
    const discover = dir.artists.filter((c) => c.id !== a.id);
    $('pf-explore').replaceChildren(...(discover.length
      ? discover.map((c) => artistCardEl(c, followingIds.has(c.id)))
      : [Object.assign(document.createElement('p'),
        { className: 'pf-empty', textContent: 'artists appear here as they join' })]));
  } catch { /* offline */ }
}

// --- marketplace: explore, artwork detail, artist pages, studio, taste ---------------
// Terminology per the product brief: Explore (discovery), Saved (likes+follows),
// Tune My Taste (pairwise voting), Artist Studio (listings & moderation flow).

let liveArtworks = [];          // live artist listings, fetched once per session
let liveLoaded = false;
let galleryPhotos = [];         // curated photography collection (gallery/photos.json)
let exploreFeed = 'new';
let tasteState = { pool: [], pair: null, count: 0, lastChoice: null, features: {} };

async function loadLiveArtworks(force = false) {
  if (liveLoaded && !force) return liveArtworks;
  try {
    const d = await (await fetch('/api/artworks')).json();
    liveArtworks = d.artworks ?? [];
    liveLoaded = true;
  } catch { /* offline / static server */ }
  return liveArtworks;
}

async function loadGallery() {
  if (galleryPhotos.length) return galleryPhotos;
  try {
    const d = await (await fetch('/gallery/photos.json')).json();
    galleryPhotos = Array.isArray(d) ? d : [];
  } catch { /* no gallery */ }
  return galleryPhotos;
}

// Stock photographs (Unsplash/Pexels) are excluded from Explore. Flip to true
// only if the grid needs padding again; they still power Tastemaker pairs.
const SHOW_STOCK_PHOTOS = false;

function photoItem(p) {
  return {
    kind: 'photo', id: p.id, title: p.title, artistName: p.artist,
    image: `gallery/${p.file}`, priceCents: p.priceCents,
    pxW: p.pxW, pxH: p.pxH,
    widthCm: null, heightCm: null, styles: p.styles ?? ['Photography'],
    medium: 'photograph', photo: p,
  };
}

// --- art grid images ------------------------------------------------------
// Every grid is CSS multi-column, so an image whose height is unknown until it
// arrives re-balances every column — that is what made loading feel staggered.
// One helper for all grids: reserve the exact box up front from the stored
// pixel dims, load lazily, and reveal only once the bitmap is decoded so the
// fade is smooth instead of a decode hitch.
function artImgTag(src, alt, dims, i = null) {
  // Only the photograph's own pixel size may set the tile's shape. This used to
  // fall back to the artwork's physical dimensions, which describe the object
  // and not the picture of it: a 2 x 5 inch piece photographed as an ordinary
  // 3:4 frame got a 0.40 box, and object-fit: cover then cut nearly half the
  // width away and left a sliver. When the real shape is unknown the image
  // sizes itself — a moment of reflow costs less than a cropped painting.
  const w = dims?.pxW, h = dims?.pxH;
  const ratio = w && h ? `${w} / ${h}` : null;
  // an empty src would fetch the page itself and draw a broken-image glyph
  if (!src) return `<span class="no-image" style="aspect-ratio: ${ratio || '3 / 4'}"></span>`;
  // the first screenful loads immediately so nothing sits grey in view; the
  // rest stream in lazily as you scroll
  const eager = i != null && i < 6;
  return `<img src="${esc(src)}" alt="${esc(alt ?? '')}"`
    + ` loading="${eager ? 'eager' : 'lazy'}"${eager ? ' fetchpriority="high"' : ''} decoding="async"`
    + (ratio ? ` style="aspect-ratio: ${ratio}"` : ' class="natural"') + '>';
}
// wire fade-in for every not-yet-revealed image in/at a node
function revealArtImgs(root) {
  if (root.nodeType !== 1) return;
  const imgs = root.tagName === 'IMG' ? [root] : root.querySelectorAll('img');
  for (const img of imgs) {
    if (img.dataset.fade) continue;          // already wired
    img.dataset.fade = '1';
    const show = () => img.classList.add('loaded');
    if (img.complete && img.naturalWidth) { show(); continue; }
    img.addEventListener('load', () => {
      // decode off the main thread where supported, so the fade never stutters
      (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(show);
    }, { once: true });
    img.addEventListener('error', show, { once: true });
  }
}
// One observer covers every grid — no renderer can forget to wire its own
// fade-in, including ones added later.
if (typeof MutationObserver === 'function') {
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) revealArtImgs(n);
  }).observe(document.documentElement, { childList: true, subtree: true });
}

// A subset of the collection for Explore (a taste, not all of them).
function galleryForExplore() {
  const N = 15;
  if (galleryPhotos.length <= N) return galleryPhotos;
  const step = galleryPhotos.length / N;
  return Array.from({ length: N }, (_, i) => galleryPhotos[Math.floor(i * step)]);
}

const artPrice = (a) => (a.priceCents != null ? `$${(a.priceCents / 100).toLocaleString('en-US')}` : '');

// One item shape for explore/taste across both sources
function metItem(entry) {
  return {
    kind: 'met', id: String(entry.meta.id), title: entry.meta.title,
    artistName: entry.meta.artist, image: entry.meta.image,
    priceCents: entry.meta.price * 100, widthCm: entry.meta.widthCm,
    heightCm: entry.meta.heightCm, styles: entry.meta.styles ?? [],
    medium: entry.meta.medium ?? '', pxW: entry.meta.pxW, pxH: entry.meta.pxH,
    description: entry.meta.description ?? entry.meta.credit ?? '',
    entry,
  };
}

function listingItem(a) {
  return {
    kind: 'listing', id: a.id, title: a.title, artistName: a.artist.name,
    artistId: a.artist.id, image: a.media[0] ?? '', priceCents: a.priceCents,
    widthCm: a.widthCm, heightCm: a.heightCm, styles: a.styles ?? [],
    tags: a.tags ?? [], medium: a.medium ?? '', listing: a,
    description: a.description ?? '',
    // the photo's shape, not the painting's — see artImgTag
    pxW: a.pxW ?? a.photos?.[0]?.pxW ?? null,
    pxH: a.pxH ?? a.photos?.[0]?.pxH ?? null,
  };
}

// The medium filter: whole headings and individual mediums, any mix of them.
// A checked heading means "any painting" and auto-checks its sub-mediums; the
// person can then untick a few and keep the rest. Selection is remembered on
// the device always, and on the account when signed in, so it follows them.
const mediumSel = { groups: new Set(), items: new Set() };

// One value per selection, in the vocabulary mediumMatches already speaks:
// 'g:Painting' for a whole heading, the item name for a single medium.
const mediumSelValues = () =>
  [...mediumSel.groups].map((g) => `g:${g}`).concat([...mediumSel.items]);

function mediumSelMatches(text) {
  const vals = mediumSelValues();
  return !vals.length || vals.some((v) => mediumMatches(v, text));
}

function mediumSummary() {
  const parts = [...mediumSel.groups].map((g) => `any ${g.toLowerCase()}`)
    .concat([...mediumSel.items]);
  if (!parts.length) return 'any medium';
  return parts.length === 1 ? parts[0] : `${parts[0]} +${parts.length - 1}`;
}

function paintMediumUi() {
  const btn = $('mfilter-btn');
  if (!btn) return;
  btn.innerHTML = `${esc(mediumSummary())} <i aria-hidden="true">▾</i>`;
  btn.classList.toggle('on', !!mediumSelValues().length);
  const pop = $('mfilter-pop');
  if (!pop || pop.hidden) return;
  pop.querySelectorAll('[data-group]').forEach((cb) => {
    const g = MEDIUM_GROUPS.find((x) => x.label === cb.dataset.group);
    const whole = mediumSel.groups.has(g.label);
    cb.checked = whole;
    cb.indeterminate = !whole && g.items.some((i) => mediumSel.items.has(i));
  });
  pop.querySelectorAll('[data-item]').forEach((cb) => {
    cb.checked = mediumSel.groups.has(cb.dataset.g) || mediumSel.items.has(cb.dataset.item);
  });
}

function clearMediumSel({ silent = false } = {}) {
  mediumSel.groups.clear();
  mediumSel.items.clear();
  paintMediumUi();
  if (!silent) { persistMediumSel(); renderExplore(); }
}

// Ticking a heading selects the whole group; unticking one of its mediums
// demotes the heading to the remaining items, so partial picks stay honest.
function toggleMediumGroup(label, on) {
  const g = MEDIUM_GROUPS.find((x) => x.label === label);
  if (!g) return;
  mediumSel.groups.delete(label);
  for (const i of g.items) mediumSel.items.delete(i);
  if (on) mediumSel.groups.add(label);
}

function toggleMediumItem(item, on) {
  const g = MEDIUM_GROUPS.find((x) => x.items.includes(item));
  if (g && mediumSel.groups.has(g.label)) {
    // the heading was covering it: expand to items, then adjust this one
    mediumSel.groups.delete(g.label);
    for (const i of g.items) mediumSel.items.add(i);
  }
  if (on) mediumSel.items.add(item); else mediumSel.items.delete(item);
  // everything ticked again collapses back to the heading
  if (g && g.items.every((i) => mediumSel.items.has(i))) {
    for (const i of g.items) mediumSel.items.delete(i);
    mediumSel.groups.add(g.label);
  }
}

function renderMediumPop() {
  const pop = $('mfilter-pop');
  pop.innerHTML = `${MEDIUM_GROUPS.map((g) => `
    <div class="mf-group">
      <label class="mf-head"><input type="checkbox" data-group="${esc(g.label)}"> ${esc(g.label)}</label>
      <div class="mf-items">${g.items.map((i) => `
        <label class="mf-item"><input type="checkbox" data-item="${esc(i)}"
          data-g="${esc(g.label)}"> ${esc(i)}</label>`).join('')}</div>
    </div>`).join('')}
    <button type="button" class="ghost-btn mf-clear">clear all</button>`;
  pop.addEventListener('change', (e) => {
    const cb = e.target;
    if (cb.dataset?.group) toggleMediumGroup(cb.dataset.group, cb.checked);
    else if (cb.dataset?.item) toggleMediumItem(cb.dataset.item, cb.checked);
    else return;
    paintMediumUi();
    persistMediumSel();
    renderExplore();
  });
  pop.querySelector('.mf-clear').addEventListener('click', () => clearMediumSel());
}

// Device always; account too when signed in, debounced so a run of ticks is one
// write. The server merges it under prefs.explore, beside the buyer preferences.
function persistMediumSel() {
  const data = { groups: [...mediumSel.groups], items: [...mediumSel.items] };
  try { localStorage.setItem('ajw_mediums', JSON.stringify(data)); } catch { /* private mode */ }
  if (!account || account.demo) return;
  clearTimeout(persistMediumSel._t);
  persistMediumSel._t = setTimeout(() => {
    fetch('/api/profile', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ section: 'explore', mediums: data }),
    }).catch(() => { /* the device copy still holds */ });
  }, 600);
}

// Validated against the taxonomy, so a stale save cannot tick boxes that no
// longer exist.
function adoptMediumSel(data) {
  if (!data) return false;
  mediumSel.groups.clear();
  mediumSel.items.clear();
  for (const gl of (Array.isArray(data.groups) ? data.groups : [])) {
    if (MEDIUM_GROUPS.some((g) => g.label === gl)) mediumSel.groups.add(gl);
  }
  for (const it of (Array.isArray(data.items) ? data.items : [])) {
    if (MEDIUM_GROUPS.some((g) => g.items.includes(it))) toggleMediumItem(it, true);
  }
  paintMediumUi();
  return true;
}

// The Explore search: a query plus a scope. 'art' searches the grid, 'artists'
// searches people (the grid becomes artist cards), 'saves' searches only what
// this person has hearted.
let exploreQ = '';
let exploreScope = 'art';
let artistsDirCache = null;

// A tag someone clicked on, filtering Explore until they clear it. This is what
// makes the tags an artist types worth typing: they are a way in, not decoration.
let exploreTag = '';
const itemText = (it) => `${it.medium} ${it.styles.join(' ')} ${(it.tags ?? []).join(' ')}`;

// Search RANKS rather than merely filters. A query is a question about which
// pieces are most relevant, and returning the matches in feed order buries the
// answer among things that merely mention the word somewhere. It also used to
// miss descriptions entirely, because the haystack was title + artist + medium,
// styles and tags: a piece whose description is the only place it says
// "wheatfield" could not be found by searching for one.
//
// Every token must land somewhere (AND, not OR), so a second word narrows
// rather than widens, which is what people expect of a search box. The score is
// the best field each token reaches, so "van gogh wheat" puts a Van Gogh titled
// Wheatfield above a landscape merely tagged wheat.
const searchTokens = (q) => q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);

function searchScore(it, tokens) {
  if (!tokens.length) return 0;
  const title = String(it.title || '').toLowerCase();
  const artist = String(it.artistName || '').toLowerCase();
  const meta = itemText(it).toLowerCase();
  const desc = String(it.description || '').toLowerCase();
  let total = 0;
  for (const t of tokens) {
    let best = 0;
    if (title.startsWith(t)) best = 10;
    else if (title.includes(t)) best = 7;
    if (artist.startsWith(t)) best = Math.max(best, 8);
    else if (artist.includes(t)) best = Math.max(best, 6);
    if (meta.includes(t)) best = Math.max(best, 3);
    if (desc.includes(t)) best = Math.max(best, 1);
    if (!best) return -1;                 // this token is nowhere: not a match
    total += best;
  }
  return total;
}
const hasTag = (it, tag) => (it.tags ?? []).some((t) => t.toLowerCase() === tag.toLowerCase());

// Explore shows what it is filtered by, and how to stop.
function setExploreTag(tag) {
  exploreTag = tag || '';
  const bar = $('explore-tagchip');
  if (bar) {
    bar.hidden = !exploreTag;
    bar.querySelector('span').textContent = exploreTag;
  }
  renderExplore();
}

// Provenance of an explore item, used for the badge and for pulling seeded
// content later. 'artist' is a real upload; everything else is placeholder
// inventory we shipped to make the grid look alive before artists arrived.
function provenanceOf(it) {
  if (it.kind === 'listing') return it.listing?.provenance || 'artist';
  if (it.kind === 'met') return 'met';
  if (it.kind === 'photo') return 'stock';
  return 'demo';
}

const PROV_LABEL = { met: 'museum', demo: 'demo', stock: 'stock photo' };

function exploreItems() {
  const items = [
    ...liveArtworks.map(listingItem),
    ...state.catalog.map(metItem),
    // Unsplash/Pexels photographs were shown as artworks for sale under the
    // photographer's name at invented prices. They are kept out of Explore
    // rather than relabelled, because that framing was the misleading part.
    ...(SHOW_STOCK_PHOTOS ? galleryForExplore().map(photoItem) : []),
  ];
  // Signed out, Explore is a plain wall of the newest work: no feed choice,
  // no filters. The controls are hidden (renderExplore), and ignoring their
  // state here is what makes that honest — a filter set while signed in, or a
  // stale exploreFeed like 'picks', must not silently shape the grid after
  // sign-out.
  if (!account) return items;

  const price = $('explore-price').value;
  const qTokens = searchTokens(exploreQ);
  let out = items.filter((it) => {
    if (!mediumSelMatches(itemText(it))) return false;
    if (exploreTag && !hasTag(it, exploreTag)) return false;
    if (exploreScope === 'saves' && !likedSet.has(it.id)) return false;
    if (qTokens.length && searchScore(it, qTokens) < 0) return false;
    if (price) {
      const [lo, hi] = price.split('-').map(Number);
      const p = (it.priceCents ?? 0) / 100;
      if (p < lo || p > hi) return false;
    }
    return true;
  });
  // Relevance outranks the feed's own order: someone who has typed a query is
  // asking a question, and "newest first" is no longer the answer to it.
  if (qTokens.length) {
    return out
      .map((it) => ({ it, s: searchScore(it, qTokens) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.it);
  }
  if (exploreFeed === 'picks') {
    // Chronological, newest first, and only what they actually chose. Server
    // history for signed-in visitors; this session's picks otherwise.
    const order = new Map((tasteState.pickIds ?? []).map((id, i) => [String(id), i]));
    out = out.filter((it) => order.has(String(it.id)))
      .sort((a, b) => order.get(String(a.id)) - order.get(String(b.id)));
    return out;   // no For You re-ranking and no photo interleaving over a personal list
  }
  if (exploreFeed === 'foryou' && tasteState.features.styles) {
    const liked = new Set(tasteState.features.styles);
    out = out.map((it) => ({
      it, s: it.styles.reduce((n, st) => n + (liked.has(st) ? 1 : 0), 0)
        + (likedSet.has(it.id) ? 0.5 : 0),
    })).sort((a, b) => b.s - a.s).map((x) => x.it);
  } else if (exploreFeed === 'new') {
    // listings (already newest-first) lead, then classics
  }
  // mix the photography evenly through the artwork so it's not clumped together
  const ph = out.filter((it) => it.kind === 'photo');
  if (ph.length && ph.length < out.length) {
    const rest = out.filter((it) => it.kind !== 'photo');
    const gap = Math.max(2, Math.round(rest.length / (ph.length + 1)));
    const mixed = [];
    let pi = 0;
    for (let i = 0; i < rest.length; i++) {
      mixed.push(rest[i]);
      if ((i + 1) % gap === 0 && pi < ph.length) mixed.push(ph[pi++]);
    }
    while (pi < ph.length) mixed.push(ph[pi++]);
    out = mixed;
  }
  return out;
}

// Searching for people rather than pieces: the grid becomes artist cards,
// filtered by whatever the query matches — name, place, tags, identity, bio.
async function renderArtistResults(grid) {
  if (!artistsDirCache) {
    try { artistsDirCache = (await (await fetch('/api/artists')).json()).artists ?? []; }
    catch { artistsDirCache = []; }
  }
  const q = exploreQ.toLowerCase();
  const hay = (c) => `${c.name} ${c.fullName || ''} ${c.location || ''} ${c.bio || ''} ${
    (c.tags ?? []).join(' ')} ${(c.identity ?? []).join(' ')}`.toLowerCase();
  const hits = q ? artistsDirCache.filter((c) => hay(c).includes(q)) : artistsDirCache;
  grid.replaceChildren();
  grid.appendChild(Object.assign(document.createElement('div'), { id: 'artist-results' }));
  pagedGrid($('artist-results'), hits, (c) => artistCardEl(c, false, !!account && !account.demo),
    { size: 9, gridClass: 'artist-grid', empty: q ? `no artists match “${esc(exploreQ)}”` : 'no artists yet' });
}

function renderExplore() {
  const grid = $('gallery-grid');
  // The whole control bar — feed tabs, medium filter, tag chip, price — is a
  // signed-in feature. Signed out there is nothing to press.
  const bar = $('explore-bar');
  if (bar) bar.hidden = !account;
  if (exploreScope === 'artists') { renderArtistResults(grid); return; }
  const items = exploreItems();
  // An empty grid under "Tastemaker picks" reads as a broken filter rather than
  // an empty history, so say which it is.
  if (exploreFeed === 'picks' && !items.length) {
    grid.replaceChildren();
    grid.innerHTML = `<p class="picks-empty">No picks yet. Open
      <button type="button" class="picks-go">Tastemaker</button> and choose a few pieces.
      Whatever you pick shows up here, newest first.</p>`;
    grid.querySelector('.picks-go')?.addEventListener('click', () => switchTab('taste'));
    return;
  }
  grid.replaceChildren(...items.map((it, _i) => {
    const fig = document.createElement('figure');
    fig.className = 'gallery-item';
    fig.innerHTML = `
      ${artImgTag(it.image, it.title, it, _i)}
      ${it.kind === 'listing' ? '<span class="orig-badge">original</span>' : ''}
      ${PROV_LABEL[provenanceOf(it)]
        ? `<span class="prov-badge ${provenanceOf(it)}">${PROV_LABEL[provenanceOf(it)]}</span>`
        : ''}
      <figcaption>
        <strong>${esc(it.title)}</strong>
        ${account
    ? `<span>${esc(it.artistName)} · ${artPrice(it)}</span>`
    : '<span class="cap-join">create an account to see the artist</span>'}
      </figcaption>`;
    fig.appendChild(heartBtn(it.id));
    const img = fig.querySelector('img');
    const reveal = () => img.classList.add('loaded');
    if (img.complete && img.naturalWidth) reveal();
    else { img.addEventListener('load', reveal, { once: true }); img.addEventListener('error', reveal, { once: true }); }
    fig.addEventListener('click', () => openArtPop(it));
    return fig;
  }));
}

// The city the artist already told us about, offered at the top of the
// ships-from list: it is the answer for almost every listing they will make.
function homeCities() {
  const own = String(account?.city || '').split(',')[0].trim();
  return own ? [own] : [];
}

// --- artwork detail -------------------------------------------------------------

function openArtPop(it) {
  // Signed out, a piece opens as a preview: the image, its title, and the way
  // in. The artist, price, story, similar works and notes are what an account
  // is for — Sasen's call: the grid is the teaser, the rest is membership.
  if (!account && !String(it.id).startsWith('demo-')) {
    // Sasen's ruling on the signed-out view: title, description and medium
    // only — no artist, no price, no size. Comments and likes stay VISIBLE
    // (the conversation is the gallery's atmosphere); writing one, and
    // everything else, is what the account is for.
    const desc = it.listing?.description || '';
    const medium = it.medium || it.listing?.medium || '';
    const likes = Number(it.listing?.likeCount ?? 0);
    $('art-pop-body').innerHTML = `
      <div class="art-main"><img src="${esc(it.image)}" alt="${esc(it.title)}"></div>
      <div class="art-info art-preview">
        <h2>${esc(it.title)}</h2>
        ${medium ? `<p class="art-facts">${esc(medium)}</p>` : ''}
        ${desc ? `<p class="art-desc">${esc(desc)}</p>` : ''}
        ${likes ? `<p class="art-facts">♥ ${likes}</p>` : ''}
        <p class="art-join-lede">The artist and the price are for members.
          Joining is free.</p>
        <div class="art-actions">
          <button type="button" class="btn small solid" id="art-join">create an account</button>
        </div>
        <p class="art-join-note">Already have one?
          <button type="button" class="linkish" id="art-join-signin">sign in</button></p>
        <p class="art-report-out"><a href="/faq#reporting">Is this your work? Report it</a></p>
        <section class="art-talk" id="art-talk"></section>
      </div>`;
    $('art-pop').hidden = false;
    document.body.classList.add('modal-open');
    const toAuth = () => { closeArtPop(); openAuthPop(); };
    $('art-join').addEventListener('click', toAuth);
    $('art-join-signin').addEventListener('click', toAuth);
    mountComments(it.id); // read-only thread; its composer line offers sign-in
    return;
  }

  const a = it.listing;
  const notForSale = it.kind === 'photo' || String(it.id).startsWith('demo-');
  const dims = it.widthCm ? fmtDims(it.widthCm, it.heightCm) : '';
  const facts = a ? [
    dims, a.medium, a.year,
    a.workType === 'original' ? 'one-of-one original'
      : a.workType === 'edition' ? `edition: ${a.editionInfo || 'limited'}` : 'print',
    a.framed === 'framed' ? 'arrives framed'
      : a.framed === 'framing_optional' ? 'framing optional' : 'unframed',
  ].filter(Boolean) : [dims, it.medium].filter(Boolean);
  const mine = new Set((it.tags ?? []).map((t) => t.toLowerCase()));
  const similar = exploreItems()
    .filter((o) => o.id !== it.id && (o.styles.some((s) => it.styles.includes(s))
      || (o.tags ?? []).some((t) => mine.has(t.toLowerCase()))))
    .slice(0, 4);
  // Every photo the artist attached, not just the cover, so the main image
  // pages through them. Met pieces and photographs have exactly one.
  const shots = (a?.photos?.length
    ? a.photos.map((ph) => ({ thumb: ph.thumbUrl || ph.url, full: ph.url, role: ph.role || '' }))
    : [{ thumb: it.image, full: it.image, role: '' }]).filter((sh) => sh.full);
  $('art-pop-body').innerHTML = `
    <div class="art-main">
      <div class="art-stage">
        ${shots.length > 1 ? '<button type="button" class="art-nav art-prev" aria-label="previous photo">‹</button>' : ''}
        <img class="art-zoom" src="${esc(it.image)}" alt="${esc(it.title)}"
          title="${shots.length > 1 ? 'view all photos' : 'view full size'}">
        ${shots.length > 1 ? '<button type="button" class="art-nav art-next" aria-label="next photo">›</button>' : ''}
        ${shots.length > 1 ? `<span class="art-count">${shots.length} photos</span>` : ''}
      </div>
      ${shots.length > 1 ? `<div class="work-thumbs art-thumbs">${shots.map((sh, i) => `
        <button type="button" class="work-thumb${i === 0 ? ' on' : ''}" data-i="${i}"
          title="${esc(PHOTO_ROLE[sh.role] || sh.role || `photo ${i + 1}`)}">
          <img src="${esc(sh.thumb || sh.full)}" alt="" loading="lazy">
        </button>`).join('')}</div>` : ''}
    </div>
    <div class="art-info">
      <h2>${esc(it.title)}</h2>
      <p class="art-artist">${a
        ? `<a href="#" id="art-artist-link">${esc(it.artistName)}</a>`
        : it.kind === 'photo' ? `${esc(it.artistName)} · photograph`
          : `${esc(it.artistName)} · Met open access`}</p>
      <p class="art-price">${artPrice(it)}</p>
      ${notForSale ? '<p style="display:inline-block;background:#efeae0;color:#8a7a55;font-size:.8rem;padding:3px 9px;border-radius:5px;margin:.1rem 0 .3rem">Demo only, not for sale</p>' : ''}
      <p class="art-facts">${facts.map(esc).join(' · ')}</p>
      ${a?.description ? `<p class="art-desc">${esc(a.description)}</p>` : ''}
      ${a ? `<p class="art-ship">ships from ${esc(a.shipFrom || 'the artist')}${a.leadTime ? ` · ${esc(a.leadTime)}` : ''} · ${a.shipsTo === 'us_ca' ? 'ships to US & Canada' : 'US shipping only'}</p>` : ''}
      ${a?.humanMade ? '<p class="art-human">✓ confirmed original, human-made work</p>' : ''}
      ${(it.tags ?? []).length ? `<div class="art-tags">${(it.tags ?? [])
    .map((t) => `<button type="button" class="art-tag" data-tag="${esc(t)}">${esc(t)}</button>`)
    .join('')}</div>` : ''}
      <div class="art-actions">
        <button type="button" class="btn small" id="art-save">${likedSet.has(it.id) ? '♥ saved' : '♡ save'}</button>
        <button type="button" class="btn small" id="art-room">see it in my room</button>
        ${a && !notForSale ? '<button type="button" class="btn small solid go" id="art-buy">buy</button>' : ''}
      </div>
      <p class="art-notice" id="art-notice"></p>
      ${a && it.artistId && !String(it.id).startsWith('demo-') ? '<p class="art-report"><button type="button" id="art-report">report this seller</button></p>' : ''}
      ${similar.length ? `<p class="art-sim-head">similar works</p>
        <div class="art-similar">${similar.map((s, i) =>
    `<img data-i="${i}" src="${esc(s.image)}" alt="${esc(s.title)}">`).join('')}</div>` : ''}
      <section class="art-talk" id="art-talk"></section>
    </div>`;
  $('art-pop').hidden = false;
  document.body.classList.add('modal-open');
  // The hero pages in place — arrows, thumb rail, a swipe on touch — and a
  // click expands to the full-size viewer at the photo you are on.
  let shotAt = 0;
  const setShot = (i) => {
    shotAt = (i + shots.length) % shots.length;
    const hero = $('art-pop-body').querySelector('.art-zoom');
    if (hero) hero.src = shots[shotAt].full || shots[shotAt].thumb;
    $('art-pop-body').querySelectorAll('.art-thumbs .work-thumb')
      .forEach((t) => t.classList.toggle('on', Number(t.dataset.i) === shotAt));
  };
  $('art-pop-body').querySelector('.art-zoom')?.addEventListener('click',
    () => openPhotoView(shots, shotAt));
  $('art-pop-body').querySelector('.art-prev')?.addEventListener('click', () => setShot(shotAt - 1));
  $('art-pop-body').querySelector('.art-next')?.addEventListener('click', () => setShot(shotAt + 1));
  $('art-pop-body').querySelectorAll('.art-thumbs .work-thumb').forEach((t) =>
    t.addEventListener('click', () => setShot(Number(t.dataset.i))));
  {
    const stage = $('art-pop-body').querySelector('.art-stage');
    let tx = null;
    stage?.addEventListener('touchstart', (e) => { tx = e.touches[0].clientX; }, { passive: true });
    stage?.addEventListener('touchend', (e) => {
      if (tx == null) return;
      const dx = e.changedTouches[0].clientX - tx;
      tx = null;
      if (Math.abs(dx) > 40 && shots.length > 1) setShot(shotAt + (dx < 0 ? 1 : -1));
    }, { passive: true });
  }
  $('art-save').addEventListener('click', async () => {
    await toggleLike(it.id, null);
    $('art-save').textContent = likedSet.has(it.id) ? '♥ saved' : '♡ save';
  });
  $('art-room').addEventListener('click', () => {
    closeArtPop();
    seeInRoom(it);
  });
  // Buy: a small pre-checkout panel first, so the buyer sees the shipping cost
  // for THEIR destination before Stripe. Destination is inferred from the
  // profile country (Canada matches, everything else is US) with a one-tap
  // switch — the address form at Stripe is then locked to that country.
  const money = (c) => `$${(c / 100).toLocaleString('en-US')}`;
  const renderBuyPanel = (dest) => {
    const both = a?.shipsTo === 'us_ca';
    if (dest === 'CA' && !both) {
      $('art-notice').innerHTML = 'This piece doesn’t ship to Canada. '
        + '<button type="button" class="linkish" id="buy-us-instead">Ship to a US address instead</button>';
      $('buy-us-instead').addEventListener('click', () => renderBuyPanel('US'));
      return;
    }
    const shipCents = dest === 'CA' ? a?.shipCaCents : a?.shipUsCents;
    const shipLine = shipCents != null
      ? `${money(shipCents)} shipping to ${dest === 'CA' ? 'Canada' : 'the US'}`
      : `shipping to ${dest === 'CA' ? 'Canada' : 'the US'} calculated at checkout`;
    const total = shipCents != null && it.priceCents != null
      ? ` · total ${money(it.priceCents + shipCents)}` : '';
    $('art-notice').innerHTML = `${esc(shipLine)}${esc(total)} `
      + '<button type="button" class="btn small solid go" id="buy-go">continue</button>'
      + (both ? ` <button type="button" class="linkish" id="buy-swap">${dest === 'CA'
        ? 'shipping to the US instead?' : 'shipping to Canada instead?'}</button>` : '');
    $('buy-swap')?.addEventListener('click', () => renderBuyPanel(dest === 'CA' ? 'US' : 'CA'));
    $('buy-go').addEventListener('click', async () => {
      $('buy-go').disabled = true;
      $('art-notice').textContent = 'taking you to secure checkout…';
      const r = await fetch('/api/checkout', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ artworkId: it.id, shipCountry: dest }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.url) { window.location = d.url; return; } // Stripe-hosted Checkout
      $('art-notice').textContent = d.message || d.error || 'checkout unavailable';
    });
  };
  $('art-buy')?.addEventListener('click', () => {
    if (!account) { closeArtPop(); openAuthPop(); return; }
    renderBuyPanel(/^ca(nada)?\b/i.test(account.country || '') ? 'CA' : 'US');
  });
  document.querySelectorAll('.art-tag').forEach((btn) => btn.addEventListener('click', () => {
    closeArtPop();
    switchTab('gallery');
    clearMediumSel({ silent: true });
    persistMediumSel();
    setExploreTag(btn.dataset.tag);
  }));
  $('art-report')?.addEventListener('click', () => {
    closeArtPop();
    openReportPop(it.artistId, it.artistName);
  });
  $('art-artist-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    closeArtPop();
    openArtistView(it.artistId);
  });
  document.querySelectorAll('.art-similar img').forEach((img) =>
    img.addEventListener('click', () => openArtPop(similar[Number(img.dataset.i)])));
  mountComments(it.id);
}

function closeArtPop() {
  $('art-pop').hidden = true;
  document.body.classList.remove('modal-open');
}

// --- comments -------------------------------------------------------------------
// Public notes under a piece. One level of replies, and an artist can be
// referenced with @, which links to their page. Contact details are refused by
// contact-filter.js: here for instant feedback, again in the Worker for real.

const talk = {
  workId: null,
  items: [],
  replyTo: null,
  known: new Map(),   // display name (lower) -> artist id, for resolving @ on submit
};

const talkAvatar = (a) => (a.avatar
  ? `<img class="talk-av" src="${esc(a.avatar)}" alt="">`
  : `<span class="talk-av blank">${esc((a.name || '?').trim().charAt(0).toUpperCase())}</span>`);

// Escape first, then link the mentions, so a name can never smuggle in markup.
function talkBody(c) {
  let html = esc(c.body);
  for (const m of [...c.mentions].sort((a, b) => b.name.length - a.name.length)) {
    html = html.split(`@${esc(m.name)}`).join(
      `<a class="talk-at" data-artist="${esc(m.id)}">@${esc(m.name)}</a>`);
  }
  return html.replace(/\n/g, '<br>');
}

function talkItem(c) {
  const li = document.createElement('li');
  li.className = 'talk-item';
  li.dataset.id = c.id;
  li.innerHTML = `
    ${talkAvatar(c.author)}
    <div class="talk-col">
      <p class="talk-meta"><b>${esc(c.author.name)}</b>${c.author.isAdmin
        ? '<span class="talk-tag admin">admin</span>'
        : c.author.isArtist ? '<span class="talk-tag">artist</span>' : ''
}<span>${anWhen(c.at)}</span></p>
      <p class="talk-text">${talkBody(c)}</p>
    </div>
    <span class="talk-tools">
      <button type="button" class="talk-like${c.likedByMe ? ' on' : ''}" data-act="like"
        aria-pressed="${c.likedByMe ? 'true' : 'false'}"
        title="${c.likedByMe ? 'unlike this note' : 'like this note'}">
        <span class="tl-heart" aria-hidden="true">${c.likedByMe ? '♥' : '♡'}</span>
        <span class="tl-n">${c.likes || ''}</span>
      </button>
      ${account && !account.demo ? '<button type="button" data-act="reply">reply</button>' : ''}
      ${c.canRemove ? '<button type="button" data-act="remove">remove</button>' : ''}
    </span>`;
  for (const a of li.querySelectorAll('.talk-at')) {
    a.addEventListener('click', () => { closeArtPop(); openArtistView(a.dataset.artist); });
  }
  li.querySelector('[data-act="reply"]')?.addEventListener('click', () => startReply(c));
  li.querySelector('[data-act="remove"]')?.addEventListener('click', () => removeComment(c));
  li.querySelector('[data-act="like"]')?.addEventListener('click', () => likeComment(c));
  return li;
}

// Optimistic: the heart fills on the tap and the server's count replaces the
// guess when it answers. A failure puts it back rather than leaving a lie.
async function likeComment(c) {
  if (!account || account.demo) { openAuthPop(); return; }
  const was = { liked: !!c.likedByMe, likes: c.likes || 0 };
  c.likedByMe = !was.liked;
  c.likes = Math.max(0, was.likes + (c.likedByMe ? 1 : -1));
  renderTalk();
  try {
    const r = await fetch('/api/comments', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'like', id: c.id, liked: c.likedByMe }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'that didn’t work');
    c.likedByMe = !!d.liked;
    c.likes = d.likes ?? c.likes;
  } catch (e) {
    c.likedByMe = was.liked;
    c.likes = was.likes;
    showFlash(e.message || 'could not save that');
  }
  renderTalk();
}

function renderTalk() {
  const list = $('talk-list');
  if (!list) return;
  const top = talk.items.filter((c) => !c.parentId);
  const kids = (id) => talk.items.filter((c) => c.parentId === id);
  list.replaceChildren(...top.flatMap((c) => {
    const rows = [talkItem(c)];
    for (const r of kids(c.id)) {
      const li = talkItem(r);
      li.classList.add('reply');
      rows.push(li);
    }
    return rows;
  }));
  const count = $('talk-count');
  count.textContent = talk.failed
    ? 'could not load the notes'
    : talk.items.length
      ? `${talk.items.length} ${talk.items.length === 1 ? 'note' : 'notes'}`
      : '';
  count.classList.toggle('failed', !!talk.failed);
}

function startReply(c) {
  talk.replyTo = c.parentId || c.id;
  const box = $('talk-input');
  // Referencing the artist is what makes a reply findable from their page, so
  // the @ goes in for you. Buyers thread the same way, they just do not link.
  if (c.author.isArtist) {
    talk.known.set(c.author.name.toLowerCase(), c.author.id);
    if (!box.value.toLowerCase().includes(`@${c.author.name.toLowerCase()}`)) {
      box.value = `@${c.author.name} ${box.value}`.trimEnd() + ' ';
    }
  }
  $('talk-replying').innerHTML = `replying to ${esc(c.author.name)} <button type="button">cancel</button>`;
  $('talk-replying').hidden = false;
  $('talk-replying').querySelector('button').addEventListener('click', cancelReply);
  box.focus();
  onTalkInput();
}

function cancelReply() {
  talk.replyTo = null;
  $('talk-replying').hidden = true;
}

async function removeComment(c) {
  const mine = account && c.author.id === account.id;
  if (!mine && !confirm(`Remove this comment by ${c.author.name}?`)) return;
  const r = await fetch(`/api/comments?id=${encodeURIComponent(c.id)}`, { method: 'DELETE' });
  const d = await r.json().catch(() => ({}));
  if (d.comments) { talk.items = d.comments; renderTalk(); }
}

// Grow the box with the text, and say why a comment will not post before the
// person has finished writing it.
function onTalkInput() {
  const box = $('talk-input');
  const note = $('talk-note');
  box.style.height = 'auto';
  box.style.height = `${Math.min(box.scrollHeight, 220)}px`;
  const has = box.value.trim().length > 0;
  $('talk-foot').hidden = !has;
  if (!has) { note.textContent = ''; $('talk-post').disabled = true; return; }
  const verdict = checkComment(box.value);
  note.textContent = verdict.ok ? '' : verdict.message;
  $('talk-post').disabled = !verdict.ok;
  mentionPicker();
}

// --- @ picker ---
let mentionTimer = null;
const MENTION_RE = /@([\p{L}\p{N}'’-]*(?: [\p{L}\p{N}'’-]*)?)$/u;

function mentionPicker() {
  const box = $('talk-input');
  const menu = $('talk-mentions');
  const m = MENTION_RE.exec(box.value.slice(0, box.selectionStart ?? box.value.length));
  if (!m) { menu.hidden = true; return; }
  clearTimeout(mentionTimer);
  mentionTimer = setTimeout(async () => {
    let artists = [];
    try {
      artists = (await (await fetch(`/api/artists?q=${encodeURIComponent(m[1])}`)).json()).artists ?? [];
    } catch { /* offline: no picker, typing still works */ }
    if (!artists.length) { menu.hidden = true; return; }
    menu.replaceChildren(...artists.map((a) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = `${talkAvatar(a)}<span>${esc(a.name)}</span>`;
      b.addEventListener('click', () => pickMention(a, m));
      return b;
    }));
    menu.hidden = false;
  }, 140);
}

function pickMention(artist, match) {
  const box = $('talk-input');
  const caret = box.selectionStart ?? box.value.length;
  const before = box.value.slice(0, caret);
  talk.known.set(artist.name.toLowerCase(), artist.id);
  box.value = `${before.slice(0, before.length - match[0].length)}@${artist.name} ${box.value.slice(caret)}`;
  const pos = caret - match[0].length + artist.name.length + 2;
  box.focus();
  box.setSelectionRange(pos, pos);
  $('talk-mentions').hidden = true;
  onTalkInput();
}

async function postComment() {
  const box = $('talk-input');
  const verdict = checkComment(box.value);
  if (!verdict.ok) { $('talk-note').textContent = verdict.message; return; }
  const lower = verdict.text.toLowerCase();
  const mentions = [...talk.known.entries()]
    .filter(([name]) => lower.includes(`@${name}`)).map(([, id]) => id);

  $('talk-post').disabled = true;
  const r = await fetch('/api/comments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workId: talk.workId, body: verdict.text, parentId: talk.replyTo, mentions }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { $('talk-note').textContent = d.error || 'could not post that'; return; }
  talk.items = d.comments ?? talk.items;
  box.value = '';
  cancelReply();
  onTalkInput();
  renderTalk();
}

// hostId lets the Studio's own detail view show the same thread as Explore.
// Only one is ever mounted: the inner ids (talk-list, talk-input, ...) are
// created by this function, so leaving a stale copy in the other container
// would put duplicates in the document and $() would find the wrong one.
async function mountComments(workId, hostId = 'art-talk') {
  talk.workId = workId;
  talk.items = [];
  talk.failed = false;
  talk.replyTo = null;
  talk.known.clear();
  for (const el of document.querySelectorAll('.art-talk')) {
    if (el.id !== hostId) el.replaceChildren();
  }
  const host = $(hostId);
  if (!host) return;
  const signedIn = account && !account.demo;
  host.innerHTML = `
    <p class="talk-head"><span id="talk-count"></span></p>
    <ul class="talk-list" id="talk-list"></ul>
    ${signedIn ? `
      <div class="talk-new">
        <p class="talk-replying" id="talk-replying" hidden></p>
        <textarea id="talk-input" rows="1" maxlength="${MAX_COMMENT}"
          placeholder="add a note"></textarea>
        <div class="talk-menu" id="talk-mentions" hidden></div>
        <div class="talk-foot" id="talk-foot" hidden>
          <span class="talk-note" id="talk-note"></span>
          <button type="button" class="btn small" id="talk-post" disabled>post</button>
        </div>
      </div>`
    : `<p class="talk-signin"><button type="button" id="talk-signin">sign in</button> to leave a note</p>`}`;

  if (signedIn) {
    const box = $('talk-input');
    box.addEventListener('input', onTalkInput);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { $('talk-mentions').hidden = true; }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); postComment(); }
    });
    $('talk-post').addEventListener('click', postComment);
  } else {
    $('talk-signin')?.addEventListener('click', () => { closeArtPop(); openAuthPop(); });
  }

  // "No notes yet" and "we could not load the notes" are different sentences and
  // this used to say the first for both. Worse, a 500 did not even throw: the
  // API answers errors in JSON, so `d.comments ?? []` read a failure as an empty
  // thread. A twenty-comment thread and a broken endpoint looked identical.
  let failed = false;
  try {
    const r = await fetch(`/api/comments?work=${encodeURIComponent(workId)}`);
    if (talk.workId !== workId) return;   // they clicked through to another piece
    const d = r.ok ? await r.json() : null;
    if (Array.isArray(d?.comments)) talk.items = d.comments;
    else failed = true;
  } catch {
    // A dropped connection is the one case where silence is honest: an empty
    // list reads as "nothing here yet", the composer still works, and a banner
    // about the network is noise. Everything else is a real failure and saying
    // "no notes yet" would be a lie.
    failed = navigator.onLine !== false;
  }
  if (talk.workId !== workId) return;
  talk.failed = failed;
  renderTalk();
}

function seeInRoom(it) {
  switchTab('match');
  if (!state.room || !state.calib || !state.target) {
    setHint('upload a room, set the scale, and mark a spot, then pick this piece from the matches');
    return;
  }
  const entry = it.entry ?? {
    meta: {
      id: it.id, title: it.title, artist: it.artistName, date: it.listing?.year ?? '',
      price: (it.priceCents ?? 0) / 100, image: it.image,
      widthCm: it.widthCm, heightCm: it.heightCm, source: '#',
    },
    img: null,
    profile: null,
  };
  placePiece(entry);
}

// --- public artist page -----------------------------------------------------------

// One tap copies the room's shareable address. The link has existed since
// rooms got URLs, but nothing surfaced it — an artist should not need to
// understand query params to share their own page. Quiet icon, transient
// "copied" confirmation, and a prompt() fallback for browsers that refuse the
// clipboard API (it degrades to showing the URL to copy by hand).
const SHARE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<circle cx="6" cy="12" r="2.6"/><circle cx="17.5" cy="5.5" r="2.6"/><circle cx="17.5" cy="18.5" r="2.6"/>'
  + '<path d="M8.4 10.8 15.1 6.9M8.4 13.2l6.7 3.9"/></svg>';

function roomShareUrl(artistId) {
  return `${location.origin}/app?tab=artist&artist=${encodeURIComponent(artistId)}`;
}

async function copyRoomLink(artistId, btn) {
  const url = roomShareUrl(artistId);
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; }
  catch { /* clipboard refused: fall through */ }
  if (!ok) {
    try { window.prompt('Copy your page link:', url); ok = true; }
    catch { /* nothing left to try */ }
  }
  if (ok && btn) {
    btn.classList.add('copied');
    const label = btn.querySelector('.share-label');
    const prev = label ? label.textContent : '';
    if (label) label.textContent = 'link copied';
    setTimeout(() => { btn.classList.remove('copied'); if (label) label.textContent = prev; }, 1600);
  }
}

// Hang an ornate frame on a DOM image, the same way the Match workspace does
// (border-image from the atlas the canvas renderer builds). The border width
// scales with the rendered piece and the atlas arrives async, so both sides
// are wired: cached atlas applies now, a fresh build applies on ready.
const frameName = (id) => ORNATE_BY_ID[id]?.name
  || WOOD_POOL.find((w) => w.id === id)?.name || 'no frame';

function ornateBorder(img, frameId, { minPx = 16, maxPx = 44, onReady = null } = {}) {
  // onReady fires once, when the border-image is actually painted (or when
  // there is nothing to paint) — the storefront holds each piece invisible
  // until then, so image and frame arrive as one thing instead of the image
  // landing bare and jumping when the frame shows up a beat later.
  let told = false;
  const ready = () => { if (!told) { told = true; onReady?.(); } };
  // wood mouldings render synchronously; the golds build an atlas per aspect
  if (frameId && frameId.startsWith('wood-')) {
    const atlas = woodAtlas(frameId);
    if (!atlas) { img.style.border = ''; img.style.borderImage = ''; ready(); return; }
    const paint = () => {
      const w = img.getBoundingClientRect().width || img.naturalWidth || 600;
      const px = Math.round(Math.min(maxPx, Math.max(minPx, w * 0.045)));
      img.style.border = `${px}px solid transparent`;
      img.style.borderImage = `url(${atlas.url}) ${atlas.band} stretch`;
      img.style.borderRadius = '0';
      ready();
    };
    if (img.complete && img.naturalWidth) paint();
    else img.addEventListener('load', paint, { once: true });
    return;
  }
  const cfg = ORNATE_BY_ID[frameId];
  if (!cfg) { img.style.border = ''; img.style.borderImage = ''; ready(); return; }
  const apply = (atlas) => {
    if (!atlas) return;
    atlas.url ??= atlas.canvas.toDataURL('image/png');
    const w = img.getBoundingClientRect().width || img.naturalWidth || 600;
    const px = Math.round(Math.min(maxPx, Math.max(minPx, w * 0.055)));
    img.style.border = `${px}px solid transparent`;
    img.style.borderImage = `url(${atlas.url}) ${atlas.band} stretch`;
    img.style.borderRadius = '0';
    ready();
  };
  const go = () => {
    const aspect = (img.naturalWidth || 3) / (img.naturalHeight || 4);
    apply(getAtlas(frameId, cfg.defaultTone, aspect, apply));
  };
  if (img.complete && img.naturalWidth) go();
  else img.addEventListener('load', go, { once: true });
}

// Three explicit viewers, per the seam map: the DEMO (Vincent — no follow, no
// report, museum captions), the OWNER (manage/view-as-visitor, no follow or
// report on their own page), and the VISITOR (everyone else, and the owner when
// they ask to see the page as one). asVisitor renders the owner as a visitor;
// arrive:false keeps the curtain from replaying on such re-renders.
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
const ROOM_NARROW = '(max-width: 720px)';
function activeCrop(studio) {
  const c = studio?.bannerCrop || {};
  const narrow = window.matchMedia(ROOM_NARROW).matches;
  const pick = (narrow && c.m) ? c.m : c.d;
  return {
    x: Number(pick?.x) || 0,
    y: Number(pick?.y) || 0,
    z: Math.min(3, Math.max(1, Number(pick?.z) || 1)),
  };
}
// The pannable range is (z - 1) / 2 of the frame in each direction, because
// translate is applied before scale and so is not multiplied by it. Past that
// the frame would show its own background down one edge.
function clampCrop(crop) {
  const z = Math.min(3, Math.max(1, Number(crop?.z) || 1));
  const lim = ((z - 1) / 2) * 100;
  const at = (v) => Math.max(-lim, Math.min(lim, Number(v) || 0));
  return { x: at(crop?.x), y: at(crop?.y), z };
}
function applyCrop(img, crop) {
  if (!img) return;
  const c = clampCrop(crop);
  img.style.setProperty('--bx', `${c.x.toFixed(3)}%`);
  img.style.setProperty('--by', `${c.y.toFixed(3)}%`);
  img.style.setProperty('--bz', c.z.toFixed(4));
}

function tintChrome(wall, bannerImg, choice, crop) {
  // the artist's word is final; 'auto' (and anything unrecognised) is read
  if (choice === 'light' || choice === 'dark') {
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
    // the source rectangle actually inside the frame, given cover, pan and zoom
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
    // a tainted canvas or a browser refusing getImageData: the wall keeps the vote
    return null;
  }
}

// A practising artist can carry a dozen tags, and on a phone a tag row became a
// column: eight chips, eight lines, and the work itself pushed below the fold.
// Collapsed to a single row, with the count sharing that row so the whole thing
// costs one line rather than two.
//
// Takes the row rather than looking it up, because the same chips are rendered
// twice under different names: the Studio's storefront header uses .ac-tags and
// the public storefront uses #pf-tags. One behaviour, both callers. The toggle
// is created here, so neither template carries markup for it.
//
// Chips are HIDDEN rather than the row being clipped. A max-height clip has to
// guess where a row ends, and these pills are rem-sized, so the guess is wrong
// at some font sizes; hiding the chips that wrapped asks the layout where the
// row ended instead of telling it.
function collapseTagRow(row) {
  if (!row || row.dataset.clipWired) return;
  row.dataset.clipWired = '1';
  const chips = [...row.children];
  if (chips.length < 2) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pf-tags-more';
  btn.hidden = true;
  row.appendChild(btn);          // inside the row, so the count shares the line

  const showAll = () => chips.forEach((c) => c.style.removeProperty('display'));

  const collapse = () => {
    showAll();
    if (window.innerWidth > 820) { btn.hidden = true; return; }   // desktop wraps freely
    const top = chips[0].offsetTop;
    let keep = chips.filter((c) => c.offsetTop === top).length;
    if (keep === chips.length) { btn.hidden = true; return; }     // already one row
    btn.hidden = false;
    // The count is itself a flex item, so adding it can push the last chip onto
    // a second row. Give back chips until everything, count included, fits on
    // one line. At least one chip always survives: a bare "+8 more" would say
    // nothing about what the tags are.
    // "on the first row" is a BAND, not an exact offsetTop: the count is
    // centred against chips that are taller than it, so an equality test says
    // it wrapped when it is sitting right there.
    const onFirstRow = () => btn.offsetTop < chips[0].offsetTop + chips[0].offsetHeight;
    for (;;) {
      chips.forEach((c, i) => { c.style.display = i < keep ? '' : 'none'; });
      btn.textContent = `+${chips.length - keep} more`;
      if (keep <= 1 || onFirstRow()) break;
      keep -= 1;
    }
    btn.setAttribute('aria-expanded', 'false');
  };

  const expand = () => {
    showAll();
    btn.hidden = false;
    btn.textContent = 'fewer';
    btn.setAttribute('aria-expanded', 'true');
  };

  btn.addEventListener('click', () => {
    if (btn.getAttribute('aria-expanded') === 'true') collapse();
    else expand();
  });
  // a rotation changes how many chips fit, so the row has to be recomputed
  window.addEventListener('resize', () => {
    if (btn.getAttribute('aria-expanded') !== 'true') collapse();
  });
  collapse();
}

async function openArtistView(artistId, { asVisitor = false, arrive = true,
  dressed: forceDressed = false, studioOverride = null } = {}) {
  // Vincent's room is the demo: same renderer, different sources. Works come
  // from the static dataset, the dressing from demoStudio(), and pieces open
  // through openDemoWork so no buy button ever appears on a museum classic.
  const isDemo = artistId === 'demo-vangogh';
  // Who is looking must be settled before deciding what they see. On a cold
  // share-link load, boot fires this before /api/me lands; computing `own`
  // against a still-null account gave the owner a half-and-half page — prices
  // (workMeta reads account live, later, in the template) but no owner strip.
  await accountReady;
  const own = !!account && !account.demo && account.id === artistId && !isDemo;
  const ownerView = own && !asVisitor;
  let card = null;
  let sections = {};
  let studio = {};
  let works = [];
  let vgById = null;
  let reviews = { count: 0, average: 0, reviews: [] };
  if (isDemo) {
    const vg = await loadVanGogh();
    const da = demoAccount();
    card = {
      name: da.artistDisplay, fullName: '', avatar: da.avatar, pronouns: da.pronouns,
      age: '', location: 'Arles, France', bio: da.bio, identity: [], tags: da.tags,
      practice: da.practice, links: '', languages: '',
    };
    studio = await demoStudio();
    vgById = Object.fromEntries(vg.works.map((w) => [w.id, w]));
    works = vg.works.map((w) => ({
      id: w.id, title: w.title, priceCents: w.priceCents, medium: w.medium,
      media: [w.image], likeCount: 0, commentCount: 0,
      status: w.sold ? 'sold' : 'live', soldAt: w.soldAt ?? null,
    }));
    // The demo's collector notes are part of the same fiction as its listings —
    // period-voiced and plainly Vincent's world, never mistakable for real
    // social proof. The pair also shows both states of the name checkbox:
    // Theo signed his, the Brussels buyer (Anna Boch, in life) stayed
    // "a collector", which is the default.
    reviews = {
      count: 2,
      average: 5,
      reviews: [
        { artworkId: 'vg-almond-blossom', stars: 5, by: 'Theo van Gogh',
          body: 'Hung above the little one\u2019s cradle. Jo and I look up at the branches every morning; it feels like a promise kept.' },
        { artworkId: 'vg-red-vineyard', stars: 5, by: 'a collector, Brussels',
          body: 'Four hundred francs at Les Vingt, and worth every one. The vines burn like nothing else in the hall.' },
      ],
    };
  } else {
    try {
      const d = await (await fetch(`/api/artists?id=${encodeURIComponent(artistId)}`)).json();
      card = d.artist ?? null;
      sections = d.sections ?? {};
      studio = d.studio ?? {};
    } catch { /* offline */ }
    if (!card) return;
    // The API blanks whatever you have hidden, which is right for every other
    // reader and wrong for you: a hidden section would simply not be on the
    // page, and a section that is not on the page cannot be brought back. Your
    // own copy is restored from `account`, which already holds all of it.
    // asVisitor is excluded on purpose, since that view exists to answer "what
    // does someone else see" and restoring here would make it lie.
    if (own && !asVisitor && account) {
      if (account.bio) card.bio = account.bio;
      if (account.links) card.links = account.links;
      if (account.languages) card.languages = account.languages;
      if ((account.tags ?? []).length) card.tags = account.tags;
      if (Object.keys(account.practice ?? {}).length) card.practice = account.practice;
    }
    try {
      works = (await (await fetch(`/api/artworks?artist=${encodeURIComponent(artistId)}`)).json()).artworks ?? [];
    } catch { /* none */ }
    try {
      reviews = await (await fetch(`/api/reviews?of=${encodeURIComponent(artistId)}`)).json();
    } catch { /* the stars line simply stays absent */ }
  }
  await catalogReady;   // the liked-pieces grid below still reads state.catalog
  const p = card.practice ?? {};
  // Generation belongs in the fact rail; the introduction stays to place and
  // pronouns, matching the artist-details handoff without repeating a fact.
  const profileMeta = [
    card.location ? `<span>${esc(card.location)}</span>` : '',
    card.pronouns ? `<i>${esc(card.pronouns)}</i>` : '',
  ].filter(Boolean).join('<span class="av-meta-dot" aria-hidden="true"></span>');
  const profileDetails = detailsPanel(card, p, { owner: ownerView });
  const chips = [...card.identity, ...card.tags].slice(0, 6);
  // The room this storefront hangs in. Validated again here because the page
  // renders whatever the API sends, and an unknown wall must fall back to the
  // default rather than to an unstyled section.
  // A room is dressed FOR VISITORS. Opening your own storefront is the one
  // arrival that is not a visit: you are on your way to the studio or the
  // editor, and the dressing costs a banner image fetch and an arrival
  // animation to show you what you already know your room looks like. So your
  // own page opens plain, and "view as visitor" is what puts the room back.
  // That is also the honest split, since view-as-visitor is exactly the
  // question "what does someone else see".
  // forceDressed is the room editor: it previews onto the live room BEHIND it,
  // so the one place that needs your own page dressed is the one place you are
  // there to change how it looks. It is a separate flag from asVisitor because
  // the artist should keep their own controls while dressing; borrowing the
  // visitor view would take the customize button away mid-task.
  const dressed = !own || asVisitor || forceDressed;
  // The room editor previews unsaved settings through this: what is on screen
  // has to be what is in the editor, not what was last written to the database.
  if (studioOverride) studio = { ...studio, ...studioOverride };
  const wall = dressed && ROOM_WALLS.some(([k]) => k === studio.wall) ? studio.wall : 'gesso';
  const hang = ROOM_HANGS.some(([k]) => k === studio.hang) ? studio.hang : 'gallery';
  // Up to three pieces hang large, in the artist's order, each optionally in
  // an ornate frame. The old single `featured` string is the fallback, so
  // rooms saved before this (and the demo canon) keep their entrance.
  // A stale saved room (one intermediate build wrote duplicate ids) must not
  // hang the same piece twice, so the list is deduped here where it is read.
  const featSeen = new Set();
  const featuredList = (Array.isArray(studio.featuredList) && studio.featuredList.length
    ? studio.featuredList : (studio.featured ? [{ id: studio.featured, frame: '' }] : []))
    .map((f) => ({ frame: f.frame || '', w: works.find((w) => w.id === f.id) }))
    .filter((f) => f.w && !featSeen.has(f.w.id) && featSeen.add(f.w.id))
    .slice(0, 3);
  const entrance = featuredList[0]?.w ?? null;   // the demo branch still reads this
  const featuredIds = new Set(featuredList.map((f) => f.w.id));
  const gridWorks = works.map((w, i) => ({ w, i })).filter(({ w }) => !featuredIds.has(w.id));
  // Signed out, a room shows the work but not the price: title, medium, and how
  // the piece is received (likes, notes). Membership is the way to the rest.
  const soldAll = works.filter((w) => w.status === 'sold');
  // Two ledgers, because a person on this site is both things. SOLD is what
  // they sold and what buyers said about them; COLLECTED is what they bought
  // and what sellers said about them. The collected list arrives only when
  // pub_sections.purchases is on, so its absence means "kept private", never
  // "bought nothing", and nothing below may render it as the latter.
  const asSeller = reviews.asSeller ?? { count: 0, average: 0, reviews: [] };
  const asBuyer = reviews.asBuyer ?? { count: 0, average: 0, reviews: [] };
  const collected = sections.collected ?? null;
  const revByWork = Object.fromEntries((asSeller.reviews || []).map((r) => [r.artworkId, r]));
  const revByOrder = Object.fromEntries((asBuyer.reviews || []).map((r) => [r.orderId, r]));
  const starRow = (n) => '\u2605\u2605\u2605\u2605\u2605'.slice(0, n)
    + '\u2606\u2606\u2606\u2606\u2606'.slice(0, 5 - n);
  const soldDate = (ms) => new Date(ms)
    .toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  // A section's own average, shown beside its heading. Absent rather than "0.0"
  // when nobody has rated yet: a zero here would read as a bad score, and the
  // truth is that there is no score.
  const avgTag = (side) => (side.count
    ? ` <i class="av-sect-avg"><span class="stars" aria-hidden="true">${starRow(Math.round(side.average))}</span> ${side.average.toFixed(1)} · ${side.count} rated</i>`
    : '');
  // One row shape for both ledgers. Sold and collected differ only in what the
  // picture is, what the date means, and who owed the note, so they differ in
  // arguments rather than in markup.
  const saleRow = ({ cover, title, when, review, empty }) => `<div class="av-sale-row">
        ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy">` : '<div class="lc-blank"></div>'}
        <div class="av-sale-body">
          <strong>${esc(title || 'untitled')}</strong>
          <span class="av-sale-when">${esc(when)}</span>
          ${review ? `<span class="av-sale-stars" title="${review.stars} of 5">${starRow(review.stars)}</span>
          <span class="av-sale-by">${esc(review.by)}</span>
          ${review.body ? `<p class="av-sale-note">${esc(review.body)}</p>` : ''}`
    : `<span class="av-sale-none">${esc(empty)}</span>`}
        </div>
      </div>`;
  const workMeta = (w) => (account
    ? artPrice({ priceCents: w.priceCents })
    : [w.medium,
      w.likeCount ? `\u2661 ${w.likeCount}` : '',
      w.commentCount ? `${w.commentCount} note${w.commentCount === 1 ? '' : 's'}` : '',
    ].filter(Boolean).join(' \u00b7 '));
  const av = $('artist-view');
  av.classList.toggle('owner-view', ownerView);
  av.dataset.wall = wall;
  // The header is not inside the room, so it cannot read --wall-ink. It reads
  // body[data-chrome] instead, which tintChrome resolves to light or dark.
  tintChrome(wall, null, studio.chrome, activeCrop(studio));   // the wall's answer, until the banner has one
  // The page below the room (the footer's band) has to be the same colour as
  // the wall, and the wall's eight tones are defined once, on #artist-view.
  // Read the resolved value rather than restating them: --wall is the tone
  // itself, unaffected by the arrival animation painting --bg over it.
  document.body.style.setProperty('--room-bg',
    getComputedStyle(av).getPropertyValue('--wall').trim() || '');
  av.classList.remove('room-arrive');
  const playerSrc = musicPlayersOff() ? '' : spotifyEmbed(studio.listeningUrl);
  // The liked pieces, resolved ONCE. data-l on the figure and the entry the
  // click opens are indices into this array, so the two must be the same array:
  // derived twice, a changed slice or an added filter in one of them silently
  // opens the wrong painting, with no error to notice.
  const likedShown = (sections.likedIds ?? [])
    .map((lid) => state.catalog.find((e) => String(e.meta.id) === lid))
    .filter(Boolean).slice(0, 12);

  // ---- the two grids -------------------------------------------------------
  // Every piece can wear a frame, not only the three at the entrance: studio
  // .frames maps a work id to a frame id, and an id we do not know hangs the
  // piece bare rather than erroring.
  const frameFor = (id) => (studio.frames ?? {})[id] || '';
  const figHtml = ({ w, i }) => `
          <figure class="gallery-item" data-i="${i}"${frameFor(w.id) ? ` data-frame="${esc(frameFor(w.id))}"` : ''}>
            ${artImgTag(w.media[0] ?? '', w.title, w, i)}
            ${w.status === 'sold'
    ? `<span class="sold-veil"><b>sold</b>${w.soldAt ? `<i>${soldDate(w.soldAt)}</i>` : ''}</span>`
    : '<span class="orig-badge">original</span>'}
            <figcaption><strong>${esc(w.title)}</strong>
              <span>${esc(workMeta(w))}</span></figcaption>
          </figure>`;
  const sellingW = gridWorks.filter(({ w }) => w.status !== 'sold');
  const soldGrid = gridWorks.filter(({ w }) => w.status === 'sold');
  // A page is sized to the hang, not to one number: gallery runs four columns,
  // salon five and tighter, and eyeline is one work per wall meant to be walked
  // slowly. Twelve is the house figure (the Studio's tabs page at twelve); the
  // others are the same idea at their own density.
  const perPage = { gallery: 12, salon: 15, eyeline: 6 }[hang] ?? 12;
  const gridBlock = (items, id, extraClass) => {
    const pages = Math.ceil(items.length / perPage);
    return `<div class="av-works ${extraClass} hang-${hang}" id="${id}" data-page="0">
        ${items.slice(0, perPage).map(figHtml).join('')}</div>
      ${pages > 1 ? `<div class="av-pager" data-for="${id}">
        <button type="button" class="ghost-btn av-prev" disabled>&larr;</button>
        <span class="av-pageno">1 of ${pages}</span>
        <button type="button" class="ghost-btn av-next">&rarr;</button></div>` : ''}`;
  };

  av.innerHTML = `
    ${dressed && studio.banner ? `<div class="av-banner-frame"><img class="av-banner" src="/api/media/${esc(studio.banner)}" alt="" loading="lazy"
      style="opacity:${(Math.min(100, Math.max(5, Number(studio.bannerAlpha) || 50)) / 100).toFixed(2)}"></div>` : ''}`
    + `
    <div id="profile-head"${ownerView ? ' class="av-owner-head"' : ''}>
      ${card.avatar ? `<img id="pf-avatar" src="${esc(card.avatar)}" alt="">` : '<div class="ac-blank pf-avatar-blank"></div>'}
      <div id="pf-id">
        <div${ownerView ? ' class="av-owner-top"' : ''}>
          <div${ownerView ? ' class="av-owner-identity"' : ''}>
            <div class="av-name-row">
              <h2>${esc(card.name)}</h2>
              ${profileMeta ? `<p id="pf-line">${profileMeta}</p>` : ''}
            </div>
            ${card.fullName ? `<p class="ac-full">${esc(card.fullName)}</p>` : ''}
            ${soldAll.length || collected?.length ? `<p class="av-stars"><button type="button" id="av-sales-link"
              title="the pieces that found homes, and the ones they took in">${asSeller.count
    ? `<span class="stars" aria-hidden="true">${starRow(Math.round(asSeller.average))}</span> ${asSeller.average.toFixed(1)} · `
    : ''}${[
    soldAll.length ? `${soldAll.length} sale${soldAll.length === 1 ? '' : 's'}` : '',
    collected?.length ? `${collected.length} collected` : '',
  ].filter(Boolean).join(' · ')}</button></p>` : ''}
            <p id="pf-tags" data-vis="tags">${chips.map((t) => `<i>${esc(t)}</i>`).join('')}</p>
            ${card.bio ? `<p id="pf-bio" data-vis="bio">${esc(card.bio)}</p>` : ''}
            ${studio.listening || playerSrc ? `<p class="av-listening">\u266a ${studio.listeningUrl
    ? `<a href="${esc(studio.listeningUrl)}" target="_blank" rel="noopener noreferrer nofollow">${esc(studio.listening || 'in the studio')}</a>`
    : `<em>${esc(studio.listening || 'in the studio')}</em>`}${playerSrc
    ? ' <button type="button" id="av-play" title="play it here">\u25b8 play</button>' : ''}</p>
            <div id="av-player-slot"></div>` : ''}
            ${profileDetails.intro}
            ${isDemo ? '<p class="av-demo">a demonstration room · museum classics, not for sale · dress it yourself from the studio</p>' : ''}
          </div>
          ${ownerView ? `<div class="av-owner-tools">
            <button type="button" class="btn small" id="av-customize">\u2726 customize storefront</button>
            <button type="button" class="btn small" id="av-manage">manage in studio</button>
          </div>` : ''}
        </div>
        <div class="av-controls${own && !asVisitor ? ' is-owner' : ''}${profileDetails.disclosure ? ' has-details' : ''}">
          <div class="av-actions-row">
            <div class="av-primary-actions">
              ${isDemo || ownerView ? '' : '<button type="button" class="btn small" id="av-follow">follow</button>'}
            </div>
            <p class="av-counts"><b>${Number(card.followers ?? 0)}</b> followers · <b>${Number(card.following ?? 0)}</b> following</p>
            <span class="av-action-divider" aria-hidden="true"></span>
            <button type="button" class="share-btn" id="av-share" title="Copy a link to this page">
              ${SHARE_SVG}<span class="share-label">${own && !asVisitor ? 'share your page' : 'share'}</span></button>
            ${ownerView ? `<span class="av-action-divider av-owner-divider" aria-hidden="true"></span>
              <button type="button" class="ghost-btn" id="av-asvisitor">view as visitor</button>` : ''}
          </div>
          ${profileDetails.disclosure}
        </div>
      </div>
    </div>
    ${featuredList.map((f, k) => `
    <figure class="av-entrance" id="av-feat-${k}" data-k="${k}">
      <img src="${esc(f.w.media[0] ?? '')}" alt="${esc(f.w.title)}"${f.frame ? ` data-frame="${esc(f.frame)}"` : ''}>
      <figcaption><strong>${esc(f.w.title)}</strong>
        <span>${esc(workMeta(f.w))}</span>
        ${k === 0 && studio.note ? `<em class="av-walltext">${esc(studio.note)}</em>` : ''}
      </figcaption>
    </figure>`).join('')}
    ${sections.following?.length ? `<div class="pf-section"><h3>following</h3>
      <p class="pf-empty">${sections.following.map(esc).join(' · ')}</p></div>` : ''}
    ${sections.likedIds ? `<div class="pf-section"><h3>liked pieces</h3>
      <div class="pf-likes-grid">${likedShown
    .map((e, _i) => `<figure class="gallery-item av-liked" data-l="${_i}">${artImgTag(e.meta.image, e.meta.title, e.meta, _i)}</figure>`)
    .join('') || '<p class="pf-empty">nothing public yet</p>'}</div></div>` : ''}
    <div class="pf-section av-rest">
      ${sellingW.length ? `<div class="av-rule"></div>${gridBlock(sellingW, 'av-grid-selling', '')}` : ''}
      ${soldGrid.length ? `<h3 class="av-sect">sold</h3>${gridBlock(soldGrid, 'av-grid-sold', 'av-sold')}` : ''}
      ${!works.length ? '<p class="pf-empty">no live works yet</p>' : ''}
    </div>
    ${soldAll.length || collected?.length ? `<div class="pf-section av-sales" id="av-sales" hidden>
      ${soldAll.length ? `<h3 class="av-sect">sold${avgTag(asSeller)}</h3>
      ${soldAll.map((w) => saleRow({
    cover: w.media[0] ?? '',
    title: w.title,
    when: w.soldAt ? `sold ${soldDate(w.soldAt)}` : 'sold',
    review: revByWork[w.id],
    empty: 'no note from its collector yet',
  })).join('')}` : ''}
      ${collected?.length ? `<h3 class="av-sect">collected${avgTag(asBuyer)}</h3>
      ${collected.map((c) => saleRow({
    cover: c.cover ? `/api/media/${encodeURIComponent(c.cover)}` : '',
    title: c.title,
    when: `${c.seller ? `from ${c.seller} · ` : ''}${soldDate(c.at)}`,
    review: revByOrder[c.orderId],
    empty: 'no note from its seller yet',
  })).join('')}` : ''}
    </div>` : ''}
    ${isDemo || own ? '' : '<p class="av-report"><button type="button" id="av-report">report this seller</button></p>'}
    ${own && asVisitor ? '<button type="button" id="av-exit-visitor">← exit visitor view</button>' : ''}`;
  // Your own page shows what a visitor would not, so a hidden section can be
  // brought back. asVisitor deliberately does NOT do this: that view is the
  // answer to "what does someone else see", and restoring here would make it lie.
  if (own && !asVisitor) wireStorefrontVisibility(av, card);
  collapseTagRow(av.querySelector('#pf-tags'));
  $('av-customize')?.addEventListener('click', () => openRoomEditor());
  $('av-manage')?.addEventListener('click', () => switchTab('studio'));
  $('av-asvisitor')?.addEventListener('click', () =>
    openArtistView(artistId, { asVisitor: true, arrive: false }));
  $('av-exit-visitor')?.addEventListener('click', () =>
    openArtistView(artistId, { arrive: false }));
  $('av-follow')?.addEventListener('click', async (e) => {
    if (!account) { openAuthPop(); return; }
    if (account.id === artistId) { showFlash('this is your own page'); return; }
    const r = await fetch('/api/follows', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ artistId }),
    });
    if (!r.ok) return;
    const { following } = await r.json();
    e.target.textContent = following ? 'following ✓' : 'follow';
    e.target.classList.toggle('solid', following);
  });
  $('av-share')?.addEventListener('click', () => copyRoomLink(artistId, $('av-share')));
  $('av-sales-link')?.addEventListener('click', () => {
    const box = $('av-sales');
    if (!box) return;
    box.hidden = !box.hidden;
    if (!box.hidden) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  av.querySelectorAll('.av-liked').forEach((fig) => fig.addEventListener('click', () => {
    const e = likedShown[Number(fig.dataset.l)];
    if (e) openArtPop(metItem(e));
  }));

  // Each tile is wired the same way whichever page it is on, so paging just
  // re-renders and calls this again. Frames arrive with their piece, matching
  // the entrance: the figure waits until the image has pixels AND the border is
  // painted, with the same 2s floor so a hung atlas cannot leave a hole.
  const wireGrid = (grid, items) => {
    grid.querySelectorAll('.gallery-item').forEach((fig) => {
      const at = Number(fig.dataset.i);
      fig.addEventListener('click', () => (isDemo
        ? openDemoWork(vgById[works[at].id]) : openArtPop(listingItem(works[at]))));
      const frame = fig.dataset.frame;
      const img = fig.querySelector('img');
      if (!frame || !img) return;
      fig.classList.add('av-wait');
      let framed = false;
      let drawn = img.complete && img.naturalWidth > 0;
      const show = () => { if (framed && drawn) fig.classList.remove('av-wait'); };
      ornateBorder(img, frame, { onReady: () => { framed = true; show(); } });
      if (!drawn) {
        const done = () => { drawn = true; show(); };
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
      }
      setTimeout(() => { framed = true; drawn = true; show(); }, 2000);
      show();
    });
    revealArtImgs(grid);
  };

  for (const [id, items] of [['av-grid-selling', sellingW], ['av-grid-sold', soldGrid]]) {
    const grid = $(id);
    if (!grid) continue;
    wireGrid(grid, items);
    const pager = av.querySelector(`.av-pager[data-for="${id}"]`);
    if (!pager) continue;
    const pages = Math.ceil(items.length / perPage);
    const go = (n) => {
      const page = Math.min(pages - 1, Math.max(0, n));
      grid.dataset.page = String(page);
      grid.innerHTML = items.slice(page * perPage, (page + 1) * perPage).map(figHtml).join('');
      wireGrid(grid, items);
      pager.querySelector('.av-pageno').textContent = `${page + 1} of ${pages}`;
      pager.querySelector('.av-prev').disabled = page === 0;
      pager.querySelector('.av-next').disabled = page === pages - 1;
      // a new page starts at its own top, not wherever the last one ended
      grid.scrollIntoView({ block: 'start', behavior: 'smooth' });
    };
    pager.querySelector('.av-prev').addEventListener('click', () => go(Number(grid.dataset.page) - 1));
    pager.querySelector('.av-next').addEventListener('click', () => go(Number(grid.dataset.page) + 1));
  }

  featuredList.forEach((f, k) => {
    const fig = $(`av-feat-${k}`);
    fig?.addEventListener('click', () => (isDemo
      ? openDemoWork(vgById[f.w.id]) : openArtPop(listingItem(f.w))));
    const img = fig?.querySelector('img');
    if (!fig || !img) return;
    // The piece and its frame arrive as one thing: the figure stays invisible
    // until the image has pixels AND the frame (if any) is painted, then fades
    // in. Without this the bare image landed first and jumped outward when the
    // gold atlas finished a beat later. The 2s floor is the failure mode: a
    // broken image or a hung atlas build must never leave a hole in the room.
    fig.classList.add('av-wait');
    let framed = !f.frame;
    let drawn = img.complete && img.naturalWidth > 0;
    const show = () => { if (framed && drawn) fig.classList.remove('av-wait'); };
    if (f.frame) ornateBorder(img, f.frame, { onReady: () => { framed = true; show(); } });
    if (!drawn) {
      const done = () => { drawn = true; show(); };
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
    }
    setTimeout(() => { framed = true; drawn = true; show(); }, 2000);
    show();
  });
  $('av-play')?.addEventListener('click', () => {
    const slot = $('av-player-slot');
    if (!slot || slot.firstChild) return;
    const f = document.createElement('iframe');
    f.className = 'av-player';
    f.src = playerSrc;
    f.title = 'in the studio';
    f.setAttribute('allow', 'encrypted-media');
    slot.appendChild(f);
    $('av-play').remove();
  });
  $('av-report')?.addEventListener('click', () => openReportPop(artistId, card.name));
  // A room has an address: ?tab=artist&artist=<id> survives refresh and can be
  // shared like a gallery hands out its own. switchTab writes the tab param;
  // the artist param is ours to keep alongside it.
  const share = new URL(location.href);
  share.searchParams.set('tab', 'artist');
  share.searchParams.set('artist', artistId);
  history.replaceState({}, '', share);
  // The wall bleeds in top to bottom as you arrive — the artist's default, and
  // theirs to turn off. Gesso needs no drama and reduced-motion asks for none.
  const bannerImg = av.querySelector('.av-banner');
  if (bannerImg) {
    // The crop is applied before the ink is resolved, and re-applied when the
    // viewport crosses into the narrow shape, because the ink has to come from
    // the framing the visitor is actually looking at rather than the other one.
    const dress = () => {
      const crop = activeCrop(studio);
      applyCrop(bannerImg, crop);
      if (bannerImg.naturalWidth) tintChrome(wall, bannerImg, studio.chrome, crop);
    };
    dress();
    if (!bannerImg.complete || !bannerImg.naturalWidth) {
      bannerImg.addEventListener('load', dress, { once: true });
    }
    const mq = window.matchMedia(ROOM_NARROW);
    const onFlip = () => { if (document.body.contains(bannerImg)) dress(); };
    if (mq.addEventListener) mq.addEventListener('change', onFlip);
    else mq.addListener(onFlip);
  }

  if (arrive && studio.reveal !== false && wall !== 'gesso'
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    void av.offsetWidth;   // restart the animation on every arrival
    av.classList.add('room-arrive');
  }
  switchTab('artist');
}

// --- saved ------------------------------------------------------------------------

// Load a fixed room image straight into the Match My Room workspace.
function openRoomImage(src) {
  const img = new Image();
  img.onload = () => {
    switchTab('match');
    startRoomSession(img);
    if (state.room) state.room.demoSrc = src; // fixtures store the path, not a data URL
  };
  img.src = src;
}

async function renderSaved() {
  await accountReady;
  // Retired as a page: saves live in the Studio for artists and on the profile
  // for buyers. Deep links to ?tab=saved exist in the wild, so this redirects
  // rather than dying.
  if (!account) { openAuthPop(); switchTab('gallery'); return; }
  if (account.roles.includes('artist')) { studioLandTab = 'saved'; switchTab('studio'); return; }
  switchTab('profile'); return;
}

async function renderSavedRetired() {
  await Promise.all([catalogReady, loadLiveArtworks()]);
  const items = exploreItemsAll().filter((it) => likedSet.has(it.id));
  $('sv-art').classList.toggle('empty', !items.length);
  $('sv-art').innerHTML = items.length ? '' : '<p class="pf-empty">nothing saved yet. tap ♥ anywhere in Explore</p>';
  if (items.length) {
    $('sv-art').replaceChildren(...items.map((it, _i) => {
      const fig = document.createElement('figure');
      fig.className = 'gallery-item';
      fig.innerHTML = artImgTag(it.image, it.title, it, _i);
      fig.appendChild(heartBtn(it.id));
      fig.addEventListener('click', () => openArtPop(it));
      return fig;
    }));
  }
  // demo: a recreation of Vincent's Arles bedroom, ready for Match My Room
  if (account.demo) {
    const grid = document.createElement('div');
    grid.className = 'sv-rooms-grid';
    grid.innerHTML = `
      <div class="sv-room-card">
        <img src="demo-art/vg-room-bedroom.webp" alt="Vincent\u2019s bedroom in Arles" decoding="async" style="aspect-ratio: 1448 / 1086">
        <div class="svr-meta">
          <span>Vincent\u2019s bedroom \u00b7 Arles</span>
          <span class="svr-actions">
            <button type="button" class="ghost-btn go" id="demo-open-room">open in Match My Room</button>
          </span>
        </div>
      </div>`;
    const arranged = await loadDemoRoom();
    if (arranged) grid.prepend(demoRoomCard(arranged));
    $('sv-rooms').replaceChildren(grid);
    $('demo-open-room').addEventListener('click', () => openRoomImage('demo-art/vg-room-bedroom.webp'));
  } else {
  // your rooms — decorated saves with re-download / re-open / raw photo
  let recs = [];
  try { recs = (await projectTx('readonly', (s) => s.getAll())) ?? []; } catch { /* blocked */ }
  recs.sort((x, y) => y.savedAt - x.savedAt);
  $('sv-rooms').innerHTML = recs.length ? '' : '<p class="pf-empty">no saved rooms yet. the save button in Match My Room puts them here</p>';
  if (recs.length) {
    const grid = document.createElement('div');
    grid.className = 'sv-rooms-grid';
    grid.replaceChildren(...recs.map((rec) => {
      const card = document.createElement('div');
      card.className = 'sv-room-card';
      const date = new Date(rec.savedAt).toLocaleDateString(undefined,
        { month: 'short', day: 'numeric' });
      card.innerHTML = `
        <img src="${rec.thumb}" alt="saved room with art" decoding="async" style="aspect-ratio: 4 / 3">
        <div class="svr-meta">
          <span>${date} · ${rec.data.placed.length} piece${rec.data.placed.length === 1 ? '' : 's'}</span>
          <span class="svr-actions">
            <button type="button" class="ghost-btn" data-act="open">re-open</button>
            <button type="button" class="ghost-btn" data-act="dl">download</button>
            <button type="button" class="ghost-btn" data-act="raw">raw photo</button>
            <button type="button" class="ghost-btn" data-act="del">delete</button>
          </span>
        </div>`;
      card.querySelector('[data-act="open"]').addEventListener('click', () => {
        switchTab('match');
        restoreProject(rec);
      });
      card.querySelector('[data-act="dl"]').addEventListener('click', async () => {
        if (rec.sheetData) {
          triggerDownload(await (await fetch(rec.sheetData)).blob(), 'ajiwai-room.jpg');
        } else {
          switchTab('match');
          restoreProject(rec); // older saves: re-open, then use the download button
        }
      });
      card.querySelector('[data-act="raw"]').addEventListener('click', () => switchTab('rooms'));
      card.querySelector('[data-act="del"]').addEventListener('click', async () => {
        await projectTx('readwrite', (s) => s.delete(rec.id));
        renderSaved();
      });
      return card;
    }));
    $('sv-rooms').appendChild(grid);
  }
  }

  try {
    const fol = account?.demo
      ? { following: demoFollowing((await (await fetch('/api/artists')).json()).artists) }
      : await (await fetch('/api/follows')).json();
    $('sv-artists').replaceChildren(...(fol.following.length
      ? fol.following.map((c) => {
        const el = artistCardEl(c, true);
        el.addEventListener('click', (e) => {
          if (!e.target.closest('.ac-follow')) openArtistView(c.id);
        });
        return el;
      })
      : [Object.assign(document.createElement('p'),
        { className: 'pf-empty', textContent: 'not following anyone yet' })]));
  } catch { /* offline */ }
}

function exploreItemsAll() {
  return [...liveArtworks.map(listingItem), ...state.catalog.map(metItem),
    ...galleryForExplore().map(photoItem)];
}

// --- artist studio ------------------------------------------------------------------

function feedbackList(l) {
  let flags = [];
  try { flags = JSON.parse(l.feedback_flags || '[]'); } catch { /* pre-v13 row */ }
  flags = flags.filter((k) => FEEDBACK_LABEL[k]);
  if (!flags.length && !l.moderation_note) return '';
  return `<div class="lc-feedback">
      <span class="lcf-head">still needed</span>
      ${flags.length ? `<ul>${flags.map((k) => `<li>${esc(FEEDBACK_LABEL[k])}</li>`).join('')}</ul>` : ''}
      ${l.moderation_note ? `<span class="lcf-note">${esc(l.moderation_note)}</span>` : ''}
    </div>`;
}

// What the piece has collected in public. The artist could previously only
// find this by hunting their own work down in Explore, which is a strange way
// to learn that someone left them a note.
const ICON_HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.2s-7.3-4.5-7.3-9.6a4 4 0 0 1 7.3-2.3 4 4 0 0 1 7.3 2.3c0 5.1-7.3 9.6-7.3 9.6Z"/></svg>';
const ICON_NOTE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4.8H4a1 1 0 0 0-1 1v9.4a1 1 0 0 0 1 1h3v3.4l3.9-3.4H20a1 1 0 0 0 1-1V5.8a1 1 0 0 0-1-1Z"/></svg>';

function engagementLine(l) {
  const likes = Number(l.like_count ?? 0);
  const notes = Number(l.comment_count ?? 0);
  // Zero is worth showing here, unlike in the public grid: an artist checking
  // their own work wants to know it has no notes yet, not be left guessing
  // whether the number is missing or the count is nought.
  return `<span class="lc-engage">
    <i class="lc-stat${likes ? ' on' : ''}" title="${likes} like${likes === 1 ? '' : 's'}">${ICON_HEART}${likes}</i>
    <i class="lc-stat${notes ? ' on' : ''}" title="${notes} note${notes === 1 ? '' : 's'}">${ICON_NOTE}${notes}</i>
  </span>`;
}

// Counts first, names on demand. The panel is only fetched when opened, and an
// empty list says so rather than opening blank.
let followCache = null;
async function loadFollowCounts() {
  try {
    const r = await fetch('/api/follows');
    if (!r.ok) return;
    followCache = await r.json();
  } catch { return; }   // leave the dashes; a failed count must not read as zero
  for (const b of document.querySelectorAll('.sf-count')) {
    const n = b.dataset.list === 'followers'
      ? followCache.followersCount : followCache.followingCount;
    b.querySelector('b').textContent = Number(n ?? 0).toLocaleString('en-US');
    b.addEventListener('click', () => openFollowList(b.dataset.list));
  }
}

function openFollowList(which) {
  if (!followCache) return;
  const people = which === 'followers' ? followCache.followers : followCache.following;
  const title = which === 'followers' ? 'Followers' : 'Following';
  const body = $('follow-list');
  body.innerHTML = people.length
    ? people.map((a) => `<button type="button" class="fl-row" data-id="${esc(a.id)}">
        ${a.avatar ? `<img src="${esc(a.avatar)}" alt="">` : `<span class="fl-blank">${esc((a.name || '?').charAt(0).toUpperCase())}</span>`}
        <span class="fl-name">${esc(a.name || 'Someone')}</span>
      </button>`).join('')
    : `<p class="fl-empty">${which === 'followers'
      ? 'No followers yet. They appear here as people follow you.'
      : 'You are not following anyone yet. Follow an artist from their page.'}</p>`;
  body.querySelectorAll('.fl-row').forEach((r) => r.addEventListener('click', () => {
    closeFollowPop();
    openArtistView(r.dataset.id);
  }));
  $('follow-title').textContent = title;
  $('follow-pop').hidden = false;
}

function closeFollowPop() { $('follow-pop').hidden = true; }

// A spotify link becomes a compact embedded player on the storefront. Only
// spotify's own embed, only over https, and only when the visitor has not
// switched players off — never autoplay, which the browser would block anyway.
function spotifyEmbed(url) {
  const m = String(url ?? '').match(/^https:\/\/open\.spotify\.com\/(track|playlist|album|episode)\/([A-Za-z0-9]+)/);
  return m ? `https://open.spotify.com/embed/${m[1]}/${m[2]}` : '';
}
function musicPlayersOff() {
  try { return localStorage.getItem('aj_nomusic') === '1'; } catch { return false; }
}

// --- report a seller ---------------------------------------------------------
// Signed-out visitors can report on purpose: the likeliest reporter of a stolen
// portfolio is the artist it was stolen from, who has no account here. The
// server records a moderation case and mails the house address.
function closeReportPop() {
  $('report-pop').hidden = true;
  document.body.classList.remove('modal-open');
}

function openReportPop(artistId, name) {
  const REASONS = [
    ['not_their_work', 'selling work that is not theirs'],
    ['scam', 'scam or a fraudulent listing'],
    ['off_platform', 'pushing sales outside the site'],
    ['other', 'something else'],
  ];
  $('report-body').innerHTML = `
    <p class="auth-title">Report ${esc(name)}</p>
    <p class="auth-note">This goes straight to ajiwai's moderators. The seller is never told
      who reported them.</p>
    ${REASONS.map(([k, label]) => `
      <label class="rp-reason"><input type="radio" name="rp-reason" value="${k}"> ${label}</label>`).join('')}
    <textarea id="rp-note" rows="3" maxlength="600"
      placeholder="anything that helps us look into it (optional)"></textarea>
    <p class="us-error" id="rp-error" role="alert"></p>
    <div class="rw-foot"><span></span>
      <button type="button" class="btn small solid" id="rp-send">send report</button></div>`;
  $('rp-send').addEventListener('click', async () => {
    const reason = $('report-body').querySelector('input[name="rp-reason"]:checked')?.value;
    if (!reason) { $('rp-error').textContent = 'pick a reason first'; return; }
    $('rp-send').disabled = true;
    const r = await fetch('/api/report', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ artistId, reason, note: $('rp-note').value.trim() }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('rp-error').textContent = d.error || 'could not send'; $('rp-send').disabled = false; return; }
    $('report-body').innerHTML = `
      <p class="auth-title">Thank you</p>
      <p class="auth-note">Your report is with the moderators. If it needs action, it will get it.</p>`;
    setTimeout(closeReportPop, 1800);
  });
  $('report-close').onclick = closeReportPop;
  $('report-pop').hidden = false;
  document.body.classList.add('modal-open');
}

// --- your room ---------------------------------------------------------------
// The storefront customization a gallery would recognise. Curators control a
// small vocabulary — the wall, the hang, what greets you at the entrance, the
// atmosphere — and that is exactly what an artist gets here. Never raw markup
// and never a free colour picker: the room stays ajiwai's architecture with
// the artist's choices inside it.
const ROOM_WALLS = [
  ['gesso', 'white cube'],
  ['bone', 'warm white'],
  ['dove', 'pale grey'],
  ['slate', 'photography grey'],
  ['charcoal', 'near black'],
  ['viridian', 'gallery green'],
  ['oxblood', 'salon red'],
  ['prussian', 'deep blue'],
];
// The wordmark and the tabs sit on the room now, so they need an ink. Auto
// reads the banner (or the wall when there is none); the other two are for the
// photograph auto cannot read as one number, dark on the left where the logo
// is and bright on the right where the tabs are.
const ROOM_CHROMES = [
  ['auto', 'auto', 'reads your photograph, or the wall when there is none'],
  ['light', 'light', 'white lettering, for a dark photograph'],
  ['dark', 'dark', 'dark lettering, for a pale photograph'],
];

const ROOM_HANGS = [
  ['gallery', 'gallery', 'an even grid, quiet spacing'],
  ['eyeline', 'eye line', 'one work per wall, museum pacing'],
  ['salon', 'salon', 'a dense cluster, floor to ceiling'],
];
// tiny line-art diagrams, same hairline style as the upload studio's slots
const ROOM_HANG_ART = {
  gallery: '<rect x="4" y="5" width="10" height="8"/><rect x="17" y="5" width="10" height="8"/><rect x="30" y="5" width="10" height="8"/><rect x="4" y="17" width="10" height="8"/><rect x="17" y="17" width="10" height="8"/><rect x="30" y="17" width="10" height="8"/>',
  eyeline: '<path d="M2 15h10M32 15h10" stroke-dasharray="2 3"/><rect x="15" y="8" width="14" height="14"/>',
  salon: '<rect x="4" y="3" width="12" height="9"/><rect x="18" y="4" width="8" height="6"/><rect x="28" y="3" width="12" height="12"/><rect x="4" y="14" width="8" height="12"/><rect x="14" y="12" width="12" height="8"/><rect x="14" y="22" width="12" height="5"/><rect x="28" y="17" width="12" height="9"/>',
};

// The demo room's dressing. Canon lives in site_config (admin-written via
// /api/demo-studio); a visitor's redecoration lives in sessionStorage and dies
// with the tab, which is the whole reset mechanism. `featured` names an id from
// data/vangogh.json — if the rebuild script ever renames those ids the entrance
// falls back to none rather than breaking, but canon should still be re-set
// after a rebuild. Canon must never embed asset paths the rebuild owns.
const DEMO_STUDIO_DEFAULT = {
  wall: 'prussian', hang: 'eyeline', featured: 'vg-starry-night',
  note: 'I am seeking, I am striving, I am in it with all my heart.',
  listening: '', listeningUrl: '', banner: '', reveal: true, chrome: 'auto', frames: {},
};
let demoCanon = null;
async function demoStudio() {
  if (!demoCanon) {
    let fetched = {};
    try { fetched = (await (await fetch('/api/demo-studio')).json()).studio ?? {}; } catch { /* default */ }
    demoCanon = Object.keys(fetched).length ? fetched : DEMO_STUDIO_DEFAULT;
  }
  let session = null;
  try { session = JSON.parse(sessionStorage.getItem('ajw_demo_studio') || 'null'); } catch { /* none */ }
  return { ...demoCanon, ...(session ?? {}) };
}

// The way back from a preview. Fixed, above the room, and it is the only thing
// on screen that belongs to the editor while previewing, so it says so.
function showRoomPreviewBar() {
  let bar = document.getElementById('rw-preview-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'rw-preview-bar';
    bar.innerHTML = `<span>previewing your room</span>
      <button type="button" class="btn small solid" id="rw-preview-back">\u2190 back to customize</button>`;
    document.body.appendChild(bar);
    bar.querySelector('#rw-preview-back').addEventListener('click', returnToRoomEditor);
  }
  bar.hidden = false;
}

// TWO functions, because leaving a preview has two meanings and one of them
// must not reopen anything. Going BACK means "I have looked, return me to the
// editor"; navigating away means "I am done, the preview is over". Merging
// them, which is how this shipped, made switchTab unable to dismiss the bar
// without popping the room editor open over Explore. (ajiwai-ea's catch.)
function dismissRoomPreview() {
  const bar = document.getElementById('rw-preview-bar');
  if (bar) bar.hidden = true;
}

function returnToRoomEditor() {
  dismissRoomPreview();
  // the editor was only hidden, never torn down, so every unsaved choice is
  // still sitting in it
  if (document.getElementById('room-pop')) {
    $('room-pop').hidden = false;
    document.body.classList.add('modal-open');
  }
}

function closeRoomEditor() {
  dismissRoomPreview();
  $('room-pop').hidden = true;
  document.body.classList.remove('modal-open');
}

async function openRoomEditor(opts = {}) {
  // Two ways into Vincent's room: a demo visitor playing (their changes live in
  // the tab and reset), or an admin dressing it from their own studio, whose
  // "set as the default" writes the canon everyone resets to. Signing in ends
  // demo mode by design, so those are different people by construction.
  const isDemo = opts?.demo === true || !!account?.demo;
  const realAdmin = !!account?.isAdmin;
  // Dress the room before the editor opens over it. Your own storefront renders
  // plain (see `dressed` in openArtistView), which is right for walking past
  // your own page and wrong for this: the crop editor's live preview reads
  // .av-banner, and without it a drag moves the small preview while the room
  // behind it sits still. That failure is silent, through a null check that
  // reads as defensive, which is why it is closed here rather than there.
  const dress = account?.studio ?? {};
  if (!isDemo && account && !$('artist-view').hidden
    && new URL(location.href).searchParams.get('artist') === account.id
    && (dress.banner || (dress.wall && dress.wall !== 'gesso'))
    && !document.querySelector('.av-banner')) {
    await openArtistView(account.id, { dressed: true, arrive: false });
  }
  let baseStudio;
  if (isDemo) baseStudio = await demoStudio();
  else if (!requireReal()) return;
  const sel = {
    wall: 'gesso', hang: 'gallery', featured: '', note: '', listening: '', listeningUrl: '',
    banner: '', bannerAlpha: 50, reveal: true, chrome: 'auto', frames: {},
    ...(isDemo ? baseStudio : (account.studio ?? {})),
  };
  sel.bannerAlpha = Math.min(100, Math.max(5, Number(sel.bannerAlpha) || 50));
  // Where the banner is looking. `d` is the wide framing and `m` an optional
  // second one for narrow screens; null means a phone inherits the wide one,
  // which is what every banner saved before this feature existed does.
  {
    const raw = (sel.bannerCrop && typeof sel.bannerCrop === 'object') ? sel.bannerCrop : {};
    sel.bannerCrop = {
      d: clampCrop(raw.d),
      m: raw.m ? clampCrop(raw.m) : null,
    };
  }
  let cropTab = 'd';
  // up to three, ordered; the legacy single `featured` seeds slot one
  sel.frames = (sel.frames && typeof sel.frames === 'object') ? { ...sel.frames } : {};
  sel.featuredList = (Array.isArray(sel.featuredList) && sel.featuredList.length
    ? sel.featuredList : (sel.featured ? [{ id: sel.featured, frame: '' }] : []))
    .slice(0, 3).map((f) => ({ id: f.id, frame: f.frame || '' }));
  let works = [];
  if (isDemo) {
    const vg = await loadVanGogh();
    works = vg.works.filter((w) => !w.sold)
      .map((w) => ({ id: w.id, title: w.title, status: 'live', media: [w.image] }));
  } else {
    try {
      works = ((await (await fetch('/api/listings')).json()).listings ?? [])
        .filter((l) => l.status === 'live');
    } catch { /* offline: everything but the entrance strip still works */ }
  }

  $('room-body').innerHTML = `
    <p class="auth-title">${isDemo ? 'Dress the demo' : 'Your room'}</p>
    <p class="auth-note">${isDemo
    ? `Play with Vincent's room: the wall, the hang, what greets people first. Save
       keeps the changes in this tab only, and the room resets for every visitor.${realAdmin
    ? ' Set as the default makes them the room everyone opens.' : ''}`
    : 'The choices a gallery makes: the wall, the hang, what greets people first. Your works stay exactly as you listed them.'}</p>
    <div class="rw-field"><span>The wall</span>
      <div class="rw-swatches">${ROOM_WALLS.map(([k, label]) => `
        <button type="button" class="rw-swatch${sel.wall === k ? ' on' : ''}" data-wall="${k}"
          title="${label}" aria-label="${label}"></button>`).join('')}</div>
      <em class="rw-walllabel" id="rw-walllabel"></em>
      <label class="mini-toggle rw-reveal"><input type="checkbox" id="rw-reveal"${sel.reveal !== false ? ' checked' : ''}>
        reveal the wall as visitors arrive</label>
      <div class="rw-chrome" id="rw-chrome">
        <span class="rw-chrome-label">The header over it</span>
        ${ROOM_CHROMES.map(([k, label, hint]) => `
          <button type="button" class="rw-chip${(sel.chrome || 'auto') === k ? ' on' : ''}"
            data-chrome="${k}" title="${hint}">${label}</button>`).join('')}
      </div></div>
    <div class="rw-field"><span>The hang</span>
      <div class="rw-hangs">${ROOM_HANGS.map(([k, label, hint]) => `
        <button type="button" class="rw-hang${sel.hang === k ? ' on' : ''}" data-hang="${k}">
          <svg viewBox="0 0 44 30" aria-hidden="true">${ROOM_HANG_ART[k]}</svg>
          <b>${label}</b><span>${hint}</span></button>`).join('')}</div></div>
    <div class="rw-field"><span>Featured pieces <i class="opt">up to three hang large, in the order you pick; the rest are the gallery</i></span>
      ${works.length ? `<div class="rw-entrance">${works.map((w) => `
        <button type="button" class="rw-work" data-id="${esc(w.id)}" title="${esc(w.title || 'untitled')}">
          <img src="${esc(w.media?.[0] ?? '')}" alt=""></button>`).join('')}</div>
      <div id="rw-featrows"></div>`
    : '<p class="pf-empty">your live works will appear here to choose from</p>'}
      ${works.length ? `<div class="rw-field rw-galframes"><span>Frames in the gallery
        <i class="opt">the pieces that are not featured; one choice for the wall, or set them piece by piece</i></span>
        <div id="rw-galstrip"></div>
        <button type="button" class="ghost-btn rw-per-toggle" id="rw-per-toggle">set them piece by piece</button>
        <div id="rw-perrows" hidden></div></div>` : ''}
      <input id="rw-note" maxlength="200" value="${esc(sel.note)}"
        placeholder="wall text under it, a line in your own voice"></div>
    ${(!isDemo || realAdmin) ? `<div class="rw-field"><span>A studio photograph <i class="opt">a wide image across the top (optional)</i></span>
      <div class="rw-banner${sel.banner ? ' has-img' : ''}" id="rw-banner-box">
        ${sel.banner ? `<img id="rw-banner-img" src="/api/media/${esc(sel.banner)}" alt="">` : ''}
        <label class="rw-drop" for="rw-banner-file" id="rw-banner-add">
          <span class="rw-drop-ico" aria-hidden="true">\u2b06</span>
          <span class="rw-drop-main">${sel.banner ? 'replace this photograph' : 'upload a photograph'}</span>
          <span class="rw-drop-sub">or drop one here \u00b7 JPG, PNG or WebP</span>
        </label>
        <button type="button" class="ghost-btn" id="rw-banner-clear"${sel.banner ? '' : ' hidden'}>remove</button>
        <input type="file" id="rw-banner-file" accept="image/jpeg,image/png,image/webp" hidden>
        <em class="rw-banner-note" id="rw-banner-note"></em>
      </div>
      <label class="rw-alpha" id="rw-alpha-row"${sel.banner ? '' : ' hidden'}>
        <span>presence</span>
        <input type="range" id="rw-banner-alpha" min="5" max="100" step="5" value="${sel.bannerAlpha}">
        <em id="rw-alpha-val">${sel.bannerAlpha}%</em>
      </label>
      <div id="rw-crop-row"${sel.banner ? '' : ' hidden'}>
        <div class="rw-crop-tabs">
          <button type="button" class="rw-chip" id="rw-crop-wide" data-tab="d">wide screen</button>
          <button type="button" class="rw-chip" id="rw-crop-phone" data-tab="m">phone</button>
          <button type="button" class="ghost-btn" id="rw-crop-reset">recentre</button>
        </div>
        <div class="rw-crop" id="rw-crop">
          ${sel.banner ? `<img id="rw-crop-img" src="/api/media/${esc(sel.banner)}" alt="">` : ''}
        </div>
        <label class="rw-zoom">
          <span>zoom</span>
          <input type="range" id="rw-crop-zoom" min="100" max="300" step="1" value="100">
          <em id="rw-zoom-val">100%</em>
        </label>
        <em class="rw-crop-hint" id="rw-crop-hint"></em>
      </div></div>` : ''}
    <div class="rw-field"><span>In the studio &#9834;</span>
      <div class="rw-listenwrap">
        <input id="rw-listening" maxlength="120" value="${esc(sel.listening)}"
          placeholder="what plays while you work" autocomplete="off">
        <div class="rw-menu" id="rw-spotmenu" hidden></div>
      </div>
      <input id="rw-listening-url" maxlength="300" value="${esc(sel.listeningUrl)}"
        placeholder="a link to it (optional)">
      <em class="rw-banner-note">a spotify link becomes a small player on your page</em></div>
    <p class="us-error" id="rw-error" role="alert"></p>
    <div class="rw-foot">
      <button type="button" class="ghost-btn" id="rw-view">${isDemo ? 'see the room' : 'see your room'}</button>
      <span class="rw-foot-btns">
        ${isDemo && realAdmin ? '<button type="button" class="btn small" id="rw-canon">set as the default</button>' : ''}
        <button type="button" class="btn small solid" id="rw-save">save</button>
      </span>
    </div>`;

  const wallLabel = () => {
    $('rw-walllabel').textContent = ROOM_WALLS.find(([k]) => k === sel.wall)?.[1] ?? '';
  };
  wallLabel();
  $('room-body').querySelectorAll('.rw-chip[data-chrome]').forEach((b) => b.addEventListener('click', () => {
    sel.chrome = b.dataset.chrome;
    $('room-body').querySelectorAll('.rw-chip[data-chrome]')
      .forEach((o) => o.classList.toggle('on', o === b));
  }));
  $('room-body').querySelectorAll('.rw-swatch').forEach((b) => b.addEventListener('click', () => {
    sel.wall = b.dataset.wall;
    $('room-body').querySelectorAll('.rw-swatch').forEach((o) => o.classList.toggle('on', o === b));
    wallLabel();
  }));
  $('room-body').querySelectorAll('.rw-hang').forEach((b) => b.addEventListener('click', () => {
    sel.hang = b.dataset.hang;
    $('room-body').querySelectorAll('.rw-hang').forEach((o) => o.classList.toggle('on', o === b));
  }));
  // ---- one frame strip, used by the entrance rows and the gallery ----------
  // The swatches ARE the frames, scaled down: you pick a picture of the result,
  // never a name. Painting a swatch is async (an atlas build or a canvas
  // rescale), so it is a function both callers share rather than two copies.
  const paintFrameSwatch = (sw) => {
    const id = sw.dataset.frame;
    const thumbImg = sw.querySelector('img');
    if (!id || !thumbImg) return;
    if (id.startsWith('wood-')) {
      // the atlas is a hollow 720px ring; shown raw at swatch size the
      // transparent middle swallows it. Scale the whole ring down.
      const a = woodAtlas(id);
      if (!a) return;
      const c = document.createElement('canvas');
      c.width = 84; c.height = 64;
      c.getContext('2d').drawImage(a.canvas, 0, 0, a.w, a.h, 0, 0, 84, 64);
      thumbImg.src = c.toDataURL('image/png');
    } else if (ORNATE_BY_ID[id]) {
      frameThumb(id, ORNATE_BY_ID[id].defaultTone, 84, 64)
        .then((url) => { if (url) thumbImg.src = url; });
    }
  };
  const frameSwatchesHtml = (current) => `<div class="rw-swatches">
      <button type="button" class="rw-sw rw-sw-none${current ? '' : ' on'}"
        data-frame="" title="no frame">none</button>
      ${ORNATE_FRAMES.map((fr) => `<button type="button" class="rw-sw${current === fr.id ? ' on' : ''}"
        data-frame="${esc(fr.id)}" title="${esc(fr.name)}"><img alt=""></button>`).join('')}
      ${WOOD_POOL.map((fr) => `<button type="button" class="rw-sw rw-sw-wood${current === fr.id ? ' on' : ''}"
        data-frame="${esc(fr.id)}" title="${esc(fr.name)}"><img alt=""></button>`).join('')}
    </div>`;
  const wireFrameStrip = (box, onPick) => {
    box.querySelectorAll('.rw-sw').forEach((sw) => {
      paintFrameSwatch(sw);
      sw.addEventListener('click', () => {
        box.querySelectorAll('.rw-sw').forEach((o) => o.classList.toggle('on', o === sw));
        onPick(sw.dataset.frame);
      });
    });
  };

  // ---- frames for the gallery ----------------------------------------------
  // The pieces that are not featured. One strip sets the whole wall, which is
  // the usual answer; the per-piece rows are there for the piece that wants
  // something else, and are built only when asked because each row paints
  // twenty swatches and most artists will never open it.
  const galleryWorks = () => works.filter((w) => !sel.featuredList.some((f) => f.id === w.id));
  const paintGalleryFrames = () => {
    const strip = $('rw-galstrip');
    if (!strip) return;
    const gw = galleryWorks();
    const frames = gw.map((w) => sel.frames[w.id] || '');
    const common = frames.every((f) => f === frames[0]) ? (frames[0] || '') : '';
    strip.innerHTML = frameSwatchesHtml(common);
    wireFrameStrip(strip, (id) => {
      for (const w of gw) { if (id) sel.frames[w.id] = id; else delete sel.frames[w.id]; }
      if (!$('rw-perrows').hidden) paintPerPiece();
    });
  };
  const paintPerPiece = () => {
    const rows = $('rw-perrows');
    if (!rows) return;
    rows.innerHTML = galleryWorks().map((w) => `
      <div class="rw-featrow" data-id="${esc(w.id)}">
        <div class="rw-fr-head"><span>${esc(w.title || 'untitled')}</span>
          <i class="rw-fr-name">${esc(frameName(sel.frames[w.id] || ''))}</i></div>
        <div class="rw-fr-body">
          <img class="rw-fr-prev" src="${esc(w.media?.[0] ?? '')}" alt="">
          ${frameSwatchesHtml(sel.frames[w.id] || '')}
        </div>
      </div>`).join('') || '<p class="pf-empty">every piece is at the entrance</p>';
    rows.querySelectorAll('.rw-featrow').forEach((row) => {
      const id = row.dataset.id;
      const prev = row.querySelector('.rw-fr-prev');
      const wear = () => ornateBorder(prev, sel.frames[id] || '', { minPx: 7, maxPx: 12 });
      wear();
      wireFrameStrip(row, (fid) => {
        if (fid) sel.frames[id] = fid; else delete sel.frames[id];
        row.querySelector('.rw-fr-name').textContent = frameName(fid);
        wear();
      });
    });
  };
  $('rw-per-toggle')?.addEventListener('click', () => {
    const rows = $('rw-perrows');
    const opening = rows.hidden;
    rows.hidden = !opening;
    $('rw-per-toggle').textContent = opening ? 'one frame for the wall' : 'set them piece by piece';
    if (opening) paintPerPiece();
  });

  const paintFeatured = () => {
    sel.featured = sel.featuredList[0]?.id ?? '';   // legacy mirror, always slot one
    $('room-body').querySelectorAll('.rw-work').forEach((o) => {
      const at = sel.featuredList.findIndex((f) => f.id === o.dataset.id);
      o.classList.toggle('on', at >= 0);
      if (at >= 0) o.dataset.ord = at + 1; else delete o.dataset.ord;
    });
    const rows = $('rw-featrows');
    if (!rows) return;
    rows.innerHTML = sel.featuredList.map((f, k) => {
      const w = works.find((x) => x.id === f.id);
      return `<div class="rw-featrow" data-k="${k}">
        <div class="rw-fr-head"><b>${k + 1}</b><span>${esc(w?.title || 'untitled')}</span>
          <i class="rw-fr-name">${esc(frameName(f.frame))}</i>
          ${sel.featuredList.length > 1 ? `<button type="button" class="ghost-btn rw-fr-all"
            title="every featured piece gets this frame">apply to all</button>` : ''}</div>
        <div class="rw-fr-body">
          <img class="rw-fr-prev" src="${esc(w?.media?.[0] ?? '')}" alt="">
          <div class="rw-swatches">
            <button type="button" class="rw-sw rw-sw-none${f.frame ? '' : ' on'}"
              data-frame="" title="no frame">none</button>
            ${ORNATE_FRAMES.map((fr) => `<button type="button" class="rw-sw${f.frame === fr.id ? ' on' : ''}"
              data-frame="${esc(fr.id)}" title="${esc(fr.name)}"><img alt=""></button>`).join('')}
            ${WOOD_POOL.map((fr) => `<button type="button" class="rw-sw rw-sw-wood${f.frame === fr.id ? ' on' : ''}"
              data-frame="${esc(fr.id)}" title="${esc(fr.name)}"><img alt=""></button>`).join('')}
          </div>
        </div>
      </div>`;
    }).join('');
    // the swatches are the frames themselves, scaled down, and the piece's own
    // thumbnail wears whichever one is chosen — you see the result, not a name
    rows.querySelectorAll('.rw-featrow').forEach((row) => {
      const k = Number(row.dataset.k);
      const prev = row.querySelector('.rw-fr-prev');
      const wear = () => ornateBorder(prev, sel.featuredList[k].frame, { minPx: 7, maxPx: 12 });
      wear();
      row.querySelectorAll('.rw-sw').forEach((sw) => {
        const id = sw.dataset.frame;
        const thumbImg = sw.querySelector('img');
        if (id && thumbImg) {
          if (id.startsWith('wood-')) {
            // the atlas is a hollow 720px ring; shown raw at swatch size the
            // transparent middle swallows it. Scale the whole ring down.
            const a = woodAtlas(id);
            if (a) {
              const c = document.createElement('canvas');
              c.width = 84; c.height = 64;
              c.getContext('2d').drawImage(a.canvas, 0, 0, a.w, a.h, 0, 0, 84, 64);
              thumbImg.src = c.toDataURL('image/png');
            }
          } else {
            frameThumb(id, ORNATE_BY_ID[id].defaultTone, 84, 64)
              .then((url) => { if (url) thumbImg.src = url; });
          }
        }
        sw.addEventListener('click', () => {
          sel.featuredList[k].frame = id;
          row.querySelectorAll('.rw-sw').forEach((o) => o.classList.toggle('on', o === sw));
          row.querySelector('.rw-fr-name').textContent = frameName(id);
          wear();
        });
      });
      // one choice, every wall: copy this row's frame to all featured pieces
      row.querySelector('.rw-fr-all')?.addEventListener('click', () => {
        const f = sel.featuredList[k].frame;
        sel.featuredList.forEach((x) => { x.frame = f; });
        paintFeatured();
      });
    });
    // the gallery is whatever the entrance did not take, so it follows from here
    paintGalleryFrames();
  };
  $('room-body').querySelectorAll('.rw-work').forEach((b) => b.addEventListener('click', () => {
    // tap to feature (order = the order you tap), tap again to unhang
    const at = sel.featuredList.findIndex((f) => f.id === b.dataset.id);
    if (at >= 0) sel.featuredList.splice(at, 1);
    else if (sel.featuredList.length < 3) sel.featuredList.push({ id: b.dataset.id, frame: '' });
    paintFeatured();
  }));
  paintFeatured();
  // the studio photograph rides the same pipeline as artwork photos
  // Dropping a photo on the target does what choosing one does. The label is
  // already the file input's trigger, so this only has to route the dropped
  // file into the same handler rather than duplicate the upload.
  {
    const box = $('rw-banner-box');
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
    box?.addEventListener('dragover', (e) => { stop(e); box.classList.add('rw-dragging'); });
    box?.addEventListener('dragleave', (e) => { stop(e); box.classList.remove('rw-dragging'); });
    box?.addEventListener('drop', (e) => {
      stop(e);
      box.classList.remove('rw-dragging');
      const file = e.dataTransfer?.files?.[0];
      if (!file || !/^image\//.test(file.type)) return;
      // hand it to the input, so there is one upload path and not two
      const dt = new DataTransfer();
      dt.items.add(file);
      const input = $('rw-banner-file');
      input.files = dt.files;
      input.dispatchEvent(new Event('change'));
    });
  }

  $('rw-banner-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    $('rw-banner-note').textContent = 'uploading\u2026';
    try {
      const img = await loadImageFile(file);
      const disp = await variant(img, 1600, 0.85, null);
      sel.banner = await putMedia(disp.blob, 'display', disp.w, disp.h);
      let el = $('rw-banner-img');
      if (!el) {
        el = document.createElement('img');
        el.id = 'rw-banner-img';
        $('room-body').querySelector('.rw-banner').prepend(el);
      }
      el.src = URL.createObjectURL(disp.blob);
      el.style.opacity = (sel.bannerAlpha / 100).toFixed(2);
      $('rw-banner-add').textContent = 'replace it';
      $('rw-banner-clear').hidden = false;
      $('rw-alpha-row').hidden = false;
      $('rw-banner-note').textContent = '';
      // a different photograph is a different framing: start it centred rather
      // than inheriting a crop chosen for the picture it replaced
      sel.bannerCrop = { d: { x: 0, y: 0, z: 1 }, m: null };
      cropTab = 'd';
      const cropRow = $('rw-crop-row');
      if (cropRow) cropRow.hidden = false;
      let cimg = $('rw-crop-img');
      if (!cimg) {
        cimg = document.createElement('img');
        cimg.id = 'rw-crop-img';
        $('rw-crop')?.prepend(cimg);
      }
      cimg.src = el.src;
      paintCrop();
    } catch (err) {
      $('rw-banner-note').textContent = err.message || 'upload failed';
    }
  });
  $('rw-banner-clear')?.addEventListener('click', () => {
    sel.banner = '';
    $('rw-banner-img')?.remove();
    $('rw-banner-add').textContent = 'add one';
    $('rw-banner-clear').hidden = true;
    $('rw-alpha-row').hidden = true;
    $('rw-crop-row')?.setAttribute('hidden', '');
    sel.bannerCrop = { d: { x: 0, y: 0, z: 1 }, m: null };
  });
  const alphaPreview = () => {
    sel.bannerAlpha = Number($('rw-banner-alpha').value);
    $('rw-alpha-val').textContent = `${sel.bannerAlpha}%`;
    const img = $('rw-banner-img');
    if (img?.style) img.style.opacity = (sel.bannerAlpha / 100).toFixed(2);
  };
  $('rw-banner-alpha')?.addEventListener('input', alphaPreview);

  // ---- the banner crop: drag to move it, zoom to fill -----------------------
  // The preview is the room's own frame at editor scale. Its shape mirrors the
  // CSS clamps at a representative width for each breakpoint, including the
  // header's height, because in room-full the banner reaches the top of the
  // page and the artist is framing all of it, not just the part below the nav.
  const CROP_ASPECT = { d: 1440 / 432, m: 390 / 282 };
  const cropOf = () => (cropTab === 'm'
    ? (sel.bannerCrop.m ?? sel.bannerCrop.d)
    : sel.bannerCrop.d);
  const putCrop = (c) => {
    const v = clampCrop(c);
    if (cropTab === 'm') sel.bannerCrop.m = v; else sel.bannerCrop.d = v;
  };
  // The live room sits behind the editor, so a drag can show the real thing.
  // Only when the tab being edited is the one this viewport would actually
  // use, though: previewing the phone framing on a desktop would be a lie.
  const liveBanner = () => {
    const narrow = window.matchMedia(ROOM_NARROW).matches;
    if ((cropTab === 'm') !== narrow) return null;
    return document.querySelector('.av-banner');
  };
  const paintCrop = () => {
    const box = $('rw-crop');
    const img = $('rw-crop-img');
    if (!box) return;
    const c = clampCrop(cropOf());
    box.style.setProperty('--crop-aspect', String(CROP_ASPECT[cropTab] || CROP_ASPECT.d));
    applyCrop(img, c);
    const zoomEl = $('rw-crop-zoom');
    if (zoomEl) zoomEl.value = String(Math.round(c.z * 100));
    const zv = $('rw-zoom-val');
    if (zv) zv.textContent = `${Math.round(c.z * 100)}%`;
    for (const b of $('room-body').querySelectorAll('.rw-crop-tabs .rw-chip')) {
      b.classList.toggle('on', b.dataset.tab === cropTab);
    }
    const phone = $('rw-crop-phone');
    if (phone) phone.textContent = sel.bannerCrop.m ? 'phone' : 'phone (same)';
    const hint = $('rw-crop-hint');
    if (hint) {
      hint.textContent = c.z <= 1
        ? 'zoom in to move it around; a phone follows the wide framing until you give it its own'
        : (cropTab === 'm'
          ? 'drag to choose what a phone sees'
          : 'drag to choose what a wide screen sees');
    }
    const live = liveBanner();
    if (live) {
      applyCrop(live, c);
      if (live.naturalWidth) tintChrome(sel.wall, live, sel.chrome, c);
    }
  };

  {
    const box = $('rw-crop');
    let drag = null;
    box?.addEventListener('pointerdown', (e) => {
      const c = clampCrop(cropOf());
      if (c.z <= 1) return;                     // nothing to move at full frame
      drag = { id: e.pointerId, px: e.clientX, py: e.clientY, x: c.x, y: c.y, z: c.z, w: box.clientWidth, h: box.clientHeight };
      box.setPointerCapture(e.pointerId);
      box.classList.add('dragging');
    });
    box?.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id || !drag.w || !drag.h) return;
      // the preview and the room share proportions, so a percentage of the
      // preview is the same percentage of the frame; no scaling factor needed
      putCrop({
        x: drag.x + ((e.clientX - drag.px) / drag.w) * 100,
        y: drag.y + ((e.clientY - drag.py) / drag.h) * 100,
        z: drag.z,
      });
      paintCrop();
    });
    const end = (e) => {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      box.classList.remove('dragging');
      drag = null;
    };
    box?.addEventListener('pointerup', end);
    box?.addEventListener('pointercancel', end);

    $('rw-crop-zoom')?.addEventListener('input', () => {
      const c = clampCrop(cropOf());
      // clampCrop pulls the pan back in as the zoom drops, so easing out never
      // leaves a strip of empty frame down one edge
      putCrop({ x: c.x, y: c.y, z: Number($('rw-crop-zoom').value) / 100 });
      paintCrop();
    });
    $('rw-crop-reset')?.addEventListener('click', () => {
      putCrop({ x: 0, y: 0, z: 1 });
      paintCrop();
    });
    $('rw-crop-wide')?.addEventListener('click', () => { cropTab = 'd'; paintCrop(); });
    $('rw-crop-phone')?.addEventListener('click', () => {
      // first visit to the phone tab seeds it from the wide framing, so the
      // artist adjusts from what they already have rather than from centre
      if (cropTab !== 'm') {
        if (!sel.bannerCrop.m) sel.bannerCrop.m = { ...sel.bannerCrop.d };
        cropTab = 'm';
      } else if (sel.bannerCrop.m) {
        sel.bannerCrop.m = null;                // tapping it again gives the phone the wide framing back
        cropTab = 'd';
      }
      paintCrop();
    });
    paintCrop();
  }


  // Spotify search under the listening line. Dormant until the server has
  // credentials: `unavailable` stops the querying for the session, and the
  // plain text inputs stand on their own.
  let spotTimer = null;
  let spotDead = false;
  const spotMenu = $('rw-spotmenu');
  $('rw-listening').addEventListener('input', () => {
    if (spotDead) return;
    clearTimeout(spotTimer);
    const q = $('rw-listening').value.trim();
    if (q.length < 3) { spotMenu.hidden = true; return; }
    spotTimer = setTimeout(async () => {
      let d = null;
      try { d = await (await fetch(`/api/spotify?q=${encodeURIComponent(q)}`)).json(); }
      catch { return; }
      if (d?.unavailable) { spotDead = true; spotMenu.hidden = true; return; }
      const results = d?.results ?? [];
      if (!results.length) { spotMenu.hidden = true; return; }
      spotMenu.replaceChildren(...results.map((t) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.innerHTML = `<b>${esc(t.name)}</b><span>${esc(t.by)}${t.type === 'playlist' ? ' \u00b7 playlist' : ''}</span>`;
        b.addEventListener('click', () => {
          $('rw-listening').value = t.by ? `${t.name} \u00b7 ${t.by}` : t.name;
          $('rw-listening-url').value = t.url;
          spotMenu.hidden = true;
        });
        return b;
      }));
      spotMenu.hidden = false;
    }, 320);
  });
  $('rw-listening').addEventListener('keydown', (e) => { if (e.key === 'Escape') spotMenu.hidden = true; });

  $('rw-save').addEventListener('click', async () => {
    const payload = {
      wall: sel.wall, hang: sel.hang, featured: sel.featured,
      featuredList: sel.featuredList,
      note: $('rw-note').value.trim(),
      listening: $('rw-listening').value.trim(),
      listeningUrl: $('rw-listening-url').value.trim(),
      banner: sel.banner ?? '',
      bannerAlpha: sel.bannerAlpha,
      bannerCrop: sel.bannerCrop,
      reveal: $('rw-reveal').checked,
      chrome: sel.chrome || 'auto',
      frames: sel.frames,
    };
    // instant feedback; the server runs the same filter as the authority
    for (const [label, text] of [['wall text', payload.note], ['listening', payload.listening]]) {
      if (!text) continue;
      const v = checkComment(text);
      if (!v.ok) { $('rw-error').textContent = `${label}: ${v.message}`; return; }
    }
    $('rw-error').textContent = '';
    if (isDemo) {
      try { sessionStorage.setItem('ajw_demo_studio', JSON.stringify(payload)); } catch { /* private mode: it lives in memory */ }
      account.studio = payload;
      closeRoomEditor();
      return;
    }
    const r = await fetch('/api/profile', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ section: 'studio', studio: payload }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('rw-error').textContent = d.error || 'could not save'; return; }
    setAccount(d.user);
    closeRoomEditor();
  });
  $('rw-canon')?.addEventListener('click', async () => {
    const payload = {
      wall: sel.wall, hang: sel.hang, featured: sel.featured,
      featuredList: sel.featuredList,
      note: $('rw-note').value.trim(),
      listening: $('rw-listening').value.trim(),
      listeningUrl: $('rw-listening-url').value.trim(),
      banner: sel.banner ?? '',
      bannerAlpha: sel.bannerAlpha,
      bannerCrop: sel.bannerCrop,
      reveal: $('rw-reveal').checked,
      chrome: sel.chrome || 'auto',
      frames: sel.frames,
    };
    const r = await fetch('/api/demo-studio', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ studio: payload }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $('rw-error').textContent = d.error || 'could not set the default'; return; }
    demoCanon = d.studio;
    try { sessionStorage.removeItem('ajw_demo_studio'); } catch { /* ok */ }
    account.studio = d.studio;
    closeRoomEditor();
  });
  // A PREVIEW, not a trip. It shows the settings as they stand in the editor,
  // including the ones you have not saved, and leaving it puts you back in the
  // editor exactly as you left it. Closing the editor here would mean losing
  // every unsaved choice to look at them, which is the wrong way round.
  $('rw-view').addEventListener('click', () => {
    $('room-pop').hidden = true;                  // out of the way, still mounted
    document.body.classList.remove('modal-open');
    openArtistView(isDemo ? 'demo-vangogh' : account.id,
      { asVisitor: true, arrive: false, studioOverride: { ...sel } });
    showRoomPreviewBar();
  });
  $('room-close').onclick = closeRoomEditor;
  $('room-pop').hidden = false;
  document.body.classList.add('modal-open');
}

async function renderStudio() {
  await accountReady;
  if (!account?.roles.includes('artist')) { switchTab('gallery'); return; }
  // the storefront header — how the shop fronts to the world
  $('storefront').innerHTML = `
    ${account.avatar ? `<img src="${esc(account.avatar)}" alt="">` : '<div class="ac-blank sf-blank"></div>'}
    <div class="sf-body">
      <b>${esc(account.artistDisplay || account.name)}</b>
      ${account.demo ? '<p style="color:#0000f6;font-weight:600;font-size:.85rem;margin:.15rem 0 .3rem">Demo artist account</p>' : ''}
      ${account.bio ? `<p>${esc(account.bio)}</p>` : '<p class="pf-empty">add a bio from your profile: it headlines your storefront</p>'}
      ${(account.tags ?? []).length ? `<span class="ac-tags">${account.tags.map((t) => `<i>${esc(t)}</i>`).join('')}</span>` : ''}
      <p class="sf-follow">
        <button type="button" class="sf-count" data-list="followers"><b>–</b> followers</button>
        <button type="button" class="sf-count" data-list="following"><b>–</b> following</button>
      </p>
      <div class="sf-actions" id="sf-actions"></div>
      <div class="sf-edits" id="sf-edits"></div>
    </div>`;
  if (!account.demo) {
    $('sf-edits').replaceChildren(...editButtons(account));
    if (account.isAdmin) {
      const db = document.createElement('button');
      db.className = 'ghost-btn';
      db.type = 'button';
      db.textContent = "dress Vincent's room";
      db.addEventListener('click', () => openRoomEditor({ demo: true }));
      $('sf-edits').appendChild(db);
    }
  }
  // Customize and share live on the storefront itself now — you dress the room
  // standing in it. The demo keeps its button here, where the tour begins.
  if (account.demo) {
    const rb = document.createElement('button');
    rb.className = 'btn small sf-room';
    rb.type = 'button';
    rb.textContent = '\u2726 customize your storefront';
    rb.title = "Dress Vincent's room: it resets for every visitor";
    rb.addEventListener('click', openRoomEditor);
    $('sf-actions').prepend(rb);
  }
  wireAvatarClick($('storefront').querySelector('img, .sf-blank'));
  collapseTagRow($('storefront').querySelector('.ac-tags'));
  loadFollowCounts();
  studioTab(studioLandTab || 'listings'); studioLandTab = null;
  if (account.demo) {
    // the demo storefront: public-domain works listed as they would be by a
    // real seller, one already sold. Nothing here is purchasable.
    const vg = await loadVanGogh();
    $('studio-payout').hidden = true;
    $('new-listing').hidden = true;   // nothing to submit from a demo account
    const live = vg.works.filter((w) => !w.sold);
    const sold = vg.works.filter((w) => w.sold);
    // the sold piece lives under Sales, the way a real sale would
    const salesTab = document.querySelector('#studio-tabs .stab[data-stab="sales"]');
    if (salesTab) salesTab.innerHTML = `Sales${sold.length ? ` <span class="stab-count">${sold.length}</span>` : ''}`;
    $('studio-orders').replaceChildren(...sold.map((w) => {
      const card = document.createElement('div');
      card.className = 'listing-card';
      card.innerHTML = `
        <img src="${esc(w.image)}" alt="">
        <div class="lc-body">
          <b>${esc(w.title)}</b>
          <span class="lc-line">$${(w.priceCents / 100).toLocaleString('en-US')} · ${esc(w.year)} · ${esc(w.place)}</span>
          <span class="status-pill st-completed">Completed</span>
          <span class="lc-note">${esc(w.note)}</span>
        </div>
        <div class="lc-actions"><button type="button" class="ghost-btn">view listing</button></div>`;
      card.addEventListener('click', () => openDemoWork(w));
      return card;
    }));
    $('studio-stats').textContent =
      `${live.length} live · 0 in review · 0 drafts · ${sold.length} sold`
      + ' · a preview of the Artist Studio; sign in to list your own work';
    $('studio-list').replaceChildren(...live.map((w) => {
      const card = document.createElement('div');
      card.className = 'listing-card';
      card.innerHTML = `
        <img src="${esc(w.image)}" alt="">
        <div class="lc-body">
          <b>${esc(w.title)}</b>
          <span class="lc-line">$${(w.priceCents / 100).toLocaleString('en-US')}
            · ${esc(fmtDims(w.widthCm, w.heightCm))} · ${esc(w.medium)}, ${esc(w.year)}</span>
          <span class="lc-line">${esc(w.place)} · <span class="lc-status is-live">live</span></span>
        </div>
        <div class="lc-actions"><button type="button" class="ghost-btn">view listing</button></div>`;
      card.addEventListener('click', () => openDemoWork(w));
      return card;
    }));
    return;
  }
  $('new-listing').hidden = false;
  // Three independent fetches. In series the Studio waited for /api/connect to
  // come back before it even asked for the listings, and the sales tab was not
  // awaited at all, so it landed after the view was already on screen. Started
  // together and settled together, the whole view arrives at once.
  const banner = renderPayoutBanner();
  const sales = renderStudioOrders();
  let listings = [];
  try { listings = (await (await fetch('/api/listings')).json()).listings ?? []; } catch { /* offline */ }
  const by = (s) => listings.filter((l) => l.status === s).length;
  // The banner is what sets ARTIST_SHARE_PCT from /api/connect, and the line
  // below reads it. Starting them together left that read racing the fetch:
  // harmless while every artist is on the default 87, wrong the day one has
  // a manual fee_bps. /api/connect is warmed at sign-in, so this waits on
  // nothing in practice.
  // Ordering only, never coupling: the Studio must still render if the banner
  // fails. loadConnect cannot reject, but renderPayoutBanner does DOM work after
  // it, so without this catch a throw in there would abort the whole view here
  // and leave it revealed but empty.
  await banner.catch((e) => console.error('payout banner failed', e?.message));
  $('studio-stats').textContent =
    `${by('live')} live · ${by('submitted')} in review · ${by('draft') + by('changes_requested')} drafts · ${by('sold')} sold`
    + (Number.isFinite(ARTIST_SHARE_PCT) ? ` · you keep ${ARTIST_SHARE_PCT}% of every sale` : '');
  $('studio-list').replaceChildren(...(listings.length ? listings.map((l) => {
    const card = document.createElement('div');
    card.className = 'listing-card clickable';
    const editable = ['draft', 'changes_requested'].includes(l.status);
    const shots = (l.photos ?? []).length;
    card.innerHTML = `
      <div class="lc-shot">
        ${l.media[0] ? `<img src="${esc(l.media[0])}" alt="">` : '<div class="lc-blank"></div>'}
        ${shots > 1 ? `<i class="mod-shots">${shots}</i>` : ''}
      </div>
      <div class="lc-body">
        <b>${esc(l.title || 'untitled')}</b>
        <span class="lc-line">${l.price_cents ? `$${(l.price_cents / 100).toLocaleString('en-US')}` : 'no price yet'}
          ${l.width_cm ? ` · ${fmtDims(l.width_cm, l.height_cm)}` : ''}</span>
        <span class="status-pill st-${l.status}">${LISTING_STATUS_LABEL[l.status] ?? l.status}</span>
        ${engagementLine(l)}
        ${l.status === 'changes_requested' ? feedbackList(l) : ''}
      </div>
      <div class="lc-actions">
        ${editable ? '<button class="ghost-btn" data-act="edit">edit</button>' : ''}
        ${editable ? '<button class="ghost-btn" data-act="submit">submit</button>' : ''}
        ${l.status === 'live' ? '<button class="ghost-btn" data-act="pause">pause</button>' : ''}
        ${l.status === 'paused' ? '<button class="ghost-btn" data-act="resume">resume</button>' : ''}
        ${l.status !== 'sold' ? '<button class="ghost-btn" data-act="archive">archive</button>' : ''}
      </div>`;
    // the card opens the full work; the buttons keep their own jobs
    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openListingPop(l);
    });
    card.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', async () => {
      if (b.dataset.act === 'edit') {
        openUploadStudio({ listing: l, onSaved: () => renderStudio(), homeCities: homeCities() });
        return;
      }
      const r = await fetch('/api/listings', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: b.dataset.act, id: l.id }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) alert(d.error ?? 'that didn’t work');
      renderStudio();
      liveLoaded = false;
    }));
    return card;
  }) : [Object.assign(document.createElement('p'),
    { className: 'pf-empty', textContent: 'no listings yet: “+ new listing” to get started' })]));

  // Settle only once the payout banner and the sales tab have landed too, so
  // switchTab fades in a finished view rather than one that grows afterwards.
  await Promise.allSettled([banner, sales]);
}

// A listing or a sale, opened in full: every photo, every detail the artist
// entered, and any feedback waiting on it.
function openWorkPop({ title, statusLabel, statusClass, shots = [],
  headline = '', tags = [], facts = [], note, extra }) {
  const body = $('work-body');
  // The same shape a piece has in Explore, turned vertical: the work first and
  // large, a rail of its other photos, then what it is, then the paperwork
  // folded away. Clicking the hero opens the full-size viewer; the rail swaps
  // the hero rather than leaving the modal.
  body.innerHTML = `
    <div class="work-hero">${shots[0]
    ? `<img id="work-hero-img" src="${esc(shots[0].full || shots[0].thumb)}" alt=""
        title="open full size">`
    : '<span class="no-image"></span>'}</div>
    ${shots.length > 1 ? `<div class="work-thumbs">${shots.map((m, i) => `
      <button type="button" class="work-thumb${i === 0 ? ' on' : ''}" data-i="${i}"
        title="${esc(PHOTO_ROLE[m.role] || m.role || `photo ${i + 1}`)}">
        <img src="${esc(m.thumb || m.full)}" alt="" loading="lazy">
      </button>`).join('')}</div>` : ''}
    <div class="work-head">
      <h3 class="work-title">${esc(title || 'untitled')}</h3>
      ${statusLabel ? `<span class="status-pill st-${esc(statusClass)}">${esc(statusLabel)}</span>` : ''}
    </div>
    ${headline ? `<p class="work-line">${headline}</p>` : ''}
    ${note || ''}
    ${tags.length || facts.length ? `<details class="work-more">
      <summary>more details</summary>
      ${tags.length ? `<div class="art-tags">${tags.map((t) =>
    `<button type="button" class="art-tag" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
      ${factList(facts)}
    </details>` : ''}
    ${extra || ''}`;

  let at = 0;
  $('work-hero-img')?.addEventListener('click', () => openPhotoView(shots, at));
  body.querySelectorAll('.work-thumb').forEach((b) => b.addEventListener('click', () => {
    at = Number(b.dataset.i);
    body.querySelectorAll('.work-thumb').forEach((x) => x.classList.toggle('on', x === b));
    const hero = $('work-hero-img');
    if (hero) hero.src = shots[at].full || shots[at].thumb;
  }));
  // A tag is the same doorway here as in Explore: into the grid, filtered.
  body.querySelectorAll('.art-tag').forEach((btn) => btn.addEventListener('click', () => {
    closeWorkPop();
    switchTab('gallery');
    clearMediumSel({ silent: true });
    persistMediumSel();
    setExploreTag(btn.dataset.tag);
  }));
  $('work-pop').hidden = false;
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => $('work-pop').classList.add('open'));
}

function closeWorkPop() {
  const el = $('work-pop');
  el.classList.remove('open');
  document.body.classList.remove('modal-open');
  setTimeout(() => { el.hidden = true; $('work-body').replaceChildren(); }, 200);
  talk.workId = null;
}

// /api/listings hands back the wizard's photo shape; normalise it to the one
// the strip and the viewer speak.
const listingShots = (l) => (l.photos ?? []).map((ph) => ({
  thumb: ph.thumbUrl || ph.url, full: ph.url, role: ph.role || '',
}));

function openListingPop(l) {
  let styles = [];
  try { styles = JSON.parse(l.styles || '[]'); } catch { /* none */ }
  // What a buyer sees first is what the artist should see first: price, size,
  // medium, right under the title. The rest folds away.
  const headline = [
    l.price_cents ? `<b>$${(l.price_cents / 100).toLocaleString('en-US')}</b>` : '',
    l.width_cm && l.height_cm ? esc(fmtDims(l.width_cm, l.height_cm)) : '',
    esc([l.medium, l.materials].filter(Boolean).join(', ')),
  ].filter(Boolean).join(' · ');
  openWorkPop({
    title: l.title,
    statusLabel: LISTING_STATUS_LABEL[l.status] ?? l.status,
    statusClass: l.status,
    shots: listingShots(l),
    headline,
    tags: readTags(l.tags),
    note: l.status === 'changes_requested' ? feedbackList(l) : '',
    facts: [
      ['description', l.description],
      ['substrate', l.substrate],
      ['year', l.year],
      ['depth', l.depth_cm ? `${l.depth_cm} cm` : ''],
      ['framed', l.framed],
      ['type', l.work_type === 'original' ? 'original'
        : [l.work_type, l.edition_info].filter(Boolean).join(' · ')],
      ['quantity', l.quantity > 1 ? String(l.quantity) : ''],
      ['styles', styles.join(', ')],
      ['signed', l.signed],
      ['provenance', l.provenance],
      ['ships from', [l.ship_from, l.lead_time].filter(Boolean).join(' · ')],
      ['ship note', l.ship_note],
    ],
    // The same conversation the piece has in Explore. Opening your own work
    // from the Studio used to show every fact about it and none of what
    // anyone had said, so the only way to read your own notes was to find the
    // listing in the public grid.
    extra: `<div class="work-engage">${engagementLine(l)}</div>
      <section class="art-talk" id="work-talk"></section>`,
  });
  mountComments(l.id, 'work-talk');
}

// Human-readable payout state for the artist (hold-until-delivered). The funds
// sit with the platform until the piece is delivered and the return window
// passes; the date is when they release to the artist's Stripe balance.
function payoutInfo(o) {
  const when = (ms) => new Date(ms).toLocaleDateString('en-US',
    { month: 'short', day: 'numeric', year: 'numeric' });
  switch (o.payoutStatus) {
    case 'paid_out': return { text: 'Payout sent ✓', tone: 'good' };
    case 'releasing': return { text: 'Payout releasing…', tone: 'good' };
    case 'canceled': return { text: 'Payout canceled (refunded)', tone: 'muted' };
    case 'reversed': return { text: 'Payout reversed (dispute)', tone: 'muted' };
    case 'held':
      return o.payoutReleaseAt
        ? { text: `Payout releases ~${when(o.payoutReleaseAt)}`, tone: 'muted' }
        : { text: 'Payout held until delivered', tone: 'muted' };
    default: return null;
  }
}

function openSalePop(o) {
  const [label] = ORDER_STATUS[o.orderStatus] || [o.orderStatus];
  const when = (ms) => new Date(ms).toLocaleDateString('en-US',
    { month: 'short', day: 'numeric', year: 'numeric' });
  // Prefer the exact per-sale net from the API; fall back to the cached rate.
  const share = o.netCents != null
    ? `$${(o.netCents / 100).toLocaleString('en-US')}`
    : (o.paymentStatus === 'paid' && Number.isFinite(ARTIST_SHARE_PCT)
      ? `$${(Math.round(o.priceCents * ARTIST_SHARE_PCT / 100) / 100).toLocaleString('en-US')}` : '');
  const payout = payoutInfo(o);
  openWorkPop({
    title: o.title,
    statusLabel: label,
    statusClass: o.orderStatus,
    shots: o.media ?? (o.cover ? [{ thumb: o.cover, full: o.cover, role: '' }] : []),
    headline: [
      `sold for <b>$${(o.priceCents / 100).toLocaleString('en-US')}</b>`,
      share ? `your share ${esc(share)}` : '',
    ].filter(Boolean).join(' · '),
    note: payout ? `<p class="work-payout ${payout.tone}">${esc(payout.text)}</p>` : '',
    facts: [
      // where to send it — collected at checkout, present only in the artist's
      // sales view (the API withholds it everywhere else)
      ['ship to', o.shipTo ? [
        o.shipTo.name,
        o.shipTo.address?.line1, o.shipTo.address?.line2,
        [o.shipTo.address?.city, o.shipTo.address?.state, o.shipTo.address?.postal_code]
          .filter(Boolean).join(', '),
        o.shipTo.address?.country,
      ].filter(Boolean).join(' · ') : ''],
      ['buyer email', o.shipTo?.email || ''],
      ['ordered', when(o.createdAt)],
      ['payment', o.paymentStatus],
      ['fulfillment', o.fulfillmentStatus && o.fulfillmentStatus !== 'none'
        ? o.fulfillmentStatus : ''],
      ['tracking', o.tracking],
      ['size', o.widthCm && o.heightCm ? fmtDims(o.widthCm, o.heightCm) : ''],
      ['medium', o.medium],
      ['order', o.id],
    ],
  });
}

// Each artist's effective take-home percentage comes from /api/connect, which
// owns the default and any per-artist override. Null is safer than showing a
// stale hard-coded percentage when that request is unavailable.
let ARTIST_SHARE_PCT = null;

// Payout readiness banner in the Studio. Stripe collects and verifies bank
// details — Ajiwai never sees them. An artist must be payout-ready before a
// listing can go live (enforced server-side too).
// /api/connect asks Stripe for the account's real state, which costs 400-700ms
// — far and away the slowest thing the Studio waits on, and the reason the view
// used to sit blank. Fetched once per page load and shared, and warmed in the
// background at sign-in, so opening the Studio does not pay for it at all.
let connectPromise = null;
function loadConnect({ fresh = false } = {}) {
  if (fresh || !connectPromise) {
    connectPromise = fetch('/api/connect')
      .then((r) => r.json())
      .catch(() => null);          // null means "could not ask", not "not set up"
  }
  return connectPromise;
}

async function renderPayoutBanner() {
  const el = $('studio-payout');
  if (!el) return;
  const s = await loadConnect();
  if (!s) { el.hidden = true; return; }
  if (Number.isFinite(s.artistSharePct)) ARTIST_SHARE_PCT = s.artistSharePct;
  el.hidden = false;
  el.style.cssText = 'margin:.5rem 0 1rem;padding:.85rem 1rem;border-radius:10px;'
    + 'font-size:.9rem;line-height:1.45;display:flex;gap:.75rem;align-items:center;'
    + 'flex-wrap:wrap;justify-content:space-between;'
    + (s.status === 'active'
      ? 'background:rgba(42,127,0,.09);color:#2a7f00;'
      : 'background:#f3f3f3;color:#444;');
  if (s.status === 'active') {
    el.innerHTML = `<span>✓ Payouts are set up. Stripe pays you ${ARTIST_SHARE_PCT}% of each sale `
      + `directly. Ajiwai’s ${100 - ARTIST_SHARE_PCT}% covers the platform and payment processing.</span>`;
    return;
  }
  if (s.status === 'unconfigured') {
    el.innerHTML = '<span>Payouts aren’t enabled on this site yet. Hang tight.</span>';
    return;
  }
  const label = s.detailsSubmitted ? 'Finish payout setup' : 'Set up payouts';
  el.innerHTML = '<span>Set up payouts before your work can go on sale. Stripe handles it '
    + 'securely, and Ajiwai never sees your bank details.</span>'
    + `<button type="button" class="btn small solid go" id="payout-go">${label}</button>`;
  $('payout-go').addEventListener('click', async () => {
    const btn = $('payout-go');
    btn.disabled = true;
    btn.textContent = 'opening Stripe…';
    try {
      const r = await fetch('/api/connect', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'onboard' }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.url) { window.location = d.url; return; }
      btn.disabled = false;
      btn.textContent = label;
      showFlash(d.message || d.error || 'couldn’t start payout setup');
    } catch {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}

// Settings (the blue gear): profile-visibility toggles, moved off the profile.
async function renderSettings() {
  await accountReady;
  if (!account) { switchTab('gallery'); return; }
  // Artists keep their settings inside the Studio — the gear lives there for
  // them now. Buyers and the demo keep the standalone view.
  if (!account.demo && account.roles.includes('artist')) {
    studioLandTab = 'settings';
    switchTab('studio');
    return;
  }
  const home = $('settings-view');
  if ($('settings-body').parentElement !== home) home.appendChild($('settings-body'));
  renderSettingsBody();
}

function renderSettingsBody() {
  const priv = account.pubSections ?? {};
  $('settings-privacy').innerHTML = `
    <label class="mini-toggle"><input type="checkbox" id="pv-public"${account.publicProfile ? ' checked' : ''}> public profile</label>
    <label class="mini-toggle"><input type="checkbox" id="pv-likes"${pubShows(priv, 'likes') ? ' checked' : ''}> show my liked pieces</label>
    <label class="mini-toggle"><input type="checkbox" id="pv-follows"${pubShows(priv, 'follows') ? ' checked' : ''}> show who I follow</label>
    <label class="mini-toggle"><input type="checkbox" id="pv-followers"${pubShows(priv, 'followers') ? ' checked' : ''}> show who follows me</label>
    <label class="mini-toggle"><input type="checkbox" id="pv-purch"${pubShows(priv, 'purchases') ? ' checked' : ''}> show my purchases</label>
    <label class="mini-toggle"><input type="checkbox" id="pv-links"${pubShows(priv, 'links') ? ' checked' : ''}> show my website &amp; social links</label>
    <label class="mini-toggle"><input type="checkbox" id="pv-langs"${pubShows(priv, 'languages') ? ' checked' : ''}> show the languages I speak</label>
    <label class="mini-toggle"><input type="checkbox" id="pv-promo"${account.consentPromo ? ' checked' : ''}> allow Ajiwai to feature my work, with credit</label>
    <label class="mini-toggle" title="on this device"><input type="checkbox" id="pv-music"${musicPlayersOff() ? '' : ' checked'}> play music players on artists' pages</label>`;
  $('pv-music').addEventListener('change', () => {
    try {
      if ($('pv-music').checked) localStorage.removeItem('aj_nomusic');
      else localStorage.setItem('aj_nomusic', '1');
    } catch { /* private mode: the default stands */ }
  });
  for (const pid of ['pv-public', 'pv-likes', 'pv-follows', 'pv-followers', 'pv-purch',
    'pv-links', 'pv-langs', 'pv-promo']) {
    $(pid).addEventListener('change', async () => {
      if (account.demo) { $(pid).checked = !$(pid).checked; openAuthPop(); return; } // demo: sign in to change
      // Only the switch that moved. This list does not know about the
      // storefront's blocks and must not be able to answer for them: sending
      // its seven fields wholesale is what un-hid a hidden bio, because the
      // server filled the three it never heard about with their defaults, and
      // those default to shown.
      const KEY_OF = {
        'pv-likes': 'likes', 'pv-follows': 'follows', 'pv-followers': 'followers',
        'pv-purch': 'purchases', 'pv-links': 'links', 'pv-langs': 'languages',
      };
      const patch = pid === 'pv-public'
        ? { publicProfile: $('pv-public').checked }
        : pid === 'pv-promo'
          ? { consentPromo: $('pv-promo').checked }
        : { [KEY_OF[pid]]: $(pid).checked };
      const r = await fetch('/api/profile', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ section: 'privacy', ...patch }),
      });
      if (r.ok) setAccount((await r.json()).user);
    });
  }

  const n = account.notify ?? { sales: true, comments: true };
  $('settings-notify').innerHTML = `
    <label class="mini-toggle"><input type="checkbox" id="nt-sales"${n.sales ? ' checked' : ''}> tell me when my work sells</label>
    <label class="mini-toggle"><input type="checkbox" id="nt-comments"${n.comments ? ' checked' : ''}> tell me about notes on my work</label>`;
  for (const pid of ['nt-sales', 'nt-comments']) {
    $(pid).addEventListener('change', async () => {
      if (account.demo) { $(pid).checked = !$(pid).checked; openAuthPop(); return; }
      const r = await fetch('/api/profile', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ section: 'notify',
          sales: $('nt-sales').checked, comments: $('nt-comments').checked }),
      });
      if (r.ok) setAccount((await r.json()).user);
    });
  }
}

// The Studio's sub-tabs (Listings / Sales) — a curated workspace, not a dump.
// Where the Studio should open next time it renders — set by redirects (the
// retired Saved page) so deep links land on the right tab rather than Listings.
let studioLandTab = null;

function studioTab(name) {
  document.querySelectorAll('#studio-tabs .stab').forEach((b) =>
    b.classList.toggle('active', b.dataset.stab === name));
  $('stab-listings').hidden = name !== 'listings';
  $('stab-sales').hidden = name !== 'sales';
  const ship = $('stab-shipping');
  if (ship) {
    ship.hidden = name !== 'shipping';
    if (name === 'shipping') renderStudioShipping();
  }
  for (const t of ['saved', 'artists', 'rooms', 'settings']) {
    const pane = $(`stab-${t}`);
    if (pane) pane.hidden = name !== t;
  }
  if (name === 'saved') renderStudioSaved();
  if (name === 'artists') renderStudioArtists();
  if (name === 'rooms') renderStudioRooms();
  if (name === 'settings') {
    // one settings body, adopted wherever it is shown — the buyer view and
    // this pane render the same nodes, so neither copy can drift
    const pane = $('stab-settings');
    if ($('settings-body').parentElement !== pane) pane.appendChild($('settings-body'));
    renderSettingsBody();
  }
}

// Pinned saves and artists hold the top of their Studio tabs; the rest stay
// chronological. Device copy always, account copy when signed in — the same
// arrangement the medium filter uses.
const pinned = { works: new Set(), artists: new Set() };

function adoptPins(data) {
  pinned.works = new Set((data?.works ?? []).map(String));
  pinned.artists = new Set((data?.artists ?? []).map(String));
}

function persistPins() {
  const data = { works: [...pinned.works], artists: [...pinned.artists] };
  try { localStorage.setItem('ajw_pins', JSON.stringify(data)); } catch { /* private mode */ }
  if (!account || account.demo) return;
  clearTimeout(persistPins._t);
  persistPins._t = setTimeout(() => {
    fetch('/api/profile', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ section: 'pins', ...data }),
    }).catch(() => { /* the device copy still holds */ });
  }, 600);
}

function pinBtn(kind, id, redraw) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `pin-btn${pinned[kind].has(String(id)) ? ' on' : ''}`;
  b.title = pinned[kind].has(String(id)) ? 'unpin' : 'pin to the top';
  b.textContent = pinned[kind].has(String(id)) ? '★' : '☆';
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    const k = String(id);
    if (pinned[kind].has(k)) pinned[kind].delete(k); else pinned[kind].add(k);
    persistPins();
    redraw();
  });
  return b;
}

// pinned first (their own order preserved), the rest as given
const pinnedFirst = (items, kind, idOf) => [
  ...items.filter((x) => pinned[kind].has(String(idOf(x)))),
  ...items.filter((x) => !pinned[kind].has(String(idOf(x)))),
];

// A section that pages instead of scrolling forever. Twelve at a time, with
// prev/next underneath when there is more than one page.
function pagedGrid(host, items, makeEl, { size = 12, empty = 'nothing here yet', gridClass = 'pf-likes-grid' } = {}) {
  if (!host) return;
  let page = 0;
  const draw = () => {
    host.replaceChildren();
    if (!items.length) { host.innerHTML = `<p class="pf-empty">${esc(empty)}</p>`; return; }
    const total = Math.ceil(items.length / size);
    page = Math.min(page, total - 1);
    const grid = document.createElement('div');
    grid.className = gridClass;
    grid.replaceChildren(...items.slice(page * size, page * size + size)
      .map((it, i) => makeEl(it, page * size + i)));
    host.appendChild(grid);
    if (total > 1) {
      const nav = document.createElement('p');
      nav.className = 'page-nav';
      nav.innerHTML = `<button type="button" class="ghost-btn pg-prev"${page ? '' : ' disabled'}>‹ prev</button>
        <span>${page + 1} / ${total}</span>
        <button type="button" class="ghost-btn pg-next"${page < total - 1 ? '' : ' disabled'}>next ›</button>`;
      nav.querySelector('.pg-prev').addEventListener('click', () => { page -= 1; draw(); });
      nav.querySelector('.pg-next').addEventListener('click', () => { page += 1; draw(); });
      host.appendChild(nav);
    }
  };
  draw();
}

// Studio · Saved: everything they have hearted, pieces first.
async function renderStudioSaved() {
  await Promise.all([catalogReady, loadLiveArtworks(), loadLikes()]);
  // newest hearts first (the API returns likes newest-first), pinned above all
  const order = new Map(likedOrder.map((id, i) => [String(id), i]));
  const items = pinnedFirst(
    exploreItemsAll().filter((it) => likedSet.has(it.id))
      .sort((a, b) => (order.get(String(a.id)) ?? 1e9) - (order.get(String(b.id)) ?? 1e9)),
    'works', (it) => it.id);
  pagedGrid($('stu-saved'), items, (it, i) => {
    const fig = document.createElement('figure');
    fig.className = 'gallery-item pinnable';
    fig.innerHTML = artImgTag(it.image, it.title, it, i);
    fig.appendChild(heartBtn(it.id));
    fig.appendChild(pinBtn('works', it.id, renderStudioSaved));
    fig.addEventListener('click', () => openArtPop(it));
    return fig;
  }, { empty: 'nothing saved yet; tap ♥ anywhere in Explore' });
}

// Studio · Artists: who they follow.
async function renderStudioArtists() {
  const host = $('stu-artists');
  try {
    const fol = account?.demo
      ? { following: demoFollowing((await (await fetch('/api/artists')).json()).artists) }
      : await (await fetch('/api/follows')).json();
    const cards = pinnedFirst(fol.following ?? [], 'artists', (c) => c.id);
    pagedGrid(host, cards, (c) => {
      const el = artistCardEl(c, true, !account?.demo);
      el.classList.add('pinnable');
      el.appendChild(pinBtn('artists', c.id, renderStudioArtists));
      return el;
    }, { size: 9, gridClass: 'artist-grid', empty: 'no favourite artists yet; follow someone from their page' });
  } catch { host.innerHTML = '<p class="pf-empty">could not load your artists</p>'; }
}

// Studio · Rooms: the rooms they are building in Match My Room, on this device.
async function renderStudioRooms() {
  let recs = [];
  try { recs = (await projectTx('readonly', (s) => s.getAll())) ?? []; } catch { /* idb blocked */ }
  recs.sort((x, y) => y.savedAt - x.savedAt);
  pagedGrid($('stu-rooms'), recs, (rec) => {
    const card = document.createElement('div');
    card.className = 'saved-card';
    card.innerHTML = `<img src="${rec.thumb}" alt="saved room" decoding="async" style="aspect-ratio: 4 / 3">
      <span class="saved-date">${new Date(rec.savedAt).toLocaleDateString(undefined,
    { month: 'short', day: 'numeric' })} · ${rec.data.placed.length} piece${rec.data.placed.length === 1 ? '' : 's'}</span>`;
    card.addEventListener('click', () => { switchTab('match'); restoreProject(rec); });
    return card;
  }, { size: 8, gridClass: 'rooms-grid', empty: 'no rooms in progress; build one in Match My Room' });
}

// The Studio's shipping page: every sellable piece with its estimated carrier
// cost range (from /api/shipping — dims + material decide it) and the artist's
// two decisions: where it ships, and what the buyer pays. Empty price = the
// estimator's protective max is charged at checkout automatically.
async function renderStudioShipping() {
  const el = $('studio-shipping');
  if (!el) return;
  el.replaceChildren(Object.assign(document.createElement('p'),
    { className: 'gallery-note', textContent: 'loading…' }));
  let pieces = [];
  try { pieces = (await (await fetch('/api/shipping')).json()).pieces ?? []; } catch { /* offline */ }
  if (!pieces.length) {
    el.replaceChildren(Object.assign(document.createElement('p'),
      { className: 'pf-empty', textContent: 'no listings yet; shipping options appear here once you have work in the studio.' }));
    return;
  }
  const band = (r) => `$${r[0]}–${r[1]}`;
  const centsVal = (c) => (c == null ? '' : String(Math.round(c / 100)));
  const estLine = (e) => (e.freight
    ? 'over parcel size: needs freight or local delivery; set prices by hand'
    : `typical carrier cost: US ${band(e.us)} · Canada ${band(e.ca)}${e.method === 'tube' ? ' (rolls in a tube)' : ''}`);

  const save = async (payload, btn) => {
    btn.disabled = true;
    const r = await fetch('/api/shipping', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    btn.disabled = false;
    if (!r.ok) { showFlash('couldn’t save shipping, try again'); return false; }
    showFlash('shipping saved');
    return true;
  };
  const readRow = (row) => {
    const us = row.querySelector('.ship-us').value.trim();
    const ca = row.querySelector('.ship-ca').value.trim();
    return {
      shipsTo: row.querySelector('.ship-to').value,
      shipUsCents: us === '' ? null : Math.round(Number(us) * 100),
      shipCaCents: ca === '' ? null : Math.round(Number(ca) * 100),
    };
  };
  const controls = (p) => `
    <select class="ship-to">
      <option value="us"${(p.shipsTo || 'us') === 'us' ? ' selected' : ''}>US only</option>
      <option value="us_ca"${p.shipsTo === 'us_ca' ? ' selected' : ''}>US + Canada</option>
    </select>
    <label>US $<input class="ship-us" type="number" min="0" step="1" value="${esc(centsVal(p.shipUsCents))}" placeholder="auto"></label>
    <label>CA $<input class="ship-ca" type="number" min="0" step="1" value="${esc(centsVal(p.shipCaCents))}" placeholder="auto"></label>`;

  el.replaceChildren();
  // apply-to-all bar: same controls, blank = leave untouched / auto
  const all = document.createElement('div');
  all.className = 'listing-card ship-all';
  all.innerHTML = `<div class="lc-body">
      <b>All pieces</b>
      <span class="lc-note">“auto” charges the top of each piece’s estimate. You keep any saving on the label, and cover any overage.</span>
      <div class="lc-actions ship-controls">${controls({})}
        <button type="button" class="ghost-btn ship-save">apply to all</button></div>
    </div>`;
  all.querySelector('.ship-save').addEventListener('click', async (e) => {
    const v = readRow(all);
    if (await save({ all: v }, e.target)) renderStudioShipping();
  });
  el.appendChild(all);

  for (const p of pieces) {
    const row = document.createElement('div');
    row.className = 'listing-card';
    row.innerHTML = `
      ${p.thumb ? `<img src="${esc(p.thumb)}" alt="">` : '<div class="lc-blank"></div>'}
      <div class="lc-body">
        <b>${esc(p.title)}</b>
        <span class="lc-line">${p.widthCm && p.heightCm ? esc(fmtDims(p.widthCm, p.heightCm)) : ''}${p.priceCents ? ` · $${(p.priceCents / 100).toLocaleString('en-US')}` : ''}</span>
        <span class="lc-note">${esc(estLine(p.estimate))}</span>
        <div class="lc-actions ship-controls">${controls(p)}
          <button type="button" class="ghost-btn ship-save">save</button></div>
      </div>`;
    row.querySelector('.ship-save').addEventListener('click', async (e) => {
      await save({ pieces: [{ id: p.id, ...readRow(row) }] }, e.target);
    });
    el.appendChild(row);
  }
}

// Incoming sales in the Studio — the artist advances each order's fulfillment.
async function renderStudioOrders() {
  const el = $('studio-orders');
  if (!el) return;
  let sales = [];
  try { sales = (await (await fetch('/api/orders')).json()).sales ?? []; } catch { /* offline */ }
  const active = sales.filter((o) => o.orderStatus !== 'cancelled');
  const pending = active.filter((o) => ['paid', 'preparing'].includes(o.orderStatus)).length;
  const tab = document.querySelector('#studio-tabs .stab[data-stab="sales"]');
  if (tab) tab.innerHTML = `Sales${pending ? ` <span class="stab-count">${pending}</span>` : ''}`;
  if (!active.length) {
    el.replaceChildren(Object.assign(document.createElement('p'),
      { className: 'pf-empty', textContent: 'no sales yet: when someone buys your work, it’ll appear here to fulfill.' }));
    return;
  }
  // what this seller has already written, so a rated sale shows the rating
  // rather than asking again. Keyed order:role like the buyer's page.
  const mine = {};
  try {
    ((await (await fetch('/api/reviews?mine=1')).json()).mine || [])
      .forEach((r) => { mine[`${r.orderId}:${r.role || 'buyer'}`] = r; });
  } catch { /* offline: the rows still render, just without their stars */ }
  el.replaceChildren(...active.map((o) => studioOrderCard(o, mine)));
}

function studioOrderCard(o, mine = {}) {
  const [label] = ORDER_STATUS[o.orderStatus] || [o.orderStatus];
  const payout = payoutInfo(o);
  const when = new Date(o.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const card = document.createElement('div');
  card.className = 'listing-card clickable';
  const shots = (o.media ?? []).length;
  card.innerHTML = `
    <div class="lc-shot">
      ${o.cover ? `<img src="${esc(o.cover)}" alt="">` : '<div class="lc-blank"></div>'}
      ${shots > 1 ? `<i class="mod-shots">${shots}</i>` : ''}
    </div>
    <div class="lc-body">
      <b>${esc(o.title)}</b>
      <span class="lc-line">$${(o.priceCents / 100).toLocaleString('en-US')} · ${when}</span>
      <span class="status-pill st-${esc(o.orderStatus)}">${esc(label)}</span>
      ${o.tracking ? `<span class="lc-note">tracking: ${esc(o.tracking)}</span>` : ''}
      ${payout ? `<span class="lc-note pay-${payout.tone}">${esc(payout.text)}</span>` : ''}
    </div>
    <div class="lc-actions"></div>`;
  card.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    openSalePop(o);
  });
  // The seller's half of the review. Same gate as the buyer's: feedback belongs
  // to a completed transaction, so it appears once the piece has arrived rather
  // than while it is still in transit and nobody knows how it went.
  if (o.deliveredAt || ['delivered', 'completed'].includes(o.orderStatus)) {
    const row = document.createElement('div');
    row.className = 'lc-review';
    card.querySelector('.lc-body').appendChild(row);
    mountOrderReview(row, o, mine[`${o.id}:seller`], 'seller');
  }
  const actions = card.querySelector('.lc-actions');
  const act = async (action, tracking) => {
    const r = await fetch('/api/orders', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, id: o.id, tracking }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { showFlash(d.error || 'that didn’t work'); return; }
    renderStudioOrders();
  };
  const addBtn = (text, fn) => {
    const b = document.createElement('button');
    b.className = 'ghost-btn';
    b.textContent = text;
    b.addEventListener('click', fn);
    actions.appendChild(b);
  };
  if (o.orderStatus === 'paid') addBtn('mark preparing', () => act('prepare'));
  if (o.orderStatus === 'paid' || o.orderStatus === 'preparing') {
    addBtn('mark shipped', () => {
      const t = window.prompt('Tracking number (required for payout).\n'
        + 'Ship INSURED for the sale price: a piece damaged in transit is then '
        + "the carrier's bill, not yours:", o.tracking || '');
      if (t === null) return; // cancelled the prompt
      if (!t.trim()) {
        showFlash('A tracking number is required to mark this shipped. For a hand-delivered piece, have the buyer confirm receipt instead.');
        return;
      }
      act('ship', t.trim());
    });
  }
  if (o.orderStatus === 'shipped') addBtn('mark delivered', () => act('deliver'));
  return card;
}

// A quiet, self-contained toast for one-off confirmations (no CSS dependency).
function showFlash(msg) {
  const el = document.createElement('div');
  el.textContent = msg;
  el.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);'
    + 'background:#1c1c1c;color:#fff;padding:12px 18px;border-radius:10px;font-size:.9rem;'
    + 'max-width:90vw;text-align:center;z-index:9999;box-shadow:0 6px 24px rgba(0,0,0,.25);'
    + 'opacity:0;transition:opacity .3s';
  document.body.appendChild(el);
  requestAnimationFrame(() => { el.style.opacity = '1'; });
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 400); }, 4600);
}

// Handle returns from Stripe (checkout success/cancel, Connect onboarding).
// Set when the buyer confirms receipt; read once by the next renderOrders to
// open that order's review, then cleared. One-shot, like the Stripe returns.
let promptReviewOrder = null;
let pendingStudioReturn = false;
let pendingOrdersReturn = false;
function handleReturnParams() {
  const p = new URLSearchParams(location.search);
  const checkout = p.get('checkout');
  const connect = p.get('connect');
  if (checkout === 'success') {
    showFlash('Thank you, your order is confirmed. The artist will be notified to prepare it. ♥');
    pendingOrdersReturn = true; // drop them on Orders once the account loads
  } else if (checkout === 'cancel') {
    showFlash('Checkout canceled. The piece is still available whenever you’re ready.');
  }
  if (connect) pendingStudioReturn = true; // acted on once the account loads
  if (checkout || connect) history.replaceState({}, '', location.pathname);
}

// A buyer's orders with human-readable status.
const ORDER_STATUS = {
  paid: ['Payment confirmed', 'The artist has been notified to prepare your piece.'],
  preparing: ['Being prepared', 'The artist is getting your piece ready to ship.'],
  shipped: ['Shipped', 'It’s on its way to you.'],
  delivered: ['Delivered', 'Enjoy it. ♥'],
  completed: ['Completed', ''],
  cancelled: ['Cancelled', 'This didn’t go through. You weren’t charged.'],
  refunded: ['Refunded', 'This order was refunded.'],
  partially_refunded: ['Partially refunded', ''],
  disputed: ['Payment under review', 'We’re looking into a payment dispute on this order.'],
};

async function renderOrders() {
  await accountReady;
  if (!account || account.demo) { switchTab('gallery'); return; }
  const wrap = $('orders-list');
  wrap.replaceChildren(Object.assign(document.createElement('p'),
    { className: 'gallery-note', textContent: 'loading…' }));
  // reconcile any just-completed checkout server-side before listing
  try { await fetch('/api/confirm', { method: 'POST' }); } catch { /* best-effort */ }
  let orders = [];
  try { orders = (await (await fetch('/api/orders')).json()).purchases ?? []; } catch { /* offline */ }
  if (!orders.length) {
    wrap.replaceChildren(Object.assign(document.createElement('p'),
      { className: 'pf-empty', textContent: 'no orders yet: when you buy a piece it’ll appear here with its status.' }));
    return;
  }
  const ymd = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
  };
  // What this buyer has already said about each order, keyed by order id, so a
  // rated piece shows its stars instead of asking again.
  const myReviews = {};
  try {
    ((await (await fetch('/api/reviews?mine=1')).json()).mine || [])
      .forEach((r) => { myReviews[`${r.orderId}:${r.role || 'buyer'}`] = r; });
  } catch { /* rating rows simply don't render pre-filled */ }
  wrap.replaceChildren(...orders.map((o) => {
    const [label, note] = ORDER_STATUS[o.orderStatus] || [o.orderStatus, ''];
    const when = new Date(o.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const card = document.createElement('div');
    card.className = 'listing-card';
    // The buyer confirms receipt once it has arrived: this releases the artist's
    // payment sooner than the automatic timer. deliveredAt is set only by this
    // confirmation, so its absence means the buyer has not confirmed yet.
    // The buyer can confirm receipt from the moment it's on the way, including a
    // hand-delivered piece that never got a tracking number. Confirming releases
    // the artist's payment (delivered + return window), sooner than the timer.
    const canConfirm = !o.deliveredAt && ['preparing', 'shipped', 'delivered'].includes(o.orderStatus);
    card.innerHTML = `
      ${o.cover ? `<img src="${esc(o.cover)}" alt="">` : '<div class="lc-blank"></div>'}
      <div class="lc-body">
        <b>${esc(o.title)}</b>
        <span class="lc-line">${o.artistName ? `by ${esc(o.artistName)} · ` : ''}$${(o.priceCents / 100).toLocaleString('en-US')} · ${when}</span>
        <span class="status-pill st-${esc(o.orderStatus)}">${esc(label)}</span>
        ${note ? `<span class="lc-note">${esc(note)}</span>` : ''}
        ${o.tracking ? `<span class="lc-note">tracking: ${esc(o.tracking)}</span>` : ''}
        ${canConfirm ? '<span class="lc-note">Received it? Confirm so the artist can be paid.</span>' : ''}
        ${canConfirm && o.payoutReleaseAt ? `<span class="lc-note">Note: if you don’t confirm receipt by ${ymd(o.payoutReleaseAt)}, payment releases to the artist automatically.</span>` : ''}
        <div class="lc-actions"></div>
      </div>`;
    // Feedback belongs to a piece the buyer is living with, so the stars only
    // appear once it has arrived (confirmed, or the status says delivered).
    if (o.deliveredAt || ['delivered', 'completed'].includes(o.orderStatus)) {
      const row = document.createElement('div');
      row.className = 'lc-review';
      card.querySelector('.lc-body').appendChild(row);
      const ask = promptReviewOrder === o.id;
      mountOrderReview(row, o, myReviews[`${o.id}:buyer`], 'buyer', ask);
      if (ask) {
        promptReviewOrder = null;
        requestAnimationFrame(() => row.scrollIntoView({ behavior: 'smooth', block: 'center' }));
      }
    }
    if (canConfirm) {
      const b = document.createElement('button');
      b.className = 'ghost-btn';
      b.textContent = 'Confirm received';
      b.addEventListener('click', async () => {
        // Irreversible and it moves money: make the buyer say it twice.
        if (!window.confirm('Confirm you’ve received this piece? This releases payment to the artist and can’t be undone.')) return;
        b.disabled = true;
        const r = await fetch('/api/orders', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'confirm_received', id: o.id }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { b.disabled = false; showFlash(d.error || 'that didn’t work'); return; }
        showFlash('Thanks for confirming. ♥');
        // Confirming receipt is the moment the piece becomes reviewable, for
        // BOTH sides: the buyer is asked here and now, and the seller's own row
        // in the Studio unlocks the same form the next time they open it. The
        // flag survives exactly one re-render and then clears itself, so a
        // revisit to the orders page is not nagged a second time.
        promptReviewOrder = o.id;
        renderOrders();
      });
      card.querySelector('.lc-actions').appendChild(b);
    }
    return card;
  }));
}

// The buyer's stars for one order. Tapping a star opens the rest of the form
// (note + name checkbox); saving upserts, so a rating can always be revised.
// The name checkbox is the aliasing decision: OFF (the default) publishes the
// review as "a collector" — the buyer's identity never reaches the storefront
// unless they tick it, and the server resolves the name either way.
// Who is speaking decides the words. The mechanics are identical in both
// directions — stars, an optional note, and the name checkbox that decides
// whether the author is named or aliased — so the difference is copy, not code.
const REVIEW_COPY = {
  buyer: {
    ask: 'how is it living with you?',
    nudge: 'it has arrived. how is it living with you?',
    note: 'a note for the artist’s page (optional)',
    alias: 'show my name with it (otherwise it reads “a collector”)',
  },
  seller: {
    ask: 'how was this sale to see through?',
    nudge: 'it has arrived. how was this sale to see through?',
    note: 'a note for this collector’s page (optional)',
    alias: 'show my name with it (otherwise it reads “the artist”)',
  },
};

function mountOrderReview(host, order, existing, role = 'buyer', prompt = false) {
  const copy = REVIEW_COPY[role] || REVIEW_COPY.buyer;
  let stars = existing?.stars || 0;
  let open = false;
  // A prompt is an invitation, never a demand: it opens the ask and draws the
  // eye, and a review that is never written stays absent rather than nagging.
  if (prompt && !existing) host.classList.add('lc-review-ask');
  const paint = () => {
    host.innerHTML = `
      <span class="lc-rate-lede">${existing ? 'your rating'
    : (prompt ? copy.nudge : copy.ask)}</span>
      <span class="lc-stars" role="radiogroup" aria-label="rate this piece">
        ${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="lc-star${n <= stars ? ' on' : ''}"
          data-n="${n}" aria-label="${n} star${n === 1 ? '' : 's'}">${n <= stars ? '\u2605' : '\u2606'}</button>`).join('')}
      </span>
      ${open ? `
      <textarea class="lc-rev-note" maxlength="600"
        placeholder="${esc(copy.note)}">${esc(existing?.body || '')}</textarea>
      <label class="lc-rev-name"><input type="checkbox" class="lc-rev-show"${existing?.showName ? ' checked' : ''}>
        ${esc(copy.alias)}</label>
      <button type="button" class="btn small solid lc-rev-save">${existing ? 'update' : 'post'}</button>
      <span class="lc-rev-err" hidden></span>`
    : (existing?.body ? `<span class="lc-rev-quote">\u201c${esc(existing.body)}\u201d</span>` : '')}`;
    host.querySelectorAll('.lc-star').forEach((b) => b.addEventListener('click', () => {
      stars = Number(b.dataset.n);
      open = true;
      paint();
    }));
    host.querySelector('.lc-rev-save')?.addEventListener('click', async () => {
      const err = host.querySelector('.lc-rev-err');
      const btn = host.querySelector('.lc-rev-save');
      btn.disabled = true;
      const body = host.querySelector('.lc-rev-note').value.trim();
      const showName = host.querySelector('.lc-rev-show').checked;
      const r = await fetch('/api/reviews', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderId: order.id, stars, body, showName }),
      }).catch(() => null);
      const d = r ? await r.json().catch(() => ({})) : {};
      if (!r || !r.ok) {
        btn.disabled = false;
        err.textContent = d.error || 'that didn\u2019t save; try again';
        err.hidden = false;
        return;
      }
      existing = { stars, body, showName };
      open = false;
      showFlash('thank you. the artist will see it \u2665');
      paint();
    });
  };
  paint();
}

// listing wizard — same chunked pattern as onboarding
function openListingWizard(existing) {
  const L = existing ?? {};
  const draft = {
    id: L.id ?? null,
    mediaKeys: L.mediaKeys ? [...L.mediaKeys] : [],
    fields: {
      title: L.title ?? '', description: L.description ?? '', year: L.year ?? '',
      workType: L.work_type ?? 'original', editionInfo: L.edition_info ?? '',
      medium: L.medium ?? '', materials: L.materials ?? '',
      styles: (() => { try { return JSON.parse(L.styles || '[]'); } catch { return []; } })(),
      widthCm: L.width_cm ?? '', heightCm: L.height_cm ?? '',
      framed: L.framed ?? 'unframed',
      price: L.price_cents ? L.price_cents / 100 : '', quantity: L.quantity ?? 1,
      shipFrom: L.ship_from ?? '', shipNote: L.ship_note ?? '', leadTime: L.lead_time ?? '',
      aiConfirm: !!L.ai_confirm_at,
    },
  };
  const steps = [
    {
      title: 'Images',
      sub: 'Up to 8; the first is the cover. JPEG, PNG or WebP.',
      html: `
        <div id="lw-previews" class="lw-previews"></div>
        <label class="btn small" for="lw-files">add images</label>
        <input type="file" id="lw-files" accept="image/jpeg,image/png,image/webp" multiple hidden>
        <p class="wz-hint" id="lw-upload-note"></p>`,
      mount() {
        const paint = () => {
          $('lw-previews').innerHTML = draft.mediaKeys.map((k, i) => `
            <span class="lw-thumb"><img src="/api/media/${k}" alt="">
            <button type="button" data-i="${i}" title="remove">✕</button></span>`).join('');
          document.querySelectorAll('.lw-thumb button').forEach((b) =>
            b.addEventListener('click', () => { draft.mediaKeys.splice(Number(b.dataset.i), 1); paint(); }));
        };
        paint();
        $('lw-files').addEventListener('change', async (e) => {
          for (const file of e.target.files) {
            if (draft.mediaKeys.length >= 8) break;
            $('lw-upload-note').textContent = 'uploading…';
            const blob = await resizeToBlob(file, 1600);
            const r = await fetch('/api/media', { method: 'POST', body: blob });
            const d = await r.json().catch(() => ({}));
            if (r.ok) draft.mediaKeys.push(d.key);
            else $('lw-upload-note').textContent = d.error ?? 'upload failed';
          }
          $('lw-upload-note').textContent = '';
          paint();
        });
      },
      validate: () => (draft.mediaKeys.length ? null : 'add at least one image'),
      collect: () => ({}),
      skippable: false,
    },
    {
      title: 'The work',
      sub: 'What is it, and how would you describe it?',
      html: `
        <div class="fld"><label>title *</label><input id="lw-title" maxlength="140" value="${esc(draft.fields.title)}"></div>
        <div class="fld"><label>description</label>
          <textarea id="lw-desc" rows="4" maxlength="2000">${esc(draft.fields.description)}</textarea></div>
        <div class="fld-row">
          <div class="fld"><label>year</label><input id="lw-year" maxlength="12" value="${esc(draft.fields.year)}"></div>
          <div class="fld"><label>medium</label><input id="lw-medium" maxlength="80" value="${esc(draft.fields.medium)}"></div>
        </div>
        <div class="fld"><label>materials</label><input id="lw-materials" maxlength="240" value="${esc(draft.fields.materials)}"></div>
        <div class="fld"><label>styles</label>${chipRow('lw-styles', OPTS.styles, draft.fields.styles)}</div>`,
      mount() { wireChips('lw-styles'); },
      validate: () => ($('lw-title').value.trim() ? null : 'a title is required'),
      collect() {
        Object.assign(draft.fields, {
          title: $('lw-title').value, description: $('lw-desc').value,
          year: $('lw-year').value, medium: $('lw-medium').value,
          materials: $('lw-materials').value, styles: readChips('lw-styles').values,
        });
        return {};
      },
      skippable: false,
    },
    {
      title: 'Size & kind',
      sub: 'True physical size. The room tool previews it at exact scale.',
      html: `
        <div class="fld-row">
          <div class="fld"><label>width (cm) *</label><input id="lw-w" type="number" min="1" max="500" value="${esc(draft.fields.widthCm)}"></div>
          <div class="fld"><label>height (cm) *</label><input id="lw-h" type="number" min="1" max="500" value="${esc(draft.fields.heightCm)}"></div>
        </div>
        <div class="fld"><label>this is</label>
          ${selectRow('lw-type', ['original', 'edition', 'print'], draft.fields.workType)}</div>
        <div class="fld"><label>edition details <span class="opt">if edition</span></label>
          <input id="lw-edition" maxlength="120" value="${esc(draft.fields.editionInfo)}"></div>
        <div class="fld"><label>framing</label>
          ${selectRow('lw-framed', ['unframed', 'framed', 'framing_optional'], draft.fields.framed)}</div>`,
      validate: () => (Number($('lw-w').value) > 0 && Number($('lw-h').value) > 0
        ? null : 'real dimensions are required'),
      collect() {
        Object.assign(draft.fields, {
          widthCm: $('lw-w').value, heightCm: $('lw-h').value,
          workType: $('lw-type').value, editionInfo: $('lw-edition').value,
          framed: $('lw-framed').value,
        });
        return {};
      },
      skippable: false,
    },
    {
      title: 'Price & shipping',
      sub: Number.isFinite(ARTIST_SHARE_PCT)
        ? `You set the price buyers pay. Ajiwai keeps a ${100 - ARTIST_SHARE_PCT}% commission; you receive ${ARTIST_SHARE_PCT}%.`
        : 'You set the price buyers pay. Your exact commission appears once payout settings load.',
      html: `
        <div class="fld-row">
          <div class="fld"><label>price (USD) *</label><input id="lw-price" type="number" min="1" value="${esc(draft.fields.price)}"></div>
          <div class="fld"><label>quantity</label><input id="lw-qty" type="number" min="1" max="500" value="${esc(draft.fields.quantity)}"></div>
        </div>
        <div class="fld"><label>ships from</label><input id="lw-from" maxlength="120" value="${esc(draft.fields.shipFrom)}"></div>
        <div class="fld-row">
          <div class="fld"><label>lead time</label><input id="lw-lead" maxlength="60" placeholder="e.g. ships within 5 days" value="${esc(draft.fields.leadTime)}"></div>
        </div>
        <div class="fld"><label>shipping notes</label><input id="lw-note" maxlength="300" value="${esc(draft.fields.shipNote)}"></div>`,
      validate: () => (Number($('lw-price').value) > 0 ? null : 'a price is required'),
      collect() {
        Object.assign(draft.fields, {
          price: $('lw-price').value, quantity: $('lw-qty').value,
          shipFrom: $('lw-from').value, leadTime: $('lw-lead').value,
          shipNote: $('lw-note').value,
        });
        return {};
      },
      skippable: false,
    },
    {
      title: 'Confirm & submit',
      sub: 'A quick review before it goes to moderation.',
      html: `
        <p class="lw-review" id="lw-review"></p>
        <label class="mini-toggle ai-confirm"><input type="checkbox" id="lw-ai"${draft.fields.aiConfirm ? ' checked' : ''}>
          I confirm that the artwork I upload is my original work and is not primarily generated using generative AI.</label>
        <p class="wz-hint">save as draft anytime: submitting sends it for review; approved work goes live.</p>`,
      mount() {
        const f = draft.fields;
        $('lw-review').innerHTML = `<b>${esc(f.title || 'untitled')}</b> · ${esc(String(f.widthCm))} × ${esc(String(f.heightCm))} cm
          · $${esc(String(f.price))} · ${esc(f.workType)} · ${draft.mediaKeys.length} image${draft.mediaKeys.length === 1 ? '' : 's'}`;
      },
      validate: () => null,
      collect() { draft.fields.aiConfirm = $('lw-ai').checked; return {}; },
      skippable: false,
    },
  ];

  let idx = 0;
  showAuthPop();
  $('auth-signin').hidden = true;
  $('wizard').hidden = false;

  const saveDraft = async () => {
    const r = await fetch('/api/listings', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'save', id: draft.id, fields: draft.fields, mediaKeys: draft.mediaKeys }),
    });
    const d = await r.json().catch(() => ({}));
    if (r.ok) draft.id = d.listing.id;
    return { ok: r.ok, err: d.error };
  };

  const render = () => {
    const step = steps[idx];
    $('wizard').innerHTML = `
      <div class="wz-dots">${steps.map((_, i) =>
      `<span class="${i === idx ? 'on' : i < idx ? 'done' : ''}"></span>`).join('')}</div>
      <p class="auth-title">${step.title}</p>
      <p class="wz-sub">${step.sub}</p>
      <div class="wz-body">${step.html}</div>
      <p class="wz-error" id="wz-error"></p>
      <div class="wz-nav">
        <button type="button" class="ghost-btn" id="lw-save-draft">save draft & close</button>
        <button type="button" class="btn small solid go" id="wz-next">
          ${idx === steps.length - 1 ? 'submit for review' : 'continue'}</button>
      </div>`;
    step.mount?.();
    $('lw-save-draft').addEventListener('click', async () => {
      steps[idx].collect?.();
      await saveDraft();
      closeAuthPop();
      renderStudio();
    });
    $('wz-next').addEventListener('click', async () => {
      const err = step.validate();
      if (err) { $('wz-error').textContent = err; return; }
      step.collect();
      const s = await saveDraft();
      if (!s.ok) { $('wz-error').textContent = s.err ?? 'could not save'; return; }
      if (idx === steps.length - 1) {
        if (!draft.fields.aiConfirm) { $('wz-error').textContent = 'the originality confirmation is required to submit'; return; }
        const r = await fetch('/api/listings', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'submit', id: draft.id }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { $('wz-error').textContent = d.error ?? 'could not submit'; return; }
        closeAuthPop();
        renderStudio();
        return;
      }
      idx += 1;
      render();
    });
  };
  render();
}

function resizeToBlob(file, size) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, size / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s);
      c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => resolve(b), 'image/jpeg', 0.88);
    };
    img.src = URL.createObjectURL(file);
  });
}

// --- admin: analytics + moderation ---------------------------------------------------

let anWindow = 'all';
let anShowBots = false; // bots hidden by default
let adminSub = 'analytics';
let adminNavWired = false;

// Top cities, pages, clicks and navigation are a wall of scrolling on a phone,
// and the visitor timelines everyone actually reads live underneath them. Each
// panel folds; on a narrow screen they start folded, and whatever gets opened
// after that is remembered.
const AN_FOLD_KEY = 'aj_anfold';

function wireAnalyticsFolds() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(AN_FOLD_KEY) || 'null'); } catch { /* ignore */ }
  const panels = [...document.querySelectorAll('#admin-analytics .an-panel')];
  const keyOf = (p) => p.querySelector('.an-rows')?.id || '';
  const persist = () => {
    const state = {};
    for (const p of panels) state[keyOf(p)] = p.classList.contains('folded');
    try { localStorage.setItem(AN_FOLD_KEY, JSON.stringify(state)); } catch { /* private tab */ }
  };
  for (const panel of panels) {
    const key = keyOf(panel);
    const folded = saved && key in saved ? !!saved[key] : window.innerWidth < 820;
    panel.classList.toggle('folded', folded);
    const head = panel.querySelector('h3');
    if (!head) continue;
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    head.setAttribute('aria-expanded', String(!folded));
    const toggle = () => {
      head.setAttribute('aria-expanded', String(!panel.classList.toggle('folded')));
      persist();
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    });
  }
}

function renderAdmin() {
  if (!adminNavWired) {
    adminNavWired = true;
    document.querySelectorAll('.asub').forEach((b) => b.addEventListener('click', () => showAdminSub(b.dataset.asub)));
    wireInvites();
    wireModeration();
    document.querySelectorAll('#an-windows button').forEach((b) => b.addEventListener('click', () => {
      anWindow = b.dataset.win;
      document.querySelectorAll('#an-windows button').forEach((x) => x.classList.toggle('on', x === b));
      renderAnalytics();
    }));
    wireAnalyticsFolds();
    const nt = $('an-notrack');
    if (nt) { nt.checked = analytics.excluded(); nt.addEventListener('change', () => analytics.setExcluded(nt.checked)); }
    const hb = $('an-hidebots');
    if (hb) { hb.checked = !anShowBots; hb.addEventListener('change', () => { anShowBots = !hb.checked; renderAnalytics(); }); }
    $('an-purgebots')?.addEventListener('click', async () => {
      if (!confirm('Permanently delete all bot-flagged hits?')) return;
      await fetch('/api/analytics', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'purgeBots' }) }).catch(() => {});
      renderAnalytics();
    });
    $('an-purgemine')?.addEventListener('click', async () => {
      if (!confirm('Permanently delete every hit recorded while an admin was signed in?')) return;
      const r = await fetch('/api/analytics', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'purgeMine' }) }).catch(() => null);
      const d = await r?.json().catch(() => ({}));
      if (d?.removed != null) showFlash(`removed ${d.removed} of your own hits`);
      renderAnalytics();
    });
  }
  showAdminSub(adminSub);
  renderAnalytics();
  renderModeration();
}

function showAdminSub(which) {
  adminSub = which;
  document.querySelectorAll('.asub').forEach((b) => b.classList.toggle('on', b.dataset.asub === which));
  $('admin-analytics').hidden = which !== 'analytics';
  $('admin-moderation').hidden = which !== 'moderation';
  $('admin-invites').hidden = which !== 'invites';
  if (which === 'invites') renderInvites();
}

// ---- invites --------------------------------------------------------------
// Generate, hand out and revoke the per-artist codes for the invite drive.
let inviteRows = [];

const invDay = (ms) => (ms
  ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  : '');

async function renderInvites() {
  const r = await fetch('/api/invites');
  if (!r.ok) { $('inv-list').innerHTML = '<p class="pf-empty">could not load invites</p>'; return; }
  const d = await r.json();
  inviteRows = d.invites;
  const s = d.summary;
  const line = `${s.total} codes · ${s.open} unused · ${s.used} activated · ${s.revoked} revoked · ${s.expired} expired`;
  $('inv-summary').textContent = line;

  $('inv-list').innerHTML = inviteRows.length ? `
    <table class="inv-table">
      <thead><tr>
        <th>person</th><th>email</th><th>code</th>
        <th>activated</th><th>artist ref</th><th></th>
      </tr></thead>
      <tbody>${inviteRows.map((i) => {
        const who = i.name || i.label || '';
        // the reference id is the users.id — the same key the analytics tab
        // shows against a visit, so a code can be traced to real activity
        const ref = i.redeemedBy || '';
        return `
        <tr class="inv-${i.state}">
          <td>${esc(who) || '<em>—</em>'}</td>
          <td>${esc(i.email || i.redeemedEmail || '') || '<em>—</em>'}</td>
          <td><code>${esc(i.code)}</code></td>
          <td>${i.redeemedAt
            ? `<span class="inv-yes">✓ ${esc(invDay(i.redeemedAt))}</span>`
            : `<span class="inv-no">${esc(i.state === 'open' ? 'not yet' : i.state)}</span>`}</td>
          <td>${ref
            ? `<code class="inv-ref" title="${esc(ref)}">${esc(ref.slice(0, 8))}</code>${(i.redeemedRoles?.length ? i.redeemedRoles : (i.joinedAsArtist ? ['artist'] : []))
              .map((r) => `<span class="inv-artist">${esc(r)}</span>`).join('')}`
            : '<em>—</em>'}</td>
          <td><button class="ghost-btn" data-inv="${esc(i.code)}"
                data-act="${i.revokedAt ? 'restore' : 'revoke'}">${i.revokedAt ? 'restore' : 'revoke'}</button></td>
        </tr>`;
      }).join('')}</tbody>
    </table>` : '<p class="pf-empty">no codes yet: add people above and generate</p>';

  $('inv-list').querySelectorAll('[data-inv]').forEach((b) => {
    b.addEventListener('click', async () => {
      await fetch('/api/invites', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: b.dataset.act, code: b.dataset.inv }),
      });
      renderInvites();
    });
  });
  $('inv-list').querySelectorAll('.inv-ref').forEach((c) => {
    c.addEventListener('click', () => navigator.clipboard?.writeText(c.title).catch(() => {}));
  });
}

// ---- the "who are you inviting" editor ----
function invNewRow(name = '', email = '') {
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><input class="inv-n" type="text" placeholder="Mika Tanaka" maxlength="120" value="${esc(name)}"></td>
    <td><input class="inv-e" type="email" placeholder="mika@example.com" value="${esc(email)}"></td>
    <td><button class="ghost-btn inv-del" type="button" title="remove">✕</button></td>`;
  tr.querySelector('.inv-del').addEventListener('click', () => {
    tr.remove();
    if (!$('inv-new-rows').children.length) addInvRow();
  });
  // typing in the last row grows the table, so you never hunt for "add"
  tr.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', () => {
    const rows = [...$('inv-new-rows').children];
    if (rows[rows.length - 1] === tr && (tr.querySelector('.inv-n').value || tr.querySelector('.inv-e').value)) {
      addInvRow();
    }
  }));
  return tr;
}

function addInvRow(name, email) {
  $('inv-new-rows').appendChild(invNewRow(name, email));
}

function readInvPeople() {
  return [...$('inv-new-rows').children].map((tr) => ({
    name: tr.querySelector('.inv-n').value.trim(),
    email: tr.querySelector('.inv-e').value.trim(),
  })).filter((p) => p.name || p.email);
}

function wireInvites() {
  addInvRow();

  $('inv-add-row').addEventListener('click', () => addInvRow());

  // Bulk entry: accept "Name, email" or "Name <email>" or a bare email per line.
  $('inv-paste').addEventListener('click', () => {
    const raw = prompt('One person per line: "Name, email@example.com"');
    if (!raw) return;
    for (const line of raw.split('\n').map((l) => l.trim()).filter(Boolean)) {
      const angled = line.match(/^(.*?)[<(]\s*([^\s>)]+@[^\s>)]+)\s*[>)]?$/);
      const commad = line.match(/^(.*?)[,;\t]\s*(\S+@\S+)$/);
      const m = angled || commad;
      if (m) addInvRow(m[1].trim().replace(/[,;]$/, ''), m[2].trim());
      else if (line.includes('@')) addInvRow('', line);
      else addInvRow(line, '');
    }
  });

  $('inv-make').addEventListener('click', async () => {
    const people = readInvPeople();
    if (!people.length) { alert('add at least one name or email first'); return; }
    const btn = $('inv-make');
    btn.disabled = true;
    btn.textContent = 'generating…';
    const days = Number($('inv-days').value);
    const r = await fetch('/api/invites', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'createNamed',
        people,
        label: $('inv-label').value.trim(),
        expiresDays: days > 0 ? days : null,
      }),
    });
    btn.disabled = false;
    btn.textContent = 'generate codes';
    if (r.ok) {
      $('inv-new-rows').replaceChildren();
      addInvRow();
    }
    renderInvites();
  });

  $('inv-copy').addEventListener('click', async () => {
    const open = inviteRows.filter((i) => i.state === 'open')
      .map((i) => [i.name || i.label, i.email, i.code].filter(Boolean).join('  '))
      .join('\n');
    if (!open) return;
    try {
      await navigator.clipboard.writeText(open);
      $('inv-copy').textContent = 'copied ✓';
      setTimeout(() => { $('inv-copy').textContent = 'copy unused'; }, 1500);
    } catch { /* clipboard blocked; the codes are on screen anyway */ }
  });

  // A spreadsheet of who was invited, who activated, and their artist ref.
  $('inv-export').addEventListener('click', () => {
    const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const csv = [['name', 'email', 'code', 'state', 'activated_on', 'artist_ref', 'is_artist']
      .join(','), ...inviteRows.map((i) => [
      q(i.name || i.label), q(i.email || i.redeemedEmail), q(i.code), q(i.state),
      q(i.redeemedAt ? new Date(i.redeemedAt).toISOString().slice(0, 10) : ''),
      q(i.redeemedBy), q((i.redeemedRoles || []).join(' + ') || (i.joinedAsArtist ? 'artist' : '')),
    ].join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `ajiwai-invites-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}

const anMs = (ms) => {
  ms = Math.round((ms || 0) / 1000);
  if (ms < 60) return `${ms}s`;
  if (ms < 3600) return `${Math.floor(ms / 60)}m ${ms % 60}s`;
  return `${Math.floor(ms / 3600)}h ${Math.floor((ms % 3600) / 60)}m`;
};
const anWhen = (ms) => {
  const d = Date.now() - ms;
  if (d < 6e4) return 'just now';
  if (d < 36e5) return `${Math.floor(d / 6e4)}m ago`;
  if (d < 864e5) return `${Math.floor(d / 36e5)}h ago`;
  if (d < 6048e5) return `${Math.floor(d / 864e5)}d ago`;   // up to a week: relative
  const dt = new Date(ms);                                   // older: an actual date
  const opts = { month: 'short', day: 'numeric' };
  if (dt.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return dt.toLocaleDateString('en-US', opts);
};

// --- notifications ------------------------------------------------------------
// The bell in the header: grey with nothing in it, blue the moment something
// arrives. Rows come from the notifications table, which is written for every
// event — unlike the email, which is deliberately suppressed when a piece is
// busy. So the bell can show five notes where only one email went out.

const notif = { items: [], unread: 0, open: false, loading: false, timer: null };

async function loadNotifications() {
  if (!account) { notif.items = []; notif.unread = 0; paintBell(); return; }
  if (notif.loading) return;            // renderAccount can fire in bursts
  notif.loading = true;
  try {
    const r = await fetch('/api/notifications');
    if (r.ok) {
      const d = await r.json();
      notif.items = d.items || [];
      notif.unread = d.unread || 0;
      notif.unavailable = !!d.unavailable;
    } else { notif.unavailable = true; }
  } catch {
    // Offline is its own case: the last known list is better than a blank one,
    // and an error banner for a dropped connection is noise.
    notif.unavailable = navigator.onLine !== false;
  }
  notif.loading = false;
  paintBell();
  if (notif.open) renderNotifList();
}

function paintBell() {
  const b = $('notif-btn');
  if (!b) return;
  b.hidden = !account;
  const had = b.classList.contains('has-unread');
  b.classList.toggle('has-unread', notif.unread > 0);
  // Replay the nudge only on the edge from nothing to something. Without the
  // reflow the class is already there and the animation never restarts.
  if (!had && notif.unread > 0) {
    const bell = b.querySelector('.bell');
    if (bell) { bell.style.animation = 'none'; void bell.offsetWidth; bell.style.animation = ''; }
  }
  b.title = notif.unread ? `${notif.unread} new` : 'Notifications';
}

function renderNotifList() {
  const list = $('notif-list');
  if (!list) return;
  $('notif-read-all').disabled = !notif.unread;
  if (!notif.items.length) {
    // "nothing here" and "could not look" must not read the same
    list.innerHTML = notif.unavailable
      ? '<li class="np-empty">Couldn\'t load your notifications. Try again in a moment.</li>'
      : '<li class="np-empty">Nothing yet. Sales and notes on your work land here.</li>';
    return;
  }
  list.replaceChildren(...notif.items.map((n) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'np-item' + (n.read ? '' : ' unread');
    b.innerHTML = `<span class="np-title">${esc(n.title)}</span>${
      n.body ? `<span class="np-body">${esc(n.body)}</span>` : ''
    }<span class="np-when">${esc(anWhen(n.at))}</span>`;
    b.addEventListener('click', () => openNotification(n));
    li.appendChild(b);
    return li;
  }));
}

async function markRead(ids) {
  try {
    const r = await fetch('/api/notifications', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ids === 'all' ? { read: 'all' } : { ids }),
    });
    if (r.ok) notif.unread = (await r.json()).unread ?? 0;
  } catch { /* the count corrects itself on the next load */ }
  paintBell();
}

// Stay in the app rather than reloading it: the href is written server-side as
// a real link so it works from an email too, and here we just read it.
function openNotification(n) {
  if (!n.read) { n.read = true; markRead([n.id]); renderNotifList(); }
  closeNotifPop();
  if (!n.href) return;
  let u;
  try { u = new URL(n.href, location.origin); } catch { return; }
  const tab = u.searchParams.get('tab');
  const work = u.searchParams.get('work');
  if (tab) switchTab(tab);
  if (work) {
    const it = exploreItems().find((o) => String(o.id) === work);
    if (it) openArtPop(it);
  }
}

function openNotifPop() {
  notif.open = true;
  $('notif-pop').hidden = false;
  $('notif-btn').setAttribute('aria-expanded', 'true');
  renderNotifList();
  anchorNotifPop();
  loadNotifications();          // opening is the best moment to be current
}

// Hang the panel off the bell rather than off a fixed corner. The bell sits
// between the username and the gear, and that lands at a different x for every
// name length and window width, so a hard-coded offset only ever looks right
// for one person. On a phone the panel is a full-width sheet and the CSS owns
// its position, so the inline styles come back off.
function anchorNotifPop() {
  const card = document.querySelector('.np-card');
  if (!card) return;
  if (isNarrow()) { card.style.top = ''; card.style.right = ''; return; }
  const r = $('notif-btn').getBoundingClientRect();
  card.style.top = `${Math.round(r.bottom + 10)}px`;
  // right edge under the bell, but never off the side of the window
  card.style.right = `${Math.max(12, Math.round(window.innerWidth - r.right - 6))}px`;
}

function closeNotifPop() {
  notif.open = false;
  $('notif-pop').hidden = true;
  $('notif-btn')?.setAttribute('aria-expanded', 'false');
}

function initFollowPop() {
  $('follow-close').addEventListener('click', closeFollowPop);
  $('follow-pop').addEventListener('click', (e) => { if (e.target.id === 'follow-pop') closeFollowPop(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('follow-pop').hidden) closeFollowPop();
  });
}

function initNotifications() {
  $('notif-btn').addEventListener('click', () => (notif.open ? closeNotifPop() : openNotifPop()));
  // the backdrop fills the screen, so a click that lands on it and not the card
  // is a click outside
  $('notif-pop').addEventListener('click', (e) => { if (e.target.id === 'notif-pop') closeNotifPop(); });
  $('notif-read-all').addEventListener('click', async () => {
    await markRead('all');
    notif.items.forEach((n) => { n.read = true; });
    renderNotifList();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && notif.open) closeNotifPop(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadNotifications(); });
  window.addEventListener('resize', () => { if (notif.open) anchorNotifPop(); });
  clearInterval(notif.timer);
  notif.timer = setInterval(() => { if (!document.hidden) loadNotifications(); }, 60000);
}
const anRows = (id, items, fmt) => {
  const box = $(id);
  if (!items?.length) { box.innerHTML = '<p class="an-empty">nothing yet</p>'; return; }
  box.replaceChildren(...items.map((it) => {
    const [lbl, val] = fmt(it);
    const row = document.createElement('div');
    row.className = 'an-row';
    row.innerHTML = `<span class="lbl">${esc(lbl)}</span><span class="val">${esc(val)}</span>`;
    return row;
  }));
};

async function renderAnalytics() {
  let d;
  try {
    const r = await fetch(`/api/analytics?window=${encodeURIComponent(anWindow)}${anShowBots ? '&bots=show' : ''}`);
    if (!r.ok) return;
    d = await r.json();
  } catch { return; }
  const s = d.summary || {};
  const bc = $('an-botcount');
  if (bc) {
    const parts = [];
    if (s.botHits) parts.push(`${s.botVisitors} bot${s.botVisitors === 1 ? '' : 's'} · ${s.botHits} hits`);
    if (s.hiddenHits) parts.push(`${s.hiddenVisitors} manually hidden · ${s.hiddenHits} hits`);
    bc.textContent = parts.length
      ? `${parts.join(', ')} (${anShowBots ? 'shown' : 'hidden'})`
      : 'no bots detected';
  }
  const pb = $('an-purgebots');
  if (pb) pb.hidden = !s.botHits;
  $('an-summary').replaceChildren(...[
    ['Visitors', s.visitors], ['New', s.newVisitors], ['Visits', s.sessions],
    ['Page views', s.pageviews], ['Avg. visit', anMs(s.avgSessionMs)], ['Mobile', s.mobileVisitors],
  ].map(([label, val]) => {
    const c = document.createElement('div');
    c.className = 'an-card';
    c.innerHTML = `<b>${esc(String(val ?? 0))}</b><span>${esc(label)}</span>`;
    return c;
  }));
  anRows('an-cities', d.cities, (c) => [`${c.city}${c.country ? `, ${c.country}` : ''}`, `${c.visitors} · ${c.views} views`]);
  anRows('an-pages', d.pages, (p) => [p.name, `${p.views} · ${p.visitors} ppl`]);
  anRows('an-clicks', d.clicks, (c) => [c.name, c.count]);
  anRows('an-trans', d.transitions, (t) => [`${t.frm} → ${t.name}`, t.count]);

  const list = $('an-visitors');
  $('an-vcount').textContent = d.visitors?.length ? `(${d.visitors.length}${d.truncated ? '+' : ''})` : '';
  if (!d.visitors?.length) { list.innerHTML = '<p class="an-empty">no visitors recorded yet</p>'; return; }
  list.replaceChildren(...d.visitors.map((v) => renderVisitor(v)));
}

function renderVisitor(v) {
  const el = document.createElement('div');
  el.className = 'an-visitor';
  // Signed-in people are visually separated from passers-by: an invited artist's
  // session is worth reading, a random view usually isn't.
  const p = v.person;
  if (p) el.classList.add(p.isArtist ? 'an-artist' : 'an-member');
  const place = `${v.city}${v.country ? `, ${v.country}` : ''}`;
  const dwell = anMs(v.totalDwellMs || v.reportedDurMs);
  const money = (c) => `$${(c / 100).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  const work = p ? [
    p.isArtist ? `${p.listings} listing${p.listings === 1 ? '' : 's'}` : '',
    p.isArtist && p.liveListings ? `${p.liveListings} live` : '',
    p.isArtist && p.pendingListings ? `${p.pendingListings} awaiting review` : '',
    p.sales ? `${p.sales} sold (${money(p.salesCents)})` : '',
    p.buys ? `${p.buys} bought` : '',
    p.likes ? `${p.likes} saved` : '',
  ].filter(Boolean).join(' · ') : '';
  el.innerHTML = `
    <div class="an-vrow">
      <div class="an-vmeta">
        ${p ? `<span class="who">${p.isArtist ? '🎨' : '👤'} ${esc(p.name || p.email)}</span>`
            : `<span class="who">${esc(place)}</span>`}
        ${p?.isArtist ? '<span class="tag artist">artist</span>' : ''}
        ${p && !p.isArtist ? '<span class="tag member">signed in</span>' : ''}
        ${v.isBot ? '<span class="tag" style="background:#c0392b">🤖 bot</span>' : `<span class="tag ${v.isNew ? '' : 'ret'}">${v.isNew ? 'new' : 'returning'}</span>`}
        ${v.isHidden ? '<span class="tag" style="background:#7f7f7f">🚫 hidden</span>' : ''}
        ${v.device === 'mobile' ? '<span class="tag" style="background:#e67e22">📱 mobile</span>' : ''}
        <span class="sub">${p ? `${esc(place)} · ` : ''}${esc((p?.id || v.visitor).slice(0, 8))}${v.asn ? ` · ${esc(v.asn)}` : ''} · last ${esc(anWhen(v.lastSeen))}</span>
        ${work ? `<span class="an-work">${esc(work)}</span>` : ''}
      </div>
      <div class="an-vstats">${v.visitCount} visit${v.visitCount === 1 ? '' : 's'} · ${v.views} views · ${v.clicks} clicks · ${esc(dwell)}</div>
      <button type="button" class="ghost-btn an-hide" title="${v.isHidden ? 'show this visitor again' : 'hide this visitor from analytics'}">${v.isHidden ? '↩ unhide' : '✕ hide'}</button>
      <button type="button" class="ghost-btn an-del" title="delete this visitor's hits for good">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 6.5h16M9.5 6.5V4.8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.7M6.2 6.5l.9 12.7a1.6 1.6 0 0 0 1.6 1.5h6.6a1.6 1.6 0 0 0 1.6-1.5l.9-12.7M10 10.4v6.4M14 10.4v6.4"/>
        </svg>delete</button>
    </div>
    <div class="an-vbody"></div>`;
  el.querySelector('.an-hide').addEventListener('click', async (e) => {
    e.stopPropagation();     // the row click toggles the timeline, not this
    await fetch('/api/analytics', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: v.isHidden ? 'unhideVisitor' : 'hideVisitor', visitor: v.visitor }),
    }).catch(() => {});
    renderAnalytics();
  });
  el.querySelector('.an-del').addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!confirm('Permanently delete every hit from this visitor?')) return;
    await fetch('/api/analytics', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'purgeVisitor', visitor: v.visitor }),
    }).catch(() => {});
    renderAnalytics();
  });
  const body = el.querySelector('.an-vbody');
  el.querySelector('.an-vrow').addEventListener('click', () => {
    el.classList.toggle('open');
    if (el.classList.contains('open') && !body.dataset.filled) {
      body.dataset.filled = '1';
      const head = document.createElement('div');
      head.className = 'an-agent';
      head.innerHTML = `<span>${esc(v.asn || 'unknown network')}</span>${v.ua ? `<span class="ua">${esc(v.ua)}</span>` : ''}`;
      body.replaceChildren(head, ...v.visits.map((visit, i) => renderVisit(visit, v.visits.length - i)));
    }
  });
  return el;
}

function renderVisit(visit, num) {
  const wrap = document.createElement('div');
  wrap.className = 'an-visit';
  const steps = visit.events.filter((e) => e.type === 'pageview' || e.type === 'click');
  const parts = [];
  steps.forEach((e, i) => {
    if (i) parts.push('<span class="an-sep">›</span>');
    const cls = e.type === 'click' ? 'an-step click' : 'an-step';
    const txt = e.type === 'click' ? `⟶ ${e.name}` : e.name;
    parts.push(`<span class="${cls}">${esc(txt || '?')}</span>`);
  });
  const dev = visit.device === 'mobile' ? '📱 mobile' : '🖥 desktop';
  // a long-lived background tab reads as "2d span · 35m active", not "24h"
  const time = (visit.spanMs ?? 0) - visit.dwellMs > 300000
    ? `${anMs(visit.spanMs)} span · ${anMs(visit.dwellMs)} active`
    : anMs(visit.dwellMs);
  wrap.innerHTML = `
    <div class="vhd">Visit ${num} · ${dev} · ${esc(anWhen(visit.start))} · ${esc(time)} · ${steps.length} steps</div>
    <div class="an-steps">${parts.join('') || '<span class="an-empty">no steps</span>'}</div>`;
  return wrap;
}

// The moderation queue. Listings are grouped by artist, because a drive brings
// them in by artist and a run of ten from one person is one decision, not ten.
let modPending = [];
let modFeedbackItems = {};
const modPicked = new Set();
let modFbTarget = [];   // ids the open feedback panel will write to

// What a listing is still missing. Drives the "needs" line on each card and
// pre-ticks the feedback panel, so the common case is one click.
function modMissing(p) {
  const gaps = [];
  if (!p.media.length) gaps.push('photos');
  if (!p.widthCm || !p.heightCm) gaps.push('dims');
  if (!p.priceCents) gaps.push('price');
  if (!p.medium && !p.materials) gaps.push('medium');
  if (!p.year) gaps.push('year');
  if ((p.description || '').trim().length < 20) gaps.push('description');
  if (!p.shipFrom) gaps.push('shipping');
  if (!p.humanMade) gaps.push('attestation');
  if (p.workType !== 'original' && !p.editionInfo) gaps.push('edition');
  return gaps;
}

// One tester report as backstage sees it. The tester's own words come first and
// get the full width of the card, because they are the only part nobody else
// could have written; everything below is the browser describing itself.
//
// Only four things decide whether a report is worth opening: who, when, where,
// and what they had just pressed. The other fourteen fields matter once you are
// debugging it and are noise until then, so they fold into a <details> rather
// than making every card a screenful.
const BUG_KIND_LABEL = { bug: 'bug', idea: 'idea', feedback: 'feedback' };

function bugCard(b, onChange) {
  const when = new Date(b.at).toLocaleString('en-US',
    { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const who = `${b.who}${b.email && b.email !== b.who ? ` · ${b.email}` : ''}`;
  const where = [b.page || '(unknown page)', b.view, b.device,
    b.viewport && b.viewport.replace('x', '\u00d7')].filter(Boolean).join(' · ');

  // seconds before the report, newest last: read top to bottom and you are
  // walking forward through what they did
  const trail = Array.isArray(b.trail) ? b.trail : [];
  const ago = (t) => (t >= 60 ? `${Math.round(t / 60)}m` : `${t}s`);
  const trailRows = trail.map((x) => `<li><span class="bt-ago">${esc(ago(x.t))}</span>
    <code>${esc(x.at)}</code>${x.p && x.p !== b.page ? ` <i class="bt-page">on ${esc(x.p)}</i>` : ''}</li>`).join('');

  const env = [
    ['build', b.appVersion],
    ['screen', b.screen && b.screen.replace('x', '\u00d7')],
    ...Object.entries(b.meta || {}),
  ].filter(([, v]) => v || v === 0);

  const kind = BUG_KIND_LABEL[b.kind] ? b.kind : 'bug';
  const card = document.createElement('div');
  card.className = `mod-report bug-card bug-${kind} bug-is-${b.status || 'open'}`;
  card.innerHTML = `
    <p class="bug-top"><span class="bug-kind">${esc(BUG_KIND_LABEL[kind])}</span>
      ${b.status && b.status !== 'open' ? `<span class="bug-shelf">${esc(b.status)}</span>` : ''}
      ${b.claudeAt ? '<span class="bug-sent">sent to Claude</span>' : ''}</p>
    <p class="bug-note">${esc(b.note)}</p>
    <p class="bug-who"><b>${esc(who)}</b><span class="bug-when">${esc(when)}</span></p>
    <p class="bug-where">${esc(where)}</p>
    ${trail.length ? `<details class="bug-fold">
      <summary>before this <span class="bug-n">${trail.length}</span></summary>
      <ol class="bug-trail">${trailRows}</ol>
    </details>` : '<p class="bug-notrail">no clicks recorded before this one</p>'}
    <details class="bug-fold">
      <summary>environment <span class="bug-n">${env.length + 1}</span></summary>
      <dl class="bug-facts">${env.map(([k, v]) =>
    `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}
        <dt>agent</dt><dd class="bug-ua">${esc(b.ua || '')}</dd></dl>
    </details>
    ${b.claudeNote ? `<p class="bug-cnote"><b>for Claude:</b> ${esc(b.claudeNote)}</p>` : ''}
    <div class="bug-acts">
      <button type="button" class="ghost-btn ba-fixed">${b.status === 'fixed' ? '\u2713 fixed' : 'fixed'}</button>
      <button type="button" class="ghost-btn ba-ice">${b.status === 'icebox' ? '\u2713 icebox' : 'icebox'}</button>
      <button type="button" class="ghost-btn ba-claude">${b.claudeAt ? 'resend to Claude' : 'send to Claude'}</button>
      <span class="ba-msg"></span>
    </div>
    <div class="bug-claude" hidden>
      <textarea class="bc-note" rows="3" maxlength="2000"
        placeholder="Anything to add? What you think is happening, where to look, how urgent."></textarea>
      <div class="bc-foot">
        <button type="button" class="btn small solid bc-send">send</button>
        <button type="button" class="ghost-btn bc-cancel">cancel</button>
      </div>
    </div>`;

  const msg = card.querySelector('.ba-msg');
  const post = async (payload, saying) => {
    msg.textContent = saying;
    try {
      const r = await fetch('/api/admin', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { msg.textContent = d.error || 'that did not save'; return null; }
      return d;
    } catch {
      msg.textContent = 'that did not save';
      return null;
    }
  };

  // A second press on the shelf it is already on puts it back in the queue,
  // so a misfiled report is one click to undo rather than a trip to the database
  const shelve = async (want) => {
    const status = b.status === want ? 'open' : want;
    const d = await post({ action: 'bugStatus', id: b.id, status }, 'saving…');
    if (d) onChange?.();
  };
  card.querySelector('.ba-fixed').addEventListener('click', () => shelve('fixed'));
  card.querySelector('.ba-ice').addEventListener('click', () => shelve('icebox'));

  const panel = card.querySelector('.bug-claude');
  const noteBox = card.querySelector('.bc-note');
  card.querySelector('.ba-claude').addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) { noteBox.value = b.claudeNote || ''; noteBox.focus(); }
  });
  card.querySelector('.bc-cancel').addEventListener('click', () => { panel.hidden = true; });
  card.querySelector('.bc-send').addEventListener('click', async () => {
    const d = await post({ action: 'bugToClaude', id: b.id, note: noteBox.value }, 'queueing…');
    if (d) { panel.hidden = true; onChange?.(); }
  });
  return card;
}

// One seller report: who was reported, why, by whom, and a way to close it.
// The note is the three-line format /api/report writes; parsed for display,
// shown verbatim if a line is missing.
function modReportCard(r) {
  const lines = String(r.note || '').split('\n');
  const take = (prefix) => (lines.find((l) => l.startsWith(prefix)) || '').slice(prefix.length).trim();
  const reason = take('reason:');
  const noteLn = take('note:');
  const by = take('reported by:');
  const card = document.createElement('div');
  card.className = 'mod-report';
  card.innerHTML = `
    <div class="mr-body">
      <p class="mr-head">
        <button type="button" class="mod-artist">${esc(r.artist)}</button>
        ${reason ? `<span class="mr-reason">${esc(reason)}</span>` : ''}
      </p>
      ${noteLn ? `<p class="mr-note">${esc(noteLn)}</p>` : ''}
      ${!reason && !noteLn && r.note ? `<p class="mr-note">${esc(r.note)}</p>` : ''}
      <p class="mr-meta">${by ? `reported by ${esc(by)} · ` : ''}${esc(anWhen(r.at))}${r.email ? ` · ${esc(r.email)}` : ''}</p>
    </div>
    <button type="button" class="ghost-btn mr-resolve">resolve</button>`;
  card.querySelector('.mod-artist').addEventListener('click', () => openArtistView(r.artistId));
  card.querySelector('.mr-resolve').addEventListener('click', async () => {
    await fetch('/api/admin', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'resolveReport', id: r.id }),
    }).catch(() => { /* the refresh below shows the truth either way */ });
    renderModeration();
  });
  return card;
}

async function renderModeration() {
  let modReports = [];
  let modBugs = [];
  try {
    const r = await fetch('/api/admin');
    if (!r.ok) { switchTab('match'); return; }
    const d = await r.json();
    modPending = d.pending ?? [];
    modFeedbackItems = d.feedbackItems ?? {};
    modReports = d.reports ?? [];
    modBugs = d.bugs ?? [];
  } catch { return; }

  // Reports render before the early return below: an empty listing queue must
  // not hide a waiting report — invisible reports were the gap this closes.
  $('mod-reports').hidden = !modReports.length;
  if (modReports.length) {
    $('mod-reports-count').textContent = String(modReports.length);
    $('mod-reports-list').replaceChildren(...modReports.map(modReportCard));
  }
  // Reports render on the same terms as seller reports, and for the same
  // reason: an empty listing queue must not hide a waiting report.
  //
  // Open first and always visible. The icebox and the fixed pile are history
  // rather than work, so they fold away: the question backstage answers on
  // opening is "what is waiting", and two hundred settled rows above it would
  // bury the four that are.
  $('mod-bugs').hidden = !modBugs.length;
  if (modBugs.length) {
    const again = () => renderModeration();
    const open = modBugs.filter((b) => (b.status || 'open') === 'open');
    const iced = modBugs.filter((b) => b.status === 'icebox');
    const done = modBugs.filter((b) => b.status === 'fixed');
    const queued = open.filter((b) => b.claudeAt).length;
    $('mod-bugs-count').textContent = open.length
      ? `${open.length}${queued ? ` · ${queued} with Claude` : ''}` : 'none open';
    const list = $('mod-bugs-list');
    const shelf = (label, rows) => {
      if (!rows.length) return null;
      const d = document.createElement('details');
      d.className = 'bug-shelf-fold';
      d.innerHTML = `<summary>${esc(label)} <span class="bug-n">${rows.length}</span></summary>`;
      rows.forEach((b) => d.appendChild(bugCard(b, again)));
      return d;
    };
    list.replaceChildren(
      ...open.map((b) => bugCard(b, again)),
      ...(open.length ? [] : [Object.assign(document.createElement('p'),
        { className: 'pf-empty', textContent: 'nothing open' })]),
      ...[shelf('icebox', iced), shelf('fixed', done)].filter(Boolean),
    );
  }

  // drop anything that has left the queue since the last selection
  const live = new Set(modPending.map((p) => p.id));
  [...modPicked].forEach((id) => { if (!live.has(id)) modPicked.delete(id); });

  if (!modPending.length) {
    $('mod-bar').hidden = true;
    $('admin-list').replaceChildren(Object.assign(document.createElement('p'),
      { className: 'pf-empty', textContent: 'nothing waiting for review' }));
    return;
  }
  $('mod-bar').hidden = false;

  // group by artist, keeping the queue's oldest-first order between groups
  const groups = [];
  const seen = new Map();
  for (const p of modPending) {
    let g = seen.get(p.artistId);
    if (!g) { g = { artistId: p.artistId, artist: p.artist, email: p.artistEmail, items: [] };
      seen.set(p.artistId, g); groups.push(g); }
    g.items.push(p);
  }

  $('admin-list').replaceChildren(...groups.map((g) => {
    const wrap = document.createElement('div');
    wrap.className = 'mod-group';
    // a div, not a label: the artist name is a link, and clicking a link inside
    // a label would toggle the whole artist's selection on the way through
    const head = document.createElement('div');
    head.className = 'mod-ghead';
    head.innerHTML = `
      <input type="checkbox" data-artist="${esc(g.artistId)}"
        aria-label="select every listing by ${esc(g.artist || g.email)}">
      <button type="button" class="mod-artist">${esc(g.artist || g.email)}</button>
      <span>${g.items.length} waiting</span>
      <em>${esc(g.email)}</em>`;
    head.querySelector('input').addEventListener('change', (e) => {
      g.items.forEach((p) => (e.target.checked ? modPicked.add(p.id) : modPicked.delete(p.id)));
      syncModPicks();
    });
    head.querySelector('.mod-artist').addEventListener('click', () => openArtistView(g.artistId));
    wrap.append(head, ...g.items.map(modCard));
    return wrap;
  }));
  syncModPicks();
}

function modCard(p) {
  const card = document.createElement('div');
  card.className = 'listing-card mod-card';
  card.dataset.id = p.id;
  const gaps = modMissing(p);
  const shots = p.media.length;
  card.innerHTML = `
    <div class="mod-row">
      <input class="mod-pick" type="checkbox" aria-label="select ${esc(p.title)}">
      <button type="button" class="mod-thumb" data-act="expand"
        title="${shots ? `${shots} photo${shots > 1 ? 's' : ''}` : 'no photos'}">
        ${p.media[0] ? `<img src="${esc(p.media[0].thumb)}" alt="">` : '<span class="lc-blank"></span>'}
        ${shots > 1 ? `<i class="mod-shots">${shots}</i>` : ''}
      </button>
      <div class="lc-body">
        <b>${esc(p.title || 'untitled')}</b>
        <span class="lc-line">${esc(p.artist)} · ${p.priceCents ? `$${(p.priceCents / 100).toLocaleString('en-US')}` : 'no price'}
          · ${p.widthCm && p.heightCm ? fmtDims(p.widthCm, p.heightCm) : 'no size'}</span>
        <span class="lc-line">${p.humanMade ? `✓ originality attested (${esc(p.aiConfirmVersion)})` : '⚠ no attestation'}</span>
        ${gaps.length ? `<span class="lc-note">needs ${gaps.map((k) => esc(modFeedbackItems[k] ?? k)).join(' · ')}</span>` : ''}
      </div>
      <div class="lc-actions">
        <button class="btn small solid go" data-act="approve">approve</button>
        <button class="ghost-btn" data-act="feedback">send feedback</button>
        <button class="ghost-btn mod-more" data-act="expand">details</button>
      </div>
    </div>
    <div class="mod-detail" hidden></div>`;
  const pick = card.querySelector('.mod-pick');
  pick.checked = modPicked.has(p.id);
  pick.addEventListener('change', () => {
    if (pick.checked) modPicked.add(p.id); else modPicked.delete(p.id);
    syncModPicks();
  });
  card.querySelector('[data-act="approve"]').addEventListener('click', () => modApply('approve', [p.id]));
  card.querySelector('[data-act="feedback"]').addEventListener('click', () => openModFeedback([p.id]));
  card.querySelectorAll('[data-act="expand"]').forEach((el) =>
    el.addEventListener('click', () => toggleModDetail(card, p)));
  return card;
}

// The row is a summary; everything the artist submitted lives one click down,
// because deciding on a listing means looking at every photo, not the first.
function toggleModDetail(card, p) {
  const box = card.querySelector('.mod-detail');
  const open = box.hidden;
  card.classList.toggle('open', open);
  card.querySelector('.mod-more').textContent = open ? 'hide' : 'details';
  if (!open) { box.hidden = true; return; }
  if (!box.dataset.built) {
    box.dataset.built = '1';
    box.innerHTML = modDetailHtml(p);
    wireShotStrip(box, p.media);
  }
  box.hidden = false;
}

const PHOTO_ROLE = { front: 'the work', angle: 'at an angle', detail: 'detail',
  scale: 'in a room', back: 'the back', other: 'other' };

function modDetailHtml(p) {
  const money = (c) => `$${(c / 100).toLocaleString('en-US')} ${esc(p.currency || 'USD')}`;
  let styles = [];
  try { styles = JSON.parse(p.styles || '[]'); } catch { /* none */ }
  const rows = [
    ['description', p.description],
    ['medium', [p.medium, p.materials].filter(Boolean).join(', ')],
    ['substrate', p.substrate],
    ['year', p.year],
    ['size', p.widthCm && p.heightCm
      ? `${fmtDims(p.widthCm, p.heightCm)}${p.depthCm ? `, ${p.depthCm} cm deep` : ''}` : ''],
    ['framed', p.framed],
    ['type', p.workType === 'original' ? 'original'
      : [p.workType, p.editionInfo].filter(Boolean).join(' · ')],
    ['quantity', p.quantity > 1 ? String(p.quantity) : ''],
    ['styles', styles.join(', ')],
    ['signed', p.signed],
    ['provenance', p.provenance],
    ['price', p.priceCents ? money(p.priceCents) : ''],
    ['ships from', [p.shipFrom, p.leadTime].filter(Boolean).join(' · ')],
    ['ship note', p.shipNote],
    ['originality', p.humanMade ? `attested, ${esc(p.aiConfirmVersion)}` : 'not attested'],
    ['artist', `${p.artist} · ${p.artistEmail}`],
  ].filter(([, v]) => v);
  return shotStrip(p.media) + factList(rows);
}

// Full-size viewer, shared by moderation and the studio. It shows the original
// upload where there is one, which only the artist and an admin can fetch.
function openPhotoView(shots, i = 0) {
  if (!shots.length) return;
  let at = i;
  const el = $('photo-view');
  const show = () => {
    const m = shots[at];
    $('pv-img').src = m.full || m.url || m.thumb;
    $('pv-cap').textContent = shots.length > 1
      ? `${PHOTO_ROLE[m.role] || m.role || 'photo'} · ${at + 1} of ${shots.length}`
      : (PHOTO_ROLE[m.role] || m.role || '');
    $('pv-prev').hidden = shots.length < 2;
    $('pv-next').hidden = shots.length < 2;
  };
  show();
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('open'));
  openPhotoView._step = (d) => { at = (at + d + shots.length) % shots.length; show(); };
}

function closePhotoView() {
  const el = $('photo-view');
  el.classList.remove('open');
  openPhotoView._step = null;
  setTimeout(() => { el.hidden = true; $('pv-img').removeAttribute('src'); }, 200);
}

// A strip of thumbnails that opens the viewer. Same markup wherever photos are
// shown, so the studio and moderation behave identically.
function shotStrip(shots) {
  if (!shots.length) return '<p class="pf-empty">no photos yet</p>';
  return `<div class="shot-strip">${shots.map((m, i) => `
    <figure class="shot" data-i="${i}" title="open full size">
      <img src="${esc(m.thumb || m.url)}" alt="" loading="lazy">
      ${shots.length > 1 || m.role
    ? `<figcaption>${esc(PHOTO_ROLE[m.role] || m.role || `photo ${i + 1}`)}</figcaption>` : ''}
    </figure>`).join('')}</div>`;
}

function wireShotStrip(root, shots) {
  root.querySelectorAll('.shot').forEach((fig) =>
    fig.addEventListener('click', () => openPhotoView(shots, Number(fig.dataset.i))));
}

// Any image that fails to load becomes a labelled square instead of the
// browser's broken-image glyph. Capture phase, because `error` does not bubble.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.isConnected) return;
  if (img.id === 'pv-img') return;            // the viewer says it in its caption
  const span = document.createElement('span');
  span.className = `${img.className} no-image`.trim();
  if (img.id) span.id = img.id;
  span.style.cssText = img.style.cssText;
  img.replaceWith(span);
}, true);

// Both overlays live at page level so they work from the studio, from
// moderation, from anywhere; wired once at boot.
function wirePhotoOverlays() {
  $('pv-close').addEventListener('click', closePhotoView);
  $('pv-img').addEventListener('error', () => {
    if ($('pv-img').getAttribute('src')) $('pv-cap').textContent = 'this image is unavailable';
  });
  $('photo-view').addEventListener('click', (e) => {
    if (e.target.id === 'photo-view' || e.target.id === 'pv-img') closePhotoView();
  });
  $('pv-prev').addEventListener('click', () => openPhotoView._step?.(-1));
  $('pv-next').addEventListener('click', () => openPhotoView._step?.(1));
  $('work-close').addEventListener('click', closeWorkPop);
  $('work-pop').addEventListener('click', (e) => {
    if (e.target.id === 'work-pop') closeWorkPop();
  });
  document.addEventListener('keydown', (e) => {
    if (!$('photo-view').hidden) {
      if (e.key === 'Escape') closePhotoView();
      if (e.key === 'ArrowLeft') openPhotoView._step?.(-1);
      if (e.key === 'ArrowRight') openPhotoView._step?.(1);
      return;
    }
    if (!$('work-pop').hidden && e.key === 'Escape') closeWorkPop();
  });
}

function factList(rows) {
  return `<dl class="fact-list">${rows.filter(([, v]) => v)
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
}

// Keep every checkbox, the header tick and the bulk bar agreeing with modPicked.
function syncModPicks() {
  const n = modPicked.size;
  document.querySelectorAll('#admin-list .mod-card').forEach((c) => {
    const box = c.querySelector('.mod-pick');
    if (box) box.checked = modPicked.has(c.dataset.id);
  });
  document.querySelectorAll('#admin-list [data-artist]').forEach((box) => {
    const items = modPending.filter((p) => p.artistId === box.dataset.artist);
    const picked = items.filter((p) => modPicked.has(p.id)).length;
    box.checked = picked === items.length;
    box.indeterminate = picked > 0 && picked < items.length;
  });
  const all = $('mod-all');
  all.checked = n === modPending.length && n > 0;
  all.indeterminate = n > 0 && n < modPending.length;
  $('mod-count').textContent = n ? `${n} selected` : 'none selected';
  $('mod-approve').disabled = !n;
  $('mod-send').disabled = !n;
}

async function modApply(action, ids, payload = {}) {
  if (!ids.length) return;
  const r = await fetch('/api/admin', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids, action, ...payload }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { alert(d.error ?? 'that didn’t work'); return; }
  if (d.failed?.length) alert(`${d.failed.length} could not be updated: ${d.failed[0].error}`);
  ids.forEach((id) => modPicked.delete(id));
  liveLoaded = false;
  renderAdmin();
}

// Feedback, not rejection: name what is missing, the listing goes back to the
// artist as an editable draft with that checklist attached.
function openModFeedback(ids) {
  modFbTarget = ids;
  const items = modPending.filter((p) => ids.includes(p.id));
  const gapsPer = items.map(modMissing);
  const artists = [...new Set(items.map((p) => p.artist))];
  $('mfb-scope').textContent = items.length === 1
    ? `“${items[0].title || 'untitled'}” goes back to ${items[0].artist} for a little more.`
    : `${items.length} listings go back to ${artists.length === 1 ? artists[0] : `${artists.length} artists`} for a little more.`;
  $('mfb-items').replaceChildren(...Object.entries(modFeedbackItems).map(([key, label]) => {
    const hits = gapsPer.filter((g) => g.includes(key)).length;
    const row = document.createElement('label');
    row.className = 'mfb-item';
    row.innerHTML = `<input type="checkbox" value="${esc(key)}">
      <span>${esc(label)}</span>
      ${items.length > 1 && hits ? `<i>${hits} of ${items.length}</i>` : ''}`;
    // pre-tick only what is missing everywhere, so the message is true for all
    row.querySelector('input').checked = hits === items.length && hits > 0;
    return row;
  }));
  $('mfb-note').value = '';
  $('mod-fb').hidden = false;
  requestAnimationFrame(() => $('mod-fb').classList.add('open'));
}

function closeModFeedback() {
  const el = $('mod-fb');
  el.classList.remove('open');
  setTimeout(() => { el.hidden = true; }, 200);
}

let modWired = false;
function wireModeration() {
  if (modWired) return;
  modWired = true;
  $('mod-all').addEventListener('change', (e) => {
    modPicked.clear();
    if (e.target.checked) modPending.forEach((p) => modPicked.add(p.id));
    syncModPicks();
  });
  $('mod-approve').addEventListener('click', () => {
    const ids = [...modPicked];
    if (ids.length > 1 && !confirm(`Approve ${ids.length} listings?`)) return;
    modApply('approve', ids);
  });
  $('mod-send').addEventListener('click', () => openModFeedback([...modPicked]));
  $('mfb-close').addEventListener('click', closeModFeedback);
  $('mod-fb').addEventListener('click', (e) => { if (e.target.id === 'mod-fb') closeModFeedback(); });
  $('mfb-send').addEventListener('click', () => {
    const feedback = [...$('mfb-items').querySelectorAll('input:checked')].map((b) => b.value);
    const note = $('mfb-note').value.trim();
    if (!feedback.length && !note) { alert('tick what is missing, or write a note'); return; }
    closeModFeedback();
    modApply('feedback', modFbTarget, { feedback, note });
  });
}

// --- tune my taste --------------------------------------------------------------------

const TASTE_REASONS = ['Color', 'Mood', 'Subject', 'Texture', 'Composition',
  'More distinctive', 'Easier to live with'];

async function renderTaste() {
  tasteTab('taste'); // always land on Match my Taste when opening Tastemaker
  await Promise.all([catalogReady, loadLiveArtworks()]);
  // Same exclusion Explore makes, and for the same reason: the stock
  // photographs were shown as artworks for sale under the photographer's name
  // at invented prices, and that framing was the misleading part. Asking
  // "which would you rather live with" and then offering a way to buy it is
  // the same framing. It also fixed a silent drop — a picked photograph could
  // never appear under Tastemaker picks, because Explore filters it out, so
  // the choice went nowhere with no indication it had.
  tasteState.pool = exploreItemsAll()
    .filter((it) => it.image && (SHOW_STOCK_PHOTOS || it.kind !== 'photo'));
  if (account) {
    try {
      const d = await (await fetch('/api/taste')).json();
      tasteState.count = d.votes ?? 0;
      if (d.profile?.features) tasteState.features = d.profile.features;
      // Picks survive a reload because taste_votes has always recorded them;
      // this is the first thing to read them back. Signed out there is no
      // history, so the session's own picks are all there is.
      if (Array.isArray(d.picks)) tasteState.pickIds = d.picks.map((x) => x.id);
    } catch { /* offline */ }
  }
  $('taste-reason-chips').innerHTML = TASTE_REASONS.map((r) =>
    `<button type="button" class="wchip" data-v="${esc(r)}">${esc(r)}</button>`).join('');
  document.querySelectorAll('#taste-reason-chips .wchip').forEach((b) =>
    b.addEventListener('click', () => b.classList.toggle('on')));
  renderTasteLiked(null);   // a fresh visit starts with nothing revealed
  nextTastePair();
}

function nextTastePair() {
  const pool = tasteState.pool;
  if (pool.length < 2) return;
  const a = pool[Math.floor(Math.random() * pool.length)];
  let b = a;
  while (b.id === a.id) b = pool[Math.floor(Math.random() * pool.length)];
  tasteState.pair = [a, b];
  swapImgSmooth($('taste-left').querySelector('img'), a.image);
  swapImgSmooth($('taste-right').querySelector('img'), b.image);
  // warm the cache so upcoming pairs paint instantly
  for (let k = 0; k < 4; k++) {
    const it = pool[Math.floor(Math.random() * pool.length)];
    if (it?.image) { const im = new Image(); im.src = it.image; }
  }
  $('taste-reasons').hidden = true;
  $('taste-count').textContent = tasteState.count
    ? `${tasteState.count} choice${tasteState.count === 1 ? '' : 's'} so far`
    : '';
  renderTasteSummary();
}

async function tasteVote(choice) {
  const [a, b] = tasteState.pair ?? [];
  if (!a) return;
  const reasons = [...document.querySelectorAll('#taste-reason-chips .wchip.on')]
    .map((x) => x.dataset.v);
  document.querySelectorAll('#taste-reason-chips .wchip').forEach((x) => x.classList.remove('on'));
  if (choice !== 'skip') {
    tasteState.count += 1;
    // accumulate features from what they chose
    const chosen = choice === 'left' ? [a] : choice === 'right' ? [b]
      : choice === 'both' ? [a, b] : [];
    // Remember them so the choice is not a dead end. Someone who has just
    // said "I would rather live with this one" is the most likely person on
    // the site to want to know what it is and buy it, and until now the vote
    // discarded that.
    for (const it of chosen) {
      tasteState.liked = tasteState.liked ?? [];
      if (!tasteState.liked.some((o) => o.id === it.id)) tasteState.liked.unshift(it);
      tasteState.pickIds = [it.id, ...(tasteState.pickIds ?? []).filter((x) => x !== it.id)];
    }
    // "both" chooses two; show the left one, since that is the side they were
    // looking at when they decided. The other is still in the picks feed.
    if (chosen.length) renderTasteLiked(chosen[0]);
    for (const it of chosen) {
      const f = tasteState.features;
      f.styles = f.styles ?? [];
      for (const s of it.styles) if (!f.styles.includes(s)) f.styles.push(s);
      f.types = f.types ?? {};
      const t = it.kind === 'listing' ? (it.listing.workType ?? 'original') : 'classic';
      f.types[t] = (f.types[t] ?? 0) + 1;
    }
  }
  if (account) {
    await fetch('/api/taste', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'vote', leftId: a.id, rightId: b.id, choice, reasons }),
    }).catch(() => {});
    if (tasteState.count >= 10 && tasteState.count % 5 === 0) {
      await fetch('/api/taste', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'profile', summary: tasteSummaryText(), features: tasteState.features }),
      }).catch(() => {});
    }
  }
  // reason chips appear occasionally, not after every vote
  if (choice !== 'skip' && choice !== 'neither' && tasteState.count % 3 === 0) {
    $('taste-reasons').hidden = false;
    return;
  }
  nextTastePair();
}

// One piece — the one just chosen — fading in and replaced on the next vote.
// It opens the same detail pop Explore uses, so price, artist, save,
// see-it-in-my-room and buy are the existing ones rather than a second
// half-built set. The accumulated history lives in Explore's picks feed.
function renderTasteLiked(it) {
  const wrap = $('taste-liked');
  const slot = $('taste-liked-one');
  if (!wrap || !slot) return;
  if (!it) { wrap.hidden = true; slot.replaceChildren(); return; }
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tl-item';
  b.innerHTML = `<img src="${esc(it.image)}" alt="${esc(it.title ?? '')}" decoding="async">
    <span class="tl-text">
      <span class="tl-title">${esc(it.title || 'Untitled')}</span>
      <span class="tl-meta">${esc(it.artistName || '')}</span>
      <span class="tl-price">${artPrice(it)}</span>
    </span>`;
  b.addEventListener('click', () => openArtPop(it));
  slot.replaceChildren(b);
  wrap.hidden = false;
  // restart the fade even when one card replaces another: without the reflow
  // the animation is already running and the swap happens with no transition
  b.style.animation = 'none';
  void b.offsetWidth;
  b.style.animation = '';
}

function tasteSummaryText() {
  const styles = (tasteState.features.styles ?? []).slice(0, 3);
  if (!styles.length) return '';
  return `You currently lean toward ${styles.map((s) => s.toLowerCase()).join(', ')} work.`;
}

function renderTasteSummary() {
  const el = $('taste-summary');
  if (tasteState.count < 10) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `
    <p class="taste-lead">${esc(tasteSummaryText() || 'Your taste profile is taking shape.')}</p>
    <div class="taste-sum-actions">
      <button type="button" class="btn small solid go" id="taste-see">see recommendations</button>
      <button type="button" class="ghost-btn" id="taste-reset">start fresh</button>
      ${account ? '' : '<span class="pf-empty">sign in to keep this profile</span>'}
    </div>`;
  $('taste-see').addEventListener('click', () => {
    exploreFeed = 'foryou';
    document.querySelectorAll('#explore-tabs button').forEach((b) =>
      b.classList.toggle('active', b.dataset.feed === 'foryou'));
    switchTab('gallery');
  });
  $('taste-reset').addEventListener('click', async () => {
    tasteState.count = 0;
    tasteState.features = {};
    if (account) await fetch('/api/taste', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'reset' }),
    }).catch(() => {});
    nextTastePair();
  });
}

// --- Tastemaker: Tune a Room (same-room A/B compatibility signal) ----------
// Placeholder scenes — swap `src` for real rights-cleared wall photos and nudge
// each `wall` rect (all % of the shot) to sit the art on the wall.
const DEFAULT_ROOM_SCENES = [
  { id: 'room-brown', src: 'brown_example_livingroom.png' },
  { id: 'room-angle', src: 'livingroom_angle.png' },
  { id: 'room-living', src: 'example_livingroom.jpeg' },
];
// Populated from /rooms/manifest.json when a curated library exists.
let ROOM_SCENES = DEFAULT_ROOM_SCENES;

async function loadRoomScenes() {
  try {
    const list = await (await fetch('/rooms/manifest.json', { cache: 'no-store' })).json();
    if (Array.isArray(list) && list.length) {
      return list.map((f, i) => ({ id: `room-lib-${i}`, src: `rooms/${f}` }));
    }
  } catch { /* no library yet — fall back to the built-ins */ }
  return DEFAULT_ROOM_SCENES;
}
const ROOM_REASONS = ['Color relationship', 'Contrast or statement', 'Scale and proportion',
  'Balances the room', 'Style or mood', 'Subject matter', 'Frame suits the space',
  'Frame doesn’t work', 'I simply prefer the artwork'];

// Frame treatments randomized per pairing (both sides share one, so the artwork
// comparison stays clean while the frame itself is up for judgement). The pool
// is plain THIN wood mouldings only (procedural walnut/oak/espresso/mahogany) —
// nothing that competes with the art. A voter who dislikes the frame can swap
// to any other option (all frames minus Sasen's excluded ornates); the swap is
// itself a taste signal.
function pickFrame() { return { ...WOOD_POOL[Math.floor(Math.random() * WOOD_POOL.length)], wood: true }; }
function applyFrame(artImg, frame) {
  artImg.style.borderStyle = 'solid';
  artImg.style.borderWidth = `${frame.width ?? (frame.wood ? 6 : 10)}px`;
  artImg.style.borderColor = 'transparent';
  artImg.style.borderImage = '';
  artImg.style.padding = '0';                    // no mat — frame tight against the piece
  artImg.style.background = 'transparent';
  artImg.style.objectFit = 'fill';               // fills the frame (sub-quad matches art aspect)
  artImg.style.boxShadow = '0 2px 5px rgba(0,0,0,.32), 0 1px 2px rgba(0,0,0,.28)';
  if (frame.wood) {
    const atlas = woodAtlas(frame.id);
    if (atlas) artImg.style.borderImage = `url(${atlas.url}) ${atlas.band} stretch`;
    return;
  }
  const R = (artImg.naturalWidth && artImg.naturalHeight)
    ? artImg.naturalWidth / artImg.naturalHeight : 1.3;
  const setBI = (atlas) => {
    atlas.url ??= atlas.canvas.toDataURL('image/png');
    artImg.style.borderImage = `url(${atlas.url}) ${atlas.band} stretch`;
  };
  const atlas = getAtlas(frame.id, frame.tone, R, setBI);
  if (atlas) setBI(atlas);
  else artImg.style.borderColor = 'rgba(74,48,32,0.85)'; // wood placeholder until the atlas lands
}
const roomState = { pool: [], pair: null, scene: null, count: 0 };
let roomInited = false;
let roomLabels = {}; // rooms/room-labels.json — human wall + placement quads

const baseName = (src) => String(src).split('/').pop();

// --- 4-point homography → CSS matrix3d (perspective warp) -------------------
function solveLin(A, b) {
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
function homographyFor(src, dst) { // maps src[i] -> dst[i], returns 3x3
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [X, Y] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
  }
  const h = solveLin(A, b);
  return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
}
function applyH(H, [x, y]) {
  const X = H[0][0] * x + H[0][1] * y + H[0][2];
  const Y = H[1][0] * x + H[1][1] * y + H[1][2];
  const W = H[2][0] * x + H[2][1] * y + H[2][2] || 1e-12;
  return [X / W, Y / W];
}
const UNIT_SQ = [[0, 0], [1, 0], [1, 1], [0, 1]];

// Shrink the placement quad (a boundary) to a sub-quad with the ART's aspect,
// centred — so the frame sits tight against the piece with no mat, still fit
// inside the boundary and in the wall's perspective.
function fitQuadToAspect(quad, regionAspect, artAspect) {
  const Hq = homographyFor(UNIT_SQ, quad); // (s,t)∈[0,1]² -> quad point
  let sw = 1, sh = 1;
  if (artAspect > regionAspect) sh = regionAspect / artAspect;
  else sw = artAspect / regionAspect;
  const s0 = (1 - sw) / 2, s1 = s0 + sw, t0 = (1 - sh) / 2, t1 = t0 + sh;
  return [[s0, t0], [s1, t0], [s1, t1], [s0, t1]].map((p) => applyH(Hq, p));
}

// Warp the framed art so its rectangle maps onto the placement quad (fractions
// of the shot), giving a true perspective seat on the wall.
function warpArtToQuad(shot, placeFrac) {
  const W = shot.clientWidth, H = shot.clientHeight;
  const artImg = shot.querySelector('.room-art');
  if (!W || !H) return;
  const dst = placeFrac.map(([x, y]) => [x * W, y * H]);
  const bw = Math.max(2, Math.hypot(dst[1][0] - dst[0][0], dst[1][1] - dst[0][1]));
  const bh = Math.max(2, Math.hypot(dst[3][0] - dst[0][0], dst[3][1] - dst[0][1]));
  const Hm = homographyFor([[0, 0], [bw, 0], [bw, bh], [0, bh]], dst);
  const [a, b2, c] = Hm[0], [d, e, f] = Hm[1], [g, h2, i] = Hm[2];
  artImg.style.left = '0'; artImg.style.top = '0';
  artImg.style.width = `${bw}px`; artImg.style.height = `${bh}px`;
  artImg.style.boxSizing = 'border-box';
  artImg.style.transformOrigin = '0 0';
  artImg.style.transform = `matrix3d(${a},${d},0,${g}, ${b2},${e},0,${h2}, 0,0,1,0, ${c},${f},0,${i})`;
}

function tasteTab(name) {
  document.querySelectorAll('#taste-tabs .stab').forEach((b) =>
    b.classList.toggle('active', b.dataset.ttab === name));
  $('ttab-taste').hidden = name !== 'taste';
  $('ttab-room').hidden = name !== 'room';
  if (name === 'room') { roomInited ? nextRoomPair() : renderRoomMode(); }
}

async function renderRoomMode() {
  await Promise.all([catalogReady, loadLiveArtworks()]);
  ROOM_SCENES = await loadRoomScenes();
  try { roomLabels = await (await fetch('/rooms/room-labels.json', { cache: 'no-store' })).json(); }
  catch { roomLabels = {}; }
  roomState.pool = exploreItemsAll().filter((it) => it.image);
  $('room-reason-chips').innerHTML = ROOM_REASONS.map((r) =>
    `<button type="button" class="wchip" data-v="${esc(r)}">${esc(r)}</button>`).join('');
  document.querySelectorAll('#room-reason-chips .wchip').forEach((b) =>
    b.addEventListener('click', () => b.classList.toggle('on')));
  $('room-frame-cb')?.addEventListener('change', (e) => {
    const alt = $('frame-alt');
    if (!alt) return;
    alt.hidden = !e.target.checked;
    if (e.target.checked) renderFrameAlts();
  });
  roomInited = true;
  nextRoomPair();
}

function loadImg(imgEl, src) {
  return new Promise((resolve) => {
    if (imgEl.getAttribute('src') === src && imgEl.complete && imgEl.naturalWidth) return resolve();
    imgEl.onload = () => resolve();
    imgEl.onerror = () => resolve();
    imgEl.src = src;
  });
}

// Swap an <img> gracefully: decode the new bitmap OFF-DOM first, then a quick
// fade-out/in around an instant paint. Setting src directly repaints the new
// image progressively over the old one, which reads as jank.
async function swapImgSmooth(imgEl, src, fadeMs = 160) {
  if (imgEl.getAttribute('src') === src && imgEl.complete && imgEl.naturalWidth) return;
  const pre = new Image();
  pre.src = src;
  await (pre.decode ? pre.decode().catch(() => {}) : Promise.resolve());
  if (imgEl.src) {
    imgEl.style.transition = `opacity ${fadeMs}ms ease`;
    imgEl.style.opacity = '0';
    await new Promise((r) => setTimeout(r, fadeMs));
  }
  const first = !imgEl.src;
  imgEl.src = src;
  if (first) {
    imgEl.style.opacity = '0';
    imgEl.style.transition = `opacity ${fadeMs * 2}ms ease`;
    requestAnimationFrame(() => { imgEl.style.opacity = '1'; });
  } else imgEl.style.opacity = '1';
}

// Find the largest blank-wall rectangle in the upper part of a room photo:
// downscale, mark low-texture ("smooth", non-dark) pixels, then take the biggest
// all-smooth rectangle. Returns {l,t,w,h} as fractions of the image, or null.
function detectWall(img) {
  const CW = 128;
  if (!img.naturalWidth) return null;
  const CH = Math.max(1, Math.round(img.naturalHeight * (CW / img.naturalWidth)));
  const cv = document.createElement('canvas');
  cv.width = CW; cv.height = CH;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, CW, CH);
  let data;
  try { data = ctx.getImageData(0, 0, CW, CH).data; } catch { return null; }
  const at = (x, y) => (y * CW + x) * 4;
  const limitY = Math.max(1, Math.floor(CH * 0.6)); // wall lives in the upper ~60%
  const TH = 16; // neighbour colour-diff threshold for "smooth"
  const mask = new Uint8Array(CW * limitY);
  for (let y = 0; y < limitY; y++) {
    for (let x = 0; x < CW; x++) {
      const i = at(x, y);
      const r = data[i], g = data[i + 1], b = data[i + 2];
      let sm = 1;
      if (x + 1 < CW) { const j = at(x + 1, y); if (Math.abs(data[j] - r) + Math.abs(data[j + 1] - g) + Math.abs(data[j + 2] - b) > TH) sm = 0; }
      if (sm && y + 1 < CH) { const j = at(x, y + 1); if (Math.abs(data[j] - r) + Math.abs(data[j + 1] - g) + Math.abs(data[j + 2] - b) > TH) sm = 0; }
      if (sm && r + g + b < 150) sm = 0; // ignore dark smooth areas (shadow/black)
      mask[y * CW + x] = sm;
    }
  }
  const best = largestRectangle(mask, CW, limitY);
  if (!best || best.w < CW * 0.13 || best.h < CH * 0.11) return null;
  return { l: best.x / CW, t: best.y / CH, w: best.w / CW, h: best.h / CH };
}

// Largest all-ones rectangle in a binary mask (histogram method), O(W*H).
function largestRectangle(mask, W, H) {
  const heights = new Int16Array(W);
  let best = null;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) heights[x] = mask[y * W + x] ? heights[x] + 1 : 0;
    const stack = [];
    for (let x = 0; x <= W; x++) {
      const h = x < W ? heights[x] : 0;
      let start = x;
      while (stack.length && stack[stack.length - 1].h >= h) {
        const t = stack.pop();
        const area = t.h * (x - t.x);
        if (!best || area > best.area) best = { area, x: t.x, y: y - t.h + 1, w: x - t.x, h: t.h };
        start = t.x;
      }
      stack.push({ x: start, h });
    }
  }
  return best;
}

// Estimate the wall's tilt from the ceiling→wall boundary above the wall region:
// find the strongest horizontal edge per column, take the median slope. Returns
// a small rotation (deg) that roughly seats the piece on an angled wall.
function detectWallTilt(img, wall) {
  const CW = 128;
  if (!img.naturalWidth) return 0;
  const CH = Math.max(1, Math.round(img.naturalHeight * (CW / img.naturalWidth)));
  const cv = document.createElement('canvas');
  cv.width = CW; cv.height = CH;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, CW, CH);
  let data; try { data = ctx.getImageData(0, 0, CW, CH).data; } catch { return 0; }
  const lum = (x, y) => { const i = (y * CW + x) * 4; return data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114; };
  const x0 = Math.max(2, Math.floor(wall.l * CW));
  const x1 = Math.min(CW - 3, Math.ceil((wall.l + wall.w) * CW));
  const yBot = Math.min(CH - 2, Math.max(3, Math.floor((wall.t + wall.h * 0.35) * CH)));
  const pts = [];
  for (let x = x0; x <= x1; x += 2) {
    let bestY = -1, bestG = 9;
    for (let y = 2; y <= yBot; y++) {
      const g = Math.abs(lum(x, y + 1) - lum(x, y - 1));
      if (g > bestG) { bestG = g; bestY = y; }
    }
    if (bestY >= 0) pts.push([x, bestY]);
  }
  if (pts.length < 5) return 0;
  const slopes = [];
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const dx = pts[j][0] - pts[i][0];
      if (dx > 8) slopes.push((pts[j][1] - pts[i][1]) / dx);
    }
  }
  if (!slopes.length) return 0;
  slopes.sort((a, b) => a - b);
  const slope = slopes[Math.floor(slopes.length / 2)];
  const deg = Math.atan(slope) * 180 / Math.PI * 0.7; // dampen
  return Math.max(-11, Math.min(11, deg));
}

// Center the painting in the detected wall rect, scaled to fit within it while
// keeping the painting's own aspect ratio, and roughly tilt it to the wall.
function placeArtInWall(el, wall, tilt) {
  const bg = el.querySelector('.room-bg');
  const artImg = el.querySelector('.room-art');
  const IW = bg.naturalWidth || 1000, IH = bg.naturalHeight || 1000;
  const a = (artImg.naturalWidth && artImg.naturalHeight) ? artImg.naturalWidth / artImg.naturalHeight : 0.8;
  const FIT = 0.72;
  const maxW = wall.w * IW * FIT, maxH = wall.h * IH * FIT;
  let pw, ph;
  if (maxW / maxH > a) { ph = maxH; pw = ph * a; } else { pw = maxW; ph = pw / a; }
  const wPct = (pw / IW) * 100, hPct = (ph / IH) * 100;
  const cx = (wall.l + wall.w / 2) * 100, cy = (wall.t + wall.h / 2) * 100;
  artImg.style.left = `${cx - wPct / 2}%`;
  artImg.style.top = `${cy - hPct / 2}%`;
  artImg.style.width = `${wPct}%`;
  artImg.style.height = `${hPct}%`;
  artImg.style.transformOrigin = 'center';
  artImg.style.transform = tilt ? `rotate(${tilt.toFixed(1)}deg)` : '';
}

async function paintRoomSide(sideId, scene, art, frame) {
  const el = $(sideId);
  const shot = el.querySelector('.room-shot');
  const bg = el.querySelector('.room-bg');
  const artImg = el.querySelector('.room-art');
  artImg.style.opacity = '0';
  // decode the room off-DOM, dip the card, swap instantly, ease any height change
  const pre = new Image();
  pre.src = scene.src;
  await (pre.decode ? pre.decode().catch(() => {}) : Promise.resolve());
  if (bg.src && bg.getAttribute('src') !== scene.src) {
    const oldH = shot.offsetHeight;
    shot.style.opacity = '0.35';
    await new Promise((r) => setTimeout(r, 140));
    shot.style.height = oldH + 'px';
    bg.src = scene.src;
    await new Promise((r) => requestAnimationFrame(r));
    shot.style.height = Math.round(shot.clientWidth * (pre.naturalHeight / pre.naturalWidth)) + 'px';
    setTimeout(() => { shot.style.height = ''; }, 380);
    shot.style.opacity = '1';
  } else {
    bg.src = scene.src;
    await loadImg(bg, scene.src);
  }
  await loadImg(artImg, art.image);
  applyFrame(artImg, frame); // after load — the atlas aspect needs naturalWidth
  const label = roomLabels[baseName(scene.src)];
  if (label?.place?.length === 4) {
    const R = (artImg.naturalWidth && artImg.naturalHeight)
      ? artImg.naturalWidth / artImg.naturalHeight : (label.aspect || 1.3);
    const sub = fitQuadToAspect(label.place, label.aspect || 1.3, R); // frame tight to the piece
    artImg.dataset.quad = JSON.stringify(sub); // re-warp on resize
    warpArtToQuad(shot, sub);
  } else {
    artImg.dataset.quad = '';
    artImg.style.boxSizing = 'content-box';
    if (!scene._wall) {
      scene._wall = detectWall(bg) || { l: 0.34, t: 0.1, w: 0.32, h: 0.3 };
      scene._tilt = detectWallTilt(bg, scene._wall);
    }
    placeArtInWall(el, scene._wall, scene._tilt || 0);
  }
  artImg.style.opacity = '1';
}

function itemAspect(it) {
  if (it.pxW && it.pxH) return it.pxW / it.pxH;
  if (it.widthCm && it.heightCm) return it.widthCm / it.heightCm;
  return null;
}

function nextRoomPair() {
  const pool = roomState.pool;
  if (pool.length < 2) return;
  const scene = ROOM_SCENES[Math.floor(Math.random() * ROOM_SCENES.length)];
  const label = roomLabels[baseName(scene.src)];
  const target = label?.aspect || 1.3;
  // pick from the pieces whose aspect is closest to the placement rectangle, so
  // the framed piece fits the boundary snugly (the rect is a boundary, not a size)
  const cands = pool.map((it) => ({ it, asp: itemAspect(it) })).filter((x) => x.asp)
    .sort((x, y) => Math.abs(Math.log(x.asp / target)) - Math.abs(Math.log(y.asp / target)));
  const near = (cands.length ? cands : pool.map((it) => ({ it })))
    .slice(0, Math.max(6, Math.round((cands.length || pool.length) * 0.18))).map((x) => x.it);
  const a = near[Math.floor(Math.random() * near.length)];
  let b = a;
  let guard = 0;
  while (b.id === a.id && guard++ < 20) b = near[Math.floor(Math.random() * near.length)];
  // randomize which side gets which piece
  const [left, right] = Math.random() < 0.5 ? [a, b] : [b, a];
  const frame = pickFrame(); // one frame per pairing, shared by both sides
  roomState.pair = [left, right];
  roomState.scene = scene;
  roomState.frame = frame;
  paintRoomSide('room-left', scene, left, frame);
  paintRoomSide('room-right', scene, right, frame);
  $('room-reasons').hidden = true;
  const cb = $('room-frame-cb'); if (cb) cb.checked = false; // fresh frame each pair
  roomState.altFrame = null;
  roomState.frameWidth = null;                                // thickness resets with the pair
  const alt = $('frame-alt');
  if (alt) { alt.hidden = true; alt.querySelectorAll('button').forEach((b) => b.classList.remove('active')); }
  if ($('frame-width')) { $('frame-width').value = 6; $('frame-width-val').textContent = '6'; }
  $('room-count').textContent = roomState.count ? `${roomState.count} so far` : '';
}

// "I don't like the frame" → offer the wider classic set; choosing one reframes
// the pair in place and rides along with the vote as a preference signal.
function renderFrameAlts() {
  const wrap = $('frame-alt-thumbs');
  if (!wrap || wrap.childElementCount) return;
  const repaintSides = () => {
    for (const side of ['room-left', 'room-right']) {
      const img = $(side)?.querySelector('.room-art');
      if (img?.naturalWidth) applyFrame(img, roomState.altFrame);
    }
  };
  const applyAlt = (b, alt) => {
    // thickness carries across frame changes — it is its own preference
    roomState.altFrame = { ...alt, width: roomState.frameWidth ?? (alt.wood ? 6 : 10) };
    $('frame-width').value = roomState.altFrame.width;
    $('frame-width-val').textContent = roomState.altFrame.width;
    wrap.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    repaintSides();
  };
  $('frame-width').addEventListener('input', (e) => {
    const w = +e.target.value;
    roomState.frameWidth = w;
    $('frame-width-val').textContent = w;
    // slider works even before a swap: it re-thicknesses the shown frame
    roomState.altFrame = { ...(roomState.altFrame ?? roomState.frame), width: w };
    repaintSides();
  });
  // uniform thumbnails: every option rendered as its frame ring (keyed atlas)
  // on the same light backing — raw source photos have black/white/checker
  // backgrounds and looked inconsistent side by side
  const ringThumb = (b, atlas) => {
    const t = document.createElement('canvas');
    t.width = 92; t.height = 72;
    const tx = t.getContext('2d');
    tx.fillStyle = '#f6f4ee';
    tx.fillRect(0, 0, t.width, t.height);
    const f = 15;
    drawFrameRing(tx, atlas, f, f, t.width - 2 * f, t.height - 2 * f, f);
    b.style.backgroundImage = `url(${t.toDataURL()})`;
  };
  // plain woods first (the default pool), then every kept photoreal frame —
  // the full set minus the ornates Sasen excluded
  for (const w of WOOD_POOL) {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = w.name;
    b.dataset.id = w.id;
    b.style.backgroundColor = '#f6f4ee';
    const atlas = woodAtlas(w.id);
    if (atlas) ringThumb(b, atlas);
    b.addEventListener('click', () => applyAlt(b, { ...w, wood: true }));
    wrap.appendChild(b);
  }
  for (const id of TASTE_ALTERNATIVES) {
    const f = ORNATE_BY_ID[id];
    const b = document.createElement('button');
    b.type = 'button';
    b.title = f.name;
    b.dataset.id = id;
    b.style.backgroundColor = '#f6f4ee';
    const a = getAtlas(id, f.defaultTone, 92 / 72, (atlas) => ringThumb(b, atlas));
    if (a) ringThumb(b, a);
    b.addEventListener('click', () => applyAlt(b, { id, tone: f.defaultTone }));
    wrap.appendChild(b);
  }
}

async function roomVote(choice) {
  const [a, b] = roomState.pair ?? [];
  if (!a) return;
  const reasons = [...document.querySelectorAll('#room-reason-chips .wchip.on')].map((x) => x.dataset.v);
  document.querySelectorAll('#room-reason-chips .wchip').forEach((x) => x.classList.remove('on'));
  const frameCb = $('room-frame-cb');
  if (frameCb?.checked) { reasons.push('Frame disliked'); frameCb.checked = false; } // captures the frame signal
  if (roomState.frame?.id) reasons.push(`frame:${roomState.frame.id}`);
  if (roomState.altFrame?.id) reasons.push(`frame-swap:${roomState.altFrame.id}`); // their pick = preference data
  if (roomState.frameWidth) reasons.push(`frame-width:${roomState.frameWidth}`);   // thickness preference
  if (choice !== 'skip') roomState.count += 1;
  if (account) {
    await fetch('/api/taste', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'vote', kind: 'room', roomId: roomState.scene?.id,
        leftId: a.id, rightId: b.id, choice, reasons }),
    }).catch(() => {});
  }
  // a reason chip prompt occasionally (every 5th meaningful vote)
  if (choice !== 'skip' && choice !== 'neither' && roomState.count % 5 === 0) {
    $('room-reasons').hidden = false;
    return;
  }
  nextRoomPair();
}

function initMarketplaceUi() {
  $('art-close').addEventListener('click', closeArtPop);
  // The artwork card was the one modal with no way out but its X. Escape did
  // nothing and the backdrop did nothing, which is what "trying to exit it"
  // runs into. Both close it now, matching every other modal on the page.
  $('art-pop').addEventListener('click', (e) => {
    if (e.target === $('art-pop')) closeArtPop();   // the backdrop, not the card
  });

  // A LAST RESORT, deliberately generic. Escape closes whatever modal is on
  // top, whichever one it is, including any opened empty by a bug. The specific
  // handlers above and elsewhere still run first and do the tidy version; this
  // exists so that no state of this page can ever require a refresh to escape,
  // which is a thing a person should never have to do to leave a picture.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // A room preview is not a -pop, so the sweep below cannot see it. Escape
    // there means the same as its own button: done looking, back to the editor.
    const bar = document.getElementById('rw-preview-bar');
    if (bar && !bar.hidden) { returnToRoomEditor(); return; }
    const open = [...document.querySelectorAll('[id$="-pop"], #photo-view')]
      // data-nodismiss opts a modal out of the sweep. The escape hatch must not
      // open a gate: a step that refuses to be skipped says so on the element,
      // and this handler asks rather than knowing anything about which ones.
      .filter((el) => !el.hasAttribute('data-nodismiss'))
      .filter((el) => !el.hidden && getComputedStyle(el).display !== 'none'
        && el.getBoundingClientRect().width > 2);
    if (!open.length) return;
    // topmost by stacking order, so nested modals unwind one press at a time
    const top = open.sort((a, b) =>
      (Number(getComputedStyle(a).zIndex) || 0) - (Number(getComputedStyle(b).zIndex) || 0)).pop();
    top.hidden = true;
    top.classList.remove('open');
    if (!document.querySelector('[id$="-pop"]:not([hidden])')) {
      document.body.classList.remove('modal-open');
    }
  });
  wirePhotoOverlays();
  $('my-rooms-link').addEventListener('click', () => switchTab('rooms'));
  $('saved-btn').addEventListener('click', () => switchTab('saved'));
  $('orders-btn').addEventListener('click', () => switchTab('orders'));
  $('settings-btn').addEventListener('click', () => switchTab('settings'));
  $('studio-btn').addEventListener('click', () => switchTab('studio'));
  document.querySelectorAll('#studio-tabs .stab').forEach((b) =>
    b.addEventListener('click', () => studioTab(b.dataset.stab)));
  $('admin-btn').addEventListener('click', () => switchTab('admin'));
  $('new-listing').addEventListener('click', () => {
    if (account?.demo) { openAuthPop(); return; } // sign in for real to list work
    openUploadStudio({ onSaved: () => renderStudio(), homeCities: homeCities() });
  });
  $('bulk-listing').addEventListener('click', () => {
    if (account?.demo) { openAuthPop(); return; }
    openBulkUpload({ onDone: () => renderStudio(), homeCities: homeCities() });
  });
  document.querySelectorAll('#explore-tabs button').forEach((b) =>
    b.addEventListener('click', () => {
      exploreFeed = b.dataset.feed;
      // Someone can land on Explore without ever opening Tastemaker, so the
      // history has to be fetched here too rather than only in renderTaste.
      if (exploreFeed === 'picks' && account && !(tasteState.pickIds ?? []).length) {
        fetch('/api/taste').then((r) => (r.ok ? r.json() : null)).then((d) => {
          if (Array.isArray(d?.picks)) {
            tasteState.pickIds = d.picks.map((x) => x.id);
            if (exploreFeed === 'picks') renderExplore();
          }
        }).catch(() => { /* the empty state is still honest */ });
      }
      document.querySelectorAll('#explore-tabs button').forEach((x) =>
        x.classList.toggle('active', x === b));
      renderExplore();
    }));
  let qTimer = null;
  $('explore-q').addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      exploreQ = $('explore-q').value.trim();
      renderExplore();
    }, 200);
  });
  $('explore-scope').addEventListener('change', () => {
    exploreScope = $('explore-scope').value;
    if (exploreScope === 'saves' && account) loadLikes();
    renderExplore();
  });
  renderMediumPop();
  try { adoptMediumSel(JSON.parse(localStorage.getItem('ajw_mediums') || 'null')); } catch { /* none */ }
  $('mfilter-btn').addEventListener('click', () => {
    const pop = $('mfilter-pop');
    pop.hidden = !pop.hidden;
    $('mfilter-btn').setAttribute('aria-expanded', String(!pop.hidden));
    if (!pop.hidden) paintMediumUi();
  });
  document.addEventListener('click', (e) => {
    if (!$('mfilter-pop').hidden && !e.target.closest('#mfilter')) {
      $('mfilter-pop').hidden = true;
      $('mfilter-btn').setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('mfilter-pop').hidden) {
      $('mfilter-pop').hidden = true;
      $('mfilter-btn').setAttribute('aria-expanded', 'false');
    }
  });
  $('explore-tagchip').addEventListener('click', () => setExploreTag(''));
  $('explore-price').addEventListener('change', renderExplore);
  document.querySelectorAll('#taste-actions [data-choice]').forEach((b) =>
    b.addEventListener('click', () => tasteVote(b.dataset.choice)));
  $('taste-left').addEventListener('click', () => tasteVote('left'));
  $('taste-right').addEventListener('click', () => tasteVote('right'));
  $('taste-undo').addEventListener('click', async () => {
    if (account) await fetch('/api/taste', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'undo' }),
    }).catch(() => {});
    tasteState.count = Math.max(0, tasteState.count - 1);
    nextTastePair();
  });
  $('taste-reason-done').addEventListener('click', () => nextTastePair());
  // Tastemaker sub-tabs + Tune a Room controls
  document.querySelectorAll('#taste-tabs .stab').forEach((b) =>
    b.addEventListener('click', () => tasteTab(b.dataset.ttab)));
  document.querySelectorAll('#room-actions [data-rchoice]').forEach((b) =>
    b.addEventListener('click', () => roomVote(b.dataset.rchoice)));
  $('room-left').addEventListener('click', () => roomVote('left'));
  $('room-right').addEventListener('click', () => roomVote('right'));
  $('room-undo').addEventListener('click', async () => {
    if (account) await fetch('/api/taste', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'undo', kind: 'room' }),
    }).catch(() => {});
    roomState.count = Math.max(0, roomState.count - 1);
    nextRoomPair();
  });
  $('room-reason-done').addEventListener('click', () => nextRoomPair());
  window.addEventListener('resize', () => { // re-fit the perspective warp
    for (const sideId of ['room-left', 'room-right']) {
      const shot = $(sideId)?.querySelector('.room-shot');
      const q = shot?.querySelector('.room-art')?.dataset.quad;
      if (shot && q) { try { warpArtToQuad(shot, JSON.parse(q)); } catch { /* ignore */ } }
    }
  });
  // The filter offers the same vocabulary the upload form does: whole groups
  // ("any painting") and every specific medium under it. Museum catalogue text
  // is free-form, so a group still matches on keywords as well as exact names.
}

// --- mockup export -----------------------------------------------------------------
// A clean, hi-res composite of the room with every placed piece, plus a spec
// panel underneath: artist, price, art dimensions and the chosen frame.

function pieceSpecLines(p, i, many) {
  const m = p.entry.meta;
  const spec = frameSpec(p.frameIndex ?? 0, m.widthCm, m.heightCm, p.frameFamily ?? 'all',
    { woodType: p.woodType, woodTone: p.woodTone });
  const n = many ? `${i + 1}.  ` : '';
  const line1 = `${n}${m.title} by ${m.artist}${m.date ? `, ${m.date}` : ''} · ${fmtPrice(m.price)}`;
  let frameTxt;
  if (spec.index === 0) {
    frameTxt = 'unframed';
  } else {
    const matCm = (p.matStyle ?? 'none') === 'none' ? 0 : (p.matCm ?? 5);
    const add = 2 * (spec.addCm + matCm);
    const mat = matCm ? ` + ${p.matStyle} mat ${fmtDepth(matCm)}` : '';
    const fname = p.frameFamily === 'ornate' && ORNATE_BY_ID[p.ornateId]
      ? `ornate ${ORNATE_BY_ID[p.ornateId].name}` : spec.name;
    frameTxt = `${fname.toLowerCase()} frame (${fmtDepth(spec.addCm)} deep)${mat}`
      + ` · framed ${fmtDims(m.widthCm + add, m.heightCm + add)}`;
  }
  const line2 = `${many ? '     ' : ''}art ${fmtDims(m.widthCm, m.heightCm)} · ${frameTxt}`;
  return [line1, line2];
}

// Render room + pieces (no markings) with the spec panel. Returns a canvas.
async function renderSheet({ badges = true } = {}) {
  const img = state.room.img;
  const W = Math.min(img.naturalWidth || 2000, 2000);
  const H = Math.round((img.naturalHeight || 1) * (W / (img.naturalWidth || 1)));
  const s = W / 1000; // scale factor for type
  try { await document.fonts.load('16px Romla'); } catch { /* wordmark falls back */ }

  const many = state.placed.length > 1;
  const rows = state.placed.map((p, i) => pieceSpecLines(p, i, many));
  const pad = Math.round(34 * s);
  const lineH = Math.round(21 * s);
  const rowGap = Math.round(12 * s);
  const headH = Math.round(30 * s);
  const panelH = rows.length
    ? pad + headH + rows.length * (2 * lineH + rowGap) + pad * 0.6
    : pad + headH + pad * 0.4;

  const c = document.createElement('canvas');
  c.width = W;
  c.height = H + panelH;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, W, H);

  // pieces at export resolution — same fraction-based pipeline as the canvas
  const boxes = [];
  state.placed.forEach((p) => boxes.push(drawPieceOnWall(ctx, W, H, p)));
  drawOcclusion(ctx, W, H);
  if (state.showMarkings) {
    // dashed lines + measurements come along; the coloured wall shade never does
    if (state.calib) {
      drawRuler(ctx, W, H, state.calib, fmtSpan(state.calib.lengthCm), false);
      state.placed.forEach((p, k) => drawPieceGuide(ctx, W, H, p, k));
    }
    drawWallLines(ctx, W, H);
  }

  // number badges when several pieces need matching to their spec lines
  // (skipped for previews, where they read as marks on the art)
  if (many && badges) {
    state.placed.forEach((p, i) => {
      const b = boxes[i];
      if (!b) return;
      const bx = b.cx - b.bw / 2 + 4 * s, by = b.cy - b.bh / 2 + 4 * s;
      ctx.save();
      ctx.fillStyle = 'rgba(19, 19, 19, 0.85)';
      ctx.beginPath();
      ctx.arc(bx, by, 13 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = `${Math.round(13 * s)}px Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), bx, by + s);
      ctx.restore();
    });
  }

  // spec panel
  ctx.fillStyle = '#fbfbf9';
  ctx.fillRect(0, H, W, panelH);
  ctx.strokeStyle = '#e3e3e3';
  ctx.lineWidth = Math.max(1, s);
  ctx.beginPath();
  ctx.moveTo(0, H + 0.5);
  ctx.lineTo(W, H + 0.5);
  ctx.stroke();

  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#0000f6';
  ctx.font = `${Math.round(24 * s)}px Romla, Georgia, serif`;
  ctx.fillText('ajiwai', pad, H + pad + 6 * s);
  ctx.fillStyle = '#979797';
  ctx.font = `italic ${Math.round(13 * s)}px Georgia, serif`;
  ctx.textAlign = 'right';
  ctx.fillText(new Date().toLocaleDateString(undefined,
    { year: 'numeric', month: 'long', day: 'numeric' }), W - pad, H + pad + 6 * s);
  ctx.textAlign = 'left';

  let y = H + pad + headH + lineH * 0.4;
  for (const [l1, l2] of rows) {
    ctx.fillStyle = '#1c1c1c';
    ctx.font = `${Math.round(15 * s)}px Georgia, serif`;
    ctx.fillText(l1, pad, y);
    y += lineH;
    ctx.fillStyle = '#5e5e5e';
    ctx.font = `italic ${Math.round(13.5 * s)}px Georgia, serif`;
    ctx.fillText(l2, pad, y);
    y += lineH + rowGap;
  }
  return c;
}

function triggerDownload(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// Wrap one JPEG as a single-page PDF — ~60 lines beats shipping a 300 KB lib.
function jpegToPdf(jpeg, wPx, hPx) {
  const Wp = (wPx * 0.5).toFixed(2), Hp = (hPx * 0.5).toFixed(2); // px → points
  const enc = new TextEncoder();
  const parts = [];
  let offset = 0;
  const offsets = [];
  const push = (bytes) => { parts.push(bytes); offset += bytes.length; };
  const text = (str) => push(enc.encode(str));
  const obj = (n, body) => { offsets[n] = offset; text(`${n} 0 obj\n${body}\nendobj\n`); };

  text('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${Wp} ${Hp}] `
    + '/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>');
  const content = `q\n${Wp} 0 0 ${Hp} 0 0 cm\n/Im0 Do\nQ\n`;
  obj(4, `<< /Length ${content.length} >>\nstream\n${content}endstream`);
  offsets[5] = offset;
  text(`5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${wPx} /Height ${hPx} `
    + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
  push(jpeg);
  text('\nendstream\nendobj\n');
  const xref = offset;
  let tail = 'xref\n0 6\n0000000000 65535 f \n';
  for (let i = 1; i <= 5; i++) tail += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  text(`${tail}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);

  const out = new Uint8Array(offset);
  let p = 0;
  for (const part of parts) { out.set(part, p); p += part.length; }
  return new Blob([out], { type: 'application/pdf' });
}

async function downloadMockup(kind) {
  const sheet = await renderSheet();
  if (kind === 'png') {
    sheet.toBlob((b) => b && triggerDownload(b, 'ajiwai-room.png'), 'image/png');
    return;
  }
  sheet.toBlob(async (b) => {
    if (!b) return;
    const jpeg = new Uint8Array(await b.arrayBuffer());
    triggerDownload(jpegToPdf(jpeg, sheet.width, sheet.height), 'ajiwai-room.pdf');
  }, 'image/jpeg', 0.92);
}

// --- saved rooms (local-first, IndexedDB) --------------------------------------------
// Projects stay on this device — consistent with "photos never leave your
// browser". Cloud sync arrives with accounts.

function projectDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('ajiwai', 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbTx(store, mode, fn) {
  const db = await projectDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const out = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(out?.result);
    tx.onerror = () => reject(tx.error);
  });
}

const projectTx = (mode, fn) => idbTx('projects', mode, fn);

// stable id for a raw photo so re-saving the same room doesn't duplicate it
function photoId(dataUrl) {
  let h = 0;
  for (let i = 0; i < dataUrl.length; i += 997) {
    h = ((h << 5) - h + dataUrl.charCodeAt(i)) | 0;
  }
  return `p${dataUrl.length}-${(h >>> 0).toString(36)}`;
}

async function saveProject() {
  if (!state.room) return;
  if (!account || !requireReal()) { if (!account) openAuthPop(); return; }
  state.projectId = state.projectId ?? (crypto.randomUUID?.() ?? String(Date.now()));
  const thumbSrc = await renderSheet({ badges: false });
  const th = document.createElement('canvas');
  th.width = 320;
  th.height = Math.round(320 * 0.75);
  const tctx = th.getContext('2d');
  // crop the sheet's room area (not the spec panel) into a 4:3 thumb
  const roomH = Math.round(state.room.img.naturalHeight
    * (Math.min(state.room.img.naturalWidth || 2000, 2000) / (state.room.img.naturalWidth || 1)));
  const srcW = thumbSrc.width, srcH = Math.min(roomH, thumbSrc.height);
  const want = th.width / th.height;
  const cw = Math.min(srcW, srcH * want), ch = cw / want;
  tctx.drawImage(thumbSrc, (srcW - cw) / 2, (srcH - ch) / 2, cw, ch, 0, 0, th.width, th.height);

  // a mid-size copy of the full spec sheet, so Saved can re-download instantly;
  // the sheet keeps its numbers, the thumbnail above does not
  const sheetFull = state.placed.length > 1 ? await renderSheet() : thumbSrc;
  const sheetC = document.createElement('canvas');
  const sheetW = Math.min(1400, sheetFull.width);
  sheetC.width = sheetW;
  sheetC.height = Math.round(sheetFull.height * (sheetW / sheetFull.width));
  sheetC.getContext('2d').drawImage(sheetFull, 0, 0, sheetC.width, sheetC.height);

  const rec = {
    id: state.projectId,
    savedAt: Date.now(),
    roomData: state.room.img.src,
    maskData: state.mask && state.maskUsed ? state.mask.toDataURL('image/png') : null,
    thumb: th.toDataURL('image/jpeg', 0.75),
    sheetData: sheetC.toDataURL('image/jpeg', 0.85),
    data: {
      calib: state.calib,
      target: state.target,
      walls: state.walls.map((w) => ({ lines: w.lines.map((l) => ({ ...l })) })),
      placed: state.placed.map((p) => ({
        id: p.entry.meta.id,
        frameIndex: p.frameIndex,
        frameFamily: p.frameFamily,
        woodType: p.woodType,
        woodTone: p.woodTone,
        ornateId: p.ornateId,
        ornateTone: p.ornateTone ? { ...p.ornateTone } : undefined,
        matStyle: p.matStyle,
        matCm: p.matCm,
        rot: p.rot,
        x: p.x,
        y: p.y,
        noSkew: !!p.noSkew,
        snapshot: { ...p.snapshot },
      })),
      tolerance: state.tolerance,
      budget: state.budget,
      vibe: state.vibe,
      roomStyle: state.roomStyle,
    },
  };
  await projectTx('readwrite', (store) => store.put(rec));
  // the raw photo joins the Rooms library (deduped)
  await idbTx('photos', 'readwrite', (store) => store.put({
    id: photoId(rec.roomData),
    data: rec.roomData,
    addedAt: Date.now(),
  })).catch(() => {});
  renderSavedRooms();
  const t = $('save-toast');
  t.hidden = false;
  t.classList.remove('fade-out');
  clearTimeout(saveProject._t);
  saveProject._t = setTimeout(() => {
    t.classList.add('fade-out');
    setTimeout(() => { t.hidden = true; }, 600);
  }, 1800);
}

// --- demo saved room (localhost authoring) --------------------------------
// Sasen arranges a room in Match My Room on localhost and submits it; the dev
// server writes data/demo-room.json, which ships as the demo account's saved
// room. The record is self-contained: pieces carry enough of their own detail
// to be restored even when they aren't catalog works.
const IS_LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);

async function submitDemoRoom() {
  if (!state.room || !state.placed.length) return;
  const note = $('save-toast');
  const sheet = await renderSheet({ badges: false });

  const th = document.createElement('canvas');
  th.width = 640;
  th.height = Math.round(640 * 0.75);
  const tctx = th.getContext('2d');
  const want = th.width / th.height;
  const srcW = sheet.width;
  const srcH = Math.min(sheet.height, Math.round(srcW / want));
  const cw = Math.min(srcW, srcH * want), ch = cw / want;
  tctx.drawImage(sheet, (srcW - cw) / 2, 0, cw, ch, 0, 0, th.width, th.height);

  const rec = {
    id: 'demo-vincent-room',
    savedAt: Date.now(),
    // a path, not a data URL: the room image already ships with the site
    roomData: state.room.demoSrc || state.room.img.getAttribute('src') || state.room.img.src,
    maskData: state.mask && state.maskUsed ? state.mask.toDataURL('image/png') : null,
    thumb: th.toDataURL('image/jpeg', 0.82),
    data: {
      calib: state.calib,
      target: state.target,
      walls: state.walls.map((w) => ({ lines: w.lines.map((l) => ({ ...l })) })),
      placed: state.placed.map((p) => ({
        id: p.entry.meta.id,
        frameIndex: p.frameIndex, frameFamily: p.frameFamily,
        woodType: p.woodType, woodTone: p.woodTone,
        ornateId: p.ornateId, ornateTone: p.ornateTone ? { ...p.ornateTone } : undefined,
        matStyle: p.matStyle, matCm: p.matCm,
        rot: p.rot, x: p.x, y: p.y, noSkew: !!p.noSkew,
        snapshot: { ...p.snapshot },
        // enough to rebuild the piece if it isn't in the catalog
        meta: {
          id: p.entry.meta.id, title: p.entry.meta.title, artist: p.entry.meta.artist,
          date: p.entry.meta.date ?? '', price: p.entry.meta.price ?? 0,
          image: p.entry.meta.image, widthCm: p.entry.meta.widthCm,
          heightCm: p.entry.meta.heightCm, source: p.entry.meta.source ?? '#',
        },
      })),
      tolerance: state.tolerance, budget: state.budget,
      vibe: state.vibe, roomStyle: state.roomStyle,
    },
  };

  try {
    const r = await fetch('/api/demo-room', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(rec),
    });
    const d = await r.json();
    note.textContent = r.ok
      ? `submitted \u2014 ${d.pieces} piece${d.pieces === 1 ? '' : 's'} saved as the demo room \u2713`
      : `submit failed: ${d.error || r.status}`;
  } catch (e) {
    note.textContent = `submit failed: ${e.message}`;
  }
  note.hidden = false;
  note.classList.remove('fade-out');
  clearTimeout(submitDemoRoom._t);
  submitDemoRoom._t = setTimeout(() => {
    note.classList.add('fade-out');
    setTimeout(() => { note.hidden = true; note.textContent = 'saved to your library \u2713'; }, 600);
  }, 2600);
}

// the demo account's pre-arranged room, if one has been submitted
let demoRoomRec = null;
async function loadDemoRoom() {
  if (demoRoomRec !== null) return demoRoomRec;
  try {
    const r = await fetch('data/demo-room.json');
    demoRoomRec = r.ok ? await r.json() : false;
  } catch { demoRoomRec = false; }
  return demoRoomRec;
}

// a saved-room card for the demo account: art already on the wall, and it
// reopens in Match My Room exactly as it was arranged
function demoRoomCard(rec) {
  const n = rec.data.placed.length;
  const card = document.createElement('div');
  card.className = 'sv-room-card';
  card.innerHTML = `
    <img src="${esc(rec.thumb)}" alt="Vincent\u2019s bedroom with art in place" decoding="async" style="aspect-ratio: 4 / 3">
    <div class="svr-meta">
      <span>Vincent\u2019s bedroom \u00b7 ${n} piece${n === 1 ? '' : 's'} hung</span>
      <span class="svr-actions">
        <button type="button" class="ghost-btn go">reopen in Match My Room</button>
      </span>
    </div>`;
  card.querySelector('button').addEventListener('click', () => {
    switchTab('match');
    restoreProject(rec);
  });
  return card;
}

// The landing page offers the Rooms library once you're signed in and have one.
async function renderSavedRooms() {
  let n = 0;
  try { n = (await idbTx('photos', 'readonly', (s) => s.count())) ?? 0; } catch { /* blocked */ }
  $('rooms-link-wrap').hidden = !(account && n > 0 && state.step === 'upload');
}

// Page A: the raw photo library — tap to start fresh with one, ✕ to remove.
async function renderRoomsPage() {
  let photos = [];
  try { photos = (await idbTx('photos', 'readonly', (s) => s.getAll())) ?? []; } catch { /* blocked */ }
  photos.sort((a, b) => b.addedAt - a.addedAt);
  $('rooms-grid').replaceChildren(...(photos.length ? photos.map((ph) => {
    const card = document.createElement('div');
    card.className = 'saved-card room-card';
    card.innerHTML = `
      <img src="${ph.data}" alt="room photo">
      <span class="saved-date">${new Date(ph.addedAt).toLocaleDateString(undefined,
      { month: 'short', day: 'numeric' })}</span>
      <button class="saved-del" type="button" title="Remove">✕</button>`;
    card.querySelector('.saved-del').addEventListener('click', async (e) => {
      e.stopPropagation();
      await idbTx('photos', 'readwrite', (s) => s.delete(ph.id));
      renderRoomsPage();
      renderSavedRooms();
    });
    card.addEventListener('click', () => {
      const img = new Image();
      img.onload = () => {
        switchTab('match');
        startRoomSession(img);
      };
      img.src = ph.data;
    });
    return card;
  }) : [Object.assign(document.createElement('p'),
    { className: 'pf-empty', textContent: 'no room photos yet: save a session and they collect here' })]));
}

function restoreProject(rec) {
  const img = new Image();
  img.onload = async () => {
    await catalogReady; // placed pieces need their catalog entries
    state.room = { img, profile: analyzeImage(img, 320), demoSrc: rec.roomData };
    state.autoVibe = resolveVibe(state.room.profile);
    state.projectId = rec.id;
    state.undoStack = [];
    state.selected = null;
    state.activePiece = null;
    state.hoverPiece = null;
    state.defining = false;
    state.lineMode = false;
    state.maskMode = null;
    state.wallPrompted = true; // a restored room skips the guided prompts
    state.wandNudged = true;
    state.wandAutoOpened = true;
    state.wandOffered = rec.data.walls.map((_, i) => i); // restored: don't re-ask
    state.calib = rec.data.calib;
    state.target = rec.data.target;
    state.walls = rec.data.walls.map((w) => ({ lines: w.lines, edges: null }));
    state.activeWall = Math.max(0, state.walls.length - 1);
    deriveAllWalls();
    state.tolerance = rec.data.tolerance ?? 0.25;
    state.budget = rec.data.budget ?? 1500;
    state.vibe = rec.data.vibe ?? 'auto';
    state.roomStyle = rec.data.roomStyle ?? 'any';
    state.mask = null;
    state.maskPixels = null;
    state.maskUsed = false;
    if (rec.maskData) {
      const mi = new Image();
      mi.onload = () => {
        const mc = document.createElement('canvas');
        mc.width = mi.naturalWidth;
        mc.height = mi.naturalHeight;
        mc.getContext('2d').drawImage(mi, 0, 0);
        state.mask = mc;
        state.maskUsed = true;
        drawWorkspace();
      };
      mi.src = rec.maskData;
    }
    state.placed = rec.data.placed
      .map((p) => {
        const entry = state.catalog.find((e) => e.meta.id === p.id)
          // a fixture piece can carry its own meta (e.g. a demo listing)
          ?? (p.meta ? { meta: { ...p.meta }, img: null, profile: null } : null);
        return entry ? { ...migrateFraming(p), entry } : null;
      })
      .filter(Boolean);
    await Promise.all(state.placed.map((p) => ensureImage(p.entry)));
    renderPieceBar();
    renderVibeControl();
    renderAnalysisStrip();
    setStep(state.placed.length || state.target ? 'results'
      : state.calib ? 'target' : 'measure');
  };
  img.src = rec.roomData;
}

// --- pieces ---------------------------------------------------------------------------

// Rooms saved before the wood tabs merged carry frameFamily 'walnut', which was
// a tab of its own. Walnut is now a species inside the one wood tab, so reopen
// them onto the same frame they were saved with.
function migrateFraming(p) {
  if (p.frameFamily !== 'walnut') return p;
  return { ...p, frameFamily: 'wood', woodType: 'walnut', woodTone: WOOD_TONE_DEFAULT };
}

// Hanging a piece consumes the drawn rectangle: it becomes the piece's own
// selection box (resizable on hover). Default framing is a wood frame.
async function placePiece(entry, frameIndex = 13) {
  if (!state.target || !state.calib) return;
  await ensureImage(entry);
  pushUndo();
  state.placed.push({
    entry,
    frameIndex,
    frameFamily: 'wood',
    woodType: localStorage.getItem('ajwWoodType') || WOOD_TYPE_DEFAULT,
    woodTone: localStorage.getItem('ajwWoodTone') || WOOD_TONE_DEFAULT,
    matStyle: 'none',
    matCm: 5,
    rot: 0,
    x: state.target.x + state.target.w / 2,
    y: state.target.y + state.target.h / 2,
    snapshot: { wCm: state.target.wCm, hCm: state.target.hCm },
  });
  state.target = null;
  state.activePiece = state.placed.length - 1;
  state.selected = state.activePiece;
  renderPieceBar();
  refreshOverlays();
  renderMatches();
  drawWorkspace();
  $('workspace').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Clicking a match while a piece's selection box is active swaps the artwork,
// keeping position, rotation and the box itself.
async function swapPiece(i, entry, frameIndex = 13) {
  await ensureImage(entry);
  pushUndo();
  const piece = state.placed[i];
  piece.entry = entry;
  piece.frameIndex = frameIndex;
  state.selected = i;
  state.activePiece = i;
  renderPieceBar();
  drawWorkspace();
  $('workspace').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function selectPiece(i) {
  state.selected = i;
  state.activePiece = i; // its selection box now drives the matches
  renderPieceBar();
  renderMatches();
  drawWorkspace();
}

function deselectPiece() {
  state.selected = null;
  renderPieceBar();
  drawWorkspace();
}

// Removing a piece turns its selection box back into a drawn rectangle,
// in place and resizable, ready to pick something else.
function removePiece(i) {
  pushUndo();
  const piece = state.placed[i];
  state.placed.splice(i, 1);
  if (state.calib && piece) {
    const { w: W, h: H } = canvasScale();
    const { pcm, k } = sizingFor(piece.x, piece.y, !!piece.noSkew, W, H);
    const wf = (piece.snapshot.wCm * pcm.x * k) / W;
    const hf = (piece.snapshot.hCm * pcm.y * k) / H;
    state.target = {
      x: Math.min(Math.max(piece.x - wf / 2, 0), Math.max(0, 1 - wf)),
      y: Math.min(Math.max(piece.y - hf / 2, 0), Math.max(0, 1 - hf)),
      w: wf,
      h: hf,
      wCm: piece.snapshot.wCm,
      hCm: piece.snapshot.hCm,
    };
  }
  if (state.selected === i) state.selected = null;
  else if (state.selected != null && state.selected > i) state.selected--;
  if (state.activePiece === i) state.activePiece = null;
  else if (state.activePiece != null && state.activePiece > i) state.activePiece--;
  state.hoverPiece = null;
  renderPieceBar();
  refreshOverlays();
  renderMatches();
  drawWorkspace();
}

// --- inline piece bar (replaces the old modal) ------------------------------------------

function selectedPiece() {
  return state.selected != null ? state.placed[state.selected] : null;
}

function renderPieceBar() {
  const bar = $('piece-bar');
  const p = selectedPiece();
  updateWallDonePill(); // the top-left ✓ doubles as the piece bar's Done
  if (!p) {
    bar.classList.remove('open');
    return;
  }
  bar.classList.add('open');

  const { meta } = p.entry;
  $('piece-title').textContent = meta.title;
  $('piece-meta').innerHTML =
    `${meta.artist}${meta.date ? `, ${meta.date}` : ''} · ${fmtPrice(meta.price)} · ` +
    `<a href="${meta.source}" target="_blank" rel="noopener">Met ↗</a>`;

  $('frame-slider').value = p.frameIndex;
  $('frame-num').value = p.frameIndex;
  document.querySelectorAll('#frame-family button').forEach((b) =>
    b.classList.toggle('active', b.dataset.family === (p.frameFamily ?? 'all')));
  const spec = frameSpec(p.frameIndex, meta.widthCm, meta.heightCm, p.frameFamily ?? 'all',
    { woodType: p.woodType, woodTone: p.woodTone });
  const isOrnate = p.frameFamily === 'ornate';
  const isWood = p.frameFamily === 'wood';
  $('frame-none').classList.toggle('solid', spec.index === 0);
  $('frame-name').textContent = spec.index === 0
    ? 'no frame'
    : isOrnate
      ? `${(ORNATE_BY_ID[p.ornateId]?.name ?? 'ornate').toLowerCase()} · ${fmtDepth(spec.addCm)} deep`
      : `${spec.name.toLowerCase()} · ${fmtDepth(spec.addCm)} deep`;

  $('ornate-row').hidden = !isOrnate || spec.index === 0;
  if (isOrnate && spec.index > 0) renderOrnateRow(p);

  $('wood-row').hidden = !isWood || spec.index === 0;
  if (isWood && spec.index > 0) renderWoodRow(p);

  $('mat-row').hidden = spec.index === 0 || isOrnate;
  const matStyle = p.matStyle ?? 'none';
  document.querySelectorAll('#mat-style button').forEach((b) =>
    b.classList.toggle('active', b.dataset.mat === matStyle));
  const noMat = matStyle === 'none';
  $('mat-width').hidden = noMat;
  $('mat-width-label').hidden = noMat;
  $('mat-width').value = p.matCm ?? 5;
  $('mat-width-label').textContent = noMat ? '' : fmtDepth(p.matCm ?? 5);

  $('piece-flat').hidden = !anyWallSkews();
  $('piece-flat').textContent = p.noSkew ? 'follow wall' : 'flat';
  $('piece-flat').title = p.noSkew
    ? 'Let this piece track the wall perspective'
    : 'Draw this piece without wall perspective';

  const swap = (p.rot || 0) % 180 === 90;
  const dims = (w, h) => (swap ? fmtDims(h, w) : fmtDims(w, h));
  const matCm = noMat || spec.index === 0 ? 0 : (p.matCm ?? 5);
  const add = 2 * (spec.addCm + matCm);
  const matNote = matCm ? ` + ${matStyle} mat ${fmtDepth(matCm)}` : '';
  const specName = isOrnate ? (ORNATE_BY_ID[p.ornateId]?.name ?? 'ornate') : spec.name;
  const framedNote = spec.index === 0
    ? ''
    : ` · frame ${spec.index} (${specName.toLowerCase()})${matNote}: ${dims(meta.widthCm + add, meta.heightCm + add)}`;
  $('piece-caption').textContent =
    `Piece ${dims(meta.widthCm, meta.heightCm)}${framedNote}` +
    ` · marked space ${fmtDims(p.snapshot.wCm, p.snapshot.hCm)}. Drag the piece to reposition.`;
}

// --- ornate frame controls --------------------------------------------------
// Tone choices persist per frame across sessions (localStorage) AND per piece
// in saved projects; the advanced sliders expose the exact tone.
const userTones = JSON.parse(localStorage.getItem('ajwOrnateTones') || '{}');
const toneFor = (id) => userTones[id] ?? { ...ORNATE_BY_ID[id].defaultTone };
function rememberTone(id, tone) {
  userTones[id] = { ...tone };
  localStorage.setItem('ajwOrnateTones', JSON.stringify(userTones));
}
const ORNATE_TONE_PRESETS = ['antique gold', 'honey', 'bright gold', 'oak', 'mahogany',
  'cherry', 'black', 'silver', 'whitewash', 'original'];

// Swatches are keyed atlas renders, not the source photographs, so no frame
// arrives with its studio backdrop still filling the opening. They build one at
// a time in the background: the keying is the slow part and it is cached per
// source, so the wall render that follows a pick is then instant.
const thumbQueue = [];
let thumbDraining = false;
async function drainThumbs() {
  thumbDraining = true;
  while (thumbQueue.length) await thumbQueue.shift()();
  thumbDraining = false;
}
function queueThumb(job) {
  thumbQueue.push(job);
  if (!thumbDraining) drainThumbs();
}

function renderOrnateRow(p) {
  const frames = $('ornate-frames');
  if (!frames.childElementCount) {
    for (const f of ORNATE_FRAMES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.id = f.id;
      b.title = f.name;
      b.classList.add('pending');
      queueThumb(async () => {
        const url = await frameThumb(f.id, f.defaultTone);
        if (!url) return;
        b.style.backgroundImage = `url(${url})`;
        b.classList.remove('pending');
      });
      frames.appendChild(b);
    }
    const tones = $('ornate-tones');
    for (const name of ORNATE_TONE_PRESETS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.tone = name;
      b.textContent = name;
      tones.appendChild(b);
    }
  }
  frames.querySelectorAll('button').forEach((b) =>
    b.classList.toggle('active', b.dataset.id === p.ornateId));
  const t = p.ornateTone ?? {};
  $('ornate-tones').querySelectorAll('button').forEach((b) => {
    const pt = FRAME_TONES[b.dataset.tone];
    b.classList.toggle('active', !!pt && pt.sepia === t.sepia && pt.hue === t.hue
      && pt.sat === t.sat && pt.bright === t.bright);
  });
  for (const [inputId, key] of [['ot-sepia', 'sepia'], ['ot-hue', 'hue'], ['ot-sat', 'sat'], ['ot-bright', 'bright']]) {
    if (t[key] != null) $(inputId).value = t[key];
  }
}

// --- wood frame controls ----------------------------------------------------
// One wood tab: pick the species, pick the finish, and the slider is left to
// mean thickness alone. Swatches are drawn with the same routine that paints
// the frame on the wall, so a swatch cannot drift from the real thing.
const WOOD_TYPE_DEFAULT = 'walnut';
const WOOD_TONE_DEFAULT = 'natural';
const woodType = (p) => p.woodType ?? WOOD_TYPE_DEFAULT;
const woodTone = (p) => p.woodTone ?? WOOD_TONE_DEFAULT;

const woodSwatchCache = new Map();
function woodSwatch(typeId, toneId, w = 138, h = 108) {
  const key = `${typeId}:${toneId}`;
  if (woodSwatchCache.has(key)) return woodSwatchCache.get(key);
  const genre = woodGenre(typeId, toneId);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  const f = Math.round(Math.min(w, h) * 0.26);
  x.fillStyle = '#f2efe8'; // the opening, so a swatch reads as a frame
  x.fillRect(f, f, w - 2 * f, h - 2 * f);
  // the same 9-slice ring the wall gets, so the swatch shows the real profile
  drawFrameRing(x, woodMoulding(genre), f, f, w - 2 * f, h - 2 * f, f);
  const url = c.toDataURL('image/png');
  woodSwatchCache.set(key, url);
  return url;
}

function renderWoodRow(p) {
  const types = $('wood-types');
  if (!types.childElementCount) {
    for (const ty of WOOD_TYPES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.type = ty.id;
      b.title = ty.name;
      types.appendChild(b);
    }
    const tones = $('wood-tones');
    for (const tn of WOOD_TONES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.tone = tn.id;
      b.textContent = tn.name;
      tones.appendChild(b);
    }
  }
  const tone = woodTone(p);
  types.querySelectorAll('button').forEach((b) => {
    // every species shown in the finish that is actually selected
    b.style.backgroundImage = `url(${woodSwatch(b.dataset.type, tone)})`;
    b.classList.toggle('active', b.dataset.type === woodType(p));
  });
  $('wood-tones').querySelectorAll('button').forEach((b) =>
    b.classList.toggle('active', b.dataset.tone === tone));
}

function initWoodControls() {
  $('wood-types').addEventListener('click', (e) => {
    const id = e.target.closest('button')?.dataset.type;
    const p = selectedPiece();
    if (!id || !p) return;
    p.woodType = id;
    p.woodTone = woodTone(p);
    localStorage.setItem('ajwWoodType', id);
    renderPieceBar();
    drawWorkspace();
  });
  $('wood-tones').addEventListener('click', (e) => {
    const id = e.target.closest('button')?.dataset.tone;
    const p = selectedPiece();
    if (!id || !p) return;
    p.woodTone = id;
    p.woodType = woodType(p);
    localStorage.setItem('ajwWoodTone', id);
    renderPieceBar();
    drawWorkspace();
  });
}

function initOrnateControls() {
  $('ornate-frames').addEventListener('click', (e) => {
    const id = e.target.closest('button')?.dataset.id;
    const p = selectedPiece();
    if (!id || !p) return;
    p.ornateId = id;
    p.ornateTone = toneFor(id);
    localStorage.setItem('ajwOrnateLast', id);
    renderPieceBar();
    drawWorkspace();
  });
  $('ornate-tones').addEventListener('click', (e) => {
    const name = e.target.closest('button')?.dataset.tone;
    const p = selectedPiece();
    if (!name || !p || !p.ornateId) return;
    p.ornateTone = { ...FRAME_TONES[name] };
    rememberTone(p.ornateId, p.ornateTone);
    renderPieceBar();
    drawWorkspace();
  });
  for (const [inputId, key] of [['ot-sepia', 'sepia'], ['ot-hue', 'hue'], ['ot-sat', 'sat'], ['ot-bright', 'bright']]) {
    $(inputId).addEventListener('input', (e) => {
      const p = selectedPiece();
      if (!p || !p.ornateId) return;
      p.ornateTone = { ...(p.ornateTone ?? toneFor(p.ornateId)), [key]: +e.target.value };
      rememberTone(p.ornateId, p.ornateTone);
      $('ornate-tones').querySelectorAll('button').forEach((b) => b.classList.remove('active'));
      drawWorkspace();
    });
  }
}

function initPieceBar() {
  const setFrame = (v) => {
    const p = selectedPiece();
    if (!p) return;
    p.frameIndex = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
    renderPieceBar();
    drawWorkspace();
  };
  $('frame-slider').addEventListener('input', (e) => setFrame(e.target.value));
  $('frame-num').addEventListener('input', (e) => setFrame(e.target.value));
  $('frame-none').addEventListener('click', () => setFrame(0));

  document.querySelectorAll('#frame-family button').forEach((btn) =>
    btn.addEventListener('click', () => {
      const p = selectedPiece();
      if (!p) return;
      p.frameFamily = btn.dataset.family;
      if (btn.dataset.family === 'ornate') {
        p.ornateId ??= localStorage.getItem('ajwOrnateLast') || 'u_17';
        p.ornateTone ??= toneFor(p.ornateId);
        if (!p.frameIndex) p.frameIndex = 13; // a frame has to exist to be seen
      }
      if (btn.dataset.family === 'wood') {
        p.woodType ??= localStorage.getItem('ajwWoodType') || WOOD_TYPE_DEFAULT;
        p.woodTone ??= localStorage.getItem('ajwWoodTone') || WOOD_TONE_DEFAULT;
        if (!p.frameIndex) p.frameIndex = 13;
      }
      renderPieceBar();
      drawWorkspace();
    }));
  initOrnateControls();
  initWoodControls();
  document.querySelectorAll('#mat-style button').forEach((btn) =>
    btn.addEventListener('click', () => {
      const p = selectedPiece();
      if (!p) return;
      p.matStyle = btn.dataset.mat;
      renderPieceBar();
      drawWorkspace();
    }));
  $('mat-width').addEventListener('input', (e) => {
    const p = selectedPiece();
    if (!p) return;
    p.matCm = Number(e.target.value);
    renderPieceBar();
    drawWorkspace();
  });

  $('piece-rotate').addEventListener('click', () => {
    const p = selectedPiece();
    if (!p) return;
    p.rot = ((p.rot || 0) + 90) % 360;
    renderPieceBar();
    drawWorkspace();
  });
  $('piece-flat').addEventListener('click', () => {
    const p = selectedPiece();
    if (!p) return;
    p.noSkew = !p.noSkew;
    renderPieceBar();
    drawWorkspace();
  });
  $('piece-remove').addEventListener('click', () => {
    if (state.selected != null) removePiece(state.selected);
  });
  $('piece-done').addEventListener('click', deselectPiece);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.selected != null) deselectPiece();
  });
}

// --- workspace interactions -----------------------------------------------------------

function initWorkspaceInteractions() {
  const canvas = $('work-canvas');

  const frac = (e) => {
    const r = canvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };

  const pxPoint = (e) => {
    const r = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * canvas.width,
      y: ((e.clientY - r.top) / r.height) * canvas.height,
    };
  };

  const distToSeg = (p, s) => {
    const dx = s.x2 - s.x1, dy = s.y2 - s.y1;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1,
      ((p.x - s.x1) * dx + (p.y - s.y1) * dy) / len2)) : 0;
    return Math.hypot(p.x - (s.x1 + t * dx), p.y - (s.y1 + t * dy));
  };

  // Priority: remove chip → ruler label → ruler line → target corner → piece body
  const resultsHit = (e) => {
    const p = pxPoint(e);
    if (state.chipBox) {
      if (Math.hypot(p.x - state.chipBox.x, p.y - state.chipBox.y) <= 14) {
        return { type: 'chip', i: state.hoverPiece };
      }
    }
    if (state.rulerHit?.label) {
      const b = state.rulerHit.label;
      if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) {
        return { type: 'ruler-label' };
      }
    }
    if (state.rulerHit && distToSeg(p, state.rulerHit.seg) <= 9) {
      return { type: 'ruler-line' };
    }
    if (state.target) {
      const corners = targetCorners(state.target, canvas.width, canvas.height);
      for (let k = 0; k < 4; k++) {
        if (Math.hypot(p.x - corners[k][0], p.y - corners[k][1]) <= 12) {
          return { type: 'corner', corner: k };
        }
      }
      // the empty marked box itself is grabbable — drag it around the wall
      const t = state.target;
      if (p.x >= t.x * canvas.width && p.x <= (t.x + t.w) * canvas.width
        && p.y >= t.y * canvas.height && p.y <= (t.y + t.h) * canvas.height) {
        return { type: 'target-body' };
      }
    }
    for (let k = state.guideBoxes.length - 1; k >= 0; k--) {
      const g = state.guideBoxes[k];
      for (const [gx, gy] of [
        [g.cx - g.gw / 2, g.cy - g.gh / 2], [g.cx + g.gw / 2, g.cy - g.gh / 2],
        [g.cx + g.gw / 2, g.cy + g.gh / 2], [g.cx - g.gw / 2, g.cy + g.gh / 2],
      ]) {
        if (Math.hypot(p.x - gx, p.y - gy) <= 12) {
          return { type: 'gcorner', i: g.i, right: p.x > g.cx };
        }
      }
    }
    for (let k = state.pieceBoxes.length - 1; k >= 0; k--) {
      const b = state.pieceBoxes[k];
      if (Math.abs(p.x - b.cx) <= b.bw / 2 && Math.abs(p.y - b.cy) <= b.bh / 2) {
        return { type: 'piece', i: b.i };
      }
    }
    return null;
  };

  // While fitting the auto-detected wall, the floating icons sit right on the
  // top-right node — fade them out whenever the cursor is on the shaded wall,
  // and bring them back after a short dwell over the icon area.
  let peekTimer = null;
  const updateActionPeek = (e) => {
    const bar = $('workspace-actions');
    // never fade while the mask tools are open — the user needs those icons
    if (!state.demoWizard || bar.hidden || state.maskMode) { bar.classList.remove('peek'); return; }
    const r = bar.getBoundingClientRect();
    if (e.clientX >= r.left - 6 && e.clientX <= r.right + 6
      && e.clientY >= r.top - 6 && e.clientY <= r.bottom + 6) {
      if (!peekTimer) {
        peekTimer = setTimeout(() => { bar.classList.remove('peek'); peekTimer = null; }, 600);
      }
      return;
    }
    if (peekTimer) { clearTimeout(peekTimer); peekTimer = null; }
    const f = frac(e);
    bar.classList.toggle('peek', !!wallForPoint(f.x, f.y));
  };
  canvas.addEventListener('pointermove', updateActionPeek);
  canvas.addEventListener('pointerleave', () => {
    if (peekTimer) { clearTimeout(peekTimer); peekTimer = null; }
    $('workspace-actions').classList.remove('peek');
  });

  canvas.addEventListener('pointerdown', (e) => {
    // occlusion editing swallows all canvas input while its tools are open
    if (state.maskMode && (state.step === 'results' || state.step === 'target')) {
      const p = frac(e);
      pushUndo({ mask: true });
      if (state.maskMode === 'wand') {
        wandSelect(p.x, p.y);
      } else {
        state.maskStroke = true;
        state.maskLast = p;
        // brush paints the wall shade back; the eraser lifts it off objects
        maskPaint(p.x, p.y, state.maskMode === 'brush');
        canvas.setPointerCapture(e.pointerId);
      }
      refreshOverlays(); // undo becomes available
      drawWorkspace();
      return;
    }
    // "+ length" pills win over everything except mask tools, so lengths can
    // be typed at any moment — even mid-trace
    if (!state.maskMode && state.wallPills.length && state.markAlpha > 0.5) {
      const pp = pxPoint(e);
      const pill = state.wallPills.find((b) =>
        pp.x >= b.x && pp.x <= b.x + b.w && pp.y >= b.y && pp.y <= b.y + b.h);
      if (pill) {
        openLineEdit('wall', { w: pill.wi, i: pill.i },
          pill.x + pill.w / 2, pill.y + pill.h / 2,
          state.walls[pill.wi]?.lines[pill.i]?.lengthCm);
        return;
      }
    }
    // tracing wall edges: every drag lays down a line; starting on an
    // existing node joins the new line to that vertex exactly
    if (state.lineMode) {
      hidePopovers();
      canvas.setPointerCapture(e.pointerId);
      let p = frac(e);
      const pp = pxPoint(e);
      const near = (state.wallSeg ?? []).find((q) =>
        Math.hypot(pp.x - q.x, pp.y - q.y) <= 14);
      if (near) p = { x: near.x / canvas.width, y: near.y / canvas.height };
      state.drag = { start: p, cur: p, line: true };
      drawWorkspace();
      return;
    }
    // outside line mode the white endpoint nodes are grabbable
    if (state.wallSeg && state.markAlpha > 0.5 && !state.maskMode) {
      const pp = pxPoint(e);
      const end = state.wallSeg.find((q) => Math.hypot(pp.x - q.x, pp.y - q.y) <= 12);
      if (end) {
        pushUndo();
        // grab every endpoint sharing this corner so joined lines move together
        state.wallDrag = { ends: state.wallSeg.filter((q) =>
          Math.hypot(q.x - end.x, q.y - end.y) <= 10) };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }
    if (state.step === 'results') {
      const hit = resultsHit(e);
      if (!hit) {
        if (state.selected != null) deselectPiece();
        return;
      }
      if (hit.type === 'chip') {
        removePiece(hit.i);
      } else if (hit.type === 'ruler-label') {
        const b = state.rulerHit.label;
        openLineEdit('calib', null, b.x + b.w / 2, b.y + b.h / 2, state.calib.lengthCm);
      } else if (hit.type === 'ruler-line') {
        deleteCalib();
      } else if (hit.type === 'corner') {
        pushUndo();
        state.cornerDrag = { c: hit.corner, // wall anchored for the whole gesture
          wall: wallForPoint(state.target.x + state.target.w / 2, state.target.y + state.target.h / 2) };
        canvas.setPointerCapture(e.pointerId);
      } else if (hit.type === 'target-body') {
        const p = frac(e);
        state.targetDrag = {
          moved: false,
          dx: state.target.x - p.x,
          dy: state.target.y - p.y,
          wall: wallForPoint(state.target.x + state.target.w / 2, state.target.y + state.target.h / 2),
        };
        canvas.setPointerCapture(e.pointerId);
      } else if (hit.type === 'gcorner') {
        pushUndo();
        state.guideDrag = { i: hit.i };
        state.activePiece = hit.i;
        canvas.setPointerCapture(e.pointerId);
      } else if (hit.type === 'piece') {
        // drag moves the piece (keeping the grab offset); a still click selects it
        const p = frac(e);
        const piece = state.placed[hit.i];
        state.pieceDrag = { i: hit.i, moved: false, dx: piece.x - p.x, dy: piece.y - p.y };
        canvas.setPointerCapture(e.pointerId);
      }
      return;
    }
    if (state.step !== 'measure' && state.step !== 'target') return;
    if (state.demoWizard) return; // wizard: nodes still drag (handled above), but no new target/ruler
    hidePopovers();
    canvas.setPointerCapture(e.pointerId);
    const p = frac(e);
    state.drag = { start: p, cur: p };
    drawWorkspace();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.maskMode) {
      const p = frac(e);
      state.maskCursor = pxPoint(e);
      if (state.maskStroke) {
        // stamp along the segment so fast strokes stay continuous
        const last = state.maskLast;
        const distPx = Math.hypot((p.x - last.x) * canvas.width, (p.y - last.y) * canvas.height);
        const steps = Math.max(1, Math.ceil(distPx / Math.max(2, state.brushSize / 3)));
        for (let s = 1; s <= steps; s++) {
          maskPaint(last.x + ((p.x - last.x) * s) / steps,
            last.y + ((p.y - last.y) * s) / steps, state.maskMode === 'brush');
        }
        state.maskLast = p;
      }
      drawWorkspace();
      return;
    }
    if (state.wallDrag) {
      const p = frac(e);
      const touched = new Set();
      for (const en of state.wallDrag.ends) {
        const line = state.walls[en.w]?.lines[en.i];
        if (!line) continue;
        if (en.end === 1) { line.x1 = p.x; line.y1 = p.y; }
        else { line.x2 = p.x; line.y2 = p.y; }
        touched.add(en.w);
      }
      touched.forEach((w) => deriveWallEdges(w)); // shading follows the handle live
      drawWorkspace();
      return;
    }
    if (state.drag) {
      state.drag.cur = frac(e);
      drawWorkspace();
      return;
    }
    if (state.cornerDrag != null) {
      const t = state.target;
      const corners = [[t.x, t.y], [t.x + t.w, t.y], [t.x + t.w, t.y + t.h], [t.x, t.y + t.h]];
      const anchor = corners[(state.cornerDrag.c + 2) % 4];
      const p = frac(e);
      Object.assign(t, clampRectToQuad(normRect({ x: anchor[0], y: anchor[1] }, p), state.cornerDrag.wall));
      const { w: W, h: H } = canvasScale();
      const { wCm, hCm } = rectCm(t, W, H);
      t.wCm = wCm;
      t.hCm = hCm;
      drawWorkspace();
      return;
    }
    if (state.guideDrag) {
      const piece = state.placed[state.guideDrag.i];
      if (!piece) return;
      const p = frac(e);
      const { w: W, h: H } = canvasScale();
      const { pcm, k } = sizingFor(piece.x, piece.y, !!piece.noSkew, W, H);
      const vhw = Math.max(9, Math.abs(p.x - piece.x) * W);
      const vhh = Math.max(9, Math.abs(p.y - piece.y) * H);
      const swap = (((piece.rot || 0) % 180) + 180) % 180 === 90;
      piece.snapshot.wCm = Math.max(8, swap ? (2 * vhh) / (pcm.y * k) : (2 * vhw) / (pcm.x * k));
      piece.snapshot.hCm = Math.max(8, swap ? (2 * vhw) / (pcm.x * k) : (2 * vhh) / (pcm.y * k));
      drawWorkspace();
      return;
    }
    if (state.targetDrag) {
      const t = state.target;
      if (!t) return;
      const p = frac(e);
      const nx = p.x + state.targetDrag.dx;
      const ny = p.y + state.targetDrag.dy;
      if (!state.targetDrag.moved) {
        if (Math.hypot(nx - t.x, ny - t.y) < 0.006) return;
        pushUndo();
        state.targetDrag.moved = true;
      }
      t.x = nx;
      t.y = ny;
      // slide along its anchored wall — bounds never flip mid-drag
      Object.assign(t, clampRectToQuad(t, state.targetDrag.wall, true));
      const { w: W, h: H } = canvasScale();
      const { wCm, hCm } = rectCm(t, W, H);
      t.wCm = wCm; // same pixels, new depth → true size follows the wall
      t.hCm = hCm;
      canvas.style.cursor = 'grabbing';
      drawWorkspace();
      return;
    }
    if (state.pieceDrag) {
      const piece = state.placed[state.pieceDrag.i];
      if (!piece) return;
      const p = frac(e);
      const nx = p.x + state.pieceDrag.dx;
      const ny = p.y + state.pieceDrag.dy;
      if (!state.pieceDrag.moved) {
        if (Math.hypot(nx - piece.x, ny - piece.y) < 0.006) return;
        pushUndo();
        state.pieceDrag.moved = true;
      }
      piece.x = nx;
      piece.y = ny;
      // a piece never straddles the crease: it stays inside whichever wall the
      // pointer is over, flipping wall (and perspective) as the pointer crosses.
      // In the gap between quads it keeps the last wall — no jitter.
      if (!piece.noSkew) {
        const b = state.pieceBoxes.find((k) => k.i === state.pieceDrag.i);
        const w = wallForPoint(p.x, p.y) || state.pieceDrag.lastWall;
        state.pieceDrag.lastWall = w;
        if (b && w) {
          const hw = b.bw / 2 / canvas.width, hh = b.bh / 2 / canvas.height;
          const r = clampRectToQuad({ x: nx - hw, y: ny - hh, w: 2 * hw, h: 2 * hh }, w, true);
          piece.x = r.x + r.w / 2;
          piece.y = r.y + r.h / 2;
        }
      }
      canvas.style.cursor = 'grabbing';
      drawWorkspace();
      return;
    }
    // hovering a length pill (or the ruler label) opens the inline editor —
    // including mid-trace, so lengths can go in before all lines are drawn
    if (!state.maskMode && state.markAlpha > 0.5
      && !(state.lineEdit && (state.lineEdit.kind === 'calib-new' || state.lineEdit.dirty))) {
      const pp = pxPoint(e);
      const pill = state.wallPills.find((b) =>
        pp.x >= b.x - 2 && pp.x <= b.x + b.w + 2 && pp.y >= b.y - 2 && pp.y <= b.y + b.h + 2);
      const rl = state.rulerHit?.label;
      const overRuler = rl && pp.x >= rl.x && pp.x <= rl.x + rl.w
        && pp.y >= rl.y && pp.y <= rl.y + rl.h;
      if (pill && !(state.lineEdit?.kind === 'wall'
        && state.lineEdit.i === pill.i && state.lineEdit.w === pill.wi)) {
        openLineEdit('wall', { w: pill.wi, i: pill.i },
          pill.x + pill.w / 2, pill.y + pill.h / 2,
          state.walls[pill.wi]?.lines[pill.i]?.lengthCm);
      } else if (!pill && overRuler && state.lineEdit?.kind !== 'calib') {
        openLineEdit('calib', null, rl.x + rl.w / 2, rl.y + rl.h / 2, state.calib.lengthCm);
      } else if (!pill && !overRuler && state.lineEdit && !state.lineEdit.dirty) {
        cancelLineEdit();
      }
    }

    if (state.step !== 'results') return;
    // markings surface when the pointer nears the marked box or a piece
    const pp2 = pxPoint(e);
    let zone = false;
    if (state.target) {
      const t = state.target;
      zone = pp2.x >= (t.x * canvas.width) - 12 && pp2.x <= (t.x + t.w) * canvas.width + 12
        && pp2.y >= (t.y * canvas.height) - 12 && pp2.y <= (t.y + t.h) * canvas.height + 12;
    }
    if (!zone) {
      zone = state.pieceBoxes.some((b) =>
        Math.abs(pp2.x - b.cx) <= b.bw / 2 + 12 && Math.abs(pp2.y - b.cy) <= b.bh / 2 + 12);
    }
    const hit = resultsHit(e);
    const hoverPiece = hit && (hit.type === 'piece' || hit.type === 'chip') ? hit.i : null;
    const hoverRuler = hit?.type === 'ruler-label' ? 'label'
      : hit?.type === 'ruler-line' ? 'line' : null;
    canvas.style.cursor = hit
      ? (hit.type === 'corner'
        ? (hit.corner % 2 === 0 ? 'nwse-resize' : 'nesw-resize')
        : hit.type === 'gcorner'
          ? (hit.right ? 'nesw-resize' : 'nwse-resize')
          : hit.type === 'piece' || hit.type === 'target-body' ? 'grab' : 'pointer')
      : 'default';
    if (hoverPiece !== state.hoverPiece || hoverRuler !== state.hoverRuler
      || zone !== state.hoverZone) {
      state.hoverPiece = hoverPiece;
      state.hoverRuler = hoverRuler;
      state.hoverZone = zone;
      drawWorkspace();
    }
  });

  canvas.addEventListener('pointerup', () => {
    if (state.maskStroke) {
      state.maskStroke = false;
      state.maskLast = null;
      return;
    }
    if (state.wallDrag) {
      state.wallDrag = null;
      drawWorkspace();
      return;
    }
    if (state.cornerDrag != null) {
      state.cornerDrag = null;
      renderMatches(); // the marked space changed → refresh what fits
      return;
    }
    if (state.guideDrag) {
      state.guideDrag = null;
      renderPieceBar(); // caption reflects the resized box
      renderMatches();  // the piece's space changed → refresh + allow swap
      return;
    }
    if (state.targetDrag) {
      if (state.targetDrag.moved) renderMatches(); // depth changed the true size
      state.targetDrag = null;
      drawWorkspace();
      return;
    }
    if (state.pieceDrag) {
      if (!state.pieceDrag.moved) selectPiece(state.pieceDrag.i);
      state.pieceDrag = null;
      return;
    }
    const d = state.drag;
    state.drag = null;
    if (!d) return;
    const { w: W, h: H } = canvasScale();
    const lenPx = Math.hypot((d.cur.x - d.start.x) * W, (d.cur.y - d.start.y) * H);

    if (d.line) {
      // any direction is welcome: flat lines are ceiling/floor, steep lines
      // are corner edges — classification happens in deriveWallEdges
      if (lenPx < 30) { drawWorkspace(); return; }
      const wall = activeW();
      if (!wall) { drawWorkspace(); return; }
      // ends snap onto nearby existing nodes (any wall) so corners join cleanly
      const snap = (pt) => {
        const near = (state.wallSeg ?? []).find((q) =>
          Math.hypot(pt.x * W - q.x, pt.y * H - q.y) <= 16);
        return near ? { x: near.x / W, y: near.y / H } : pt;
      };
      const a = snap(d.start), b = snap(d.cur);
      pushUndo();
      wall.lines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      deriveWallEdges();
      renderPieceBar();     // the flat/follow-wall toggle may appear
      setLineMode(true);    // refresh the hint for the next edge
      updateWallDonePill(); // "skip for now" flips to "done ✓" when satisfied
      refreshOverlays();
      drawWorkspace();
      return;
    }

    if (state.step === 'measure') {
      if (lenPx < 25) { drawWorkspace(); return; }
      state.pendingCalib = { x1: d.start.x, y1: d.start.y, x2: d.cur.x, y2: d.cur.y };
      drawWorkspace();
      // type the length right on the line, just above its midpoint
      const mx = ((d.start.x + d.cur.x) / 2) * W;
      const my = ((d.start.y + d.cur.y) / 2) * H - 26;
      openLineEdit('calib-new', null, mx, my, null);
    } else if (state.step === 'target') {
      // clamp to the wall the drag STARTED on — never beyond its boundaries
      const rect = clampRectToQuad(normRect(d.start, d.cur), wallForPoint(d.start.x, d.start.y));
      if (rect.w * W < 18 || rect.h * H < 18) { drawWorkspace(); return; }
      const { wCm, hCm } = rectCm(rect, W, H);
      state.pendingTarget = { ...rect, wCm, hCm };
      drawWorkspace();
      showFindCta();
    }
  });

  $('wall-straight').addEventListener('click', () => {
    hidePopovers();
    // still encourage tracing the floor & edges for better placement
    enterDefining();
  });
  $('wall-angled').addEventListener('click', () => {
    hidePopovers();
    enterDefining();
    // the scale ruler doubles as the first wall edge (it has a real length);
    // fromRuler suppresses its duplicate length pill — the ruler shows one
    activeW().lines.push({
      x1: state.calib.x1, y1: state.calib.y1,
      x2: state.calib.x2, y2: state.calib.y2,
      lengthCm: state.calib.lengthCm,
      fromRuler: true,
    });
    deriveWallEdges();
    setLineMode(true); // refresh hint now that a line exists
  });
  // inline length editor
  const led = $('line-edit-input');
  led.addEventListener('input', (e) => {
    e.target.dataset.touched = '1';
    if (state.lineEdit) state.lineEdit.dirty = true;
  });
  led.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commitLineEdit();
    if (e.key === 'Escape') cancelLineEdit();
  });
  led.addEventListener('blur', () => {
    // commit typed values; untouched opens just close quietly
    if (!state.lineEdit) return;
    if (state.lineEdit.dirty) commitLineEdit();
    else cancelLineEdit();
  });
  $('line-edit-ok').addEventListener('mousedown', (e) => {
    e.preventDefault(); // keep the input focused so blur doesn't race the click
    commitLineEdit();
  });

  // find-pieces CTA
  $('find-go').addEventListener('click', () => {
    if (!state.pendingTarget) return;
    pushUndo();
    state.target = state.pendingTarget;
    state.pendingTarget = null;
    $('find-cta').hidden = true;
    setStep('results');
  });
  $('find-redraw').addEventListener('click', () => {
    state.pendingTarget = null;
    $('find-cta').hidden = true;
    drawWorkspace();
  });
  // localhost only: capture a hand-aligned demo wall to bake into demo-livingroom.json
  $('demo-copy-wall').addEventListener('click', () => {
    const lines = (state.walls[0]?.lines ?? []).map((l) => ({
      x1: +l.x1.toFixed(4), y1: +l.y1.toFixed(4),
      x2: +l.x2.toFixed(4), y2: +l.y2.toFixed(4),
    }));
    const txt = JSON.stringify(lines);
    console.log('demo wallLines:', txt);
    try { navigator.clipboard.writeText(txt); } catch { /* console has it */ }
    showFlash('wall layout copied to clipboard');
  });

  // overlay buttons
  $('remeasure-btn').addEventListener('click', () => setStep('measure'));
  $('add-piece').addEventListener('click', () => {
    pushUndo();
    state.target = null;
    deselectPiece();
    setStep('target');
  });
  $('undo-btn').addEventListener('click', () => {
    const snap = state.undoStack.pop();
    if (!snap) return;
    hidePopovers();
    state.calib = snap.calib;
    state.target = snap.target;
    state.walls = snap.walls ?? [];
    state.activeWall = Math.min(snap.activeWall ?? 0, Math.max(0, state.walls.length - 1));
    if (snap.maskSnap) {
      if (snap.maskSnap.canvas) {
        const m = ensureMask();
        const mctx = m.getContext('2d');
        mctx.clearRect(0, 0, m.width, m.height);
        mctx.drawImage(snap.maskSnap.canvas, 0, 0);
        state.maskUsed = true;
      } else {
        maskClear();
      }
    }
    deriveAllWalls();
    state.placed = snap.placed;
    state.activePiece = snap.activePiece ?? null;
    state.selected = null;
    state.hoverPiece = null;
    if (!state.walls.length) state.defining = false;
    if (state.lineMode) setLineMode(false);
    updateWallDonePill();
    renderPieceBar();
    setStep(snap.target || snap.placed.length ? 'results' : (snap.calib ? 'target' : 'measure'));
  });

  canvas.addEventListener('pointerleave', () => {
    if (state.hoverZone || state.hoverPiece != null || state.hoverRuler
      || state.maskCursor) {
      state.hoverZone = false;
      state.hoverPiece = null;
      state.hoverRuler = null;
      state.maskCursor = null;
      drawWorkspace();
    }
  });
  $('show-markings').addEventListener('click', () => {
    setMarkings(!state.showMarkings);
    // eye on = wall editing: adjust nodes (localhost also offers new walls)
    if (state.showMarkings && anyWallReady()) {
      setHint(DEV_MULTIWALL
        ? 'drag the nodes to adjust, or trace another wall'
        : 'drag the nodes to adjust your wall');
      if (DEV_MULTIWALL) flashBtn('mark-wall');
    }
  });

  // wall edge tracing: opens the defining flow; clicking again = done/skip
  $('mark-wall').addEventListener('click', () => {
    if (state.maskMode) setMaskMode(null);
    hidePopovers();
    if (state.lineMode) { finishDefining(); return; }
    // localhost: a finished wall is never mutated — tracing starts a NEW wall
    enterDefining(!state.walls.length ? undefined
      : (DEV_MULTIWALL && wallSatisfied() ? 'new' : 'resume'));
  });

  // a second (third…) wall — new line set, new colour, same flow
  $('add-wall').addEventListener('click', () => {
    if (state.maskMode) setMaskMode(null);
    hidePopovers();
    enterDefining('new');
  });

  $('wall-done-btn').addEventListener('click', () => {
    if (state.demoWizard === 'height') { demoHeightDone(); return; }
    if (state.demoWizard === 'objects') { demoApproveDone(); return; }
    if (!state.defining && state.maskMode) { setMaskMode(null); return; }
    if (!state.defining && state.selected != null) { deselectPiece(); return; }
    finishDefining();
  });

  // occlusion cluster — wand toggles; brush/eraser pop out beneath it
  $('mask-btn').addEventListener('click', () => {
    if (state.lineMode) setLineMode(false);
    // objects already detected → open on the brush (add wall back); otherwise the
    // wand (select objects) is the useful first tool
    setMaskMode(state.maskMode ? null : (state.maskUsed ? 'brush' : 'wand'));
  });
  $('mask-brush').addEventListener('click', () =>
    setMaskMode(state.maskMode === 'brush' ? 'wand' : 'brush'));
  $('mask-erase').addEventListener('click', () =>
    setMaskMode(state.maskMode === 'erase' ? 'wand' : 'erase'));
  $('mask-size').addEventListener('input', (e) => {
    state.brushSize = Number(e.target.value);
    drawWorkspace();
  });
  $('wand-tol').addEventListener('input', (e) => {
    state.wandTol = Number(e.target.value);
  });
  $('mask-clear').addEventListener('click', () => {
    pushUndo({ mask: true });
    maskClear();
    refreshOverlays();
    drawWorkspace();
  });
  $('mask-ok').addEventListener('click', () => setMaskMode(null));
  $('wand-nudge').addEventListener('click', () => {
    $('wand-nudge').hidden = true;
    setMaskMode('wand');
  });

  window.addEventListener('resize', () => {
    if (state.step !== 'upload') drawWorkspace();
  });
}

// --- room analysis strip ------------------------------------------------------------

function renderAnalysisStrip() {
  const { profile } = state.room;
  const strip = $('room-analysis');
  strip.hidden = false;

  $('room-swatches').replaceChildren(...profile.palette.map((color) => {
    const el = document.createElement('span');
    el.className = 'chip';
    el.style.background = `rgb(${color.r}, ${color.g}, ${color.b})`;
    el.title = colorName(color);
    return el;
  }));
  $('room-character').textContent = state.autoVibe.copy;
}

// --- matching ----------------------------------------------------------------------

function matchPrefs() {
  const snap = activeSnapshot();
  return {
    targetWCm: snap.wCm,
    targetHCm: snap.hCm,
    tolerance: state.tolerance,
    vibe: state.vibe === 'auto' ? state.autoVibe.mode : state.vibe,
    roomStyle: state.roomStyle,
    frameFamily: 'wood', // default framing shown on cards and reasons
    fmtDims,
  };
}

function renderVibeControl() {
  document.querySelectorAll('#vibe-control button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.vibe === state.vibe);
    if (btn.dataset.vibe === 'auto' && state.autoVibe) {
      btn.textContent = `Auto · ${state.autoVibe.mode}`;
    }
  });
}

function renderMatches() {
  if (!state.room || !activeSnapshot() || !state.calib || !state.catalog.length) return;
  const prefs = matchPrefs();

  const scored = [];
  let noDims = 0;
  let overBudget = 0;
  for (const entry of state.catalog) {
    if (!entry.meta.widthCm) { noDims++; continue; }
    if (!entry.profile) continue; // still analysing in the background
    const result = scoreArtwork(state.room.profile, entry.profile, entry.meta, prefs);
    if (!result) continue;
    if (state.budget < BUDGET_MAX && entry.meta.price > state.budget) { overBudget++; continue; }
    scored.push({ entry, ...result });
  }
  scored.sort((a, b) => b.score - a.score);

  const snap = activeSnapshot();
  $('match-heading').textContent =
    `${scored.length} piece${scored.length === 1 ? '' : 's'} · ${fmtDims(snap.wCm, snap.hCm)}`;
  const hidden = [
    overBudget && `${overBudget} over budget`,
    noDims && `${noDims} size unknown`,
  ].filter(Boolean).join(', ');
  $('tolerance-note').textContent =
    `±${Math.round(state.tolerance * 100)}%${hidden ? ` · hidden: ${hidden}` : ''}` +
    ' · frames can grow a smaller piece into range';

  const grid = $('match-grid');
  if (!scored.length) {
    grid.innerHTML = `<p class="empty-note">No pieces fit your space within
      ±${Math.round(state.tolerance * 100)}%${overBudget ? ' and budget' : ''}.
      Widen the size window${overBudget ? ', raise the budget,' : ''} or resize the marked area.</p>`;
    return;
  }

  grid.replaceChildren(...scored.map(({ entry, score, reasons, fit }) => {
    const { meta } = entry;
    const card = document.createElement('article');
    card.className = 'card';
    card.tabIndex = 0;
    card.innerHTML = `
      <div class="card-img"><img src="${meta.image}" alt="${meta.title}" loading="lazy"></div>
      <div class="card-overlay">
        <h3>${meta.title}</h3>
        <p class="artist">${meta.artist}${meta.date ? `, ${meta.date}` : ''}</p>
        <p class="dims">${Math.round(score * 100)}% match · ${fmtDims(meta.widthCm, meta.heightCm)} · ${fmtPrice(meta.price)}${
          fit.frameIndex === 0 ? '' : ' · walnut frame'}</p>
        ${reasons.length ? `<p class="reason">${reasons[0]}</p>` : ''}
        <p class="cta">${state.target ? 'hang it on your wall →' : 'swap it in →'}</p>
      </div>`;
    card.addEventListener('click', () => {
      const fi = fit.frameIndex === 0 ? 0 : 13; // default walnut at width 13 (bare stays bare)
      if (state.target) placePiece(entry, fi);
      else if (state.activePiece != null) swapPiece(state.activePiece, entry, fi);
    });
    return card;
  }));
}

// --- framed art rendering --------------------------------------------------------------

function drawGrain(ctx, oW, oH, f, genre) {
  ctx.save();
  ctx.strokeStyle = genre.grain;
  ctx.globalAlpha = genre.grainA ?? 0.45; // open-grain species read louder than fine ones
  ctx.lineWidth = 1;
  if (genre.rough) ctx.setLineDash([9, 6]);
  for (let k = 1; k <= 3; k++) {
    const off = (f * k) / 4;
    for (const y of [-oH / 2 + off, oH / 2 - off]) {
      ctx.beginPath();
      ctx.moveTo(-oW / 2 + f * 0.2, y);
      ctx.lineTo(oW / 2 - f * 0.2, y);
      ctx.stroke();
    }
    for (const x of [-oW / 2 + off, oW / 2 - off]) {
      ctx.beginPath();
      ctx.moveTo(x, -oH / 2 + f * 0.2);
      ctx.lineTo(x, oH / 2 - f * 0.2);
      ctx.stroke();
    }
  }
  if (genre.rough) {
    ctx.setLineDash([]);
    ctx.fillStyle = genre.edge;
    ctx.globalAlpha = 0.55;
    for (const fx of [-0.3, 0.12, 0.38]) {
      ctx.beginPath();
      ctx.arc(fx * oW, -oH / 2 + f / 2, Math.max(1.5, f * 0.08), 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-fx * oW, oH / 2 - f / 2, Math.max(1.5, f * 0.08), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawOrnate(ctx, oW, oH, f, genre, t) {
  const midOuter = f * 0.24;
  const midWidth = f * 0.52;
  const x0 = -oW / 2 + midOuter, y0 = -oH / 2 + midOuter;
  const x1 = oW / 2 - midOuter, y1 = oH / 2 - midOuter;

  ctx.save();
  ctx.fillStyle = genre.edge;
  ctx.globalAlpha = 0.4;
  ctx.fillRect(x0, y0, x1 - x0, midWidth);
  ctx.fillRect(x0, y1 - midWidth, x1 - x0, midWidth);
  ctx.fillRect(x0, y0, midWidth, y1 - y0);
  ctx.fillRect(x1 - midWidth, y0, midWidth, y1 - y0);

  const mid = midOuter + midWidth / 2;
  const stepPx = Math.max(9, f * 0.5);
  const r = Math.max(1.6, f * (0.07 + t * 0.05));
  ctx.globalAlpha = 0.85;
  ctx.fillStyle = genre.sheen ? genre.sheen[0] : '#f5eeda';

  const motif = (x, y, k) => {
    ctx.beginPath();
    if (k % 2 === 0) {
      ctx.arc(x, y, r, 0, Math.PI * 2);
    } else {
      ctx.moveTo(x, y - r * 1.3);
      ctx.lineTo(x + r * 1.3, y);
      ctx.lineTo(x, y + r * 1.3);
      ctx.lineTo(x - r * 1.3, y);
      ctx.closePath();
    }
    ctx.fill();
  };

  let k = 0;
  for (let x = -oW / 2 + mid; x <= oW / 2 - mid; x += stepPx, k++) {
    motif(x, -oH / 2 + mid, k);
    motif(x, oH / 2 - mid, k + 1);
  }
  for (let y = -oH / 2 + mid + stepPx; y <= oH / 2 - mid - stepPx; y += stepPx, k++) {
    motif(-oW / 2 + mid, y, k);
    motif(oW / 2 - mid, y, k + 1);
  }
  ctx.restore();
}

// Render a placed piece (procedural frame + shadow, rotated) onto any canvas
// showing the room at W×H. Returns px geometry for hit-testing.
function drawFramedArt(ctx, W, H, placement) {
  if (!placement.entry.img) return null; // image still loading
  const { meta } = placement.entry;
  const spec = frameSpec(placement.frameIndex ?? 0, meta.widthCm, meta.heightCm,
    placement.frameFamily ?? 'all',
    { woodType: placement.woodType, woodTone: placement.woodTone });
  // perspective: true cm are fixed, so pixels scale with the wall depth here,
  // sized by the piece's OWN wall so other walls never affect it
  const { pcm, k } = sizingFor(placement.x, placement.y, !!placement.noSkew, W, H);
  const ppc = Math.sqrt(pcm.x * pcm.y) * k; // isotropic px/cm — frame bands AND the art
  // Draw the art at its TRUE image aspect so it is never stretched to a mismatched
  // cm ratio; preserve the declared physical AREA so the on-wall size stays right.
  const im = placement.entry.img;
  const imgAR = (im.naturalWidth && im.naturalHeight) ? im.naturalWidth / im.naturalHeight
    : (im.width && im.height ? im.width / im.height : ((meta.widthCm / meta.heightCm) || 1));
  const areaCm = Math.max(1, (meta.widthCm || 40) * (meta.heightCm || 40));
  const artW = Math.sqrt(areaCm * imgAR) * ppc;
  const artH = Math.sqrt(areaCm / imgAR) * ppc;
  const framePx = spec.index === 0 ? 0 : spec.addCm * ppc;
  const isOrnate = framePx > 0 && placement.frameFamily === 'ornate' && ORNATE_BY_ID[placement.ornateId];
  // wood gets the 9-slice moulding treatment too, so it has a real profile
  // rather than a flat band with grain lines drawn over it
  const isWoodMoulding = framePx > 0 && spec.genre?.id?.startsWith('wood:');
  const matStyle = framePx > 0 && !isOrnate ? (placement.matStyle ?? 'none') : 'none';
  const matPx = matStyle === 'none' ? 0 : (placement.matCm ?? 5) * ppc;
  const innerW = artW + 2 * matPx;
  const innerH = artH + 2 * matPx;
  const sides = spec.genre?.sides ?? { t: 1, r: 1, b: 1, l: 1 };
  const fT = framePx * sides.t, fR = framePx * sides.r;
  const fB = framePx * sides.b, fL = framePx * sides.l;
  const outerW = innerW + fL + fR;
  const outerH = innerH + fT + fB;
  const ox = -innerW / 2 - fL; // outer rect origin (art-centred coords)
  const oy = -innerH / 2 - fT;
  const cx = placement.x * W, cy = placement.y * H;
  const rot = placement.rot || 0;
  const genre = spec.genre;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((rot * Math.PI) / 180);

  if (isOrnate) {
    // photoreal frame: art first, then the atlas ring 9-sliced around it.
    // While the atlas builds (~0.5s, cached after), show a plain gilt band and
    // repaint when it lands.
    ctx.drawImage(placement.entry.img, -artW / 2, -artH / 2, artW, artH);
    const tone = placement.ornateTone ?? ORNATE_BY_ID[placement.ornateId].defaultTone;
    const aspect = (artW + 2 * framePx) / (artH + 2 * framePx);
    const atlas = getAtlas(placement.ornateId, tone, aspect,
      () => requestAnimationFrame(() => drawWorkspace()));
    if (atlas) {
      drawFrameRing(ctx, atlas, -artW / 2, -artH / 2, artW, artH, framePx);
    } else {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = Math.max(6, outerW * 0.04);
      ctx.fillStyle = '#a98a4e';
      ctx.beginPath();
      ctx.rect(ox, oy, outerW, outerH);
      ctx.rect(-artW / 2, -artH / 2, artW, artH);
      ctx.fill('evenodd');
      ctx.restore();
    }
    ctx.restore();
    const halfWo = artW / 2 + framePx, halfHo = artH / 2 + framePx;
    const swapO = ((rot % 180) + 180) % 180 === 90;
    return {
      cx, cy, rot, outerW, outerH,
      bw: 2 * (swapO ? halfHo : halfWo),
      bh: 2 * (swapO ? halfWo : halfHo),
    };
  }

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = Math.max(6, outerW * 0.04);
  ctx.shadowOffsetY = Math.max(3, outerW * 0.015);
  if (framePx > 0 && !isWoodMoulding) {
    let fill = genre.base;
    if (genre.sheen) {
      const g = ctx.createLinearGradient(ox, oy, ox + outerW, oy + outerH);
      g.addColorStop(0, genre.sheen[0]);
      g.addColorStop(0.5, genre.base);
      g.addColorStop(1, genre.sheen[1]);
      fill = g;
    }
    ctx.fillStyle = fill;
    // fill only the frame band, so a glass mat shows the wall through it
    ctx.beginPath();
    ctx.rect(ox, oy, outerW, outerH);
    ctx.rect(-innerW / 2, -innerH / 2, innerW, innerH);
    ctx.fill('evenodd');
  } else if (framePx === 0) {
    ctx.fillStyle = '#222';
    ctx.fillRect(-artW / 2, -artH / 2, artW, artH);
  }
  ctx.restore();

  if (isWoodMoulding) {
    // the ring carries its own profile, shadow and mitred corners, so all that
    // is left here is the mat under it
    if (matStyle === 'white') {
      ctx.fillStyle = '#f6f3ec';
      ctx.fillRect(-innerW / 2, -innerH / 2, innerW, innerH);
      if (matPx > 0) {
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.18)';
        ctx.lineWidth = 1;
        ctx.strokeRect(-artW / 2, -artH / 2, artW, artH);
      }
    }
  } else if (framePx > 0) {
    if (genre.base2) {
      // colour-block: bottom + left arms in the second colour
      ctx.fillStyle = genre.base2;
      ctx.fillRect(ox, oy + outerH - fB, outerW, fB);
      ctx.fillRect(ox, oy, fL, outerH - fB);
    }
    if (genre.grain) drawGrain(ctx, outerW, outerH, framePx, genre);
    if (genre.ornate) drawOrnate(ctx, outerW, outerH, framePx, genre, spec.t);
    if (genre.gap && matPx === 0) {
      const gapPx = framePx * 0.35;
      ctx.fillStyle = '#131109';
      ctx.fillRect(-artW / 2 - gapPx, -artH / 2 - gapPx, artW + 2 * gapPx, artH + 2 * gapPx);
    }
    if (matStyle === 'white') {
      ctx.fillStyle = '#f6f3ec';
      ctx.fillRect(-innerW / 2, -innerH / 2, innerW, innerH);
    }
    ctx.strokeStyle = genre.edge;
    ctx.lineWidth = 1;
    ctx.strokeRect(ox + 0.5, oy + 0.5, outerW - 1, outerH - 1);
    ctx.lineWidth = Math.max(1, framePx * 0.12);
    ctx.strokeRect(-innerW / 2, -innerH / 2, innerW, innerH);
    if (matStyle === 'white' && matPx > 0) {
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(-artW / 2, -artH / 2, artW, artH);
    }
  }
  ctx.drawImage(placement.entry.img, -artW / 2, -artH / 2, artW, artH);

  if (isWoodMoulding) {
    drawFrameRing(ctx, woodMoulding(genre), -innerW / 2, -innerH / 2, innerW, innerH, framePx);
  }

  if (matStyle === 'glass' && matPx > 0) {
    // a diagonal sheen + inner shadow suggest glazing over the floated piece
    ctx.save();
    ctx.beginPath();
    ctx.rect(-innerW / 2, -innerH / 2, innerW, innerH);
    ctx.clip();
    const g = ctx.createLinearGradient(-innerW / 2, -innerH / 2, innerW / 2, innerH / 2);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.42, 'rgba(255,255,255,0.16)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.05)');
    g.addColorStop(0.58, 'rgba(255,255,255,0.14)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(-innerW / 2, -innerH / 2, innerW, innerH);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.25)';
    ctx.lineWidth = 2;
    ctx.strokeRect(-innerW / 2 + 1, -innerH / 2 + 1, innerW - 2, innerH - 2);
    ctx.restore();
  }
  ctx.restore();

  // AABB for hit tests: generous symmetric extents around the art centre
  const halfW = innerW / 2 + Math.max(fL, fR);
  const halfH = innerH / 2 + Math.max(fT, fB);
  const swap = ((rot % 180) + 180) % 180 === 90;
  return {
    cx, cy, rot, outerW, outerH,
    bw: 2 * (swap ? halfH : halfW),
    bh: 2 * (swap ? halfW : halfH),
  };
}

// --- gallery -------------------------------------------------------------------------

// Explore = artist listings + the open-access catalog, one surface.
// Returns a promise, which switchTab's settle gate depends on. It did not, and
// that is why the gate never worked: `building` was undefined, Promise.resolve
// settled on the next microtask, and the view was revealed a frame later —
// before renderExplore had even run, let alone before any image had decoded.
// The machinery was correct and was waiting on nothing.
//
// It also waits for the first screenful of images. Without that the grid fades
// in as a field of grey boxes that then fill in one by one, which is the
// staggered effect the gate was meant to remove in the first place.
function renderGallery() {
  return Promise.all([loadLiveArtworks(), loadGallery()])
    .then(() => { renderExplore(); return firstPaintReady($('gallery-grid')); });
}

// Resolve once the images that will actually be on screen have decoded. Never
// rejects and never outlasts its budget: a broken image resolves, and the race
// caps the wait well under switchTab's 1200ms floor, so this can only ever
// shorten the hold, never extend it.
function firstPaintReady(root, n = 8, budgetMs = 550) {
  if (!root) return Promise.resolve();
  const imgs = [...root.querySelectorAll('img')].slice(0, n);
  if (!imgs.length) return Promise.resolve();
  const settled = imgs.map((im) => ((im.complete && im.naturalWidth)
    ? Promise.resolve()
    : new Promise((res) => {
      im.addEventListener('load', res, { once: true });
      im.addEventListener('error', res, { once: true });
    })));
  return Promise.race([
    Promise.all(settled),
    new Promise((res) => { setTimeout(res, budgetMs); }),
  ]);
}

// --- tabs & init -----------------------------------------------------------------------

// --- first-party analytics (anonymous, privacy-respecting) ----------------------------
// A random visitor id lives in localStorage (stable across revisits); a session
// id is minted per load. Events batch to /api/track, which stamps coarse geo at
// the edge. No PII, no IPs — just how people move through the demo.
const analytics = (() => {
  let visitor, session, isNew = false, curTab = 'match', device = 'desktop';
  let activeMs = 0, activeSince = null; // engaged time: only while the tab is visible
  let queue = [], timer = null;
  const engaged = () => activeMs + (activeSince ? Date.now() - activeSince : 0);
  const rid = () => { try { return crypto.randomUUID(); }
    catch { return `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`; } };
  const isMobile = () => /Mobi|Android|iPhone|iPad|iPod|Windows Phone|BlackBerry|Opera Mini|IEMobile/i.test(navigator.userAgent || '')
    || (window.matchMedia && window.matchMedia('(max-width: 820px)').matches) || window.innerWidth < 820;
  function flush(beacon) {
    if (!queue.length || !visitor) return;
    const events = queue; queue = [];
    const body = JSON.stringify({ visitor, session, newv: isNew ? 1 : 0, device,
      ref: document.referrer || '', wd: navigator.webdriver ? 1 : 0, events });
    isNew = false; // only the first batch of a new browser is flagged new
    try {
      if (beacon && navigator.sendBeacon) navigator.sendBeacon('/api/track', new Blob([body], { type: 'text/plain' }));
      else fetch('/api/track', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
    } catch { /* never let tracking break the page */ }
  }
  function push(type, name, extra) {
    if (!visitor) return;
    queue.push({ t: Date.now(), type, name: name || null, frm: extra?.frm ?? null,
      path: location.hash || location.pathname, dur: extra?.dur });
    if (queue.length >= 12) flush(false);
    else if (!timer) timer = setTimeout(() => { timer = null; flush(false); }, 4000);
  }
  return {
    init() {
      device = isMobile() ? 'mobile' : 'desktop';
      // NB: this used to add `mobile-gated` to <html>, left over from when the
      // whole app was blocked on phones. That class still carried
      // `body { overflow: hidden }`, so mobile could not scroll at all.
      // Desktop-only views are gated per view in switchTab() now, and the
      // landing pageview below is named for the view actually on screen —
      // it used to be hardcoded 'mobile (blocked)' from the same dead gate.
      // ?notrack=1 sets the opt-out on this device and ?notrack=0 clears it, so
      // it can be done on a phone without going through backstage. The checkbox
      // in the analytics toolbar sets the same flag.
      try {
        const nt = new URLSearchParams(location.search).get('notrack');
        if (nt === '1') localStorage.setItem('aj_notrack', '1');
        else if (nt === '0') localStorage.removeItem('aj_notrack');
      } catch { /* ignore */ }
      let noTrack = false;
      try { noTrack = localStorage.getItem('aj_notrack') === '1'; } catch { /* ignore */ }
      if (noTrack) return; // this browser opted out — mobile gate still applies, but nothing is tracked
      // A driven browser is a test run, not a visit. The server treats this as
      // a bot signal too; returning here saves the request entirely.
      if (navigator.webdriver) return;
      try {
        visitor = localStorage.getItem('aj_vid');
        if (!visitor) { visitor = rid(); isNew = true; localStorage.setItem('aj_vid', visitor); }
      } catch { visitor = rid(); isNew = true; } // private mode: still track this session
      session = rid();
      activeSince = document.hidden ? null : Date.now();
      push('pageview', curTab, { frm: null }); // curTab is already the landing view: init() routes before this runs
      setInterval(() => { if (!document.hidden) push('heartbeat', curTab); }, 25000); // bounds the visit span
      // dur = ENGAGED time (tab visible), not wall-clock — a pinned background
      // tab stops accruing the moment it's hidden
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          if (activeSince) { activeMs += Date.now() - activeSince; activeSince = null; }
          push('end', curTab, { dur: engaged() });
          flush(true);
        } else if (!activeSince) {
          activeSince = Date.now();
        }
      });
      window.addEventListener('pagehide', () => {
        if (activeSince) { activeMs += Date.now() - activeSince; activeSince = null; }
        push('end', curTab, { dur: engaged() });
        flush(true);
      });
      document.addEventListener('click', (e) => {
        const el = e.target.closest('[data-t], .tab, button, a, [role="button"]');
        if (!el) return;
        const label = el.getAttribute('data-t') || (el.dataset && el.dataset.tab && `tab:${el.dataset.tab}`)
          || el.id || (el.textContent || '').trim().slice(0, 40) || el.tagName.toLowerCase();
        push('click', label, { frm: curTab });
      }, true);
    },
    page(name, from) { push('pageview', name, { frm: from ?? null }); curTab = name; },
    tab() { return curTab; },
    mobile() { return device === 'mobile'; },
    excluded() { try { return localStorage.getItem('aj_notrack') === '1'; } catch { return false; } },
    setExcluded(on) {
      try { on ? localStorage.setItem('aj_notrack', '1') : localStorage.removeItem('aj_notrack'); } catch { /* ignore */ }
      if (on) { queue = []; visitor = undefined; } // stop sending immediately for the rest of this session
    },
  };
})();

// Views that genuinely need a pointer and a wide canvas. Everything else works
// on a phone. Match My Room runs in-browser wall detection and drag-to-place on
// a canvas; the admin analytics tables are far too wide to read on one.
const DESKTOP_ONLY = {
  match: '<b>Mobile version coming soon.</b><br>Match My Room detects your walls and '
    + 'lets you drag artwork into place, which needs a bigger screen for now. '
    + 'Open ajiwai on a laptop to try it.',
  rooms: '<b>Mobile version coming soon.</b><br>Your saved rooms live inside '
    + 'Match My Room, which needs a bigger screen for now.',
  // Backstage is deliberately NOT gated: checking who redeemed an invite from a
  // phone is a real need during the artist drive. The wide tables scroll.
};
const isNarrow = () => window.innerWidth < 820;

function showDesktopOnly(msg) {
  const gate = $('mobile-gate');
  const text = $('mg-text');
  // DESKTOP_ONLY messages are authored here, never user input, so the small
  // amount of markup in them is intentional.
  if (text) text.innerHTML = msg;
  gate.classList.add('inline');
  gate.hidden = false;
}

function hideDesktopOnly() {
  const gate = $('mobile-gate');
  gate.hidden = true;
  gate.classList.remove('inline');
}

// Bumped on every switch so a slow render cannot reveal a view you have since
// navigated away from.
let viewSeq = 0;

// The room pads itself past the floating header, and the banner is pulled up
// through that padding by the same amount. Both need the header's real height,
// which changes when the nav wraps, so it is measured rather than guessed.
function measureHeader() {
  const h = document.querySelector('.site-header');
  if (h) document.documentElement.style.setProperty('--hdr-h', `${Math.round(h.offsetHeight)}px`);
  // The room also has to run BEHIND the footer. Its drape ends where the
  // section ends, so a section stopping above the footer put a horizontal seam
  // across the page: flat colour below, folds and hem above. Extending it by
  // the footer's own height lands the hem at the foot of the page, which is
  // where cloth pooling on the floor belongs.
  const f = document.querySelector('.site-footer');
  if (f) document.documentElement.style.setProperty('--ftr-h', `${Math.round(f.offsetHeight)}px`);
}
window.addEventListener('resize', () => {
  if (document.body.classList.contains('room-full')) measureHeader();
});

function switchTab(name) {
  const prev = analytics.tab();
  const seq = ++viewSeq;
  for (const v of ['match', 'gallery', 'profile', 'saved', 'taste', 'studio', 'artist', 'admin', 'rooms', 'orders', 'settings']) {
    const el = $(`${v}-view`);
    el.hidden = v !== name;
    // A view that was mid-settle when we left it never gets its reveal, because
    // the newer switch owns the screen. Clear the class on the way out so it
    // cannot resurface invisible if something later shows it directly.
    if (v !== name) el.classList.remove('view-settling');
  }
  // A narrow screen gets an explanation in place of the view, not a dead end:
  // the header stays usable so they can go somewhere that does work.
  if (isNarrow() && DESKTOP_ONLY[name]) {
    $(`${name}-view`).hidden = true;
    showDesktopOnly(DESKTOP_ONLY[name]);
  } else {
    hideDesktopOnly();
  }
  document.querySelectorAll('.tab').forEach((t) =>
    t.classList.toggle('active', t.dataset.tab === name));

  // The artist's room is the one view that owns the whole page: it starts at
  // the top of the document behind a floating header and always reaches the
  // fold. Read the view's own hidden flag rather than the name, so a narrow
  // screen showing the desktop-only notice instead never enters room mode.
  // A preview belongs to the room. Walking out of the room ends it, and must
  // not drag the editor along to the page they walked to.
  if (name !== 'artist') dismissRoomPreview();
  const inRoom = name === 'artist' && !$('artist-view').hidden;
  document.body.classList.toggle('room-full', inRoom);
  if (inRoom) measureHeader();

  // Hold the view blank while it builds, then fade it in fully formed. The
  // timeout is a floor, not a schedule: whichever comes first wins, so a render
  // that hangs or throws can never strand someone on an invisible page.
  const view = $(`${name}-view`);
  const settling = view && !view.hidden;
  if (settling) view.classList.add('view-settling');
  const reveal = () => {
    if (seq !== viewSeq) return;          // they moved on; that switch owns the reveal
    view?.classList.remove('view-settling');
  };

  let building;
  if (name === 'profile') building = renderProfile();
  if (name === 'gallery') building = renderGallery();
  if (name === 'saved') building = renderSaved();
  if (name === 'taste') building = renderTaste();
  if (name === 'studio') building = renderStudio();
  if (name === 'admin') building = renderAdmin();
  if (name === 'rooms') building = renderRoomsPage();
  if (name === 'orders') building = renderOrders();
  if (name === 'settings') building = renderSettings();
  if (settling) {
    Promise.resolve(building).catch(() => {}).then(() => requestAnimationFrame(reveal));
    setTimeout(reveal, 1200);
  }
  if (name !== prev) analytics.page(name, prev);
  // Record where you are, so a refresh comes back here instead of falling back
  // to whichever tab happens to be marked active in app.html (Match My Room).
  // It also makes every tab linkable, which the landing page already assumes.
  const url = new URL(location.href);
  if (url.searchParams.get('tab') !== name) {
    url.searchParams.set('tab', name);
    if (name !== 'artist') url.searchParams.delete('artist');
    history.replaceState({}, '', url);
  }
}

function init() {
  document.querySelectorAll('.tab[data-tab]').forEach((t) =>
    t.addEventListener('click', () => switchTab(t.dataset.tab)));
  $('site-logo')?.addEventListener('click', () => { window.location.href = '/'; }); // logo → landing
  const boot = new URLSearchParams(location.search);
  if (boot.get('tab') === 'artist' && boot.get('artist')) {
    openArtistView(boot.get('artist'));   // a shared room link walks straight in
  } else if (boot.get('tab')) switchTab(boot.get('tab'));
  // Mobile used to bail out of init() entirely, which left the auth UI unwired
  // and the catalogue unloaded — the whole app was dead behind the blanket
  // gate. The wiring below is harmless on a phone (it binds elements that
  // simply live in gated views), so it all runs and switchTab() gates the few
  // desktop-only views instead. Heavy work stays lazy: wall detection only
  // loads its model when a room photo is actually chosen.
  // Routed here, before analytics.init(), so the landing pageview is named for
  // the view the phone actually gets. An explicit ?tab wins: studio and
  // backstage work fine on a phone.
  if (isNarrow() && !boot.get('tab')) switchTab('gallery'); // land somewhere that works, not a wall
  // rotating a phone, or dragging a desktop window narrow, re-evaluates the gate
  let lastNarrow = isNarrow();
  window.addEventListener('resize', () => {
    if (isNarrow() === lastNarrow) return;
    lastNarrow = isNarrow();
    switchTab(analytics.tab() || 'gallery');
  });
  if (boot.get('signin')) {
    try { openAuthPop(); } catch { /* modal not ready */ }
    // Strip it. The landing page links to /app?signin=1, and because this flag
    // was never cleared from the URL, EVERY subsequent refresh reopened the
    // modal — for the rest of that tab's life, signed in or out. The checkout
    // and connect params a few hundred lines up already do exactly this.
    const url = new URL(location.href);
    url.searchParams.delete('signin');
    history.replaceState({}, '', url);
  }
  analytics.init();

  const dropzone = $('dropzone');
  const fileInput = $('room-file');
  dropzone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => handleRoomFile(fileInput.files[0]));
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragging');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragging'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragging');
    handleRoomFile(e.dataTransfer.files[0]);
  });

  $('change-photo').addEventListener('click', () => fileInput.click());

  // download popout + local save
  $('download-btn').addEventListener('click', () =>
    $('dl-wrap').classList.toggle('open'));
  $('dl-png').addEventListener('click', () => {
    $('dl-wrap').classList.remove('open');
    downloadMockup('png');
  });
  $('dl-pdf').addEventListener('click', () => {
    $('dl-wrap').classList.remove('open');
    downloadMockup('pdf');
  });
  $('save-btn').addEventListener('click', saveProject);
  $('submit-demo-room').addEventListener('click', submitDemoRoom);
  renderSavedRooms();
  initAuthUi();
  initMarketplaceUi();
  handleReturnParams();

  $('demo-photo').addEventListener('click', async () => {
    const btn = $('demo-photo');
    btn.disabled = true;
    try {
      const blob = await (await fetch('brown_example_livingroom.png')).blob();
      handleRoomFile(new File([blob], 'brown_example_livingroom.png', { type: 'image/png' }), true);
    } catch {
      /* demo photo unavailable — the dropzone still works */
    } finally {
      btn.disabled = false;
    }
  });

  const tolSlider = $('tolerance');
  tolSlider.addEventListener('input', () => {
    state.tolerance = Number(tolSlider.value) / 100;
    $('tolerance-label').textContent = `±${tolSlider.value}%`;
    renderMatches();
  });

  const budgetSlider = $('budget');
  budgetSlider.addEventListener('input', () => {
    state.budget = Number(budgetSlider.value);
    $('budget-label').textContent =
      state.budget >= BUDGET_MAX ? `${fmtPrice(BUDGET_MAX)}+ (no limit)` : fmtPrice(state.budget);
    renderMatches();
  });

  document.querySelectorAll('#vibe-control button').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.vibe = btn.dataset.vibe;
      renderVibeControl();
      renderMatches();
    }));

  $('room-style').addEventListener('change', (e) => {
    state.roomStyle = e.target.value;
    renderMatches();
  });

  $('refine-toggle').addEventListener('click', () => {
    const panel = $('results-controls');
    panel.hidden = !panel.hidden;
    $('refine-toggle').classList.toggle('active', !panel.hidden);
  });

  // units toggle — persisted; internal math stays in cm
  try {
    const saved = localStorage.getItem('artdeco:units');
    if (saved === 'imperial' || saved === 'metric') state.units = saved;
  } catch { /* best-effort */ }
  const applyUnits = () => {
    document.querySelectorAll('#units-toggle button').forEach((b) =>
      b.classList.toggle('active', b.dataset.units === state.units));
    $('line-edit-unit').textContent = isMetric() ? 'm' : 'ft';
    const inp = $('line-edit-input');
    if (isMetric()) { inp.min = 0.2; inp.max = 20; inp.step = 0.05; }
    else { inp.min = 0.5; inp.max = 65; inp.step = 0.1; }
    // default span is 6 ft (1.8 m) until the user types their own value
    if (!inp.dataset.touched) inp.value = isMetric() ? '2.74' : '9';
    if (state.step === 'results') renderMatches();
    if (state.step !== 'upload') drawWorkspace();
    renderPieceBar();
  };
  document.querySelectorAll('#units-toggle button').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.units = btn.dataset.units;
      try { localStorage.setItem('artdeco:units', state.units); } catch { /* best-effort */ }
      applyUnits();
    }));
  applyUnits();

  initWorkspaceInteractions();
  initPieceBar();
  initNotifications();
  initFollowPop();
  loadCatalog();
  loadGallery(); // curated photography, ready for Explore/Saved/Tastemaker

  // ?work=<id> opens that piece. Notification emails link straight to the work
  // someone commented on, and landing on Explore and asking them to find it
  // again is most of the reason a notification goes unread. The catalogue is
  // still loading at this point, so wait for the item to exist before giving up.
  // arriving from the landing page's bell
  if (boot.get('notifications')) {
    setTimeout(() => { if (account) openNotifPop(); }, 400);
    const u = new URL(location.href);
    u.searchParams.delete('notifications');
    history.replaceState({}, '', u);
  }

  const wanted = boot.get('work');
  if (wanted) {
    let tries = 0;
    const findIt = setInterval(() => {
      const it = exploreItems().find((o) => String(o.id) === wanted);
      if (it) { clearInterval(findIt); switchTab('gallery'); openArtPop(it); }
      else if (++tries > 40) clearInterval(findIt); // ~8s, then leave them on Explore
    }, 200);
    switchTab('gallery');
    const url = new URL(location.href);
    url.searchParams.delete('work');
    history.replaceState({}, '', url);
  }

  // a gentle, delayed nudge toward the demo sign-in — only while logged out,
  // anchored to the real sign-in button (so it survives any window size / zoom),
  // and it quietly fades itself away after ~20s
  setTimeout(() => {
    const h = $('signin-hint');
    if (!h || account || $('signin-btn').hidden) return;
    // they got there first: the card is already open, or was opened and closed
    if (!$('auth-pop').hidden) return;
    positionSigninHint();
    h.classList.add('show');
    window.addEventListener('resize', positionSigninHint);
    window.addEventListener('scroll', positionSigninHint, { passive: true });
    setTimeout(() => {
      h.classList.remove('show');
      window.removeEventListener('resize', positionSigninHint);
      window.removeEventListener('scroll', positionSigninHint);
    }, 20000);
  }, 1100);
}

// Anchor the nudge so the arrow's head always lands on the sign-in button,
// whatever the viewport width, font size, zoom or scroll. The head sits ~8px in
// from the hint's right edge and ~10px down from its top (from the SVG
// geometry). If the header scrolls out of view, the nudge hides with it.
function positionSigninHint() {
  const hint = $('signin-hint');
  const btn = $('signin-btn');
  if (!hint || !btn || btn.hidden) return;
  // On a phone the nudge is the .sh-mobile variant and js/header.js
  // (placeSigninHint) owns its position. Writing `right` here as well would
  // pin both edges of a fixed box and stretch the pill across the screen.
  // Two writers, one at a time: whoever the class says.
  if (hint.classList.contains('sh-mobile')) return;
  const r = btn.getBoundingClientRect();
  hint.style.visibility = (r.bottom < 4 || r.top > window.innerHeight) ? 'hidden' : '';
  const rightPx = window.innerWidth - (r.left + r.width / 2) - 8;
  hint.style.right = `${Math.max(8, rightPx)}px`;
  hint.style.top = `${r.bottom + 2}px`;
}

init();

// exposed for debugging / test drivers
window.__art = state;
window.__artFns = { restoreProject, drawWorkspace, renderPieceBar, setStep, startWizard };
