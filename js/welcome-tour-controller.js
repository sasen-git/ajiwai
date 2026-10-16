// The one-time tour retained for legacy accounts and explicit local previews.
// Compact invitation signup never opens it; its first action is the artwork.
// Persistence belongs to the server; this controller owns only the visible
// sequence, focus, target line and the final role-aware destination.
import { needsOnboarding, onboardingRecord } from './onboarding.js?v=1';

export function welcomeTourSteps(account = {}, { introductionSeen = false } = {}) {
  const roles = Array.isArray(account.roles) ? account.roles : [];
  const isArtist = roles.includes('artist');
  const name = String(account.name || account.artistDisplay || '').trim() || 'your name';
  const steps = [
    {
      key: 'welcome', target: '#site-logo', label: 'Welcome',
      title: 'ajiwai Beta',
      copy: 'A small guide to the places you will use most. You can move at your own pace or skip whenever you like.',
    },
    {
      key: 'beta', target: '#beta-chip', label: 'Feedback',
      title: 'Tell us what you think',
      copy: 'Click “Beta” beside the ajiwai logo to report a bug, share an idea, or tell us what felt unclear.',
    },
    {
      key: 'profile', target: '#account-name', label: isArtist ? 'Your storefront' : 'Your profile',
      title: `Click “${name}”`,
      copy: isArtist
        ? 'This opens your storefront. From there you can preview what visitors see and make the gallery your own.'
        : 'This opens your profile, where your saved work and preferences live.',
    },
  ];
  if (isArtist) {
    steps.push({
      key: 'studio', target: '#studio-btn', label: 'Studio',
      title: 'Manage your work in Studio',
      copy: 'Studio is where you upload art, edit listings, manage sales, and shape the practical side of your storefront.',
    });
  }
  steps.push(
    {
      key: 'taste', target: '.tab[data-tab="taste"]', label: 'Tastemaker',
      title: 'Begin teaching Tastemaker',
      copy: 'Tastemaker is an early preview. Your choices begin shaping recommendations, while the fuller personalized experience is still being built.',
    },
    {
      key: 'finish', target: isArtist ? '#studio-btn' : '.tab[data-tab="gallery"]',
      label: 'Ready',
      title: isArtist ? 'Start with your first artwork' : 'Start exploring your taste',
      copy: isArtist
        ? onboardingRecord(account).completedAt && !onboardingRecord(account).firstArtworkId
          ? 'Start with one photo and a price. Put your piece on display now, add selling details later, and make your storefront your own.'
          : 'Upload your work from Studio, then make your storefront your own.'
        : 'Explore original work, save what speaks to you, and let your preferences grow from there.',
      action: isArtist ? 'artist' : 'buyer',
    },
  );
  // Retain the shortened sequence for legacy accounts and manual previews.
  // The eligibility gate below prevents either sequence after compact signup.
  return introductionSeen ? steps.filter((step) => ['beta', 'finish'].includes(step.key)) : steps;
}

export function createWelcomeTourController({
  $, getAccount, setAccount, switchTab,
  startFirstArtwork,
  introductionSeen = () => false,
  query = (selector) => document.querySelector(selector),
  queryAll = (selector) => [...document.querySelectorAll(selector)],
  body = () => document.body,
  post = async () => {
    const response = await fetch('/api/welcome-tour', { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'could not remember that choice');
    return data;
  },
  later = (fn, ms) => setTimeout(fn, ms),
  frame = (fn) => requestAnimationFrame(fn),
  viewport = globalThis.visualViewport,
} = {}) {
  let steps = [];
  let index = 0;
  let active = false;
  let busy = false;
  let queued = false;
  let target = null;
  let targetRow = null;
  let previousFocus = null;

  const root = () => $('welcome-tour');

  function eligible(account, force) {
    return !!account && !account.demo && !!account.termsAt
      && !needsOnboarding(account)
      // Compact signup goes directly to creating art/discovery. Also cover
      // accounts completed by an older build without a welcome_tour_at stamp.
      && (force || onboardingRecord(account).version !== 1)
      && Array.isArray(account.roles) && account.roles.length > 0
      && (force || !account.welcomeTourAt);
  }

  function clearTarget() {
    target?.classList?.remove('wt-target');
    targetRow?.classList?.remove('wt-target-row');
    target = null;
    targetRow = null;
  }

  function targetFor(step) {
    if (step.key === 'welcome') return null;
    const found = query(step.target);
    // A missing landmark must not silently turn into a different instruction.
    // In particular, the Feedback step used to circle the whole wordmark when
    // its Beta chip was absent, even though the copy still told people to
    // click Beta.
    return found && !found.hidden ? found : null;
  }

  function placeArrow() {
    const step = steps[index];
    const line = $('wt-arrow-line');
    const arrow = $('wt-arrow');
    if (!line || !arrow || !step || step.key === 'welcome' || !target) {
      if (arrow) arrow.setAttribute('hidden', '');
      return;
    }
    const tr = target.getBoundingClientRect();
    const cr = $('wt-card').getBoundingClientRect();
    const tx = tr.left + tr.width / 2;
    const ty = tr.bottom + 8;
    const sx = Math.max(cr.left + 24, Math.min(cr.right - 24, tx));
    const sy = cr.top - 8;
    const bend = Math.max(34, Math.abs(sy - ty) * 0.42);
    line.setAttribute('d', `M ${sx} ${sy} C ${sx} ${sy - bend}, ${tx} ${ty + bend}, ${tx} ${ty}`);
    // SVGElement does not consistently reflect the HTMLElement.hidden
    // property. Remove the actual attribute or [hidden] keeps the line at
    // display:none even though its path has been calculated.
    arrow.removeAttribute('hidden');
  }

  function paint() {
    const step = steps[index];
    if (!step) return;
    clearTarget();
    target = targetFor(step);
    target?.classList?.add('wt-target');
    targetRow = target?.closest?.('.tabs') || null;
    targetRow?.classList?.add('wt-target-row');
    $('wt-kicker').textContent = step.label;
    $('wt-title').classList.toggle('wt-brand-title', step.key === 'welcome');
    if (step.key === 'welcome') {
      $('wt-title').setAttribute('aria-label', 'ajiwai Beta');
      $('wt-title').innerHTML = '<span>ajiwai</span><sup>Beta</sup>';
    } else {
      $('wt-title').removeAttribute('aria-label');
      $('wt-title').textContent = step.title;
    }
    $('wt-copy').textContent = step.copy;
    $('wt-count').textContent = `${index + 1} of ${steps.length}`;
    $('wt-back').disabled = index === 0 || busy;
    $('wt-next').disabled = busy;
    $('wt-next').setAttribute('aria-label', index === steps.length - 1
      ? (step.action === 'artist' ? 'Upload your first artwork' : 'Explore art')
      : 'Next tip');
    $('wt-next-word').textContent = index === steps.length - 1
      ? (step.action === 'artist' ? 'upload art' : 'explore') : 'next';
    $('wt-status').textContent = '';
    queryAll('#wt-dots span').forEach((dot, i) => {
      dot.classList.toggle('active', i === index);
      dot.classList.toggle('done', i < index);
    });
    frame(placeArrow);
    $('wt-next').focus();
  }

  function releasePage() {
    for (const el of queryAll('main, .site-footer')) el.inert = false;
  }

  function close() {
    active = false;
    busy = false;
    clearTarget();
    root().removeAttribute('aria-busy');
    $('wt-skip').disabled = false;
    root().hidden = true;
    body().classList.remove('welcome-tour-open');
    releasePage();
    globalThis.removeEventListener?.('resize', placeArrow);
    viewport?.removeEventListener?.('resize', placeArrow);
    viewport?.removeEventListener?.('scroll', placeArrow);
    previousFocus?.focus?.();
    previousFocus = null;
  }

  function open(account) {
    if (active) return false;
    steps = welcomeTourSteps(account, { introductionSeen: introductionSeen() });
    index = 0;
    active = true;
    previousFocus = query(':focus');
    $('wt-dots').replaceChildren(...steps.map(() => {
      const dot = document.createElement('span');
      dot.setAttribute('aria-hidden', 'true');
      return dot;
    }));
    for (const el of queryAll('main, .site-footer')) el.inert = true;
    body().classList.add('welcome-tour-open');
    root().hidden = false;
    globalThis.addEventListener?.('resize', placeArrow);
    // iOS pinch zoom and viewport panning do not reliably emit window.resize.
    // Follow the visual viewport as well so a persisted Safari zoom cannot
    // leave the guide line pointing at the control's old screen position.
    viewport?.addEventListener?.('resize', placeArrow);
    viewport?.addEventListener?.('scroll', placeArrow);
    paint();
    return true;
  }

  function maybeStart({ force = false, afterModal = false } = {}) {
    const account = getAccount?.();
    if (!eligible(account, force) || active) return false;
    const authOpen = $('auth-pop') && !$('auth-pop').hidden;
    if (afterModal || authOpen) {
      if (queued) return true;
      queued = true;
      later(() => {
        queued = false;
        maybeStart({ force });
      }, 260);
      return true;
    }
    return open(account);
  }

  async function rememberAndClose() {
    if (busy) return false;
    busy = true;
    $('wt-back').disabled = true;
    $('wt-next').disabled = true;
    $('wt-skip').disabled = true;
    root().setAttribute('aria-busy', 'true');
    $('wt-status').textContent = 'remembering…';
    try {
      const data = await post();
      if (data.user) setAccount?.(data.user);
      const action = steps[index]?.action;
      const artist = getAccount()?.roles?.includes('artist');
      close();
      const onboarding = onboardingRecord(getAccount());
      if (artist && startFirstArtwork && onboarding.completedAt && !onboarding.firstArtworkId) {
        switchTab?.('studio');
        later(startFirstArtwork, 0);
      } else if (action === 'artist') {
        switchTab?.('studio');
        later(() => $('new-listing')?.click(), 0);
      } else if (action === 'buyer' || (startFirstArtwork && !artist)) {
        switchTab?.('gallery');
      }
      return true;
    } catch (error) {
      busy = false;
      root().removeAttribute('aria-busy');
      $('wt-skip').disabled = false;
      $('wt-status').textContent = error?.message || 'could not save that choice. try again';
      paint();
      $('wt-status').textContent = error?.message || 'could not save that choice. try again';
      return false;
    }
  }

  function onKeydown(event) {
    if (!active) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      rememberAndClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const controls = queryAll('#welcome-tour button:not([disabled])');
    if (!controls.length) return;
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first.focus();
    }
  }

  function init() {
    $('wt-back').addEventListener('click', () => {
      if (busy || index === 0) return;
      index -= 1;
      paint();
    });
    $('wt-next').addEventListener('click', () => {
      if (busy) return;
      if (index === steps.length - 1) { rememberAndClose(); return; }
      index += 1;
      paint();
    });
    $('wt-skip').addEventListener('click', rememberAndClose);
    root().addEventListener('keydown', onKeydown);
  }

  return { init, maybeStart, welcomeTourSteps };
}
