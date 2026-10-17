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
  let root = null, kind = null, hiddenChildren = [], ready = Promise.resolve();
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
      <p class="ii-image-error" role="status" hidden>The room example could not load. You can keep touring or <a href="/app?tab=match">try Match My Room</a>.</p>
      <ol class="ii-room-steps" aria-label="Room example stages"><li>Measure</li><li>Analyse</li><li>Find art</li></ol>
      <p class="ii-criteria">Example criteria: size · budget · colour · mood</p>
      <div class="ii-result-set" hidden><p class="ii-selection" role="status">From an empty wall to art in context.</p>
        <button type="button" class="ii-compare" aria-pressed="false">see the empty wall</button>
        <p class="ii-example-note">An illustrated before-and-after, not a live recommendation or a listing for sale.</p></div>
      <p class="ii-credit"></p><a class="ii-live-link" href="/app?tab=match">try it with your own room ↗</a>`;
    scene.querySelector('.ii-compare').addEventListener('click', (event) => {
      const empty = scene.classList.toggle('ii-show-empty');
      event.currentTarget.setAttribute('aria-pressed', String(empty));
      event.currentTarget.textContent = empty ? 'see it with art' : 'see the empty wall';
    });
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
      scene.querySelector('.ii-credit').textContent = room.credit.full;
      // Decode the visible pair before starting the two-second example. A slow
      // or failed image has a bounded fallback and can never trap the visitor.
      await Promise.race([
        Promise.all([base.decode(), overlay.decode()]),
        new Promise((_, reject) => abort.signal.addEventListener('abort', () => reject(new Error('Room unavailable')), { once: true })),
      ]);
    } catch {
      if (current === generation) scene.querySelector('.ii-image-error').hidden = false;
    } finally { clearTimeout(timeout); }
  }
  function placeGuide() {
    const guide = document.getElementById('invite-introduction');
    if (!guide) return;
    if (kind === 'storefront') {
      const first = document.getElementById('av-feat-0');
      if (first) first.after(guide);
      else document.body.append(guide);
    } else document.querySelector('main').append(guide);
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
      root.classList.remove('ii-show-empty');
      root.querySelector('.ii-compare').setAttribute('aria-pressed', 'false');
      root.querySelector('.ii-compare').textContent = 'see the empty wall';
      root.querySelector('.ii-result-set').hidden = phase !== 2;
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
