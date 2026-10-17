import { TASTE_EXAMPLE } from './invitation-taste-data.js?v=1';
export { TASTE_EXAMPLE };
export const ROOM_ILLUSTRATION_NOTE = 'Illustrated before-and-after, not a live recommendation or a listing for sale.';

export function invitationShowcaseKind(search) {
  const query = new URLSearchParams(search), step = query.get('invitation');
  if (query.get('tab') === 'match' && ['match', 'match-analysis', 'match-results'].includes(step)) return 'room';
  if (query.get('tab') === 'taste' && ['taste', 'taste-room'].includes(step)) return 'taste';
  if (query.get('tab') === 'artist' && query.get('artist') === 'demo-vangogh'
    && ['storefront', 'ready'].includes(step)) return 'storefront';
  return null;
}

// Reuse the homepage's credited empty room and aligned artwork overlay. This
// is an illustration, never a live analysis, upload or saved working room.
export function createInvitationShowcase({ getAccount, openStorefront } = {}) {
  let root = null, notes = null, kind = null, hiddenChildren = [], ready = Promise.resolve();
  let controller = null, generation = 0, tasteStep = null, choiceTimer = null;
  let choiceMotion = null, finishChoice = null;
  function cancelChoice() {
    clearTimeout(choiceTimer); choiceTimer = null; finishChoice = null;
    choiceMotion?.removeEventListener('change', reduceChoiceMotion); choiceMotion = null;
  }
  function reduceChoiceMotion() { if (choiceMotion?.matches) finishChoice?.(); }
  function eligible() {
    if (getAccount?.() && !getAccount().demo) return false;
    try { return !!sessionStorage.getItem('ajw_invite') && !!invitationShowcaseKind(location.search); }
    catch { return false; }
  }
  function clear() {
    generation++; controller?.abort(); controller = null;
    cancelChoice(); tasteStep = null;
    // The shared guide must survive removing an example or repainting a room.
    const guide = document.getElementById('invite-introduction');
    if (guide) document.body.append(guide);
    root?.remove(); root = null;
    notes?.remove(); notes = null;
    document.body.classList.remove('invitation-showcase', 'invitation-gallery', 'invitation-taste');
    document.getElementById('match-view').classList.remove('ii-room-preview');
    document.getElementById('taste-view').classList.remove('ii-taste-preview');
    hiddenChildren.forEach(([el, hidden]) => { el.hidden = hidden; }); hiddenChildren = [];
    kind = null;
  }
  function image(src, alt, className = '') {
    const img = document.createElement('img'); img.alt = alt; img.className = className;
    img.decoding = 'async'; img.src = src;
    return img;
  }
  async function mountRoom(current) {
    const host = document.getElementById('match-view');
    host.classList.add('ii-room-preview');
    hiddenChildren = [...host.children].map((el) => [el, el.hidden]);
    hiddenChildren.forEach(([el]) => { el.hidden = true; });
    host.append(root);
    const scene = root;
    scene.innerHTML = `<div class="ii-scene-heading">Match My Room</div>
      <div class="ii-room-photo">
        <div class="ii-room-image"></div><div class="ii-hung-art"></div>
        <div class="ii-wall-space"><span class="ii-space-label">≈ 75 × 105 cm</span></div>
        <div class="ii-analysis" aria-hidden="true"><span>Analysing your space</span><div class="ii-palette"></div><small>colour · composition · scale</small><i class="ii-loading-line"></i></div>
      </div>
      <p class="ii-image-error" role="status" hidden>The room example could not load. You can keep touring or create your account below.</p>
      <ol class="ii-room-steps" aria-label="Room example stages"><li>Measure</li><li>Analyse</li><li>Find art</li></ol>`;
    notes = document.createElement('footer'); notes.className = 'ii-room-notes ii-room-footnotes';
    notes.innerHTML = `<p class="ii-example-note"></p><p class="ii-credit"></p>`;
    // Keep the clarification and source in the page footer, below the first
    // screen, rather than attached to the floating signup guidance.
    const credit = notes.querySelector('.ii-credit');
    credit.textContent = 'Room photograph credit is loading.';
    controller = new AbortController();
    const abort = controller;
    const timeout = setTimeout(() => abort.abort(), 5000);
    try {
      const response = await fetch('/hero/hero-data.json', { signal: abort.signal });
      if (!response.ok) throw new Error('Room unavailable');
      const room = (await response.json()).rooms.find((item) => item.id === 'img5');
      if (!room) throw new Error('Room unavailable');
      if (current !== generation) return;
      const base = image('/hero/assets/' + room.empty, 'Homepage living room with a yellow sofa and an empty wall', 'ii-room-base');
      const overlay = image('/hero/assets/' + room.overlays[0].img, 'Artwork revealed above the sofa');
      scene.querySelector('.ii-room-image').append(base);
      const slot = scene.querySelector('.ii-hung-art'); slot.append(overlay);
      for (const [el, rect] of [[slot, room.overlays[0].rect], [scene.querySelector('.ii-wall-space'), room.rects[0]]]) {
        ['left', 'top', 'width', 'height'].forEach((property, i) => { el.style[property] = `${rect[i] * 100}%`; });
      }
      for (const color of room.palette) {
        const swatch = document.createElement('i'); swatch.style.backgroundColor = color;
        scene.querySelector('.ii-palette').append(swatch);
      }
      credit.textContent = room.credit.full;
      // Decode the visible pair before starting the two-second example. A slow
      // or failed image has a bounded fallback and can never trap the visitor.
      await Promise.race([
        Promise.all([base.decode(), overlay.decode()]),
        new Promise((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error('Room unavailable')), { once: true })),
      ]);
    } catch {
      if (current === generation) {
        scene.querySelector('.ii-image-error').hidden = false;
        if (credit.textContent === 'Room photograph credit is loading.') credit.textContent = 'Room photograph credit is unavailable while the example is offline.';
      }
    } finally { clearTimeout(timeout); }
  }
  function placeGuide() {
    const guide = document.getElementById('invite-introduction');
    if (!guide) return;
    if (kind === 'storefront') {
      // Portal the fixed disclosure outside the dressed gallery: transformed
      // artwork wrappers must never become its scrolling containing block.
      document.body.append(guide);
    } else {
      document.querySelector('main').append(guide);
      if (notes) (kind === 'room' ? document.querySelector('main') : guide).append(notes);
    }
  }
  async function mountTaste(current, step, { choiceState = () => {} } = {}) {
    const host = document.getElementById('taste-view');
    host.classList.add('ii-taste-preview');
    hiddenChildren = [...host.children].map((el) => [el, el.hidden]);
    hiddenChildren.forEach(([el]) => { el.hidden = true; });
    host.append(root);
    const scene = root;
    const inSpace = step === 'taste-room';
    scene.dataset.state = 'loading'; scene.dataset.example = inSpace ? 'space' : 'art';
    // Choices are a local interaction, never a real taste vote or a claim that
    // this illustration has already trained a personalized recommendation.
    scene.innerHTML = `<div class="ii-scene-heading"><span>${inSpace ? 'Tastemaker: Part 2' : 'Tastemaker: Part 1'}</span></div>
      <div class="ii-taste-stage">
        <div class="ii-taste-pair" role="group" aria-label="${inSpace ? 'Choose the room you prefer' : 'Choose the artwork you prefer'}" aria-busy="true"></div>
      </div>
      <p class="ii-taste-status" role="status">Loading the two choices…</p>
      <p class="ii-image-error" role="status" hidden>The examples could not load. You can keep touring or create your account below.</p>`;
    notes = document.createElement('footer'); notes.className = 'ii-room-notes';
    notes.innerHTML = '<p class="ii-example-note">An interactive preview. Choices are not saved. Tastemaker is still being built.</p><p class="ii-credit"></p>';
    const credit = notes.querySelector('.ii-credit');
    credit.textContent = inSpace ? TASTE_EXAMPLE.roomCredit : TASTE_EXAMPLE.artCredit;
    controller = new AbortController();
    const abort = controller;
    const timeout = setTimeout(() => abort.abort(), 5000);
    try {
      const sources = inSpace ? TASTE_EXAMPLE.rooms : TASTE_EXAMPLE.art;
      if (current !== generation) return;
      const images = [], pair = scene.querySelector('.ii-taste-pair');
      for (const [i, source] of sources.entries()) {
        const description = source.alt;
        const choice = document.createElement('button'); choice.type = 'button';
        choice.className = 'ii-taste-choice'; choice.disabled = true;
        choice.setAttribute('aria-pressed', 'false');
        choice.setAttribute('aria-label', `Choose ${description.toLowerCase()}`);
        const frame = document.createElement('span');
        frame.className = inSpace ? 'ii-taste-space' : 'ii-taste-art';
        // Full photos share the same dimensions and composition. Never overlay
        // the Part 1 paintings or independently crop these bedroom variants.
        if (inSpace) frame.style.aspectRatio = `${source.width} / ${source.height}`;
        const piece = image(source.src, description, inSpace ? 'ii-taste-background' : '');
        piece.width = source.width; piece.height = source.height;
        frame.append(piece); images.push(piece);
        const caption = document.createElement('span'); caption.className = 'ii-taste-choice-label';
        caption.textContent = i ? 'B' : 'A';
        choice.append(frame, caption); pair.append(choice);
        choice.addEventListener('click', () => {
          if (current !== generation || scene.dataset.state !== 'ready') return;
          scene.dataset.state = 'choosing';
          pair.querySelectorAll('button').forEach(button => { button.disabled = true; });
          choice.setAttribute('aria-pressed', 'true'); caption.textContent = 'your choice';
          choiceState('choosing');
          // The latch is synchronous. A second tap cannot vote or advance again.
          // Back, skip and dismissal cancel this bounded, presentational timer.
          finishChoice = () => {
            if (current !== generation) return;
            cancelChoice();
            scene.dataset.state = 'complete';
            scene.querySelector('.ii-taste-status').textContent = '';
            if (inSpace) {
              pair.querySelectorAll('.ii-taste-choice').forEach(button => { button.hidden = button !== choice; });
              const actionSlot = document.createElement('div'); actionSlot.className = 'ii-taste-action';
              pair.append(actionSlot);
              // The guide moves its existing Next button here, preserving the
              // canonical navigation handler, focus and signup/back controls.
              choiceState('complete', { actionSlot });
            } else { pair.hidden = true; choiceState('complete'); }
          };
          choiceMotion = matchMedia('(prefers-reduced-motion: reduce)');
          choiceMotion.addEventListener('change', reduceChoiceMotion);
          choiceTimer = setTimeout(finishChoice, choiceMotion.matches ? 180 : inSpace && i === 0 ? 300 : 850);
        });
      }
      await Promise.race([
        Promise.all(images.map(img => img.decode())),
        new Promise((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error('Examples unavailable')), { once: true })),
      ]);
      if (current !== generation) return;
      scene.dataset.state = 'ready'; pair.removeAttribute('aria-busy');
      pair.querySelectorAll('button').forEach(button => { button.disabled = false; });
      scene.querySelector('.ii-taste-status').textContent = '';
    } catch {
      if (current === generation) {
        scene.dataset.state = 'error';
        scene.querySelector('.ii-taste-pair').hidden = true;
        scene.querySelector('.ii-taste-status').textContent = '';
        scene.querySelector('.ii-image-error').hidden = false;
        choiceState('error');
      }
    } finally { clearTimeout(timeout); }
  }
  function prepare(step, interaction) {
    if (!eligible()) { clear(); return; }
    const nextKind = invitationShowcaseKind(location.search);
    if (kind && (kind !== nextKind || (kind === 'taste' && tasteStep !== step))) clear();
    if (!kind) {
      kind = nextKind;
      const current = ++generation;
      if (kind === 'room') {
        root = document.createElement('section'); root.id = 'ii-showcase';
        root.setAttribute('aria-label', 'Match My Room example'); root.className = 'ii-showcase-room';
        ready = mountRoom(current);
      } else if (kind === 'taste') {
        tasteStep = step;
        root = document.createElement('section'); root.id = 'ii-taste-showcase';
        root.setAttribute('aria-label', 'The two parts of Tastemaker');
        ready = mountTaste(current, step, interaction);
      } else {
        ready = Promise.resolve(openStorefront?.(() => current === generation
          && eligible() && invitationShowcaseKind(location.search) === 'storefront')).then(() => {
          if (current === generation && kind === 'storefront') placeGuide();
        });
      }
    }
    document.body.classList.toggle('invitation-showcase', kind === 'room' || kind === 'taste');
    document.body.classList.toggle('invitation-gallery', kind === 'storefront');
    document.body.classList.toggle('invitation-taste', kind === 'taste');
    placeGuide();
    if (kind === 'room') {
      const phase = step === 'match-analysis' ? 1 : step === 'match-results' ? 2 : 0;
      root.dataset.phase = String(phase);
      notes.querySelector('.ii-example-note').textContent = ROOM_ILLUSTRATION_NOTE;
      root.querySelectorAll('.ii-room-steps li').forEach((el, i) => {
        if (phase === i) el.setAttribute('aria-current', 'step'); else el.removeAttribute('aria-current');
      });
      // Analysis animates in place. Never take over the visitor's scroll.
    }
    return ready;
  }
  return { eligible, prepare, dismiss: clear };
}
