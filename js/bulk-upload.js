// Bulk upload — for an artist with a body of work rather than one new piece.
//
// The insight that makes this quick on a phone: photos of the same painting are
// almost always taken seconds apart, so the gaps between file timestamps already
// describe the grouping. We split on gaps and let the artist correct it with one
// tap per boundary, rather than asking them to sort twenty photos by hand.
//
//   Select  — one multi-select from the camera roll
//   Group   — auto-split by time gap; tap a divider to join or separate
//   Details — one compact card per piece, with "apply to all" for the fields
//             an artist repeats across a batch (medium, surface, ships from)
//   Upload  — three R2 objects per photo, three at a time, with real progress

import { loadImage, variant, putMedia, inToCm, DISPLAY_EDGE, THUMB_EDGE } from './upload-studio.js?v=2';
import {
  MEDIUM_GROUPS, SURFACE_GROUPS,
  selectOtherHtml, wireSelectOther, readSelectOther,
  locationHtml, wireLocation, readLocation,
} from './art-taxonomy.js?v=2';
import { parseTags, tagHint } from './tags.js?v=1';

const GAP_MS = 3 * 60 * 1000;   // a gap this long starts a new piece
const MAX_PHOTOS = 60;
const MAX_PER_PIECE = 5;
const CONCURRENCY = 3;          // parallel uploads; more just queues on the phone's radio

const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ROLES = ['front', 'angle', 'detail', 'scale', 'back'];

export function openBulkUpload({ onDone = () => {}, homeCities = [] } = {}) {
  const state = {
    step: 0,
    shots: [],      // { file, url, t, w, h }
    groups: [],     // arrays of indexes into shots: one array per piece
    pieces: [],     // built from shots + breaks at the details step
    // the template at the top of the details step: a ✦ copies one field of it
    // into every piece, so the artist types the common answer once
    tpl: { medium: '', substrate: '', year: '', price: '', shipFrom: '', tags: '', description: '' },
    open: new Set(),   // pieces whose extra fields are showing
    aiConfirm: false,
    busy: false,
    progress: null,
  };

  const root = document.createElement('div');
  root.className = 'us-backdrop';
  root.innerHTML = `
    <div class="us-modal bulk" role="dialog" aria-modal="true" aria-label="Add several works">
      <button class="us-close" type="button" aria-label="Close">&times;</button>
      <header class="us-head">
        <h2>Add several works</h2>
        <ol class="us-steps" id="bu-steps"></ol>
      </header>
      <div class="us-body" id="bu-body"></div>
      <footer class="us-foot">
        <p class="us-error" id="bu-error" role="alert"></p>
        <div class="us-actions">
          <button class="btn small" type="button" id="bu-back">cancel</button>
          <button class="btn small solid" type="button" id="bu-next">next</button>
        </div>
      </footer>
    </div>`;
  document.body.appendChild(root);
  document.body.style.overflow = 'hidden';

  const $ = (id) => root.querySelector(`#${id}`);
  const close = () => {
    for (const s of state.shots) URL.revokeObjectURL(s.url);
    document.body.style.overflow = '';
    root.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape' && !state.busy) close(); };
  document.addEventListener('keydown', onKey);
  root.querySelector('.us-close').addEventListener('click', () => { if (!state.busy) close(); });

  const STEPS = ['Select', 'Group', 'Details', 'Upload'];
  const setError = (m) => {
    $('bu-error').textContent = m || '';
    $('bu-error').classList.remove('ok');
  };
  // Same line, different meaning: "medium copied to all 3 pieces" is good news.
  const setNote = (m) => {
    $('bu-error').textContent = m || '';
    $('bu-error').classList.toggle('ok', !!m);
  };
  function setBusy(v) {
    state.busy = v;
    $('bu-next').disabled = v;
    $('bu-back').disabled = v;
  }

  function render() {
    $('bu-steps').innerHTML = STEPS.map((s, i) =>
      `<li class="${i === state.step ? 'on' : i < state.step ? 'done' : ''}">${esc(s)}</li>`).join('');
    $('bu-back').textContent = state.step === 0 ? 'cancel' : 'back';
    $('bu-next').textContent = ['next', 'looks right', 'upload all', 'done'][state.step];
    $('bu-next').hidden = state.step === 3 && !state.progress?.done;
    setError('');
    [renderSelect, renderGroup, renderDetails, renderUpload][state.step]();
  }

  /* ------------------------------------------------------------- select -- */
  function renderSelect() {
    $('bu-body').innerHTML = `
      <p class="us-lede">Pick every photo in one go: all your angles, details and
        room shots together. We'll sort them into pieces on the next step.</p>
      <label class="bu-drop" for="bu-files">
        <svg viewBox="0 0 96 72" class="us-line" aria-hidden="true">
          <rect x="6" y="14" width="52" height="42" rx="2"/>
          <rect x="18" y="8" width="52" height="42" rx="2"/>
          <rect x="30" y="2" width="52" height="42" rx="2"/>
          <path d="M44 16v16M36 24h16"/>
        </svg>
        <b>Choose photos</b>
        <span>up to ${MAX_PHOTOS} at once</span>
      </label>
      <input type="file" id="bu-files" accept="image/jpeg,image/png,image/webp" multiple hidden>
      <div id="bu-picked" class="bu-picked"></div>`;
    $('bu-files').addEventListener('change', (e) => addFiles([...e.target.files]));
    const drop = $('bu-body').querySelector('.bu-drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault(); drop.classList.remove('over');
      addFiles([...(e.dataTransfer?.files || [])]);
    });
    paintPicked();
  }

  function paintPicked() {
    const box = $('bu-picked');
    if (!box) return;
    box.innerHTML = state.shots.length
      ? `<p class="bu-count">${state.shots.length} photo${state.shots.length === 1 ? '' : 's'} ready</p>
         <div class="bu-thumbs">${state.shots.map((s, i) =>
           `<img src="${s.url}" alt="" loading="lazy" data-i="${i}">`).join('')}</div>`
      : '';
  }

  async function addFiles(files) {
    const usable = files.filter((f) => /^image\/(jpeg|png|webp)$/.test(f.type));
    if (!usable.length) return setError('JPEG, PNG or WebP only');
    const room = MAX_PHOTOS - state.shots.length;
    if (room <= 0) return setError(`${MAX_PHOTOS} photos is the maximum`);
    setError('');
    for (const f of usable.slice(0, room)) {
      state.shots.push({ file: f, url: URL.createObjectURL(f), t: f.lastModified || 0 });
    }
    // camera rolls hand files over in arbitrary order; time order is what makes
    // the automatic grouping meaningful
    state.shots.sort((a, b) => a.t - b.t);
    autoGroup();
    paintPicked();
  }

  // A gap longer than GAP_MS means the artist moved on to the next painting.
  // This is only the first guess: the group step lets any photo be dragged
  // somewhere else, and that edit lives in state.groups from then on.
  function autoGroup() {
    state.groups = [];
    let cur = null;
    for (let i = 0; i < state.shots.length; i++) {
      const gap = i ? state.shots[i].t - state.shots[i - 1].t : Infinity;
      if (!cur || gap > GAP_MS || !state.shots[i].t || cur.length >= MAX_PER_PIECE) {
        cur = [];
        state.groups.push(cur);
      }
      cur.push(i);
    }
  }

  /* -------------------------------------------------------------- group -- */
  function pieceIndexes() {
    state.groups = state.groups.filter((g) => g.length);
    return state.groups;
  }

  // Move one photo to a new place, within its piece or into another one. Order
  // inside a piece decides which shot is the front, so this is how an artist
  // fixes a camera roll that came back out of sequence.
  function moveShot(fromG, fromK, toG, toK) {
    const groups = state.groups;
    if (!groups[fromG]) return;
    const newPiece = toG === -1;
    if (!newPiece && (!groups[toG] || (fromG !== toG && groups[toG].length >= MAX_PER_PIECE))) {
      setError(`a piece holds at most ${MAX_PER_PIECE} photos`);
      return;
    }
    const [idx] = groups[fromG].splice(fromK, 1);
    if (newPiece) {
      groups.push([idx]);
    } else {
      let at = toK;
      if (fromG === toG && fromK < toK) at -= 1;      // it left a hole behind it
      groups[toG].splice(Math.max(0, Math.min(at, groups[toG].length)), 0, idx);
    }
    setError('');
    renderGroup();
  }

  function renderGroup() {
    const groups = pieceIndexes();
    $('bu-body').innerHTML = `
      <p class="us-lede">We grouped these by when they were taken. Drag a photo by
        its handle to move it, inside a piece or into another one: the first photo
        of each piece is the one buyers see. Tap <em>÷ separate</em> or
        <em>join</em> to change where a piece starts and ends.</p>
      <div class="bu-groups">
        ${groups.map((g, gi) => `
          <section class="bu-piece">
            <h4>Piece ${gi + 1} <span>${g.length} photo${g.length === 1 ? '' : 's'}</span></h4>
            <div class="bu-row" data-g="${gi}">
              ${g.map((i, k) => `
                ${k > 0 ? `<button class="bu-split" data-split-g="${gi}" data-split-k="${k}"
                  title="start a new piece here">÷</button>` : ''}
                <figure class="bu-shot" data-g="${gi}" data-k="${k}">
                  <img src="${esc(state.shots[i].url)}" alt="" draggable="false">
                  <button class="bu-grip" title="drag to move" aria-label="move this photo">⠿</button>
                  <figcaption>${ROLES[k] || 'extra'}</figcaption>
                </figure>
              `).join('')}
            </div>
            ${gi < groups.length - 1
              ? `<button class="bu-join" data-join="${gi}">join with piece ${gi + 2}</button>`
              : ''}
          </section>`).join('')}
        <div class="bu-newpiece" data-g="-1">drop a photo here to start a piece of its own</div>
      </div>`;
    $('bu-body').querySelectorAll('[data-split-g]').forEach((b) => b.addEventListener('click', () => {
      const gi = Number(b.dataset.splitG);
      const k = Number(b.dataset.splitK);
      const g = state.groups[gi];
      state.groups.splice(gi, 1, g.slice(0, k), g.slice(k));
      renderGroup();
    }));
    $('bu-body').querySelectorAll('[data-join]').forEach((b) => b.addEventListener('click', () => {
      const gi = Number(b.dataset.join);
      if (state.groups[gi].length + state.groups[gi + 1].length > MAX_PER_PIECE) {
        return setError(`a piece holds at most ${MAX_PER_PIECE} photos`);
      }
      state.groups.splice(gi, 2, [...state.groups[gi], ...state.groups[gi + 1]]);
      return renderGroup();
    }));
    wireDrag();
  }

  /* --------------------------------------------------------- drag to move -- */
  // Pointer events, not HTML5 drag and drop: the latter does not fire on iOS,
  // and this step is one an artist does on the phone they took the photos with.
  // The grip owns the gesture (touch-action: none on it alone), so dragging a
  // photo never fights with scrolling the page.
  let drag = null;

  function clearDropMarks() {
    $('bu-body').querySelectorAll('.drop-before, .drop-after, .drop-into')
      .forEach((n) => n.classList.remove('drop-before', 'drop-after', 'drop-into'));
  }

  function targetFrom(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el) return null;
    const fig = el.closest?.('.bu-shot');
    if (fig) {
      const r = fig.getBoundingClientRect();
      const before = x < r.left + r.width / 2;
      return { g: Number(fig.dataset.g), k: Number(fig.dataset.k) + (before ? 0 : 1), fig, before };
    }
    const fresh = el.closest?.('.bu-newpiece');
    if (fresh) return { g: -1, k: 0, fresh };
    const row = el.closest?.('.bu-row');
    if (row) {
      const g = Number(row.dataset.g);
      return { g, k: state.groups[g]?.length ?? 0, row };
    }
    return null;
  }

  function wireDrag() {
    $('bu-body').querySelectorAll('.bu-grip').forEach((grip) => {
      grip.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const fig = grip.closest('.bu-shot');
        const img = fig.querySelector('img');
        const ghost = document.createElement('img');
        ghost.src = img.src;
        ghost.className = 'bu-ghost';
        document.body.appendChild(ghost);
        drag = { fromG: Number(fig.dataset.g), fromK: Number(fig.dataset.k), fig, ghost };
        fig.classList.add('lifting');
        moveGhost(e);
        try { grip.setPointerCapture(e.pointerId); } catch { /* mouse is fine without */ }
        grip.addEventListener('pointermove', onDragMove);
        grip.addEventListener('pointerup', onDragEnd, { once: true });
        grip.addEventListener('pointercancel', onDragEnd, { once: true });
      });
    });
  }

  function moveGhost(e) {
    if (!drag) return;
    drag.ghost.style.transform = `translate(${e.clientX - 30}px, ${e.clientY - 30}px)`;
  }

  function onDragMove(e) {
    if (!drag) return;
    moveGhost(e);
    clearDropMarks();
    const t = targetFrom(e.clientX, e.clientY);
    drag.target = t;
    if (!t) return;
    if (t.fig) t.fig.classList.add(t.before ? 'drop-before' : 'drop-after');
    else if (t.fresh) t.fresh.classList.add('drop-into');
    else if (t.row) t.row.classList.add('drop-into');
  }

  function onDragEnd() {
    if (!drag) return;
    const { fromG, fromK, target, ghost, fig } = drag;
    drag = null;
    ghost.remove();
    fig.classList.remove('lifting');
    clearDropMarks();
    if (!target) return;
    if (target.g === fromG && (target.k === fromK || target.k === fromK + 1)) return; // no-op
    moveShot(fromG, fromK, target.g, target.k);
  }

  /* ------------------------------------------------------------ details -- */
  // A piece keeps whatever it already has; a new one starts from the template.
  // Nothing here overwrites an edited piece, which is the whole point: the ✦
  // buttons are the only thing that writes across every piece.
  function buildPieces() {
    const groups = pieceIndexes();
    // Match a piece to what was typed about it by the PHOTOS in it, not by its
    // position in the list. Going back to split or drag something means every
    // index after it shifts, and matching on position would move an artist's
    // "this one is acrylic" onto a different painting.
    const byShot = new Map();
    for (const prev of state.pieces) for (const i of prev.shots) byShot.set(i, prev);
    const priorOf = (g) => byShot.get(g[0]) ?? g.map((i) => byShot.get(i)).find(Boolean);

    state.pieces = groups.map((g) => {
      const was = priorOf(g) ?? {};
      return {
        shots: g,
        title: was.title || '',
        widthIn: was.widthIn || '',
        heightIn: was.heightIn || '',
        depthIn: was.depthIn || '',
        price: was.price ?? state.tpl.price,
        medium: was.medium ?? state.tpl.medium,
        substrate: was.substrate ?? state.tpl.substrate,
        tags: was.tags ?? state.tpl.tags,
        year: was.year ?? state.tpl.year,
        shipFrom: was.shipFrom ?? state.tpl.shipFrom,
        description: was.description ?? state.tpl.description,
      };
    });
    state.open.clear();   // the cards are about to be rebuilt from scratch
  }

  // What a collapsed piece says about itself, so the artist can see at a glance
  // whether it needs opening at all.
  function pieceSummary(p) {
    const bits = [
      [p.medium, p.substrate].filter(Boolean).join(' on '),
      p.year,
      p.shipFrom,
      parseTags(p.tags).length ? `${parseTags(p.tags).length} tags` : '',
      p.description ? 'description' : '',
    ].filter(Boolean);
    return bits.length ? bits.join(' · ') : 'nothing set yet';
  }

  const TPL_FIELDS = [
    ['medium', 'Medium'], ['substrate', 'Surface'], ['year', 'Year'], ['price', 'Price (USD)'],
    ['shipFrom', 'Ships from'], ['tags', 'Tags'], ['description', 'Description'],
  ];

  // Every shared field reads from the template block by the same key, so the ✦
  // buttons and "apply everything" need no per-field special cases.
  const tplRead = {
    medium: () => readSelectOther('bt-medium'),
    substrate: () => readSelectOther('bt-substrate'),
    year: () => $('bt-year').value.trim(),
    price: () => $('bt-price').value,
    shipFrom: () => readLocation('bt-ship'),
    tags: () => $('bt-tags').value.trim(),
    description: () => $('bt-desc').value.trim(),
  };

  const star = (key) => `<button type="button" class="bu-star" data-star="${key}"
    title="copy this to every piece" aria-label="copy this field to every piece">✦</button>`;

  function tplControl(key) {
    const t = state.tpl;
    if (key === 'medium') {
      return selectOtherHtml({ id: 'bt-medium', groups: MEDIUM_GROUPS, value: t.medium, placeholder: 'choose a medium' });
    }
    if (key === 'substrate') {
      return selectOtherHtml({ id: 'bt-substrate', groups: SURFACE_GROUPS, value: t.substrate, placeholder: 'choose a surface' });
    }
    if (key === 'year') return `<input id="bt-year" value="${esc(t.year)}" placeholder="2026">`;
    if (key === 'price') return `<input id="bt-price" type="number" min="0" value="${esc(t.price)}" placeholder="1200">`;
    if (key === 'shipFrom') return locationHtml({ id: 'bt-ship', value: t.shipFrom, extraCities: homeCities });
    if (key === 'tags') {
      return `<input id="bt-tags" value="${esc(t.tags)}" placeholder="quiet, figurative, north light, blue, small">`;
    }
    return `<textarea id="bt-desc" rows="2" maxlength="2000"
      placeholder="What these are, how they were made.">${esc(t.description)}</textarea>`;
  }

  // Built only when a piece is opened: each one needs its own ids, and a country
  // select is 240 options, so twelve of them up front would cost real time on a
  // phone for fields most artists never touch.
  function pieceExtraHtml(i, p) {
    return `
      <div class="bu-pex-grid">
        <label><span>Medium</span>
          ${selectOtherHtml({ id: `bp${i}-medium`, groups: MEDIUM_GROUPS, value: p.medium, placeholder: 'choose a medium' })}</label>
        <label><span>Surface</span>
          ${selectOtherHtml({ id: `bp${i}-substrate`, groups: SURFACE_GROUPS, value: p.substrate, placeholder: 'choose a surface' })}</label>
        <label><span>Year</span><input id="bp${i}-year" value="${esc(p.year)}" placeholder="2026"></label>
        <label class="bp-wide"><span>Ships from</span>
          ${locationHtml({ id: `bp${i}-ship`, value: p.shipFrom, extraCities: homeCities })}</label>
        <label class="bp-wide"><span>Tags</span>
          <input id="bp${i}-tags" value="${esc(p.tags)}" placeholder="quiet, blue, small"></label>
        <label class="bp-wide"><span>Description</span>
          <textarea id="bp${i}-desc" rows="2" maxlength="2000">${esc(p.description)}</textarea></label>
      </div>`;
  }

  function openPiece(i, on) {
    const card = $('bu-body').querySelector(`.bu-form[data-p="${i}"]`);
    if (!card) return;
    const box = card.querySelector('.bu-pex');
    const btn = card.querySelector('.bu-more');
    if (on) {
      state.open.add(i);
      box.innerHTML = pieceExtraHtml(i, state.pieces[i]);
      box.hidden = false;
      wireSelectOther(`bp${i}-medium`);
      wireSelectOther(`bp${i}-substrate`);
      wireLocation(`bp${i}-ship`);
    } else {
      readPieceExtra(i);            // never lose what was typed on the way out
      state.open.delete(i);
      box.hidden = true;
      box.innerHTML = '';
      card.querySelector('.bu-fsum').textContent = pieceSummary(state.pieces[i]);
    }
    btn.textContent = on ? 'less' : 'more';
    btn.setAttribute('aria-expanded', String(on));
  }

  function readPieceExtra(i) {
    if (!state.open.has(i) || !document.getElementById(`bp${i}-year`)) return;
    const p = state.pieces[i];
    p.medium = readSelectOther(`bp${i}-medium`);
    p.substrate = readSelectOther(`bp${i}-substrate`);
    p.year = $(`bp${i}-year`).value.trim();
    p.shipFrom = readLocation(`bp${i}-ship`);
    p.tags = $(`bp${i}-tags`).value.trim();
    p.description = $(`bp${i}-desc`).value.trim();
  }

  function renderDetails() {
    buildPieces();
    $('bu-body').innerHTML = `
      <p class="us-lede">Fill in what these pieces share once, up here. The green
        <b>✦</b> beside a field copies it into every piece. Then open a piece below
        and change only what is different about it.</p>
      <div class="bu-tpl">
        ${TPL_FIELDS.map(([key, label]) => `
          <label class="bu-tf${['shipFrom', 'tags', 'description'].includes(key) ? ' wide' : ''}">
            <span>${label}</span>
            <div class="bu-tfrow">${tplControl(key)}${star(key)}</div>
          </label>`).join('')}
        <div class="bu-tpl-foot">
          <button class="btn small" type="button" id="bt-all">✦ apply every field</button>
          <span class="bu-taghint" id="bt-taghint"></span>
        </div>
      </div>
      <div class="bu-forms">
        ${state.pieces.map((p, i) => `
          <article class="bu-form" data-p="${i}">
            <img class="bu-form-thumb" src="${esc(state.shots[p.shots[0]].url)}" alt="">
            <div class="bu-form-fields">
              <div class="bu-fhead"><b>Piece ${i + 1}</b>
                <span>${p.shots.length} photo${p.shots.length === 1 ? '' : 's'}</span>
                <button type="button" class="bu-more" aria-expanded="false">more</button></div>
              <input class="bf-title" placeholder="Title" maxlength="140" value="${esc(p.title)}">
              <div class="bu-fdims">
                <input class="bf-w" type="number" step="0.25" min="0" placeholder="w in" value="${esc(p.widthIn)}">
                <input class="bf-h" type="number" step="0.25" min="0" placeholder="h in" value="${esc(p.heightIn)}">
                <input class="bf-d" type="number" step="0.25" min="0" placeholder="d in" value="${esc(p.depthIn)}">
                <input class="bf-price" type="number" min="0" placeholder="price $" value="${esc(p.price)}">
              </div>
              <p class="bu-fsum">${esc(pieceSummary(p))}</p>
              <div class="bu-pex" hidden></div>
            </div>
          </article>`).join('')}
      </div>
      <label class="mini-toggle ai-confirm">
        <input type="checkbox" id="bu-ai" ${state.aiConfirm ? 'checked' : ''}>
        I confirm that every artwork in this batch is my original work and is not
        primarily generated using generative AI.
      </label>`;

    wireSelectOther('bt-medium');
    wireSelectOther('bt-substrate');
    wireLocation('bt-ship');
    const tagsIn = $('bt-tags');
    const paintTagHint = () => { $('bt-taghint').textContent = tagHint(parseTags(tagsIn.value).length); };
    tagsIn.addEventListener('input', paintTagHint);
    paintTagHint();

    // one field to every piece
    $('bu-body').querySelectorAll('.bu-star').forEach((b) => b.addEventListener('click', () => {
      const key = b.dataset.star;
      readDetails();
      const value = tplRead[key]();
      state.tpl[key] = value;
      for (const p of state.pieces) p[key] = value;
      b.classList.add('done');
      setTimeout(() => b.classList.remove('done'), 700);
      const label = TPL_FIELDS.find(([k]) => k === key)?.[1].toLowerCase() ?? key;
      setNote(`${label} copied to all ${state.pieces.length} pieces`);
      refreshPieces();
    }));

    // or all of them at once, which is the common case for a single series
    $('bt-all').addEventListener('click', () => {
      readDetails();
      for (const [key] of TPL_FIELDS) state.tpl[key] = tplRead[key]();
      for (const p of state.pieces) Object.assign(p, state.tpl);
      setNote(`every field copied to all ${state.pieces.length} pieces`);
      refreshPieces();
    });

    $('bu-body').querySelectorAll('.bu-more').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.closest('.bu-form').dataset.p);
      openPiece(i, !state.open.has(i));
    }));

    for (const i of [...state.open]) openPiece(i, true);
    $('bu-ai').addEventListener('change', (e) => { state.aiConfirm = e.target.checked; });
  }

  // Redraw what the pieces say about themselves after a ✦, without throwing away
  // an open piece's controls.
  function refreshPieces() {
    state.pieces.forEach((p, i) => {
      const card = $('bu-body').querySelector(`.bu-form[data-p="${i}"]`);
      if (!card) return;
      card.querySelector('.bf-price').value = p.price ?? '';
      card.querySelector('.bu-fsum').textContent = pieceSummary(p);
      if (state.open.has(i)) openPiece(i, true);   // rebuild with the new values
    });
  }

  function readDetails() {
    $('bu-body').querySelectorAll('.bu-form').forEach((el) => {
      const i = Number(el.dataset.p);
      const p = state.pieces[i];
      p.title = el.querySelector('.bf-title').value.trim();
      p.widthIn = el.querySelector('.bf-w').value;
      p.heightIn = el.querySelector('.bf-h').value;
      p.depthIn = el.querySelector('.bf-d').value;
      p.price = el.querySelector('.bf-price').value;
      readPieceExtra(i);
    });
  }

  /* ------------------------------------------------------------- upload -- */
  function renderUpload() {
    const p = state.progress;
    if (!p) { $('bu-body').innerHTML = ''; return; }
    const pct = Math.round((p.done / p.total) * 100);
    $('bu-body').innerHTML = `
      <p class="us-lede">${p.finished
        ? `${p.saved} piece${p.saved === 1 ? '' : 's'} saved as drafts in your Studio. Submit them for review whenever you're ready.`
        : 'Uploading. Keep this open: closing it now would lose the rest.'}</p>
      <div class="bu-bar"><i style="width:${pct}%"></i></div>
      <p class="bu-prog">${p.done} of ${p.total} photos${p.label ? ` · ${esc(p.label)}` : ''}</p>
      ${p.errors.length ? `<ul class="bu-errs">${p.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}`;
  }

  // three at a time: enough to keep the connection busy, few enough that a
  // phone on mobile data does not stall
  async function pool(items, worker) {
    const queue = items.slice();
    const runners = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      while (queue.length) await worker(queue.shift());
    });
    await Promise.all(runners);
  }

  async function uploadAll() {
    readDetails();
    if (!state.aiConfirm) return setError('confirm the originality of every piece in this batch');
    const bad = state.pieces.findIndex((p) => !p.title || !p.widthIn || !p.heightIn || !p.price);
    if (bad !== -1) {
      state.step = 2;
      render();
      return setError(`piece ${bad + 1} still needs a title, size and price`);
    }
    state.step = 3;
    state.progress = {
      total: state.shots.length, done: 0, saved: 0, errors: [], label: '', finished: false,
    };
    render();
    setBusy(true);

    for (const [pi, piece] of state.pieces.entries()) {
      const photos = [];
      state.progress.label = piece.title;
      renderUpload();
      await pool(piece.shots.map((si, k) => ({ si, k })), async ({ si, k }) => {
        try {
          const shot = state.shots[si];
          const img = await loadImage(shot.file);
          const disp = await variant(img, DISPLAY_EDGE, 0.9, null);
          const thumb = await variant(img, THUMB_EDGE, 0.82, null);
          const origKey = await putMedia(shot.file, 'orig', img.naturalWidth, img.naturalHeight);
          const key = await putMedia(disp.blob, 'display', disp.w, disp.h);
          const thumbKey = await putMedia(thumb.blob, 'thumb', thumb.w, thumb.h);
          photos[k] = { key, thumbKey, origKey, role: ROLES[k] || 'other' };
        } catch (err) {
          state.progress.errors.push(`piece ${pi + 1}, photo ${k + 1}: ${err.message}`);
        } finally {
          state.progress.done++;
          renderUpload();
        }
      });

      const clean = photos.filter(Boolean);
      if (!clean.length) {
        state.progress.errors.push(`piece ${pi + 1} (${piece.title}): no photo uploaded, skipped`);
        continue;
      }
      try {
        const r = await fetch('/api/listings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'save',
            aiConfirmFresh: true,
            fields: {
              title: piece.title, description: piece.description || '',
              medium: piece.medium, substrate: piece.substrate,
              year: piece.year, shipFrom: piece.shipFrom, tags: parseTags(piece.tags),
              widthCm: piece.widthIn ? inToCm(piece.widthIn) : null,
              heightCm: piece.heightIn ? inToCm(piece.heightIn) : null,
              depthCm: piece.depthIn ? inToCm(piece.depthIn) : null,
              unitPref: 'in', price: piece.price, aiConfirm: true,
            },
            photos: clean,
          }),
        });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'save failed');
        state.progress.saved++;
      } catch (err) {
        state.progress.errors.push(`piece ${pi + 1} (${piece.title}): ${err.message}`);
      }
      renderUpload();
    }

    state.progress.finished = true;
    state.progress.label = '';
    setBusy(false);
    $('bu-next').hidden = false;
    renderUpload();
    render();
  }

  /* ---------------------------------------------------------------- nav -- */
  $('bu-back').addEventListener('click', () => {
    if (state.busy) return;
    if (state.step === 0) return close();
    if (state.step === 2) readDetails();
    state.step -= 1;
    render();
  });

  $('bu-next').addEventListener('click', async () => {
    if (state.busy) return;
    if (state.step === 0) {
      if (state.shots.length < 1) return setError('choose at least one photo');
      state.step = 1; return render();
    }
    if (state.step === 1) { state.step = 2; return render(); }
    if (state.step === 2) return uploadAll();
    onDone();
    close();
  });

  render();
  return { close };
}
