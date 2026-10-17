export const ROOM_ILLUSTRATION_NOTE = 'Illustrated before-and-after, not a live recommendation or a listing for sale.';

export function invitationShowcaseKind(search) {
  const query = new URLSearchParams(search), step = query.get('invitation');
  if (query.get('tab') === 'match' && ['match', 'match-analysis', 'match-results'].includes(step)) return 'room';
  if (query.get('tab') === 'artist' && query.get('artist') === 'demo-vangogh'
    && ['storefront', 'ready'].includes(step)) return 'storefront';
  return null;
}

// Reuse the homepage's credited empty room and aligned artwork overlay. This
// is an illustration, never a live analysis, upload or saved working room.
export function createInvitationShowcase({ getAccount, openStorefront } = {}) {
  let root = null, notes = null, kind = null, hiddenChildren = [], ready = Promise.resolve();
  let controller = null, generation = 0;
  function eligible() {
    if (getAccount?.() && !getAccount().demo) return false;
    try { return !!sessionStorage.getItem('ajw_invite') && !!invitationShowcaseKind(location.search); }
    catch { return false; }
  }
  function clear() {
    generation++; controller?.abort(); controller = null;
    // The shared guide must survive removing an example or repainting a room.
    const guide = document.getElementById('invite-introduction');
    if (guide) document.body.append(guide);
    root?.remove(); root = null;
    notes?.remove(); notes = null;
    document.body.classList.remove('invitation-showcase', 'invitation-gallery');
    document.getElementById('match-view').classList.remove('ii-room-preview');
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
    scene.innerHTML = `<div class="ii-scene-heading"><span>Match My Room</span><span>a homepage example</span></div>
      <div class="ii-room-photo">
        <div class="ii-room-image"></div><div class="ii-hung-art"></div>
        <div class="ii-wall-space"><span class="ii-space-label">≈ 75 × 105 cm</span></div>
        <div class="ii-analysis" aria-hidden="true"><span>Analysing your space</span><div class="ii-palette"></div><small>colour · composition · scale</small><i class="ii-loading-line"></i></div>
      </div>
      <p class="ii-image-error" role="status" hidden>The room example could not load. You can keep touring or create your account below.</p>
      <ol class="ii-room-steps" aria-label="Room example stages"><li>Measure</li><li>Analyse</li><li>Find art</li></ol>
      <p class="ii-criteria">Example criteria: size · budget · colour · mood</p>
      <div class="ii-result-set" hidden><p class="ii-selection" role="status">From empty wall to art in context.*</p></div>`;
    notes = document.createElement('footer'); notes.className = 'ii-room-notes';
    notes.innerHTML = `<p class="ii-example-note"></p><p class="ii-credit"></p>`;
    // Keep the clarification and source immediately below the white guide,
    // not among its primary signup actions. This node follows the room only.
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
      if (notes) guide.append(notes);
    }
  }
  function prepare(step) {
    if (!eligible()) { clear(); return; }
    const nextKind = invitationShowcaseKind(location.search);
    if (kind && kind !== nextKind) clear();
    if (!kind) {
      kind = nextKind;
      const current = ++generation;
      if (kind === 'room') {
        root = document.createElement('section'); root.id = 'ii-showcase';
        root.setAttribute('aria-label', 'Match My Room example'); root.className = 'ii-showcase-room';
        ready = mountRoom(current);
      } else {
        ready = Promise.resolve(openStorefront?.(() => current === generation
          && eligible() && invitationShowcaseKind(location.search) === 'storefront')).then(() => {
          if (current === generation && kind === 'storefront') placeGuide();
        });
      }
    }
    document.body.classList.toggle('invitation-showcase', kind === 'room');
    document.body.classList.toggle('invitation-gallery', kind === 'storefront');
    placeGuide();
    if (kind === 'room') {
      const phase = step === 'match-analysis' ? 1 : step === 'match-results' ? 2 : 0;
      root.dataset.phase = String(phase);
      root.querySelector('.ii-result-set').hidden = phase !== 2;
      notes.querySelector('.ii-example-note').textContent = `${phase === 2 ? '* ' : ''}${ROOM_ILLUSTRATION_NOTE}`;
      root.querySelectorAll('.ii-room-steps li').forEach((el, i) => {
        if (phase === i) el.setAttribute('aria-current', 'step'); else el.removeAttribute('aria-current');
      });
      // The phone's Next control is below the example. Bring the room back
      // into view so the automatic loading/reveal is actually seen.
      if (phase === 1) root.querySelector('.ii-room-photo').scrollIntoView({ block: 'start', behavior: 'instant' });
    }
    return ready;
  }
  return { eligible, prepare, dismiss: clear };
}
