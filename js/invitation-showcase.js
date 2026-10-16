import { ROOM_EXAMPLE } from './invitation-example-data.js?v=1';

export function invitationShowcaseKind(search) {
  const query = new URLSearchParams(search), step = query.get('invitation');
  if (query.get('tab') === 'match' && ['match', 'match-analysis', 'match-results'].includes(step)) return 'room';
  if (query.get('tab') === 'artist' && query.get('artist') === 'demo-vangogh'
    && ['storefront', 'ready'].includes(step)) return 'storefront';
  return null;
}

// A named, tour-only illustration. It does not touch the working room, saved
// projects, account, filters or image-analysis pipeline. The example matches
// are compiled with the real scorer; museum prices are explicitly illustrative.
export function createInvitationShowcase({ getAccount } = {}) {
  let root = null, kind = null, hiddenChildren = [], selected = 0;
  function eligible() {
    if (getAccount?.() && !getAccount().demo) return false;
    try { return !!sessionStorage.getItem('ajw_invite') && !!invitationShowcaseKind(location.search); }
    catch { return false; }
  }
  function restoreRoom() {
    document.body.classList.remove('invitation-showcase');
    if (kind !== 'room') return;
    root?.remove(); root = null; kind = null;
    document.getElementById('match-view').classList.remove('ii-room-preview');
    hiddenChildren.forEach(([el, hidden]) => { el.hidden = hidden; }); hiddenChildren = [];
  }
  function clear() {
    const previous = root;
    restoreRoom();
    previous?.remove(); root = null; kind = null;
  }
  function image(src, alt, className = '') {
    const img = document.createElement('img'); img.alt = alt; img.className = className;
    img.decoding = 'async'; img.src = src;
    img.addEventListener('error', () => {
      const error = root?.querySelector('.ii-image-error');
      if (error) error.hidden = false;
    });
    return img;
  }
  function choose(index) {
    selected = index;
    const work = ROOM_EXAMPLE.matches[index], slot = root.querySelector('.ii-hung-art');
    slot.replaceChildren(image(work.image, work.title));
    slot.style.width = `${work.fit.effW}%`; slot.style.height = `${work.fit.effH}%`;
    root.querySelectorAll('.ii-work').forEach((button, i) => button.setAttribute('aria-pressed', String(index === i)));
    root.querySelector('.ii-selection').textContent = `${work.title} · ${work.artist}`;
  }
  function mountRoom() {
    const host = document.getElementById('match-view');
    host.classList.add('ii-room-preview');
    hiddenChildren = [...host.children].map((el) => [el, el.hidden]);
    hiddenChildren.forEach(([el]) => { el.hidden = true; });
    host.append(root);
    // Static product markup only. Artwork metadata is assigned as text below.
    root.innerHTML = `<div class="ii-scene-heading"><span>Match My Room</span><span>an illustrated example</span></div>
      <div class="ii-room-photo">
        <div class="ii-room-image"></div>
        <div class="ii-measure" aria-label="Example wall measurement: 300 centimetres"><span>300 cm</span></div>
        <div class="ii-wall-space"><span class="ii-space-label">100 × 80 cm</span><div class="ii-hung-art"></div></div>
        <div class="ii-analysis" aria-hidden="true"><span>Analysing your space</span><div class="ii-palette"></div><small>colour · composition · scale</small></div>
      </div>
      <p class="ii-image-error" role="status" hidden>Some example images could not load. You can keep touring or <a href="/app?tab=match">try Match My Room</a>.</p>
      <ol class="ii-room-steps" aria-label="Room example stages"><li>Measure</li><li>Analyse</li><li>Find art</li></ol>
      <p class="ii-criteria">Example: 100 × 80 cm · up to $1,500 · harmonious colours</p>
      <div class="ii-result-set" hidden><div class="ii-works" aria-label="Choose an example artwork"></div>
        <p class="ii-selection" role="status"></p><p class="ii-example-note">Museum works, not for sale. Prices illustrate the budget filter.</p></div>
      <a class="ii-live-link" href="/app?tab=match">try it with your own room ↗</a>`;
    root.querySelector('.ii-room-image').append(image('/assets/invitation/room.webp', 'Example living room with a brown sofa and an empty wall', 'ii-room-base'));
    for (const color of ROOM_EXAMPLE.palette) {
      const swatch = document.createElement('i'); swatch.style.backgroundColor = color;
      root.querySelector('.ii-palette').append(swatch);
    }
    for (const [i, work] of ROOM_EXAMPLE.matches.entries()) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'ii-work';
      button.setAttribute('aria-label', `Preview ${work.title} by ${work.artist}`);
      button.append(image(work.image, ''));
      const price = document.createElement('span'); price.textContent = `$${work.price.toLocaleString('en-US')} example`;
      const fit = document.createElement('small'); fit.textContent = `${work.fit.effW} × ${work.fit.effH} cm framed`;
      button.append(price, fit); button.addEventListener('click', () => choose(i));
      root.querySelector('.ii-works').append(button);
    }
    choose(selected);
  }
  function mountStorefront() {
    const host = document.getElementById('artist-view');
    host.dataset.wall = 'gesso';
    document.body.classList.remove('room-full');
    host.append(root);
    root.innerHTML = `<div class="ii-scene-heading"><span>Vincent van Gogh</span><span>gallery preview</span></div>
      <picture class="ii-gallery-picture"><source media="(max-width: 700px)" srcset="/assets/invitation/storefront-phone.jpg">
        <img src="/assets/invitation/storefront-wide.jpg" alt="Captured Van Gogh demo gallery, with a painted banner, a deep blue wall and The Starry Night on display" width="1200" height="1101" decoding="async"></picture>
      <p class="ii-image-error" role="status" hidden>The preview could not load. The interactive gallery is still available below.</p>
      <a class="ii-live-link" href="/app?tab=artist&amp;artist=demo-vangogh">open interactive gallery ↗</a>
      <p class="ii-example-note">A snapshot of the demo, not your saved storefront. Museum works are not for sale.</p>`;
    root.querySelector('img').addEventListener('error', () => { root.querySelector('.ii-image-error').hidden = false; });
  }
  function prepare(step) {
    if (!eligible()) { clear(); return; }
    const nextKind = invitationShowcaseKind(location.search);
    if (kind && kind !== nextKind) clear();
    if (!root) {
      kind = nextKind;
      root = document.createElement('section'); root.id = 'ii-showcase';
      root.setAttribute('aria-label', kind === 'room' ? 'Match My Room example' : 'Van Gogh gallery preview');
      root.className = `ii-showcase-${kind}`;
      if (kind === 'room') mountRoom(); else mountStorefront();
    }
    document.body.classList.add('invitation-showcase');
    // On phones this companion sits after the picture in natural document flow,
    // never on top of the artwork. Desktop retains the shared floating variant.
    document.querySelector('main').append(document.getElementById('invite-introduction'));
    if (kind === 'room') {
      const phase = step === 'match-analysis' ? 1 : step === 'match-results' ? 2 : 0;
      root.dataset.phase = String(phase);
      root.querySelector('.ii-result-set').hidden = phase !== 2;
      root.querySelectorAll('.ii-room-steps li').forEach((el, i) => {
        if (phase === i) el.setAttribute('aria-current', 'step'); else el.removeAttribute('aria-current');
      });
    }
  }
  return { eligible, prepare, dismiss: restoreRoom };
}
