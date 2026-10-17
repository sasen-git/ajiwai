// Account and authentication.
//
// Extracted from the `// --- accounts` section of js/app.js. Every sign-in
// path, the account itself, the auth modal and the hand-off into onboarding
// live here; the code is otherwise the code that was in app.js.
//
// The controller owns the only writable copy of the account. app.js keeps a
// read-only mirror fed by onAccountChange(), so the ~130 places that read
// `account` there did not have to change. Authorization is still decided by
// the server: isAdmin, roles and the invite gate all arrive in API responses
// and are only ever rendered here, never recomputed.
//
// Nothing at module scope touches the DOM, storage, timers or the network.
// Constructing the controller is inert too; initAuthUi() is what reaches out.

// Public: the browser client id is not a secret, and the same value is already
// served in the page. Injectable so a test can construct without it.
import { artistProfileSetupPending } from './profile-setup.js?v=1';
import { needsOnboarding } from './onboarding.js?v=1';
import { recordOnboardingEvent } from './onboarding-events.js?v=1';

export const GOOGLE_CLIENT_ID =
  '261059103696-ful2f25e1g4aht1mvamauhacnug8jknd.apps.googleusercontent.com';

// A signed-in home is role-shaped, not inherited from the public page that
// happened to sit behind the sign-in card. Artists manage their work in Studio;
// everyone else starts with Explore.
export function signedInLanding(user) {
  return user?.roles?.includes('artist') ? 'studio' : 'gallery';
}

export function createAuthController({
  // DOM + shell
  $, switchTab,
  // onboarding / profile
  startWizard, maybeStartWelcomeTour = () => {},
  // explore + saves
  likedSet, loadLikes, adoptMediumSel, renderExplore, renderGallery, adoptPins,
  // other domains the account load warms or hands off to
  loadNotifications, renderSavedRooms, loadConnect, openArtistView, state,
  // studio/orders deep-return flags, still owned by app.js
  pendingReturns = { studio: false, orders: false },
  googleClientId = GOOGLE_CLIENT_ID,
  onAdminSession = () => {},
  // The application chooses a useful signed-in home on a cold load. The public
  // homepage reuses this controller for its sign-in card, but it must remain a
  // homepage until the person deliberately signs in or follows an app link.
  landSignedInAccount = true,
  deferLinkedInvite = false,
  beforeAuthOpen = () => {},
} = {}) {
  // The account, and the subscribers told whenever it changes. assign() is the
  // only writer; every path below goes through it so no consumer can observe a
  // stale account after a sign-in, a demo entry or a sign-out.
  let account = null;
  const listeners = new Set();
  function assign(next) {
    account = next;
    for (const fn of listeners) fn(account);
    return account;
  }
  function onAccountChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }
  const getAccount = () => account;

  // "Continue with Google" → /api verifies the token, sets an httpOnly session
  // cookie, and first-time users answer buyer / artist / both.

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
    assign(user);
    if (user?.isAdmin) onAdminSession(user);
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
    const setupReminder = $('profile-setup-reminder');
    if (setupReminder) {
      setupReminder.hidden = !artistProfileSetupPending(account) || !!account?.demo;
    }
    if (account) $('signin-hint')?.classList.remove('show'); // signed in — nudge no longer needed
    if (account) $('account-name').textContent = account.name || account.email;
    // keep the pre-paint header cache current, so the next page load renders
    // this exact row before first paint instead of assembling it afterwards
    window.ajwHdr?.sync(account, !!account?.demo);
    loadNotifications();
    renderSavedRooms();
  }

  let authCloseTimer = null;
  let landAfterSignIn = false;
  let authPreviousFocus = null;
  let backgroundInert = null;
  const authBackground = () => [...document.querySelectorAll('main, .site-header, .site-footer, #profile-setup-reminder')];

  // #auth-pop fades in on the .open class. Clearing `hidden` alone leaves a
  // full-screen overlay sitting at opacity 0 that still swallows every click,
  // which reads as the whole page freezing — and that is exactly what "edit
  // basics" did. Every caller goes through here so none can half-reveal it.
  function showAuthPop() {
    beforeAuthOpen();
    if ($('auth-pop').hidden) authPreviousFocus = document.activeElement;
    if (!backgroundInert) backgroundInert = authBackground().map((el) => [el, el.inert]);
    backgroundInert.forEach(([el]) => { el.inert = true; });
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

  function openAuthPop({ land = false } = {}) {
    if ((!account || account.demo) && inviteCode) recordOnboardingEvent('Signup started');
    if (land) landAfterSignIn = true;
    showAuthPop();
    const real = account && !account.demo; // a demo account still needs to sign in for real
    const needsOnboard = real && !account.roles.length;
    if (!real) {
      $('auth-close').hidden = false;
      $('auth-pop').removeAttribute('data-nodismiss');
    }
    $('auth-signin').hidden = real;
    if (needsOnboarding(account)) startWizard('join');
    else if (needsOnboard) startWizard('onboard');
    else $('wizard').hidden = true;
    if (!real) mountGoogleButton();
  }

  function closeAuthPop() {
    // A dismissed header sign-in must not make some later, contextual sign-in
    // jump away from the artwork or action that opened it.
    landAfterSignIn = false;
    const pop = $('auth-pop');
    pop.classList.remove('open');
    document.body.classList.remove('modal-open');
    document.documentElement.classList.remove('invite-arrival');
    backgroundInert?.forEach(([el, inert]) => { el.inert = inert; });
    backgroundInert = null;
    authPreviousFocus?.focus?.();
    clearTimeout(authCloseTimer);
    authCloseTimer = setTimeout(() => {
      pop.hidden = true;
      $('wizard').hidden = true;
    }, 200);                                // matches the CSS fade
  }

  let inviteCode = '';

  function expandAuthOption(id) {
    const option = $(id);
    if (option) option.open = true;
  }

  // Email sign-in: a 6-digit code, for artists who don't use Google. The invite
  // code still gates account creation, so this cannot be used to mail strangers.
  function wireEmailSignIn() {
    const err = (m) => {
      $('email-error').textContent = m || '';
      if (m) expandAuthOption('email-options');
    };
    const post = async (payload) => {
      try {
        const r = await fetch('/api/auth/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...payload, inviteCode: currentInvite() }),
        });
        return { ok: r.ok, data: await r.json().catch(() => ({})) };
      } catch {
        return { ok: false, data: { message: 'Could not connect. Check your connection and try again.' } };
      }
    };

    $('email-go').addEventListener('click', async () => {
      if ($('email-go').disabled) return;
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
      expandAuthOption('email-options');
      $('email-code').focus();
    });

    $('email-verify').addEventListener('click', async () => {
      if ($('email-verify').disabled) return;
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
      $('email-input').focus();
    });

    for (const id of ['email-input', 'email-code']) {
      $(id).addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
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
      ok.textContent = inviteCode ? 'Your invitation is ready. Sign in to continue.' : '';
    }
    $('auth-signin')?.classList.toggle('invite-ready', !!inviteCode);
    if (!account || account.demo) $('auth-pop')?.classList.toggle('join-flow', !!inviteCode);
    if ($('auth-heading')) $('auth-heading').textContent = inviteCode ? 'A space for your art' : 'sign in to ajiwai';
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
    g.initialize({ client_id: googleClientId, callback: onGoogleCredential });
    gsiReady = true;
    return true;
  }

  // Poll for the script from page load rather than from the tap. Backs off, and
  // gives up after ~20s: past that the script is not coming, and the email path
  // below is a complete way in on its own.
  function warmGoogle(waited = 0) {
    if (initGoogle()) { mountGoogleButton(); return; }
    if (waited > 20000) return;
    const step = waited < 2000 ? 60 : 400;
    setTimeout(() => warmGoogle(waited + step), step);
  }

  function mountGoogleButton() {
    applyInviteGate();
    if (mountGoogleButton._mounted) return;
    if (!initGoogle()) { setTimeout(mountGoogleButton, 60); return; } // still loading
    // Render while the card is still hidden whenever the script is already
    // available. The iframe then exists before the modal fade begins instead
    // of being painted and re-painted in front of the person.
    window.google.accounts.id.renderButton($('gsi-button'),
      { theme: 'outline', size: 'large', shape: 'pill', text: 'continue_with' });
    mountGoogleButton._mounted = true;
  }

  let googleBusy = false;
  async function onGoogleCredential(resp) {
    if (googleBusy) return;
    googleBusy = true;
    try { await exchangeGoogleCredential(resp); }
    finally { googleBusy = false; }
  }

  async function exchangeGoogleCredential(resp) {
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
        try { sessionStorage.removeItem('ajw_invite'); } catch { /* memory-only signup */ }
        inviteCode = '';
        applyInviteGate();
        err.textContent = d.message || 'that code didn’t work, check it and try again';
        expandAuthOption('invite-options');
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

  // Shared by Google and email sign-in. Profile and terms setup comes before
  // the welcome tour, because its instructions depend on the role they chose.
  function finishSignIn(user) {
    if (needsOnboarding(user)) recordOnboardingEvent('Authentication completed');
    try { sessionStorage.removeItem('ajw_invite'); } catch { /* ok */ }
    inviteCode = '';
    setAccount(user);
    renderAccount();
    loadLikes();
    if (needsOnboarding(account)) {
      startWizard('join');
    } else if (account && !account.roles.length) {
      $('auth-signin').hidden = true;
      startWizard('onboard');
    } else if (account && !account.termsAt) {
      $('auth-signin').hidden = true;
      startWizard('terms');
    } else {
      // Change the page while the veil is still fully present. The quick fade
      // then reveals Studio or Explore directly, rather than exposing Match My
      // Room for one frame between authentication and the destination.
      if (landAfterSignIn) switchTab(signedInLanding(account));
      landAfterSignIn = false;
      closeAuthPop();
      maybeStartWelcomeTour({ afterModal: true });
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
    finishSignIn((await r.json()).user);
    return true;
  }

  function enterDemo(restore = false) {
    assign(demoAccount());
    try { sessionStorage.setItem('ajw_demo', '1'); } catch { /* private mode */ }
    likedSet.clear();
    DEMO_LIKES.forEach((id) => likedSet.add(id));
    document.querySelectorAll('.tab, #saved-btn, #account-name')
      .forEach((t) => { t.title = 'demo view'; });
    renderAccount();
    if (!restore) {
      closeAuthPop();
      // The demo is a tour of the public room first. The shared storefront mode
      // defaults Van Gogh to visitor view and provides the same exit used by a
      // real artist previewing their own page.
      void openArtistView('demo-vangogh');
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

  // Signing out. The demo never had a server session to end, so it is torn
  // down locally; a real account tells the server first and ignores a failure,
  // because a browser that cannot reach us must still be able to sign out.
  async function signOut() {
    if (account?.demo) {
      assign(null);
      try { sessionStorage.removeItem('ajw_demo'); sessionStorage.removeItem('ajw_demo_studio'); } catch { /* ok */ }
      likedSet.clear();
      document.querySelectorAll('.tab, #saved-btn, #account-name')
        .forEach((t) => { t.title = ''; });
      renderAccount();
      switchTab('match');
      return;
    }
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    assign(null);
    likedSet.clear();
    renderAccount();
    switchTab('match');
  }

  async function initAccount() {
    try {
      const r = await fetch('/api/me');
      if (!r.ok) throw new Error('no api');
      setAccount((await r.json()).user);
    } catch { /* static dev server or offline — fall through */ }
    let restoreDemo = false;
    try { restoreDemo = sessionStorage.getItem('ajw_demo') === '1'; } catch { /* storage is optional */ }
    if (!account && restoreDemo) {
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
    if (landAfterSignIn && currentInvite() && !account.demo && account.roles.length
      && account.termsAt && !needsOnboarding(account)) {
      // Scanning while already signed in must not leave a second login card
      // over the account or consume a code intended for somebody else.
      try { sessionStorage.removeItem('ajw_invite'); } catch { /* ok */ }
      inviteCode = '';
      switchTab(signedInLanding(account));
      closeAuthPop();
    } else if (needsOnboarding(account)) {
      startWizard('join');
    } else if (!account.demo && !account.termsAt) {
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
      if (account && !account.roles.length && !needsOnboarding(account)) {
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
      let handledReturn = false;
      if (pendingReturns.studio && account?.roles?.includes('artist')) {
        pendingReturns.studio = false;
        switchTab('studio');
        handledReturn = true;
      }
      // returning from a completed checkout — show their orders
      if (pendingReturns.orders && account) {
        pendingReturns.orders = false;
        switchTab('orders');
        handledReturn = true;
      }
      // A cold signed-in load with no requested destination gets a useful
      // signed-in home. Explicit links and Stripe/checkout returns always win.
      if (landSignedInAccount && !handledReturn
        && !new URLSearchParams(location.search).get('tab')) {
        switchTab(signedInLanding(account));
      }
      maybeStartWelcomeTour({ afterModal: true });
    } catch { /* offline — ignore */ }
  }

  function initAuthUi() {
    // Read once, here rather than at module scope: importing or constructing
    // the controller must not touch storage.
    const params = new URLSearchParams(location.search || '');
    const linkedInvite = String(params.get('invite') || window.ajwInviteArrival?.code || '').trim().slice(0, 40).toUpperCase();
    inviteCode = linkedInvite;
    try { inviteCode ||= sessionStorage.getItem('ajw_invite') || ''; } catch { /* memory-only signup still works */ }
    if (linkedInvite) {
      try { sessionStorage.setItem('ajw_invite', linkedInvite); } catch { /* retain in memory */ }
      $('invite-input').value = linkedInvite;
      // Remove the single-use code from the address bar immediately. It still
      // lives in this tab's session storage, but will not leak through copied
      // URLs, screenshots, browser history or later referrer headers.
      params.delete('invite');
      const query = params.toString();
      globalThis.history?.replaceState?.(null, '',
        `${location.pathname || '/app'}${query ? `?${query}` : ''}${location.hash || ''}`);
    }
    $('signin-btn').addEventListener('click', () => openAuthPop({ land: true }));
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
      try { sessionStorage.setItem('ajw_invite', inviteCode); } catch { /* memory-only signup */ }
      $('invite-error').textContent = '';
      applyInviteGate();
      $('invite-change')?.focus();
    });
    $('invite-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) $('invite-go').click();
    });
    $('invite-change')?.addEventListener('click', () => {
      inviteCode = '';
      try { sessionStorage.removeItem('ajw_invite'); } catch { /* ok */ }
      applyInviteGate();
      expandAuthOption('invite-options');
      $('invite-input').focus();
    });
    wireEmailSignIn();
    $('demo-view-btn').addEventListener('click', () => enterDemo());
    $('auth-close').addEventListener('click', closeAuthPop);
    $('auth-pop').addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (!$('auth-pop').hasAttribute('data-nodismiss')) closeAuthPop();
        return;
      }
      if (event.key !== 'Tab') return;
      const controls = [...$('auth-pop').querySelectorAll('button:not([disabled]), summary, input:not([hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), iframe')]
        .filter((el) => el.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    });
    $('signout-btn').addEventListener('click', signOut);
    $('profile-setup-reminder')?.addEventListener('click', () => startWizard('finish-profile'));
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
      ?.addEventListener('click', () => openAuthPop({ land: true }));
    if (linkedInvite && !deferLinkedInvite) openAuthPop({ land: true });
    warmGoogle();   // so the sign-in card opens complete rather than filling in
    initAccount();
  }

  return {
    accountReady,
    onAccountChange,
    getAccount,
    setAccount,
    requireReal,
    renderAccount,
    showAuthPop,
    openAuthPop,
    closeAuthPop,
    demoAccount,
    signOut,
    initAuthUi,
  };
}
