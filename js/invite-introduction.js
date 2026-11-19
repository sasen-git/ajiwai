// A public, non-modal introduction. It visits public features without signing in,
// consuming the invitation, or changing the artist's eventual account role.
import { recordOnboardingEvent } from './onboarding-events.js?v=1';
const ROOM_CRITERIA = 'Example criteria: size · budget · colour · mood';
// Keep one companion footprint while the room moves from measuring to results.
const ROOM_GUIDE = {
  path: '/app?tab=match', label: 'Match My Room · 2 of 4', title: 'Make room for art',
  copy: 'Buyers add a room photo and measure their wall to picture your art in their space.',
  criteria: ROOM_CRITERIA, detail: '',
};
export const INVITATION_STEPS = [
  { key: 'welcome', path: '/', label: '', title: 'welcome to ajiwai',
    copy: 'You have been invited as an artist.', detail: 'A home for your art. A way for it to find its people.', next: 'Quick tour' },
  { key: 'explore', path: '/app?tab=gallery', label: 'Explore · 1 of 4', title: 'Find your people',
    copy: 'Buyers can discover New York–based artists, Black artists, LGBTQ+ artists and other communities they want to support, find emerging artists and students, or browse by country.',
    detail: 'Artists choose which details to share publicly.' },
  { ...ROOM_GUIDE, key: 'match', next: 'analyze this room' },
  { ...ROOM_GUIDE, key: 'match-analysis' },
  { ...ROOM_GUIDE, key: 'match-results', next: 'meet Tastemaker' },
  { key: 'taste', path: '/app?tab=taste', label: 'Tastemaker (the AI) · part 1 of 2', title: 'Learn my taste',
    copy: 'Tastemaker has two parts. First, learning your taste in art. What kind of art do you like?',
    detail: 'Select your preferred piece to continue.' },
  { key: 'taste-room', path: '/app?tab=taste', label: 'Tastemaker (the AI) · part 2 of 2', title: 'Tune a room',
    copy: 'A piece you love on its own might not be the one you’d choose for a room. Which feels right here? This helps Tastemaker understand your taste in a space.',
    detail: 'Select your preferred room to continue.', next: 'see an example storefront gallery' },
  { key: 'storefront', path: '/app?tab=artist&artist=demo-vangogh', label: 'Your storefront · 4 of 4', title: 'Make it your own',
    copy: 'Choose your colours, frames and atmosphere. Your storefront becomes a little gallery.',
    detail: 'Explore Van Gogh’s full demo gallery. These museum works are not for sale.', next: 'ready to get started?' },
  { key: 'ready', path: '/app?tab=artist&artist=demo-vangogh', label: 'Your invitation is ready', title: 'create my gallery',
    copy: 'Create your account, meet the essentials, then start with one photo and a price.',
    detail: 'Your piece can be public right away. Add selling details when you are ready to accept purchases.', next: 'create my gallery', nextIconOnly: true },
];

export function invitationStep(search) {
  const key = new URLSearchParams(search).get('invitation');
  return INVITATION_STEPS.findIndex((step) => step.key === key);
}

export function invitationPath(index) {
  const step = INVITATION_STEPS[index];
  if (!step) return null;
  return `${step.path}${step.path.includes('?') ? '&' : '?'}invitation=${step.key}`;
}

export function sawInvitationIntroduction() {
  try { return sessionStorage.getItem('ajw_invite_intro_done') === '1'; } catch { return false; }
}

// One opacity-only motion vocabulary for every public companion entrance.
const BUBBLE_FADE = { enter: 500, leave: 220, resultEnter: 700, easing: 'ease-out' };

export function createInviteIntroduction({ getAccount, accountReady, openAuthPop,
  prepare = () => {}, onDismiss = () => {}, inAppNavigation = false,
  // Opens the real Explore filter on its Community section; returns that section.
  revealCommunity = () => null,
  navigate = (path) => location.assign(path) } = {}) {
  let root = null, card = null, active = false, index = -1, moving = false, cancelled = false;
  let resizeObserver = null, originalTitle = '', resizeHome = null, motionQuery = null;
  let panelExpanded = true;
  let triedCommunity = false;
  let nextButton = null, nextHome = null;
  const fades = new Map();
  let advanceTimer = null, paintRevision = 0;
  const byId = (id) => document.getElementById(id);
  const canPersist = () => {
    try { return !!sessionStorage.getItem('ajw_invite'); } catch { return false; }
  };
  function restoreNextButton() {
    if (nextButton && nextHome && nextButton.parentElement !== nextHome) {
      cancelFade(nextButton);
      nextHome.append(nextButton);
    }
  }

  function cancelFade(element) {
    const fade = fades.get(element);
    if (!fade) return;
    fades.delete(element);
    fade.animation.onfinish = null;
    fade.animation.cancel();
  }

  function fadeBubble(element, opacity, { from, duration = opacity ? BUBBLE_FADE.enter : BUBBLE_FADE.leave, done = () => {} } = {}) {
    // Reversing a half-finished collapse continues from its visible opacity,
    // not from a new flash of white. Only one fade can own an element.
    const start = from ?? Number(getComputedStyle(element).opacity);
    cancelFade(element);
    if (motionQuery?.matches || !element.animate) { done(); return; }
    const animation = element.animate([{ opacity: start }, { opacity }], {
      duration,
      easing: BUBBLE_FADE.easing, fill: 'both',
    });
    const fade = { animation, finish: () => {
      if (fades.get(element) !== fade) return;
      cancelFade(element);
      done();
    } };
    fades.set(element, fade);
    animation.onfinish = fade.finish;
  }

  function reduceMotion() {
    if (motionQuery?.matches) for (const fade of [...fades.values()]) fade.finish();
  }

  function revealFilter(event) {
    if (!root?.classList.contains('ii-trying')) return;
    if (event.target.getBoundingClientRect().bottom > card.getBoundingClientRect().top - 12) {
      event.target.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }

  function communityChosen(event) {
    if (!active || root?.dataset.step !== 'explore' || triedCommunity
      || event.target.type !== 'checkbox' || !event.target.closest('#ef-community')) return;
    // Remember participation only, not which community was chosen. The real
    // discovery controller still owns the filter and its results.
    triedCommunity = true;
    nextButton.classList.add('ii-primary-action');
    fadeBubble(nextButton, 1, { from: 0 });
  }

  function dismiss({ cleanUrl = true, restoreFocus = false } = {}) {
    cancelled = true;
    active = false;
    clearTimeout(advanceTimer); paintRevision++;
    restoreNextButton();
    for (const element of fades.keys()) cancelFade(element);
    motionQuery?.removeEventListener('change', reduceMotion); motionQuery = null;
    root?.remove(); root = null;
    onDismiss();
    byId('explore-filter')?.removeEventListener('focusin', revealFilter);
    byId('explore-filter')?.removeEventListener('change', communityChosen);
    resizeObserver?.disconnect(); resizeObserver = null;
    if (resizeHome) window.removeEventListener('resize', resizeHome);
    resizeHome = null;
    document.body.classList.remove('invitation-intro', 'invitation-home', 'invitation-home-flow');
    document.body.style.removeProperty('--invitation-height');
    if (originalTitle) document.title = originalTitle;
    if (cleanUrl) {
      const url = new URL(location.href);
      url.searchParams.delete('invitation');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    if (restoreFocus) byId('signin-btn')?.focus();
  }

  function signup() {
    // Kept only as a record of the public introduction. Account setup never
    // starts a second tour, whether this introduction was completed or skipped.
    if (index === INVITATION_STEPS.length - 1) {
      try { sessionStorage.setItem('ajw_invite_intro_done', '1'); } catch { /* optional */ }
    }
    dismiss();
    openAuthPop({ land: true });
  }

  function go(next, { replace = false } = {}) {
    if (!active || moving) return;
    if (next >= INVITATION_STEPS.length || !canPersist()) { signup(); return; }
    if (next < 0) return;
    if (index === 0) recordOnboardingEvent('Public tour started');
    // The app already owns these feature views. Keep its modules, decoded
    // images and filters in memory instead of reloading between tour stops.
    if (sameDocument(next)) {
      index = next;
      history[replace ? 'replaceState' : 'pushState'](null, '', invitationPath(index));
      paint();
      return;
    }
    moving = true;
    root.setAttribute('aria-busy', 'true');
    root.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    navigate(invitationPath(next));
  }

  function sameDocument(next) {
    return INVITATION_STEPS[next].path === INVITATION_STEPS[index].path
      || (inAppNavigation && INVITATION_STEPS[next].path.startsWith('/app?')
        && INVITATION_STEPS[index].path.startsWith('/app?'));
  }

  function expandGuide(expanded, { focus = true, animate = true } = {}) {
    const wasHidden = card.hidden;
    panelExpanded = expanded;
    const toggle = byId('ii-guide-toggle');
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-label', expanded ? 'Collapse storefront guide' : 'Open storefront guide');
    toggle.title = expanded ? 'Collapse guide' : 'Make it your own';
    if (!expanded && (focus || card.contains(document.activeElement))) toggle.focus({ preventScroll: true });
    card.inert = !expanded;
    if (expanded) {
      card.removeAttribute('aria-hidden');
      card.hidden = false;
      root.classList.remove('ii-collapsed');
      if (animate) fadeBubble(card, 1, { from: wasHidden ? 0 : undefined });
      else cancelFade(card);
      if (focus) byId('ii-title').focus({ preventScroll: true });
    } else {
      card.setAttribute('aria-hidden', 'true');
      const hide = () => {
        if (!active || panelExpanded) return;
        card.hidden = true;
        root.classList.add('ii-collapsed');
      };
      // Keep the full panel width until it has faded. Shrinking the root first
      // would squeeze the text into the 56px handle during the exit.
      if (animate && !wasHidden) fadeBubble(card, 0, { done: hide });
      else { cancelFade(card); hide(); }
    }
  }

  function paint({ resultReveal = false } = {}) {
    restoreNextButton();
    cancelFade(nextButton);
    clearTimeout(advanceTimer);
    const revision = ++paintRevision;
    const step = INVITATION_STEPS[index];
    // Let the old room guidance leave before changing its text and height.
    // Include criteria so they cannot jump while the paper is fading. Credits
    // stay in normal document flow, below the first screen.
    // Back, skip and media-preference changes remain available throughout.
    if (step.key === 'match-results' && root.dataset.step === 'match-analysis' && !resultReveal) {
      fadeBubble(root, 0, { done: () => {
        if (active && revision === paintRevision) paint({ resultReveal: true });
      } });
      return;
    }
    cancelFade(root);
    const analysing = step.key === 'match-analysis';
    const choosing = step.key === 'taste' || step.key === 'taste-room';
    // Loading belongs to the room already on screen, not a new layout. Keep
    // its heading/copy and replace only the action's label while it runs.
    const content = step;
    root.dataset.step = step.key;
    byId('ii-label').textContent = step.label;
    byId('ii-label').hidden = !step.label;
    byId('ii-title').textContent = content.title;
    byId('ii-copy').textContent = content.copy;
    if (content.criteria) {
      const criteria = document.createElement('span');
      criteria.className = 'ii-criteria'; criteria.textContent = content.criteria;
      byId('ii-copy').append(' ', criteria);
    }
    byId('ii-detail').textContent = content.detail;
    byId('ii-detail').hidden = !content.detail;
    byId('ii-detail').classList.toggle('ii-choice-prompt', choosing);
    byId('ii-detail').style.removeProperty('min-height');
    const floating = step.key === 'storefront' || step.key === 'ready';
    const enteringHandle = floating && byId('ii-guide-toggle').hidden;
    root.classList.toggle('ii-floating', floating);
    byId('ii-guide-toggle').hidden = !floating;
    expandGuide(step.key !== 'storefront', { focus: false, animate: false });
    byId('ii-close').setAttribute('aria-label', floating ? 'Collapse storefront guide' : 'Browse without the introduction');
    root.classList.remove('ii-trying');
    byId('ii-filters').textContent = 'try the community filters ↑';
    byId('ii-filters').classList.add('ii-primary-action');
    byId('ii-filters').setAttribute('aria-expanded', 'true');
    byId('ii-filters').hidden = step.key !== 'explore';
    byId('ii-back').hidden = index === 0;
    byId('ii-next').disabled = analysing;
    byId('ii-next').hidden = choosing;
    // Do not mark this button aria-busy: that would defer its live status.
    byId('ii-loading').hidden = !analysing;
    const iconOnly = !!step.nextIconOnly && canPersist();
    byId('ii-next-text').hidden = analysing || iconOnly;
    byId('ii-next-text').textContent = canPersist() ? (step.next || 'next') : 'create my account';
    byId('ii-next').classList.toggle('ii-primary-action', ['welcome', 'match', 'match-results', 'taste-room', 'storefront', 'ready'].includes(step.key)
      || analysing || (step.key === 'explore' && triedCommunity));
    byId('ii-next').classList.toggle('ii-icon-action', iconOnly);
    if (iconOnly) {
      byId('ii-next').setAttribute('aria-label', step.next);
      byId('ii-next').title = step.next;
    } else {
      byId('ii-next').removeAttribute('aria-label');
      byId('ii-next').removeAttribute('title');
    }
    byId('ii-skip').hidden = step.key === 'storefront' || index === INVITATION_STEPS.length - 1;
    byId('ii-skip').textContent = index === 0 ? 'skip to making my gallery' : 'skip to creating my account';
    const feature = step.key === 'explore' ? 1 : step.key.startsWith('match') ? 2 : choosing ? 3 : step.key === 'storefront' ? 4 : 0;
    byId('ii-progress').textContent = feature ? `${feature} / 4` : '';
    byId('ii-progress').hidden = step.key === 'storefront'; // The eyebrow already says 4 of 4.
    document.title = `${step.label || 'Welcome'} · ajiwai`;
    // New bubbles and reopened guides use the same fade, without movement or
    // stacking CSS/JS animations. Analysis is an in-place status, not an entrance.
    if (step.key === 'match-results') fadeBubble(root, 1, { from: 0, duration: BUBBLE_FADE.resultEnter });
    else if (!analysing && !card.hidden) fadeBubble(card, 1, { from: 0 });
    if (enteringHandle) fadeBubble(byId('ii-guide-toggle'), 1, { from: 0 });
    else if (!floating) cancelFade(byId('ii-guide-toggle'));
    (card.hidden ? byId('ii-guide-toggle') : byId('ii-title')).focus({ preventScroll: true });
    // A late preparation must not resurrect a dismissed or superseded step.
    Promise.resolve().then(() => {
      if (active && revision === paintRevision) return prepare(step.key, { choiceState });
    }).catch(() => { if (choosing) choiceState('error'); }).then(() => {
      if (!active || revision !== paintRevision || step.key !== 'match-analysis') return;
      advanceTimer = setTimeout(() => {
        if (active && revision === paintRevision) go(index + 1, { replace: true });
      }, 2000);
    }); // Optional imagery never blocks signup; Back/skip cancel the timer.

    // The showcase owns presentation, not routing or account taste. Each
    // callback belongs to this paint only; Back/skip invalidate it immediately.
    function choiceState(state, { actionSlot } = {}) {
      if (!choosing || !active || revision !== paintRevision) return;
      byId('ii-detail').classList.remove('ii-choice-prompt');
      if (state === 'choosing') {
        const detail = byId('ii-detail');
        detail.style.minHeight = `${detail.getBoundingClientRect().height}px`;
        detail.textContent = 'Your choice';
      }
      if (state === 'complete') {
        if (step.key === 'taste') { go(index + 1); return; }
        byId('ii-detail').textContent = 'Your choice';
        if (actionSlot) actionSlot.append(nextButton);
        nextButton.hidden = false;
        fadeBubble(nextButton, 1, { from: 0 });
        nextButton.focus({ preventScroll: true });
      }
      if (state === 'error') {
        byId('ii-detail').textContent = 'The pictures could not load. You can continue without choosing.';
        byId('ii-next').hidden = false;
        byId('ii-next-text').textContent = step.next || 'next example';
      }
    }
  }

  async function init() {
    const arrival = window.ajwInviteArrival;
    index = invitationStep(location.search);
    if (index < 0 && arrival?.code) index = 0;
    if (index < 0 || (!arrival?.code && !canPersist())) return false;
    await accountReady;
    if (cancelled) return false;
    const account = getAccount?.();
    // A scan must not interrupt an existing real account or spend another
    // person's code. The server continues to own all invite validation.
    if (account && !account.demo) { dismiss(); return false; }
    originalTitle = document.title;
    active = true;
    if (index === 0) recordOnboardingEvent('Invitation opened');
    root = document.createElement('aside');
    root.id = 'invite-introduction';
    root.setAttribute('aria-label', 'Your artist invitation');
    // Fixed, non-modal companion: the real page remains scrollable and usable.
    // All text below is static product copy, never an invitation or user value.
    root.innerHTML = `<button type="button" id="ii-guide-toggle" aria-controls="ii-panel" aria-expanded="false" aria-label="Open storefront guide" hidden>
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M5 12h14"/><path class="ii-plus-stem" d="M12 5v14"/></svg>
    </button>
    <section id="ii-panel" class="ii-card" aria-labelledby="ii-title">
      <div class="ii-top"><p id="ii-label"></p><button type="button" id="ii-close" aria-label="Browse without the introduction">×</button></div>
      <h2 id="ii-title" tabindex="-1"></h2>
      <p id="ii-copy"></p><p id="ii-detail" role="status"></p>
      <button type="button" id="ii-filters" class="ii-primary-action" hidden>try the community filters ↑</button>
      <div class="ii-actions"><button type="button" id="ii-back" aria-label="Previous page"><span aria-hidden="true">⟵</span></button>
        <span id="ii-progress"></span><button type="button" id="ii-next"><span id="ii-next-text"></span><span id="ii-loading" role="status" hidden>analyzing…</span><span class="ii-next-arrow" aria-hidden="true">⟶</span></button></div>
      <button type="button" id="ii-skip">skip to creating my account</button>
    </section>`;
    document.body.appendChild(root);
    card = root.querySelector('.ii-card');
    nextButton = byId('ii-next'); nextHome = nextButton.parentElement;
    nextButton.addEventListener('keydown', event => {
      // Next can live beside the selected room, outside the guide's key scope.
      if (event.key === 'Escape' && !root?.contains(nextButton)) {
        event.stopPropagation(); dismiss({ restoreFocus: true });
      }
    });
    motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
    motionQuery.addEventListener('change', reduceMotion);
    document.body.classList.add('invitation-intro');
    document.body.classList.toggle('invitation-home', location.pathname === '/' || location.pathname === '/index.html');
    byId('ii-next').addEventListener('click', () => go(index + 1));
    byId('ii-back').addEventListener('click', () => go(index - (INVITATION_STEPS[index].key === 'match-results' ? 2 : 1)));
    byId('ii-skip').addEventListener('click', signup);
    byId('ii-close').addEventListener('click', () => {
      if (root.classList.contains('ii-floating')) expandGuide(false);
      else dismiss({ restoreFocus: true });
    });
    byId('ii-guide-toggle').addEventListener('click', () => expandGuide(!panelExpanded));
    byId('explore-filter')?.addEventListener('focusin', revealFilter);
    byId('explore-filter')?.addEventListener('change', communityChosen);
    byId('ii-filters').addEventListener('click', () => {
      const trying = root.classList.toggle('ii-trying');
      byId('ii-filters').textContent = trying ? 'show the guide' : 'try the community filters ↑';
      byId('ii-filters').classList.toggle('ii-primary-action', !trying);
      byId('ii-filters').setAttribute('aria-expanded', String(!trying));
      if (!trying) { fadeBubble(card, 1, { from: 0 }); return; }
      byId('explore-filter')?.scrollIntoView({ block: 'start', behavior: 'instant' });
      const community = revealCommunity();
      const first = community?.querySelector('.ef-list input[type="checkbox"]');
      first?.focus({ preventScroll: true });
      // Focus moved before the panel was laid out; make sure it is in view.
      if (first) revealFilter({ target: first });
    });
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (root.classList.contains('ii-floating') && panelExpanded) expandGuide(false);
      else dismiss({ restoreFocus: true });
    });
    const size = () => {
      if (!root) return;
      const height = Math.ceil(root.getBoundingClientRect().height);
      document.body.style.setProperty('--invitation-height', `${height + 32}px`);
      if (document.body.classList.contains('invitation-home')) {
        const heading = document.querySelector('.hero-head');
        const top = heading ? heading.getBoundingClientRect().bottom + window.scrollY : 0;
        const headingGap = heading ? parseFloat(getComputedStyle(heading).marginBottom) || 0 : 0;
        const rooms = byId('car-viewport');
        const roomStyle = rooms && getComputedStyle(rooms);
        const roomSpace = roomStyle ? (parseFloat(roomStyle.minHeight) || 0) + (parseFloat(roomStyle.marginTop) || 0) : 0;
        const noteHeight = document.querySelector('.hero-note')?.getBoundingClientRect().height || 0;
        // Restore the original floating welcome when it fits; enlarged text or
        // a short screen must still leave a real strip of rooms above the card.
        document.body.classList.toggle('invitation-home-flow', top + headingGap + roomSpace + noteHeight + height + 32 > innerHeight);
      }
    };
    resizeObserver = new ResizeObserver(size);
    resizeObserver.observe(root);
    if (document.body.classList.contains('invitation-home')) {
      for (const el of document.querySelectorAll('.hero-head, .site-header, .hero-note')) resizeObserver.observe(el);
      resizeHome = size;
      window.addEventListener('resize', resizeHome);
    }
    window.addEventListener('popstate', () => {
      const next = invitationStep(location.search);
      if (!active) {
        // These history entries now share a document. After dismissing/signing
        // up, Back must open the real requested page, not leave the URL saying
        // "room" over a stale gallery or resurrect the finished introduction.
        if (cancelled && inAppNavigation && next >= 0 && INVITATION_STEPS[next].path.startsWith('/app?')) {
          const url = new URL(location.href);
          url.searchParams.delete('invitation');
          location.replace(url.pathname + url.search + url.hash);
        }
        return;
      }
      if (next < 0) dismiss();
      else if (sameDocument(next)) { index = next; paint(); }
    });
    window.addEventListener('pageshow', () => {
      if (!active) return;
      moving = false; root.removeAttribute('aria-busy');
      root.querySelectorAll('button').forEach((button) => { button.disabled = false; });
    });
    paint(); size();
    return true;
  }
  return { init, dismiss };
}
