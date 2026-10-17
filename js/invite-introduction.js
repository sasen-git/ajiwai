// A public, non-modal introduction. It visits public features without signing in,
// consuming the invitation, or changing the artist's eventual account role.
import { recordOnboardingEvent } from './onboarding-events.js?v=1';
export const INVITATION_STEPS = [
  { key: 'welcome', path: '/', label: 'An invitation for you', title: 'welcome to ajiwai',
    copy: 'You have been invited as an artist.', detail: 'A home for your art. A way for it to find its people.', next: 'take a quick look' },
  { key: 'explore', path: '/app?tab=gallery', label: 'Explore · 1 of 3', title: 'Find your people',
    copy: 'Buyers can discover New York–based artists, Black artists, LGBTQ+ artists and other communities they want to support, find emerging artists and students, or browse by country.',
    detail: 'Try the filters above. Artists choose which details to share publicly.' },
  { key: 'match', path: '/app?tab=match', label: 'Match My Room · 2 of 3', title: 'Make room for art',
    copy: 'Help buyers picture your work at home. They add a room photo, measure a familiar length and mark where art could hang.',
    detail: '', next: 'analyze this room' },
  { key: 'match-analysis', path: '/app?tab=match', label: 'Match My Room · 2 of 3', title: 'Analysing your space',
    copy: 'ajiwai looks at colour, composition and scale to help find work that feels at home.',
    detail: 'A two-second illustration using a room from our homepage. The reveal follows automatically.' },
  { key: 'match-results', path: '/app?tab=match', label: 'Match My Room · 2 of 3', title: 'See the difference art makes',
    copy: 'Buyers can find work by size, budget and aesthetic, then picture it in their space.',
    detail: '', next: 'see a storefront' },
  { key: 'storefront', path: '/app?tab=artist&artist=demo-vangogh', label: 'Your storefront · 3 of 3', title: 'Make it your own',
    copy: 'Choose your colours, frames and atmosphere. Your storefront becomes a little gallery.',
    detail: 'Explore Van Gogh’s full demo gallery. These museum works are not for sale.' },
  { key: 'ready', path: '/app?tab=artist&artist=demo-vangogh', label: 'Your invitation is ready', title: 'Ready to get started?',
    copy: 'Create your account, meet the essentials, then start with one photo and a price.',
    detail: 'Your piece can be public right away. Add selling details when you are ready to accept purchases.', next: 'create my gallery' },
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

export function createInviteIntroduction({ getAccount, accountReady, openAuthPop,
  prepare = () => {}, onDismiss = () => {}, inAppNavigation = false,
  navigate = (path) => location.assign(path) } = {}) {
  let root = null, card = null, active = false, index = -1, moving = false, cancelled = false;
  let resizeObserver = null, originalTitle = '', transition = null, painted = false;
  let advanceTimer = null, paintRevision = 0;
  const byId = (id) => document.getElementById(id);
  const canPersist = () => {
    try { return !!sessionStorage.getItem('ajw_invite'); } catch { return false; }
  };

  function revealFilter(event) {
    if (!root?.classList.contains('ii-trying')) return;
    if (event.target.getBoundingClientRect().bottom > card.getBoundingClientRect().top - 12) {
      event.target.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  }

  function dismiss({ cleanUrl = true, restoreFocus = false } = {}) {
    cancelled = true;
    active = false;
    clearTimeout(advanceTimer); paintRevision++;
    transition?.cancel();
    root?.remove(); root = null;
    onDismiss();
    byId('discovery-filters')?.removeEventListener('focusin', revealFilter);
    resizeObserver?.disconnect(); resizeObserver = null;
    document.body.classList.remove('invitation-intro', 'invitation-home');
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
    // The app already owns all three feature views. Keep its modules, decoded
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

  function expandGuide(expanded, { focus = true } = {}) {
    card.hidden = !expanded;
    root.classList.toggle('ii-collapsed', !expanded);
    const toggle = byId('ii-guide-toggle');
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-label', expanded ? 'Collapse storefront guide' : 'Open storefront guide');
    toggle.title = expanded ? 'Collapse guide' : 'Make it your own';
    if (focus) (expanded ? byId('ii-title') : toggle).focus({ preventScroll: true });
  }

  function paint() {
    clearTimeout(advanceTimer);
    const revision = ++paintRevision;
    const step = INVITATION_STEPS[index];
    root.dataset.step = step.key;
    byId('ii-label').textContent = step.label;
    byId('ii-title').textContent = step.title;
    byId('ii-copy').textContent = step.copy;
    byId('ii-detail').textContent = step.detail;
    byId('ii-detail').hidden = !step.detail;
    const floating = step.key === 'storefront' || step.key === 'ready';
    root.classList.toggle('ii-floating', floating);
    byId('ii-guide-toggle').hidden = !floating;
    expandGuide(step.key !== 'storefront', { focus: false });
    byId('ii-close').setAttribute('aria-label', floating ? 'Collapse storefront guide' : 'Browse without the introduction');
    root.classList.remove('ii-trying');
    byId('ii-filters').textContent = 'try the community filters ↑';
    byId('ii-filters').setAttribute('aria-expanded', 'true');
    byId('ii-filters').hidden = step.key !== 'explore';
    byId('ii-back').hidden = index === 0;
    byId('ii-next').hidden = step.key === 'match-analysis';
    byId('ii-loading').hidden = step.key !== 'match-analysis';
    byId('ii-next-text').textContent = canPersist() ? (step.next || 'next') : 'create my account';
    const sparkle = step.key === 'match' || step.key === 'welcome';
    byId('ii-next').classList.toggle('nudge-wrap', sparkle);
    byId('ii-next').querySelectorAll('.sparkle').forEach((star) => { star.hidden = !sparkle; });
    byId('ii-skip').hidden = index === INVITATION_STEPS.length - 1;
    byId('ii-skip').textContent = index === 0 ? 'create my gallery' : 'skip to creating my account';
    const feature = step.key === 'explore' ? 1 : step.key.startsWith('match') ? 2 : step.key === 'storefront' ? 3 : 0;
    byId('ii-progress').textContent = feature ? `${feature} / 3` : '';
    document.title = `${step.label} · ajiwai`;
    // CSS owns the initial arrival. Do not layer another fade over it or stack
    // animations when someone taps Next/Back quickly. Controls never wait.
    root.classList.toggle('ii-arriving', !painted);
    transition?.cancel();
    if (painted && !card.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      card.getAnimations?.().forEach((animation) => animation.cancel());
      transition = card.animate?.([{ opacity: .75 }, { opacity: 1 }], { duration: 180 });
    }
    painted = true;
    (card.hidden ? byId('ii-guide-toggle') : byId('ii-title')).focus({ preventScroll: true });
    // A late preparation must not resurrect a dismissed or superseded step.
    Promise.resolve().then(() => {
      if (active && INVITATION_STEPS[index].key === step.key) return prepare(step.key);
    }).catch(() => {}).then(() => {
      if (!active || revision !== paintRevision || step.key !== 'match-analysis') return;
      advanceTimer = setTimeout(() => {
        if (active && revision === paintRevision) go(index + 1, { replace: true });
      }, 2000);
    }); // Optional imagery never blocks signup; Back/skip cancel the timer.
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
      <p id="ii-copy"></p><p id="ii-detail"></p>
      <button type="button" id="ii-filters" class="ghost-btn" hidden>try the community filters ↑</button>
      <div class="ii-actions"><button type="button" id="ii-back" aria-label="Previous page"><span aria-hidden="true">⟵</span></button>
        <span id="ii-progress"></span><span id="ii-loading" role="status" hidden>Finding the fit…</span><button type="button" id="ii-next"><span id="ii-next-text"></span><span class="ii-next-arrow" aria-hidden="true">⟶</span>
          <span class="sparkle s1" aria-hidden="true" hidden>✦</span><span class="sparkle s2" aria-hidden="true" hidden>✦</span><span class="sparkle s3" aria-hidden="true" hidden>✦</span></button></div>
      <button type="button" id="ii-skip">skip to creating my account</button>
    </section>`;
    document.body.appendChild(root);
    card = root.querySelector('.ii-card');
    document.body.classList.add('invitation-intro');
    document.body.classList.toggle('invitation-home', location.pathname === '/' || location.pathname === '/index.html');
    byId('ii-next').addEventListener('click', () => go(index + 1));
    byId('ii-back').addEventListener('click', () => go(index - (INVITATION_STEPS[index].key === 'match-results' ? 2 : 1)));
    byId('ii-skip').addEventListener('click', signup);
    byId('ii-close').addEventListener('click', () => {
      if (root.classList.contains('ii-floating')) expandGuide(false);
      else dismiss({ restoreFocus: true });
    });
    byId('ii-guide-toggle').addEventListener('click', () => expandGuide(card.hidden));
    byId('discovery-filters')?.addEventListener('focusin', revealFilter);
    byId('ii-filters').addEventListener('click', () => {
      const trying = root.classList.toggle('ii-trying');
      byId('ii-filters').textContent = trying ? 'show the guide' : 'try the community filters ↑';
      byId('ii-filters').setAttribute('aria-expanded', String(!trying));
      if (!trying) return;
      const filters = byId('discovery-filters');
      filters?.scrollIntoView({ block: 'start', behavior: 'instant' });
      byId('discovery-community')?.focus({ preventScroll: true });
    });
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (root.classList.contains('ii-floating') && !card.hidden) expandGuide(false);
      else dismiss({ restoreFocus: true });
    });
    const size = () => document.body.style.setProperty('--invitation-height', `${Math.ceil(root.getBoundingClientRect().height) + 32}px`);
    resizeObserver = new ResizeObserver(size);
    resizeObserver.observe(root);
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
