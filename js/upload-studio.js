// Upload Studio — the artwork submission popup.
//
// Built as its own module rather than growing js/app.js (7k lines) any further.
// app.js calls openUploadStudio({ listing, onSaved }) and nothing else.
//
// Shape of the flow:
//   Photos  — up to 5 guided slots, each with a line-art diagram of the shot
//   Crop    — trim the front shot to the artwork's edges
//   Details — title, medium, substrate, size in inches, year, price, description
//   Review  — confirm it is your own human-made work, then save or submit
//
// Every photo becomes three R2 objects: the untouched original (archival), a
// 2000px display variant, and a 600px thumbnail. The client makes the variants
// with a canvas, so no image service is needed.

import {
  MEDIUM_GROUPS, SURFACE_GROUPS,
  selectOtherHtml, wireSelectOther, readSelectOther,
  locationHtml, wireLocation, readLocation,
} from './art-taxonomy.js?v=2';
import { parseTags, tagLine, tagHint } from './tags.js?v=1';
import { createSaveQueue } from './save-queue.js?v=1';
import { recordOnboardingEvent } from './onboarding-events.js?v=1';

export const DISPLAY_EDGE = 2000;
export const THUMB_EDGE = 600;
const MAX_PHOTOS = 5;
export const CM_PER_IN = 2.54;

/* ------------------------------------------------------------------ slots -- */
// Each slot teaches one shot. The `art` field is inline SVG line art, drawn in
// the same hairline style as the rest of the site.
const SLOTS = [
  {
    role: 'front',
    label: 'The artwork',
    required: true,
    hint: 'Straight on, in daylight, no flash. Fill the frame and keep the edges square.',
    art: `<rect x="14" y="10" width="52" height="60" rx="1"/>
          <rect x="21" y="17" width="38" height="46" rx="1" stroke-dasharray="3 3"/>
          <path d="M40 74v8M28 78h24"/><circle cx="40" cy="88" r="4"/>
          <path d="M8 40h-4M72 40h4M40 4V0"/>`,
  },
  {
    role: 'angle',
    label: 'From an angle',
    required: true,
    hint: 'A three-quarter view showing the depth of the canvas or panel edge.',
    art: `<path d="M20 14l34 8v40l-34 8z"/><path d="M20 14l-8 6v40l8 8"/>
          <path d="M12 20l34 8v40M46 28l8-6"/>
          <path d="M12 66v6M46 74v6" stroke-dasharray="2 3"/>`,
  },
  {
    role: 'detail',
    label: 'Close detail',
    hint: 'One close crop of the surface: brushwork, texture, or the paint edge.',
    art: `<rect x="10" y="12" width="60" height="52" rx="1"/>
          <circle cx="46" cy="38" r="17"/><path d="M58 50l10 12"/>
          <path d="M20 24c8 6 14-4 22 2s12-2 18 2" stroke-dasharray="0"/>`,
  },
  {
    role: 'scale',
    label: 'In a room',
    hint: 'Hung on a wall, so a buyer can read the scale. Optional but persuasive.',
    art: `<path d="M4 62h72M12 62V30M68 62V30"/>
          <rect x="26" y="16" width="28" height="22" rx="1"/>
          <path d="M14 62v-8h14v8M52 62v-12h16v12"/>
          <path d="M26 44v-2M54 44v-2"/>`,
  },
  {
    role: 'back',
    label: 'Back or signature',
    hint: 'The reverse, or your signature. Useful for provenance later.',
    art: `<rect x="14" y="10" width="52" height="60" rx="1"/>
          <path d="M14 24h52M40 10v14"/>
          <path d="M24 46c6-8 10 6 16-2s10 4 16-2" />
          <path d="M24 58h24" stroke-dasharray="3 3"/>`,
  },
];

/* --------------------------------------------------------------- helpers -- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const inToCm = (v) => (Number(v) || 0) * CM_PER_IN;
const cmToIn = (v) => (Number(v) || 0) / CM_PER_IN;
export const round2 = (v) => Math.round(v * 100) / 100;

export function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    // Both paths revoke the object URL: the original code leaked one per file
    // and left the promise pending forever when a file could not be decoded.
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('could not read that image')); };
    img.src = url;
  });
}

function canvasBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('could not encode image'))),
      'image/jpeg', quality);
  });
}

// Draw a source image into a canvas at a bounded long edge, optionally through
// a normalized crop rect {x,y,w,h}.
export async function variant(img, edge, quality, crop) {
  const sx = crop ? crop.x * img.naturalWidth : 0;
  const sy = crop ? crop.y * img.naturalHeight : 0;
  const sw = crop ? crop.w * img.naturalWidth : img.naturalWidth;
  const sh = crop ? crop.h * img.naturalHeight : img.naturalHeight;
  const scale = Math.min(1, edge / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * scale));
  c.height = Math.max(1, Math.round(sh * scale));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return { blob: await canvasBlob(c, quality), w: c.width, h: c.height };
}

export async function putMedia(blob, kind, w, h) {
  const q = new URLSearchParams({ kind });
  if (w) q.set('w', String(w));
  if (h) q.set('h', String(h));
  const r = await fetch(`/api/media?${q}`, { method: 'POST', body: blob });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || d.message || 'upload failed');
  return d.key;
}

/* ---------------------------------------------------- replacement rules -- */
/** A photograph's identity: its ORIGINAL, which survives a re-crop. */
export const photoIdentity = (p) => (p && (p.origKey || p.key)) || '';

/**
 * What putting a new photograph into an occupied slot means on a live listing.
 *
 * The case this exists for is the second replacement in a row. A replaces the
 * approved photograph; before anyone has looked at it, B replaces A. The naive
 * reading treats B as an ordinary addition, because the thing it displaced was
 * only pending — and the link back to the approved photograph, which is still
 * the public one, is lost. Approving B would then leave BOTH of them approved
 * in the same slot: the picture the artist meant to retire never goes away.
 *
 * So a replacement inherits the claim of the replacement it supersedes. The
 * predecessor named is always the approved photograph at the bottom of the
 * chain, however many times the artist changes their mind before it is looked
 * at.
 *
 * @returns {{replaces: string, supersede: boolean}} `supersede` marks the
 *   existing photo as kept-but-hidden; it is only ever true for an approved
 *   one, because only an approved photograph is still on the public listing.
 */
export function replacementClaim(existing, { published } = {}) {
  if (!existing || !published) return { replaces: '', supersede: false };
  if (existing.persisted && existing.review === 'approved') {
    return { replaces: photoIdentity(existing), supersede: true };
  }
  // Withdrawing a replacement that had not been looked at yet. Whatever it was
  // standing in for, this one now stands in for.
  return { replaces: existing.replaces || '', supersede: false };
}

/**
 * Finishing: the deliberate, photo-carrying save, and the decision about
 * whether the studio may close afterwards.
 *
 * Extracted from the click handler because the bug it guards against lives in
 * the CALLER, not in the queue. The queue was already right to keep an edit
 * made mid-request marked dirty; the studio then closed anyway, and closing
 * cancels the pending autosave, so the edit went with it. Two defences, in
 * order:
 *
 *   1. freeze the controls the moment Finish begins, so no edit can be made
 *      during the request in the first place;
 *   2. if one arrives anyway — a control the freeze missed, a stray programmatic
 *      change — REFUSE TO CLOSE and say so, rather than discarding it.
 *
 * The second is the one that fails closed, and it is the reason this returns
 * whether it closed rather than assuming it did.
 */
export async function runFinish({
  published, queue, save, submit, freeze, close, onSaved, fallback = null,
  onStillDirty = () => {},
}) {
  freeze(true);
  let result;
  try {
    result = published
      ? await queue.exclusive(() => save())
      : await queue.exclusive(async () => submit(await save()));
  } catch (error) {
    freeze(false);      // let them try again, or leave with their work intact
    throw error;
  }
  if (queue.dirty) {
    freeze(false);
    onStillDirty();
    return { closed: false, result };
  }
  onSaved(result || fallback);
  close();
  return { closed: true, result };
}

/* ------------------------------------------------------------------ main -- */
export function openUploadStudio({ listing = null, onSaved = () => {}, homeCities = [],
  quickStart = false, onCustomize = () => {}, onShare = () => {}, renderStorefrontPreview = () => {},
} = {}) {
  quickStart = quickStart && (!listing || (listing.status === 'draft' && !listing.published_at
    && (listing.photos || []).length <= 1 && (listing.photos || []).every((photo) => photo.role === 'front')));
  // A lost publication response must retry the same act, not save a stale
  // draft over an already-live piece. Keep its fields frozen until resolved.
  let quickPublishPending = false;
  const state = {
    id: listing?.id || null,
    step: 0,
    photos: (listing?.photos || []).map((p) => ({
      key: p.key, thumbKey: p.thumbKey, origKey: p.origKey,
      role: p.role || 'front', url: p.url, thumbUrl: p.thumbUrl || p.url,
      crop: p.crop ? safeParse(p.crop) : null, uploaded: true,
      // already attached to the listing, so its R2 objects belong to the
      // listing rather than to this editing session: see dropPhoto
      persisted: true,
      review: p.status || 'approved',
      // What this one is offered in place of, and whether something is waiting
      // to take over from it. A superseded photograph is still the public one,
      // so it is carried through this session and sent back untouched; it is
      // simply not the photograph shown in the slot.
      replaces: p.replaces || '',
      superseded: !!p.superseded,
    })),
    fields: {
      title: listing?.title || '',
      medium: listing?.medium || '',
      substrate: listing?.substrate || '',
      widthIn: listing?.width_cm ? round2(cmToIn(listing.width_cm)) : '',
      heightIn: listing?.height_cm ? round2(cmToIn(listing.height_cm)) : '',
      depthIn: listing?.depth_cm ? round2(cmToIn(listing.depth_cm)) : '',
      year: listing?.year || '',
      price: listing?.price_cents ? listing.price_cents / 100 : '',
      description: listing?.description || '',
      workType: listing?.work_type || 'original',
      framed: listing?.framed || 'unframed',
      signed: listing?.signed || '',
      shipFrom: listing?.ship_from || '',
      tags: tagLine(listing?.tags),
      // Editing is a new claim about the material and photographs now shown.
      // Never carry a historical tick into a fresh edit session.
      aiConfirm: false,
    },
    aiConfirmFresh: false,
    busy: false,
    error: '',
    dirty: false,
    savedAt: 0,
  };

  // Editing something buyers can already see is a different act from writing a
  // new listing: the details take effect at once, and a photograph that was
  // never reviewed waits for review while the piece stays live.
  const published = ['live', 'paused'].includes(listing?.status || '');

  function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }

  /* ---------------------------------------------------------- scaffolding -- */
  const root = document.createElement('div');
  root.className = `us-backdrop${quickStart ? ' us-quick-start' : ''}`;
  root.innerHTML = `
    <div class="us-modal" role="dialog" aria-modal="true"
      aria-label="${published ? 'Edit listing' : 'Add artwork'}">
      <button class="us-close" type="button" aria-label="Close">&times;</button>
      <header class="us-head">
        <h2 id="us-title">${quickStart ? 'Start with one piece' : published ? 'Edit this listing' : 'Add a work'}</h2>
        <ol class="us-steps" id="us-steps"></ol>
      </header>
      <div class="us-body" id="us-body"></div>
      <footer class="us-foot">
        <p class="us-error" id="us-error" role="alert"></p>
        <div class="us-actions">
          <span class="us-savestate" id="us-savestate" role="status"></span>
          <button class="ghost-btn" type="button" id="us-save">${published ? 'save changes' : 'save draft'}</button>
          <button class="btn small" type="button" id="us-back">back</button>
          <button class="btn small solid" type="button" id="us-next">next</button>
        </div>
      </footer>
    </div>`;
  document.body.appendChild(root);
  document.body.style.overflow = 'hidden';
  const previousFocus = document.activeElement;
  const background = [...document.querySelectorAll('main, .site-header, .site-footer, #profile-setup-reminder')];
  const priorInert = background.map((el) => el.inert);
  background.forEach((el) => { el.inert = true; });

  const $ = (id) => root.querySelector(`#${id}`);
  const close = () => {
    clearTimeout(autoTimer);
    document.body.style.overflow = '';
    root.remove();
    document.removeEventListener('keydown', onKey);
    background.forEach((el, i) => { el.inert = priorInert[i]; });
    previousFocus?.focus?.();
  };

  // Closing is the moment most work used to be lost: nothing read the Details
  // fields except the "next" button, so anything typed and then closed — or
  // typed and then backed out of — was never in `state` at all, let alone sent.
  // Every exit now goes through here.
  let discardOnNextClose = false;
  async function requestClose() {
    if (state.busy) return;
    if (quickPublishPending) { onSaved(lastSaved); close(); return; }
    captureStep();
    if (state.dirty && canPersist() && !discardOnNextClose) {
      try {
        setBusy(true);
        saveState('saving');
        await persist();
        // Everything else is saved by now, so this is the whole truth about
        // what is not: a photograph cannot be added in passing, and leaving
        // without saying so would look exactly like adding one.
        if (hasUnsentPhoto()) {
          discardOnNextClose = true;
          setBusy(false);
          return setError('your new photograph has not been added yet; step through to '
            + 'Review to send it for approval, or press close again to leave it out');
        }
      } catch (err) {
        // Never trap someone in a dialog they are trying to leave. The first
        // failure explains itself and keeps the work on screen; a second press
        // takes them at their word.
        discardOnNextClose = true;
        return setError(`could not save: ${err.message || 'unknown error'}; press close again to discard these changes`);
      } finally {
        setBusy(false);
      }
    }
    if (state.id) onSaved(lastSaved);
    close();
  }
  const onKey = (e) => {
    if (e.key === 'Escape') requestClose();
    if (e.key === 'Tab') {
      const controls = [...root.querySelectorAll('button:not([disabled]), input:not([hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled])')]
        .filter((el) => el.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    }
  };
  document.addEventListener('keydown', onKey);
  root.querySelector('.us-close').addEventListener('click', requestClose);
  root.addEventListener('click', (e) => { if (e.target === root) requestClose(); });

  const STEPS = ['Photos', 'Crop', 'Details', 'Review'];

  // render() runs mid-flight (step advances inside the try), so it used to latch
  // back.disabled = true and the finally only ever re-enabled next — from Review
  // the back button was permanently dead. One owner for both buttons instead.
  function setBusy(v) {
    state.busy = v;
    $('us-next').disabled = v;
    $('us-back').disabled = v;
    $('us-save').disabled = v;
    if (quickStart) {
      root.setAttribute('aria-busy', String(v));
      $('us-body').querySelectorAll('input, button').forEach((el) => { el.disabled = v; });
    }
  }

  // Freeze everything in the body that a person can change. Finish is the one
  // action after which the studio closes, and closing cancels the pending
  // autosave: an edit made while the request is in the air would go with it.
  // The queue refuses to call such an edit saved, which is right but not
  // enough on its own, because by then the dialog is already gone.
  function freezeBody(on) {
    $('us-body').classList.toggle('us-frozen', !!on);
    $('us-body').querySelectorAll('input, select, textarea, button, label[for]')
      .forEach((el) => {
        if (on) el.setAttribute('disabled', 'disabled');
        else el.removeAttribute('disabled');
      });
  }

  function setError(msg, field) {
    state.error = msg || '';
    $('us-error').textContent = state.error;
    if (!msg) $('us-body').querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
    if (field && $(field)) {
      $(field).setAttribute('aria-invalid', 'true');
      $(field).setAttribute('aria-describedby', 'us-error');
      $(field).focus();
    }
  }

  function render() {
    if (quickStart) {
      $('us-steps').hidden = true;
      $('us-save').hidden = true;
      $('us-back').textContent = 'skip for now';
      $('us-next').textContent = 'publish my piece';
      renderPhotos();
      return;
    }
    $('us-steps').innerHTML = STEPS.map((s, i) =>
      `<li class="${i === state.step ? 'on' : i < state.step ? 'done' : ''}">${esc(s)}</li>`).join('');
    $('us-back').textContent = state.step === 0 ? 'cancel' : 'back';
    $('us-next').textContent = state.step === STEPS.length - 1
      ? (published ? 'save changes' : 'save & submit') : 'next';
    setError('');
    ({ 0: renderPhotos, 1: renderCrop, 2: renderDetails, 3: renderReview })[state.step]();
  }

  /* -------------------------------------------------------- step 1: photos -- */
  // The photograph the artist is working with in this slot. A superseded one is
  // deliberately skipped: the replacement standing in front of it is what they
  // just uploaded and what they expect to see.
  function photoFor(role) { return state.photos.find((p) => p.role === role && !p.superseded); }
  const identityOf = photoIdentity;
  const visiblePhotos = () => state.photos.filter((p) => !p.superseded);
  const approvedPhotos = () => state.photos.filter((p) => p.review === 'approved');

  function renderPhotos() {
    const slots = quickStart ? SLOTS.slice(0, 1) : SLOTS;
    $('us-body').innerHTML = `
      <p class="us-lede">${quickStart
        ? 'One photo and a price are enough to put your first piece on display. You can add more details later.'
        : published ? 'Your piece stays live while you add details. Extra photographs are optional and go to review before appearing publicly.'
          : 'Two photographs required, five at most. The first is what buyers see in the gallery, so give it the best light you have.'}</p>
      <div class="us-slots">
        ${slots.map((s) => {
          const p = photoFor(s.role);
          return `
          <div class="us-slot ${p ? 'filled' : ''}" data-role="${s.role}">
            <div class="us-slot-art">
              ${p ? `<img src="${esc(p.thumbUrl || p.url)}" alt="">`
                  : `<svg viewBox="0 0 80 96" class="us-line" aria-hidden="true">${s.art}</svg>`}
            </div>
            <div class="us-slot-txt">
              <strong>${esc(s.label)}${s.required && (!published || s.role === 'front') ? '' : ' <em>optional</em>'}</strong>
              ${p && p.review === 'pending' && p.replaces ? '<span class="us-review-tag">in review; your current photo stays on the listing until this is approved</span>'
                : p && p.review === 'pending' ? '<span class="us-review-tag">in review; buyers see the others meanwhile</span>'
                : p && p.review === 'rejected' ? '<span class="us-review-tag bad">not approved; replace it or remove it</span>'
                : p && p.review === 'new' && p.replaces ? '<span class="us-review-tag">replacement; the photo it replaces stays live until this is approved</span>'
                : p && p.review === 'new' ? '<span class="us-review-tag">new, so it is reviewed before buyers see it</span>'
                : ''}
              <span>${esc(s.hint)}</span>
              <div class="us-slot-btns">
                <button type="button" class="btn small" data-pick="${s.role}">${p ? 'replace' : 'choose a photo'}</button>
                ${p ? `<button class="ghost-btn" type="button" data-remove="${s.role}">remove</button>` : ''}
              </div>
              <input type="file" id="us-file-${s.role}" accept="image/jpeg,image/png,image/webp" hidden>
              <p class="us-slot-status" data-status="${s.role}" role="status"></p>
            </div>
          </div>`;
        }).join('')}
      </div>${quickStart ? `<div class="fld"><label for="us-quick-title">Title <span class="opt">optional for now</span></label>
        <input id="us-quick-title" maxlength="140" value="${esc(state.fields.title)}" placeholder="Give this piece a name"></div>
        <div class="fld"><label for="us-quick-price">Price (USD)</label>
        <input id="us-quick-price" type="number" inputmode="decimal" min="0.01" step="0.01" value="${esc(state.fields.price)}" placeholder="250.00" required></div>
        <label class="us-confirm"><input type="checkbox" id="us-quick-ai" ${state.fields.aiConfirm ? 'checked' : ''}>
          <span>I confirm this is my own work and is not primarily generated using generative AI.</span></label>
        <p class="us-fine">Public when you publish. Purchases open after you add size and shipping details and connect payouts. JPEG, PNG or WebP, up to 30 MB.</p>` : ''}`;

    for (const s of slots) {
      $('us-body').querySelector(`[data-pick="${s.role}"]`).addEventListener('click', () => {
        if (!state.busy) $(`us-file-${s.role}`).click();
      });
      $(`us-file-${s.role}`).addEventListener('change', (e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (f) addPhoto(s.role, f);
      });
    }
    $('us-body').querySelectorAll('[data-remove]').forEach((b) => {
      b.addEventListener('click', () => removePhoto(b.dataset.remove));
    });
    // Whole-slot drag and drop, which the old wizard never had.
    $('us-body').querySelectorAll('.us-slot').forEach((el) => {
      el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drop'); });
      el.addEventListener('dragleave', () => el.classList.remove('drop'));
      el.addEventListener('drop', (e) => {
        e.preventDefault();
        el.classList.remove('drop');
        const f = e.dataTransfer?.files?.[0];
        if (f) addPhoto(el.dataset.role, f);
      });
    });
  }

  function status(role, msg) {
    const el = $('us-body').querySelector(`[data-status="${role}"]`);
    if (el) el.textContent = msg || '';
  }

  async function addPhoto(role, file) {
    if (state.busy) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      return setError('JPEG, PNG or WebP only');
    }
    if (!file.size || file.size > 30 * 1024 * 1024) return setError('Choose an image under 30 MB.');
    if (visiblePhotos().length >= MAX_PHOTOS && !photoFor(role)) {
      return setError(`${MAX_PHOTOS} photos is the maximum`);
    }
    setError('');
    setBusy(true);
    try {
      status(role, 'reading…');
      const img = await loadImage(file);
      status(role, 'preparing…');
      const disp = await variant(img, DISPLAY_EDGE, 0.9, null);
      const thumb = await variant(img, THUMB_EDGE, 0.82, null);
      status(role, 'uploading…');
      // The original goes up untouched so the archival master is never lost.
      // Everything else is derived and can be regenerated.
      const origKey = await putMedia(file, 'orig', img.naturalWidth, img.naturalHeight);
      const key = await putMedia(disp.blob, 'display', disp.w, disp.h);
      const thumbKey = await putMedia(thumb.blob, 'thumb', thumb.w, thumb.h);

      const existing = photoFor(role);
      const claim = replacementClaim(existing, { published });
      const replaces = claim.replaces;
      if (existing) {
        if (claim.supersede) {
          // REPLACING a photograph buyers can see. The old one is not removed:
          // it stays public, and stays in what this session sends back, until
          // the new one has been approved. Dropping it here is what used to
          // leave a live listing with nothing on it for the length of a review.
          existing.superseded = true;
        } else {
          // A draft photo, or a replacement being withdrawn before anyone saw
          // it. Its claim, if it had one, has already been inherited above.
          state.photos = state.photos.filter((x) => x !== existing);
          await dropPhoto(existing);
        }
      }
      state.photos.push({
        key, thumbKey, origKey, role, crop: null, uploaded: true,
        persisted: false, replaces, superseded: false,
        // A photograph on a live listing is only seen by buyers once it has
        // been reviewed. Shown here so the artist knows that before they add it.
        review: published ? 'new' : 'approved',
        url: `/api/media/${key}`, thumbUrl: `/api/media/${thumbKey}`,
        naturalW: img.naturalWidth, naturalH: img.naturalHeight,
      });
      if (quickStart) { state.fields.aiConfirm = false; state.aiConfirmFresh = false; }
      markDirty();
      renderPhotos();
    } catch (err) {
      status(role, '');
      setError(err.message || 'that upload failed');
    } finally {
      setBusy(false);
    }
  }

  // Only ever deletes objects THIS session uploaded and then abandoned. A photo
  // already attached to the listing is left alone: on a live listing it is what
  // buyers can see, and removing it here would break the page the moment the
  // artist changed their mind and closed without saving. /api/listings deletes
  // what a save actually detaches, after that save has committed.
  async function dropPhoto(p) {
    if (p.persisted) return;
    for (const k of [p.key, p.thumbKey, p.origKey]) {
      if (k) await fetch(`/api/media?key=${encodeURIComponent(k)}`, { method: 'DELETE' }).catch(() => {});
    }
  }

  async function removePhoto(role) {
    const p = photoFor(role);
    if (!p) return;
    // Taking back a replacement puts the photograph it was standing in for
    // back on screen, rather than leaving the slot empty over a picture that
    // is still the public one.
    if (p.replaces) {
      const predecessor = state.photos.find((x) => x.superseded && identityOf(x) === p.replaces);
      if (predecessor) predecessor.superseded = false;
    } else if (published && p.review === 'approved' && approvedPhotos().length <= 1) {
      // The server refuses this too. Saying so here means the artist finds out
      // while they can still change their mind, rather than at save time.
      return setError('a live listing needs at least one approved photograph; '
        + 'replace this one instead of removing it');
    }
    state.photos = state.photos.filter((x) => x !== p);
    markDirty();
    renderPhotos();
    await dropPhoto(p);
  }

  /* ---------------------------------------------------------- step 2: crop -- */
  // Drag the handles so the frame sits exactly on the artwork's edges. The crop
  // is stored normalized and re-applied to the ORIGINAL, so nothing is lost.
  let cropRect = null;
  let cropOnOriginal = true;   // is the rectangle measured against the original?
  const NUDGE = { x: 0.04, y: 0.04, w: 0.92, h: 0.92 };
  const WHOLE = { x: 0, y: 0, w: 1, h: 1 };

  function renderCrop() {
    const front = photoFor('front');
    if (!front) {
      $('us-body').innerHTML = `<p class="us-lede">Add the main photograph first.</p>`;
      return;
    }
    // THE IMAGE SHOWN HERE MUST BE THE ONE THE RECTANGLE IS MEASURED AGAINST.
    // It used to show `front.url`, the display copy — which, once a crop had
    // been applied and the draft saved, is ALREADY CROPPED. Reopening a draft
    // then drew the stored rectangle (measured against the original) over the
    // cropped copy, so the frame appeared to be biting into a picture that was
    // already trimmed. The obvious response is to drag it back out to the full
    // frame, and that reads as crop = the whole original: the piece went live
    // uncropped, undoing work the artist had already done and thought was kept.
    // The original is the fixed reference the stored crop belongs to, so it is
    // what gets shown.
    cropOnOriginal = !!front.origKey;
    cropRect = cropOnOriginal
      ? (front.crop || NUDGE)
      // A photo from before originals were kept (pre-v11) has only the display
      // copy, and if it carries a crop that copy IS the crop. There is no
      // uncropped image left to show, so the frame starts around all of what
      // can be seen and any new rectangle applies to that.
      : (front.crop ? { ...WHOLE } : NUDGE);
    const cropSrc = cropOnOriginal ? `/api/media/${front.origKey}` : front.url;
    $('us-body').innerHTML = `
      <p class="us-lede">Drag the corners so the frame sits exactly on the edges of the
        artwork. This is the crop buyers see, and it keeps the gallery tidy.
        ${front.crop ? '<em>Your saved crop is shown on the full photograph.</em>' : ''}</p>
      <div class="us-crop-wrap"><div class="us-crop" id="us-crop">
        <img src="${esc(cropSrc)}" alt="" id="us-crop-img" draggable="false">
        <div class="us-crop-box" id="us-crop-box">
          ${['nw', 'ne', 'se', 'sw'].map((c) => `<span class="us-h ${c}" data-h="${c}"></span>`).join('')}
        </div>
      </div></div>
      <div class="us-crop-actions">
        <button class="ghost-btn" type="button" id="us-crop-reset">reset</button>
        <button class="ghost-btn" type="button" id="us-crop-full">use the whole photo</button>
      </div>`;

    const wrap = $('us-crop');
    const box = $('us-crop-box');
    const paint = () => {
      box.style.left = `${cropRect.x * 100}%`;
      box.style.top = `${cropRect.y * 100}%`;
      box.style.width = `${cropRect.w * 100}%`;
      box.style.height = `${cropRect.h * 100}%`;
    };
    paint();

    let drag = null;
    const pos = (e) => {
      const r = wrap.getBoundingClientRect();
      const t = e.touches?.[0] || e;
      return { x: (t.clientX - r.left) / r.width, y: (t.clientY - r.top) / r.height };
    };
    const start = (e, handle) => {
      e.preventDefault();
      drag = { handle, from: pos(e), rect: { ...cropRect } };
    };
    const move = (e) => {
      if (!drag) return;
      e.preventDefault();
      const p = pos(e);
      const dx = p.x - drag.from.x;
      const dy = p.y - drag.from.y;
      const r = { ...drag.rect };
      const MIN = 0.05;
      if (drag.handle === 'move') {
        r.x = Math.min(Math.max(0, r.x + dx), 1 - r.w);
        r.y = Math.min(Math.max(0, r.y + dy), 1 - r.h);
      } else {
        if (drag.handle.includes('w')) {
          const nx = Math.min(Math.max(0, r.x + dx), r.x + r.w - MIN);
          r.w += r.x - nx; r.x = nx;
        }
        if (drag.handle.includes('n')) {
          const ny = Math.min(Math.max(0, r.y + dy), r.y + r.h - MIN);
          r.h += r.y - ny; r.y = ny;
        }
        if (drag.handle.includes('e')) r.w = Math.min(1 - r.x, Math.max(MIN, r.w + dx));
        if (drag.handle.includes('s')) r.h = Math.min(1 - r.y, Math.max(MIN, r.h + dy));
      }
      cropRect = r;
      paint();
    };
    const end = () => { drag = null; };

    box.addEventListener('mousedown', (e) => start(e, e.target.dataset.h || 'move'));
    box.addEventListener('touchstart', (e) => start(e, e.target.dataset.h || 'move'), { passive: false });
    window.addEventListener('mousemove', move);
    window.addEventListener('touchmove', move, { passive: false });
    window.addEventListener('mouseup', end);
    window.addEventListener('touchend', end);
    root.addEventListener('remove', () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', end);
    });

    $('us-crop-reset').addEventListener('click', () => { cropRect = { ...NUDGE }; paint(); });
    $('us-crop-full').addEventListener('click', () => { cropRect = { ...WHOLE }; paint(); });
  }

  // Re-derive the display and thumb variants from the ORIGINAL through the crop,
  // so cropping never compounds JPEG loss from an already-resized copy.
  async function applyCrop() {
    const front = photoFor('front');
    if (!front || !cropRect) return;
    const whole = cropRect.x === 0 && cropRect.y === 0 && cropRect.w === 1 && cropRect.h === 1;
    const same = front.crop
      && Math.abs(front.crop.x - cropRect.x) < 1e-4 && Math.abs(front.crop.y - cropRect.y) < 1e-4
      && Math.abs(front.crop.w - cropRect.w) < 1e-4 && Math.abs(front.crop.h - cropRect.h) < 1e-4;
    if (same) return;
    if (whole && !front.crop) return;
    // A pre-v11 photo shown at its own full frame is being left alone. Its
    // stored crop describes an image nobody can produce again, so re-deriving
    // here would re-encode the same pixels for nothing and, worse, mint keys
    // that make an untouched photograph look like a new one.
    if (whole && !cropOnOriginal) return;

    const src = front.origKey ? `/api/media/${front.origKey}` : front.url;
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.crossOrigin = 'anonymous';
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('could not re-read the original'));
      i.src = src;
    });
    const disp = await variant(img, DISPLAY_EDGE, 0.9, cropRect);
    const thumb = await variant(img, THUMB_EDGE, 0.82, cropRect);
    front.key = await putMedia(disp.blob, 'display', disp.w, disp.h);
    front.thumbKey = await putMedia(thumb.blob, 'thumb', thumb.w, thumb.h);
    front.url = `/api/media/${front.key}`;
    front.thumbUrl = `/api/media/${front.thumbKey}`;
    front.crop = { ...cropRect };
    // The copies this replaces are NOT deleted here. On a live listing they are
    // what buyers are looking at right now, and a crop that is abandoned before
    // it is saved would otherwise leave the listing pointing at objects that no
    // longer exist. /api/listings deletes whatever the save detaches, once the
    // save has actually committed.
    markDirty();
  }

  /* ------------------------------------------------------- step 3: details -- */
  function renderDetails() {
    const f = state.fields;
    $('us-body').innerHTML = `
      <div class="us-grid">
        <label class="us-f wide"><span>Title</span>
          <input id="f-title" maxlength="140" value="${esc(f.title)}" placeholder="Untitled"></label>

        <label class="us-f"><span>Medium</span>
          ${selectOtherHtml({ id: 'f-medium', groups: MEDIUM_GROUPS, value: f.medium, placeholder: 'choose a medium' })}</label>

        <label class="us-f"><span>Surface</span>
          ${selectOtherHtml({ id: 'f-substrate', groups: SURFACE_GROUPS, value: f.substrate, placeholder: 'choose a surface' })}</label>

        <fieldset class="us-f wide us-dims">
          <span>Size in inches</span>
          <div class="us-dimrow">
            <input id="f-w" type="number" step="0.25" min="0" value="${esc(f.widthIn)}" placeholder="width">
            <em>&times;</em>
            <input id="f-h" type="number" step="0.25" min="0" value="${esc(f.heightIn)}" placeholder="height">
            <em>&times;</em>
            <input id="f-d" type="number" step="0.25" min="0" value="${esc(f.depthIn)}" placeholder="depth">
            <p class="us-conv" id="f-conv"></p>
          </div>
        </fieldset>

        <label class="us-f"><span>Year</span>
          <input id="f-year" maxlength="12" value="${esc(f.year)}" placeholder="2026"></label>

        <label class="us-f"><span>Price (USD)</span>
          <input id="f-price" type="number" min="0" step="1" value="${esc(f.price)}" placeholder="1200"></label>

        <label class="us-f"><span>Kind</span>
          <select id="f-worktype">
            ${['original', 'edition', 'print'].map((v) =>
              `<option value="${v}" ${f.workType === v ? 'selected' : ''}>${v}</option>`).join('')}
          </select></label>

        <label class="us-f"><span>Framing</span>
          <select id="f-framed">
            ${[['unframed', 'unframed'], ['framed', 'framed'], ['framing_optional', 'framing optional']]
              .map(([v, t]) => `<option value="${v}" ${f.framed === v ? 'selected' : ''}>${t}</option>`).join('')}
          </select></label>

        <label class="us-f"><span>Signed</span>
          <select id="f-signed">
            ${[['', 'not specified'], ['front', 'front'], ['back', 'back'],
               ['both', 'both'], ['unsigned', 'unsigned']]
              .map(([v, t]) => `<option value="${v}" ${f.signed === v ? 'selected' : ''}>${t}</option>`).join('')}
          </select></label>

        <label class="us-f wide"><span>Ships from</span>
          ${locationHtml({ id: 'f-shipfrom', value: f.shipFrom, extraCities: homeCities })}</label>
        <p class="us-hint">When a piece sells, ship it insured for the sale price, with tracking.
          Insurance protects you: damage in transit becomes the carrier's claim, and the buyer
          is refunded from the held payment either way.</p>

        <label class="us-f wide"><span>Tags</span>
          <input id="f-tags" maxlength="400" value="${esc(f.tags)}"
            placeholder="quiet, figurative, north light, blue, small">
          <p class="us-taghint" id="f-taghint"></p>
          <div class="us-tagchips" id="f-tagchips"></div></label>

        <label class="us-f wide"><span>Description</span>
          <textarea id="f-desc" rows="4" maxlength="2000"
            placeholder="What it is, how it was made, what you were after.">${esc(f.description)}</textarea></label>
      </div>`;

    const conv = () => {
      const w = Number($('f-w').value) || 0;
      const h = Number($('f-h').value) || 0;
      const d = Number($('f-d').value) || 0;
      $('f-conv').textContent = (w && h)
        ? `${round2(inToCm(w))} × ${round2(inToCm(h))}${d ? ` × ${round2(inToCm(d))}` : ''} cm`
        : '';
    };
    ['f-w', 'f-h', 'f-d'].forEach((id) => $(id).addEventListener('input', conv));
    conv();
    wireSelectOther('f-medium');
    wireSelectOther('f-substrate');
    wireLocation('f-shipfrom');

    const tags = $('f-tags');
    const paintTags = () => {
      const list = parseTags(tags.value);
      $('f-taghint').textContent = tagHint(list.length);
      $('f-taghint').classList.toggle('thin', list.length >= 5);
      $('f-tagchips').replaceChildren(...list.map((t) => {
        const chip = document.createElement('i');
        chip.textContent = t;
        return chip;
      }));
    };
    tags.addEventListener('input', paintTags);
    paintTags();
  }

  function readDetails() {
    const f = state.fields;
    f.title = $('f-title').value.trim();
    f.medium = readSelectOther('f-medium');
    f.substrate = readSelectOther('f-substrate');
    f.widthIn = $('f-w').value;
    f.heightIn = $('f-h').value;
    f.depthIn = $('f-d').value;
    f.year = $('f-year').value.trim();
    f.price = $('f-price').value;
    f.workType = $('f-worktype').value;
    f.framed = $('f-framed').value;
    f.signed = $('f-signed').value;
    f.shipFrom = readLocation('f-shipfrom');
    f.tags = $('f-tags').value;
    f.description = $('f-desc').value.trim();
  }

  /* -------------------------------------------------------- step 4: review -- */
  // Every shot the artist uploaded, in slot order, so the review step shows the
  // whole submission rather than just the front. Labelled, because "which one
  // did I put in the detail slot" is exactly what you check before submitting.
  function reviewShots() {
    const seen = new Set();
    const inOrder = SLOTS.map((sl) => {
      const p = photoFor(sl.role);   // superseded photographs are not shown
      if (!p) return null;
      seen.add(p);
      // caption is the short role ("angle"), full slot name is the tooltip: the
      // strip is 3.4rem wide and "From an angle" truncates to nothing useful
      return { photo: p, label: sl.role, title: sl.label };
    }).filter(Boolean);
    for (const p of visiblePhotos()) {
      if (!seen.has(p)) inOrder.push({ photo: p, label: p.role || 'extra', title: p.role || 'extra' });
    }
    return inOrder;
  }

  // What pressing save is about to do, in the artist's terms. The distinction
  // that matters to them is not "which fields changed" but whether their piece
  // stays visible, so that is what this says.
  function editSummary() {
    const fresh = state.photos.filter((p) => !p.persisted).length;
    const waiting = state.photos.filter((p) => p.review === 'pending').length;
    const replacing = state.photos.filter((p) => p.replaces).length;
    if (!fresh && !waiting) {
      return 'Your listing stays live and these changes take effect straight away, '
        + 'the crop included.';
    }
    const n = fresh + waiting;
    const noun = n === 1 ? 'The new photograph is' : `The ${n} new photographs are`;
    const swap = replacing
      ? (replacing === 1
        ? ' The photograph it replaces stays on the listing until then, and comes off only once the new one is approved.'
        : ' The photographs they replace stay on the listing until then, and come off only once the new ones are approved.')
      : ' Buyers keep seeing the ones already approved until then.';
    return 'Your listing stays live and keeps its comments and saves. '
      + `${noun} reviewed before appearing.${swap} Everything else takes effect straight away.`;
  }

  function renderReview() {
    const f = state.fields;
    const shots = reviewShots();
    const dims = (f.widthIn && f.heightIn)
      ? `${f.widthIn} × ${f.heightIn}${f.depthIn ? ` × ${f.depthIn}` : ''} in`
      : '<em>size missing</em>';
    $('us-body').innerHTML = `
      <div class="us-review">
        <div class="us-review-img">
          ${shots.length ? `<img id="us-rv-main" src="${esc(shots[0].photo.url)}" alt="">`
        : '<p><em>no photograph</em></p>'}
          ${shots.length > 1 ? `<div class="us-rv-strip">${shots.map((s2, i) => `
            <button type="button" class="us-rv-thumb${i === 0 ? ' on' : ''}" data-i="${i}"
              title="${esc(s2.title)}">
              <img src="${esc(s2.photo.url)}" alt="${esc(s2.title)}"><span>${esc(s2.label)}</span>
            </button>`).join('')}</div>` : ''}
          <p class="us-review-count">${shots.length} photo${shots.length === 1 ? '' : 's'}</p>
        </div>
        <dl class="us-review-meta">
          <dt>Title</dt><dd>${f.title ? esc(f.title) : '<em>untitled</em>'}</dd>
          <dt>Medium</dt><dd>${esc([f.medium, f.substrate].filter(Boolean).join(' on ')) || '<em>—</em>'}</dd>
          <dt>Size</dt><dd>${dims}</dd>
          <dt>Year</dt><dd>${esc(f.year) || '<em>—</em>'}</dd>
          <dt>Price</dt><dd>${f.price ? `$${esc(f.price)}` : '<em>—</em>'}</dd>
          <dt>Tags</dt><dd>${(() => {
    const list = parseTags(f.tags);
    if (!list.length) return '<em>none yet, and they are how buyers find you</em>';
    return `<span class="us-tagchips inline">${list.map((t) => `<i>${esc(t)}</i>`).join('')}</span>`
      + (list.length < 5 ? '<em class="us-tagthin">a few more would widen who sees this</em>' : '');
  })()}</dd>
        </dl>
      </div>
      <label class="us-confirm">
        <input type="checkbox" id="f-ai" ${f.aiConfirm ? 'checked' : ''}>
        <span>I confirm this is my own work and is not primarily generated using
          generative AI.</span>
      </label>
      <p class="us-fine">${published ? editSummary() : `Submitting sends this to Ajiwai for review. Approved work appears
        in Explore; it becomes purchasable once your payout details are set up.`} As set
        out in the Terms, Ajiwai may use your images to improve its art-matching models.</p>`;
    $('f-ai').addEventListener('change', (e) => {
      state.fields.aiConfirm = e.target.checked;
      state.aiConfirmFresh = e.target.checked;
    });
    $('us-body').querySelectorAll('.us-rv-thumb').forEach((b) => {
      b.addEventListener('click', () => {
        $('us-rv-main').src = shots[Number(b.dataset.i)].photo.url;
        $('us-body').querySelectorAll('.us-rv-thumb').forEach((o) => o.classList.toggle('on', o === b));
      });
    });
  }

  /* -------------------------------------------------------------- save/nav -- */
  function payload() {
    const f = state.fields;
    return {
      action: 'save',
      id: state.id,
      aiConfirmFresh: state.aiConfirmFresh,
      fields: {
        title: f.title, description: f.description, year: f.year,
        workType: f.workType, medium: f.medium, substrate: f.substrate,
        widthCm: f.widthIn ? inToCm(f.widthIn) : null,
        heightCm: f.heightIn ? inToCm(f.heightIn) : null,
        depthCm: f.depthIn ? inToCm(f.depthIn) : null,
        unitPref: 'in',
        signed: f.signed, framed: f.framed,
        price: f.price, shipFrom: f.shipFrom,
        tags: parseTags(f.tags),
        aiConfirm: f.aiConfirm,
      },
      // EVERY photo, superseded ones included. A photograph left out of this
      // list is a photograph the artist is removing, and the approved one that
      // a replacement is waiting to take over from is not being removed: it is
      // still what buyers see.
      photos: state.photos.map((p) => ({
        key: p.key, thumbKey: p.thumbKey, origKey: p.origKey,
        role: p.role, crop: p.crop ? JSON.stringify(p.crop) : '',
        replaces: p.replaces || '',
      })),
    };
  }

  async function save(opts = {}) {
    const body = payload();
    // Autosaving a LIVE listing sends the words and not the pictures. The
    // photographs of a published piece change only through the deliberate act
    // of finishing this flow, because adding one needs the originality tick and
    // sends it for review; a background save must not do that on its own.
    if (opts.photos === false) delete body.photos;
    const r = await fetch('/api/listings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'could not save');
    state.id = d.listing?.id || state.id;
    lastSaved = d.listing || lastSaved;
    return d.listing;
  }

  /* ------------------------------------------------------------- autosave -- */
  // Three ways work reaches the server now: leaving a step (as before), a
  // pause in typing, and pressing save. All three go through persist(), so
  // "what gets sent" is decided once.
  let autoTimer = null;
  let lastSaved = listing;
  // Revision-stamped and serialised: see js/save-queue.js for why a save that
  // simply awaited its own reply could mark newer typing as saved.
  const queue = createSaveQueue({
    save: async () => {
      captureStep();
      // Photos ARE included for a live listing when the only change to them is
      // a re-crop: that is the case the artist expects to take effect at once,
      // and holding it back until Review would mean cropping, closing, and
      // finding the old framing still there. They are held back only when there
      // is a NEW photograph in the set, because that one needs the tick.
      const l = await save({ photos: !hasUnsentPhoto() });
      state.savedAt = Date.now();
      return l;
    },
    // onState only ever fires from markDirty() or flush(), both of which run
    // after this constant is bound, so reading `queue` here is safe.
    onState: (kind, error) => {
      state.dirty = queue.dirty;
      if (kind === 'failed') saveState('failed', error?.message);
      else saveState(kind);
    },
  });

  // Never mint an empty draft. Opening the studio and closing it again should
  // leave nothing behind; the row appears once there is something in it.
  function canPersist() {
    return !!state.id || state.photos.length > 0 || !!state.fields.title.trim();
  }

  function markDirty() {
    queue.markDirty();
    state.dirty = true;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => { autosave(); }, 2500);
  }

  // Reads whatever the current step holds into state. Steps that are pure
  // navigation have nothing to give back.
  function captureStep() {
    if (quickStart && $('us-quick-title')) {
      state.fields.title = $('us-quick-title').value;
      state.fields.price = $('us-quick-price').value;
      state.fields.aiConfirm = $('us-quick-ai').checked;
      state.aiConfirmFresh = $('us-quick-ai').checked;
    }
    if (state.step === 2 && $('f-title')) readDetails();
  }

  // A photograph this session uploaded and has not yet committed to the listing.
  // Only meaningful for a published piece, where adding one needs the tick and
  // sends it for review.
  const hasUnsentPhoto = () => published && state.photos.some((p) => !p.persisted);

  // persist() is now just "flush the queue and keep the local mirror honest".
  // The serialisation rules live in js/save-queue.js so they can be tested
  // without a browser.
  async function persist() {
    const result = await queue.flush();
    state.dirty = queue.dirty;
    return result;
  }

  async function autosave() {
    if (quickPublishPending || !queue.dirty || queue.saving || state.busy || !canPersist()) return;
    try { await persist(); } catch { /* onState('failed') has already said so */ }
  }

  function saveState(kind, detail) {
    const el = $('us-savestate');
    if (!el) return;
    el.classList.toggle('bad', kind === 'failed');
    el.textContent = {
      saving: 'saving…',
      saved: published ? 'changes saved' : 'draft saved',
      unsaved: 'unsaved changes',
      failed: `not saved: ${detail || 'try again'}`,
    }[kind] || '';
  }

  // Any typing anywhere in the dialog counts. One delegated listener rather
  // than one per field, so a field added later cannot be forgotten and start
  // silently dropping what is typed into it.
  $('us-body').addEventListener('input', () => { captureStep(); markDirty(); });
  $('us-body').addEventListener('change', () => { captureStep(); markDirty(); });

  $('us-save').addEventListener('click', async () => {
    if (state.busy || queue.saving) return;
    captureStep();
    if (!canPersist()) return setError('add a photograph or a title first');
    setBusy(true);
    saveState('saving');
    try {
      await persist();
      setError('');
      if (lastSaved) onSaved(lastSaved);
    } catch (err) {
      setError(err.message || 'could not save');
      saveState('failed', err.message);
    } finally {
      setBusy(false);
    }
  });

  $('us-back').addEventListener('click', () => {
    if (state.busy) return;
    if (state.step === 0) return requestClose();
    // Going back used to discard the step being left: only "next" ever read the
    // form. Read first, then move.
    captureStep();
    state.step -= 1;
    render();
  });

  $('us-next').addEventListener('click', async () => {
    if (state.busy) return;
    if (quickStart) {
      if (!photoFor('front')) return setError('Choose a photo of your artwork first, or skip for now.');
      captureStep();
      const price = Number(state.fields.price);
      if (!Number.isFinite(price) || Math.round(price * 100) <= 0 || !Number.isSafeInteger(Math.round(price * 100))) {
        return setError('Add a price greater than zero in USD.', 'us-quick-price');
      }
      if (!state.fields.aiConfirm) return setError('Please confirm this is your own, human-made work.', 'us-quick-ai');
      clearTimeout(autoTimer);
      setBusy(true);
      freezeBody(true);
      setError('');
      $('us-next').textContent = 'publishing…';
      try {
        let studio;
        await queue.exclusive(async () => {
          if (!quickPublishPending) {
            state.fields.title = state.fields.title.trim() || 'Untitled';
            await save();
          }
          quickPublishPending = true;
          const r = await fetch('/api/listings', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'publish_first', id: state.id }) });
          const d = await r.json();
          if (!r.ok) {
            if (r.status < 500) quickPublishPending = false;
            throw new Error(d.error || 'Could not publish. Please try again.');
          }
          lastSaved = d.listing;
          studio = d.studio;
          quickPublishPending = false;
        });
        onSaved(lastSaved);
        recordOnboardingEvent('First artwork published');
        root.classList.add('us-gallery-reveal');
        $('us-title').textContent = 'Your current storefront';
        $('us-body').innerHTML = `<div class="us-first-saved">
          <p class="us-gallery-begun">Your gallery has begun.</p>
          <p>Your artwork is public. This is how it hangs in your gallery.</p>
          <div id="us-storefront-preview"></div>
          <p>Make it your own with a wall colour, a banner and a different frame.</p>
          <button type="button" class="btn solid" id="us-first-customize">make it yours</button>
          <div class="us-first-secondary"><button type="button" class="ghost-btn" id="us-first-share"><span class="share-label" aria-live="polite">share my gallery</span></button>
          <button type="button" class="ghost-btn" id="us-first-skip">do this later</button></div>
          <p class="us-fine"><strong>Enable purchases:</strong> add size, shipping details and payouts in Studio. Extra photos and artist details are optional ways to help people discover your work. The frame is for display, not included with the artwork.</p>
          <p class="us-fine">Need a hand? Click Beta beside the logo to send feedback.</p>
        </div>`;
        renderStorefrontPreview($('us-storefront-preview'), lastSaved, studio);
        root.querySelector('.us-foot').hidden = true;
        $('us-first-customize').addEventListener('click', () => { close(); onCustomize(); });
        $('us-first-share').addEventListener('click', () => onShare(lastSaved, $('us-first-share')));
        $('us-first-skip').addEventListener('click', close);
        $('us-first-customize').focus();
      } catch (err) { recordOnboardingEvent('Publication needs retry'); setError(quickPublishPending
        ? 'Could not confirm publication. Your work is saved; press retry to check the same piece, or find it in Studio.'
        : err.message || 'Could not publish your piece. Try again.'); }
      finally {
        setBusy(false);
        freezeBody(quickPublishPending);
        $('us-next').textContent = quickPublishPending ? 'retry publication' : 'publish my piece';
      }
      return;
    }
    if (state.step === 0) {
      const missing = SLOTS.filter((sl) => sl.required && (!published || sl.role === 'front') && !photoFor(sl.role));
      if (missing.length) {
        return setError(missing.length === SLOTS.filter((x) => x.required).length
          ? 'add the two required photographs to continue'
          : `still needed: ${missing.map((m) => m.label.toLowerCase()).join(' and ')}`);
      }
    }
    captureStep();

    setBusy(true);
    const label = $('us-next').textContent;
    try {
      if (state.step === 1) {
        $('us-next').textContent = 'applying crop…';
        await applyCrop();
      }
      if (state.step === STEPS.length - 1) {
        if (!state.fields.aiConfirm) throw new Error('please confirm this is your own work');
        if (!state.fields.title) throw new Error('a title is required');
        if (!state.fields.widthIn || !state.fields.heightIn) throw new Error('width and height are required');
        if (!state.fields.price) throw new Error('a price is required');
        // Both finishing paths go through the queue's exclusive lane. They are
        // the only saves that carry photographs, and they used to call save()
        // straight past the queue: pressing Finish while a background autosave
        // was still in the air put two writes to the same listing on the wire
        // with no guaranteed order, and the deliberate one could land first and
        // be overwritten by the autosave's older, photo-less payload.
        clearTimeout(autoTimer);          // nothing new may be scheduled behind it
        // A live listing is not resubmitted. It stays live and stays buyable:
        // the edit lands, and any photograph it introduced waits for review on
        // its own (see db/migrations/schema_v40.sql).
        $('us-next').textContent = published ? 'saving…' : 'submitting…';
        const outcome = await runFinish({
          published,
          queue,
          save: () => save(),                 // photos included: the deliberate act
          // Save and submit are one act, so they share the lane: an autosave
          // landing between them would be a write to a listing that is already
          // being handed to moderation.
          submit: async (listing) => {
            const r = await fetch('/api/listings', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'submit', id: state.id }),
            });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.error || (d.missing ? `still needed: ${d.missing.join(', ')}` : 'could not submit'));
            return d.listing || listing;
          },
          freeze: freezeBody,
          close,
          onSaved,
          fallback: lastSaved,
          onStillDirty: () => setError('one more change arrived while that was saving; '
            + 'press save again to send it'),
        });
        state.dirty = queue.dirty;
        if (!outcome.closed) $('us-next').textContent = label;
        return;
      }
      // Persist at every step so a closed tab never loses work.
      if (state.step >= 1 && canPersist()) await persist();
      state.step += 1;
      render();
    } catch (err) {
      setError(err.message || 'something went wrong');
      $('us-next').textContent = label;
    } finally {
      setBusy(false);
    }
  });

  render();
  root.querySelector('[data-pick], .us-close')?.focus();
  return { close };
}
