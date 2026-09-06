// The header's account row, and the reason the tabs no longer move.
//
// Every page paints its header twice: once at first paint with the account row
// empty (or just "sign in"), and again when /api/me comes back and the row
// fills in. The tabs sit beside that row, anchored to the right edge, so the
// second paint slid them left by the width of whatever appeared — on every
// single page load. Quick, but visible, and reported three times before the
// cause was found.
//
// The fix is to know the row's contents BEFORE first paint. The last known
// header state (signed out / demo / signed in, artist?, admin?, name) is kept
// in localStorage, and this script — loaded synchronously right after the
// header markup, before the browser paints — renders the row from it
// immediately. /api/me then only confirms what is already on screen. The tabs
// never move because the row never changes size after paint.
//
// First-ever visit (no cache yet): the row's contents are unknowable without
// the network, so the whole nav is held at opacity 0 (html:not(.hdr-ready) in
// header.css) and fades in once, at its final position, when the state lands.
// Failure-closed: a 900ms floor reveals it regardless, so a hung /api/me can
// never leave a page with no navigation.
//
// Two header styles exist and both are handled:
//   #account     buttons with fixed ids       (/, /app)
//   #acct-links  links built here             (/about, /faq, /privacy)
// The link builder mirrors the button row item for item — same set, same
// order, same ids for the styled pieces (#notif-btn, #settings-btn) — so the
// row is the same width on every page and the tabs sit at the same x
// everywhere a given person goes.

(() => {
  const CACHE = 'ajw_hdr_v1';
  const esc = (s) => String(s ?? '').replace(/[<>&"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));

  const BELL = `<svg class="bell" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 3.6c-3.2 0-5.5 2.4-5.5 5.5 0 3.8-.9 5.5-1.8 6.5-.4.5-.1 1.2.6 1.2h13.4c.7 0 1-.7.6-1.2-.9-1-1.8-2.7-1.8-6.5 0-3.1-2.3-5.5-5.5-5.5Z"/>
      <path d="M12 3.6V2.3"/>
      <path d="M10.3 19.4a1.9 1.9 0 0 0 3.4 0"/>
    </svg><span class="bell-dot" aria-hidden="true"></span>`;

  const readCache = () => {
    try { return JSON.parse(localStorage.getItem(CACHE) || ''); } catch { return null; }
  };
  const writeCache = (st) => {
    try { localStorage.setItem(CACHE, JSON.stringify(st)); } catch { /* private mode */ }
  };
  const clearCache = () => { try { localStorage.removeItem(CACHE); } catch { /* ok */ } };
  const ready = () => document.documentElement.classList.add('hdr-ready');

  // Remember the last script error so a bug report can carry it. Registered
  // here because this file loads on every page and loads early; by the time a
  // tester opens the reporter the error is long gone from their attention and
  // they will describe the symptom rather than the cause. Passive: it only
  // records, never swallows, so nothing about existing error behaviour changes.
  window.addEventListener('error', (e) => {
    try {
      window.__ajwLastError = `${e.message} @ ${(e.filename || '').split('/').pop()}:${e.lineno}`;
    } catch { /* never let the recorder throw */ }
  });
  window.addEventListener('unhandledrejection', (e) => {
    try { window.__ajwLastError = `unhandled: ${String(e.reason).slice(0, 200)}`; } catch { /* ok */ }
  });

  // One normalised shape for "what the header shows".
  const stateOf = (user, demo) => (user
    ? {
      mode: demo ? 'demo' : 'in',
      artist: (user.roles || []).includes('artist'),
      admin: !!user.isAdmin,
      beta: !!user.beta,
      name: user.name || user.email || '',
    }
    : { mode: 'out' });

  // WHO GETS THE SETTINGS GEAR. Buyers. Artists find settings inside the
  // Studio, and the demo account is an artist, so it gets none either.
  //
  // This is a function because the same question was being asked in three
  // places in three slightly different ways: paintButtons said "not a
  // signed-in artist", paintLinks said the same, and js/app.js renderAccount
  // said "not demo and an artist". All three were nearly right and the demo
  // slipped through all of them. js/app.js still has its own copy, because it
  // paints /app itself and cannot import this file; that one carries a note
  // pointing here and the two must change together.
  const showsGear = (st) => st.mode === 'in' && !st.artist;

  // ---- /, /app: toggle the buttons that are already in the markup ----------
  function paintButtons(st) {
    const set = (id, show) => {
      const el = document.getElementById(id);
      if (el) el.hidden = !show;
    };
    const on = st.mode !== 'out';
    set('signin-btn', !on);
    set('saved-btn', false); // retired: saves live in the Studio / profile
    set('orders-btn', st.mode === 'in'); // the demo account has no orders
    set('studio-btn', on && !!st.artist);
    set('admin-btn', on && !!st.admin);
    set('account-name', on);
    set('notif-btn', on);
    set('settings-btn', showsGear(st));
    set('signout-btn', on);
    const name = document.getElementById('account-name');
    if (name && on) name.textContent = st.name || '';
  }

  // ---- /about, /faq, /privacy: build the links --------------------------------
  function paintLinks(st) {
    const box = document.getElementById('acct-links');
    if (!box) return;
    box.hidden = false; // even empty it reserves its line, so nothing jumps below
    if (st.mode === 'out') {
      // Sign-in belongs over the public homepage. The homepage mounts the same
      // auth controller as /app, then moves into the role-shaped app view only
      // after authentication succeeds.
      box.innerHTML = '<a class="signin-link" id="signin-btn" href="/?signin=1">sign in</a>';
      return;
    }
    const demo = st.mode === 'demo';
    const links = []; // saves live in the Studio / profile now, not the header
    if (!demo) links.push('<a href="/app?tab=orders">orders</a>');
    if (st.artist) links.push('<a href="/app?tab=studio">studio</a>');
    if (st.admin) links.push('<a href="/app?tab=admin">backstage</a>');
    links.push(`<a class="who" id="account-name" href="/app?tab=profile"${demo ? ' title="demo view"' : ''}>${esc(st.name)}</a>`);
    links.push(`<a id="notif-btn" href="/app?notifications=1" title="Notifications" aria-label="Notifications">${BELL}</a>`);
    // The THIRD copy of this rule, and the one that kept the gear on /about for
    // the demo after the other two were fixed. All three now ask the same
    // question, "is this a buyer", rather than three phrasings of nearly it.
    if (showsGear(st)) {
      links.push('<a id="settings-btn" href="/app?tab=settings" title="Settings">⚙</a>');
    }
    links.push('<a id="signout-btn" href="#">sign out</a>');
    box.innerHTML = links.join('');

    document.getElementById('signout-btn').addEventListener('click', async (e) => {
      e.preventDefault();
      clearCache(); // or the next load previews a signed-in row and then swaps it
      if (sessionStorage.getItem('ajw_demo') === '1') {
        sessionStorage.removeItem('ajw_demo');
        location.reload();
        return;
      }
      await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
      location.reload();
    });
  }

  // ---- what they were doing just before ------------------------------------
  // "It broke" plus "they had just pressed these three things" is a different
  // report from "it broke". Testers reliably describe the symptom and not the
  // path to it, so the path is recorded for them.
  //
  // What is kept is the IDENTITY of the control, never anything typed into it:
  // an id, a data attribute, or a class, plus the visible label of a button or
  // link. Input and textarea contribute their identity and nothing else, so a
  // half-written message or an email address cannot ride along in a bug report.
  const TRAIL_MAX = 12;
  const trail = [];

  const labelFor = (el) => {
    const tag = el.tagName.toLowerCase();
    const typed = tag === 'input' || tag === 'textarea' || tag === 'select';
    let base = '';
    if (el.id) base = `${tag}#${el.id}`;
    else {
      const key = Object.keys(el.dataset || {})[0];
      if (key) base = `${tag}[data-${key}=${String(el.dataset[key]).slice(0, 24)}]`;
      else {
        const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
        base = cls ? `${tag}.${cls}` : tag;
      }
    }
    // the words on the control, which is what a tester will actually name when
    // asked what they pressed. Never for a field, whose text is what they typed.
    //
    // And never where the label IS the identity. #account-name is an <a> whose
    // text is `user.name || user.email` (js/header.js paintLinks, js/app.js
    // renderAccount), so on any account without a display name its label is an
    // email address. Nothing reaches the admin that the report's own `who` did
    // not already carry, but a trail is meant to be a thing you can paste into
    // an issue or hand to someone helping diagnose, and one address in the
    // middle of it quietly makes that untrue. The id alone says what was
    // clicked, so nothing diagnostic is lost. (ajiwai-ea's catch.)
    //
    // The address test is the general form of the same rule, for the next
    // control that renders one without anybody remembering this comment.
    if (!typed && el.id !== 'account-name') {
      const txt = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      if (txt && !/\S+@\S+\.\S/.test(txt) && !base.includes(txt)) return `${base} "${txt}"`;
    }
    return base;
  };

  document.addEventListener('click', (e) => {
    try {
      if (!(e.target instanceof Element)) return;
      const el = e.target.closest('button, a, [role="button"], input, select, textarea, label, .tab, .stab, figure');
      if (!el) return;
      // Filing the report is not part of the bug. Without this every trail ends
      // with "they opened the reporter and pressed send", on every report.
      if (el.closest('#beta-pop') || el.id === 'beta-chip') return;
      trail.push({ t: Date.now(), at: labelFor(el).slice(0, 80),
        p: (location.pathname + location.search).slice(0, 120) });
      if (trail.length > TRAIL_MAX) trail.shift();
    } catch { /* a recorder must never break the click it is recording */ }
  }, true);   // capture, so a handler that stops propagation is still recorded

  // ---- the Beta chip and its bug reporter ---------------------------------
  // Lives here rather than in app.js because the header exists on five pages
  // and app.js runs on two of them. A tester hits a bug on /about as easily as
  // in the studio, and the report is worth more from wherever it happened.
  // Three kinds through one door. A tester who has just found the words for
  // "this bit confused me" will not go looking for a second place to put it,
  // and every diagnostic a bug report captures is just as useful under an idea:
  // which page they were on when they thought of it is most of what makes it
  // actionable later.
  const KINDS = [
    ['bug', 'Bug', 'Found something broken?',
      'What went wrong? What were you doing just before?'],
    ['idea', 'Idea', 'Thought of something?',
      'What would you add or change? What would it let you do?'],
    ['feedback', 'Feedback', 'How is it going?',
      'What worked, what felt off, what you expected instead.'],
  ];

  // Everything the reporter can see about the environment, gathered at send
  // time rather than asked for. The tester describes the problem; the browser
  // describes itself.
  const diagnostics = () => {
    const d = {};
    // `false` and `0` are diagnostics too: "touch: false" on a report that says
    // the drag handles do not work is most of the answer. Only null, undefined
    // and '' are nothing worth carrying.
    const put = (k, fn) => {
      try { const v = fn(); if (v != null && v !== '') d[k] = String(v); } catch { /* skip */ }
    };
    put('lang', () => navigator.language);
    put('tz', () => Intl.DateTimeFormat().resolvedOptions().timeZone);
    put('dpr', () => window.devicePixelRatio);
    put('scheme', () => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
    put('reducedMotion', () => matchMedia('(prefers-reduced-motion: reduce)').matches);
    put('touch', () => ('ontouchstart' in window) || navigator.maxTouchPoints > 0);
    put('online', () => navigator.onLine);
    put('conn', () => navigator.connection && navigator.connection.effectiveType);
    put('referrer', () => document.referrer);
    put('scrollY', () => Math.round(window.scrollY));
    // the last script error this page saw, if any — frequently the whole answer
    put('lastError', () => window.__ajwLastError || '');
    return d;
  };

  // The running bundle's content hash. A returning browser can be several
  // deploys behind, and that is often the bug rather than a detail of it.
  const appVersion = () => {
    const el = [...document.querySelectorAll('script[src*="?v="]')]
      .find((n) => /app\.js|header\.js/.test(n.getAttribute('src') || ''));
    const m = (el?.getAttribute('src') || '').match(/\?v=([a-z0-9]+)/i);
    return m ? m[1] : '';
  };

  const activeView = () => (document.querySelector('main > section[id$="-view"]:not([hidden])')?.id
    || document.querySelector('.tab.active')?.dataset?.tab || '');

  function mountBeta(st) {
    // Four pages wrap the wordmark in an h1 (index, app, faq, privacy); about
    // uses a bare <a class="logo">. Take them in that order.
    const logo = document.getElementById('site-logo')
      || document.querySelector('.site-header h1')
      || document.querySelector('.site-header .logo');
    if (!logo) return;
    const existing = document.getElementById('beta-chip');
    // Demo tabs never get the chip even for a signed-in tester. The reporter
    // captures the view it was opened from, and a report filed against the Van
    // Gogh room describes fabricated state that nobody can go and look at.
    if (!st.beta || st.mode !== 'in') {
      existing?.remove(); document.getElementById('beta-pop')?.remove(); return;
    }
    if (existing) return;                       // already mounted, leave it alone

    const chip = document.createElement('sup');
    chip.id = 'beta-chip';
    chip.tabIndex = 0;
    chip.setAttribute('role', 'button');
    chip.setAttribute('aria-haspopup', 'dialog');
    chip.setAttribute('aria-expanded', 'false');
    chip.title = 'Beta: report a bug, or send an idea';
    chip.textContent = 'Beta';
    // INSIDE the wordmark, not after it. .site-header is a wrapping flexbox, so
    // a chip placed as the logo's sibling is a flex item in its own right: on a
    // phone it wrapped onto the next line and sat under the logo, left-aligned,
    // and `vertical-align: super` does nothing to a flex item even on desktop.
    // As inline content of the wordmark it is a real superscript and it travels
    // with the logo through every reflow.
    if (logo.tagName === 'H1') {
      logo.appendChild(chip);          // after the inner <a> on faq/privacy
    } else {
      // about.html's logo is the anchor itself. A clickable chip inside an
      // anchor is invalid nesting, so give the pair an inline-block wrapper:
      // the wrapper becomes the flex item and normal inline layout resumes
      // inside it, which is what makes the superscript work.
      const wrap = document.createElement('span');
      wrap.className = 'brand-wrap';
      logo.replaceWith(wrap);
      wrap.append(logo, chip);
    }

    const pop = document.createElement('div');
    pop.id = 'beta-pop';
    pop.hidden = true;
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Send a bug report, idea or feedback');
    let kind = 'bug';
    pop.innerHTML = `
      <div class="bp-kinds" role="tablist">${KINDS.map(([k, label]) =>
    `<button type="button" class="bp-kind${k === 'bug' ? ' on' : ''}" data-kind="${k}"
        role="tab" aria-selected="${k === 'bug'}">${esc(label)}</button>`).join('')}</div>
      <div class="bp-head" id="bp-head">${esc(KINDS[0][2])}</div>
      <p class="bp-sub">We capture the page, your device and the build for you.</p>
      <textarea id="bp-note" maxlength="2000" rows="4" placeholder="${esc(KINDS[0][3])}"></textarea>
      <div class="bp-foot">
        <span class="bp-msg" id="bp-msg"></span>
        <button type="button" class="bp-send" id="bp-send">Send</button>
      </div>`;
    document.body.appendChild(pop);

    const place = () => {
      const r = chip.getBoundingClientRect();
      pop.style.top = `${Math.round(r.bottom + window.scrollY + 10)}px`;
      // clamp into the viewport so a chip near the right edge on a phone does
      // not push the panel off-screen
      const w = pop.offsetWidth || 320;
      const left = Math.min(Math.max(12, r.left + window.scrollX), window.innerWidth - w - 12);
      pop.style.left = `${Math.round(left)}px`;
    };
    // Switching kind changes the words and nothing else: the note survives, so
    // starting to type under the wrong heading costs nothing to correct.
    pop.querySelectorAll('.bp-kind').forEach((btn) => {
      btn.addEventListener('click', () => {
        kind = btn.dataset.kind;
        const row = KINDS.find(([k]) => k === kind) || KINDS[0];
        pop.querySelectorAll('.bp-kind').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('on', on);
          b.setAttribute('aria-selected', String(on));
        });
        pop.querySelector('#bp-head').textContent = row[2];
        pop.querySelector('#bp-note').placeholder = row[3];
        pop.querySelector('#bp-msg').textContent = '';
      });
    });

    const close = () => {
      pop.hidden = true;
      chip.setAttribute('aria-expanded', 'false');
    };
    const open = () => {
      pop.hidden = false;
      chip.setAttribute('aria-expanded', 'true');
      place();
      document.getElementById('bp-note').focus();
    };
    chip.addEventListener('click', (e) => {
      // the chip lives inside the wordmark, and the wordmark is a link home
      e.stopPropagation();
      e.preventDefault();
      pop.hidden ? open() : close();
    });
    chip.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pop.hidden ? open() : close(); }
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) close(); });
    document.addEventListener('click', (e) => {
      if (pop.hidden || pop.contains(e.target) || e.target === chip) return;
      close();
    });
    window.addEventListener('resize', () => { if (!pop.hidden) place(); });

    pop.querySelector('#bp-send').addEventListener('click', async () => {
      const note = pop.querySelector('#bp-note');
      const msg = pop.querySelector('#bp-msg');
      const btn = pop.querySelector('#bp-send');
      if (!note.value.trim()) { msg.textContent = 'a line about it, first'; return; }
      btn.disabled = true;
      msg.textContent = 'sending…';
      let r = null;
      try {
        r = await fetch('/api/bug', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            note: note.value,
            kind,
            page: location.pathname + location.search,
            view: activeView(),
            device: window.innerWidth <= 820 ? 'mobile' : 'desktop',
            viewport: `${window.innerWidth}x${window.innerHeight}`,
            screen: `${screen.width}x${screen.height}`,
            appVersion: appVersion(),
            meta: diagnostics(),
            // seconds BEFORE the report, so the reader does not have to
            // subtract clock times to see how long a step took
            trail: trail.map((x) => ({
              t: Math.max(0, Math.round((Date.now() - x.t) / 1000)), at: x.at, p: x.p,
            })),
          }),
        });
      } catch { /* offline: handled below */ }
      const d = r ? await r.json().catch(() => ({})) : {};
      if (!r || !r.ok) {
        btn.disabled = false;
        msg.textContent = d.error || 'that didn’t send; try again';
        return;
      }
      note.value = '';
      btn.disabled = false;
      msg.textContent = 'thank you, that is logged.';
      setTimeout(close, 1400);
    });
  }

  // ---- the demo nudge, on a phone --------------------------------------------
  // The desktop hint is a hand-drawn arrow at fixed coordinates aimed at the
  // header's sign-in link. On a phone the header wraps and centres, so those
  // coordinates point at nothing, which is why the hint used to be hidden below
  // 820px outright. Rather than a second hardcoded position that breaks the
  // next time the header reflows, the mobile variant is ANCHORED to the button
  // at runtime: measure it, sit underneath it, point up at it.
  const placeSigninHint = () => {
    const hint = document.getElementById('signin-hint');
    const btn = document.getElementById('signin-btn');
    if (!hint) return;
    const mobile = window.innerWidth <= 820;
    if (!mobile || !btn || btn.hidden || !btn.offsetParent) {
      // hand it back: app.js's positionSigninHint re-anchors the desktop arrow
      // on the same resize event that brought us here
      hint.classList.remove('sh-mobile', 'sh-at-left', 'sh-at-right', 'sh-at-below');
      hint.style.top = hint.style.left = hint.style.right = '';
      return;
    }
    const t = hint.querySelector('.sh-text');
    if (t) t.textContent = 'try the demo view';
    hint.classList.add('sh-mobile');

    // Beside the button, not under it. The sign-in link sits alone on a centred
    // row, so the space to either side of it is empty while the space below is
    // the first line of the page's own copy — a pill dropped there lands on the
    // headline. Measure first, then choose the side that fits; fall back to
    // below only when neither does, which is where the caret flips to point up.
    const r = btn.getBoundingClientRect();
    // The pill is position: fixed and points at the button with a caret, but it
    // was only ever re-placed on resize — so once the page scrolled, the button
    // left and the pill stayed behind in viewport coordinates, parked over
    // whatever had scrolled under it. (On Match My Room that is the frame
    // swatches.) A caret aimed at something no longer on screen is not a nudge,
    // so it goes away with its target and comes back when the header does.
    if (r.bottom <= 0 || r.top >= window.innerHeight) {
      hint.classList.add('sh-off');
      return;
    }
    hint.classList.remove('sh-off');
    hint.classList.remove('sh-at-left', 'sh-at-right', 'sh-at-below');
    hint.style.right = 'auto';   // app.js may have set it before the resize
    const GAP = 9;
    const EDGE = 8;
    const w = hint.offsetWidth || 150;
    const h = hint.offsetHeight || 30;
    let side = 'below';
    if (r.left - GAP - w >= EDGE) side = 'left';
    else if (r.right + GAP + w <= window.innerWidth - EDGE) side = 'right';
    hint.classList.add(`sh-at-${side}`);

    if (side === 'below') {
      const left = Math.min(Math.max(EDGE, r.left + r.width / 2 - w / 2),
        window.innerWidth - w - EDGE);
      hint.style.top = `${Math.round(r.bottom + 6)}px`;   // fixed: viewport coords
      hint.style.left = `${Math.round(left)}px`;
      return;
    }
    // vertically centred on the button so the caret lines up with the words
    hint.style.top = `${Math.round(r.top + r.height / 2 - h / 2)}px`;
    hint.style.left = `${Math.round(side === 'left' ? r.left - GAP - w : r.right + GAP)}px`;
  };
  window.addEventListener('resize', placeSigninHint);
  window.addEventListener('orientationchange', () => setTimeout(placeSigninHint, 120));
  // Scroll matters as much as resize now that the pill hides with its button.
  // Passive and rAF-coalesced: this runs on every scroll frame of every page.
  let hintFrame = 0;
  window.addEventListener('scroll', () => {
    if (hintFrame) return;
    hintFrame = requestAnimationFrame(() => { hintFrame = 0; placeSigninHint(); });
  }, { passive: true });

  const paint = (st) => {
    if (document.getElementById('acct-links')) paintLinks(st);
    else paintButtons(st);
    mountBeta(st);
    // after the row is painted, so the button has its final position
    requestAnimationFrame(placeSigninHint);
  };

  // Pages that manage their own account row (/, /app) call this once their
  // real state is known: it refreshes the cache and reveals the nav.
  window.ajwHdr = {
    // Who is shown what, for every page that does NOT load js/app.js. The hero
    // page used to keep its own copy of these rules and drifted, still offering
    // the gear to artists (whose settings moved into the Studio) and a Saved
    // button retired everywhere else; it now asks here instead.
    //
    // /app is the exception FOR THE BUTTONS and this file is not the authority
    // there. app.js renderAccount (js/app.js ~2050-2057) writes the same
    // buttons directly, and being a module it runs after this classic script,
    // so it paints last and wins. The two rule sets are the same predicates
    // written two ways and agree today, but nothing enforces that: changing a
    // rule HERE alone will appear to do nothing on /app. Change both, or
    // neither. The Beta chip and the demo nudge are NOT split that way — they
    // are mounted from here on every page, by paint or by sync.
    paint(user, demo) { paint(stateOf(user, !!demo)); },
    sync(user, demo) {
      const st = stateOf(user, !!demo);
      // "signed out" is cached too — it is the most common state, and without
      // it every page flip while signed out would take the fade path and wait
      // on /api/me before showing any navigation at all. Demo is never cached:
      // it is a per-tab session flag, and the preview derives it live from
      // sessionStorage, so caching it would leak the demo row into new tabs.
      writeCache(st.mode === 'in' ? st : { mode: 'out' });
      // The chip and the demo nudge are this file's job on EVERY page,
      // including the two that paint their own account row: /app calls sync and
      // never paint, so without these two lines the chip appeared on /about and
      // /faq and nowhere a tester actually works. sync is the right hook — it
      // is the moment the caller's real state is known, so a chip mounted here
      // is never mounted on a guess.
      mountBeta(st);
      requestAnimationFrame(placeSigninHint);
      ready();
    },
    clear: clearCache,
  };

  // -------- synchronous part: runs before first paint --------------------------
  const cached = readCache();
  const demoNow = (() => {
    try { return sessionStorage.getItem('ajw_demo') === '1'; } catch { return false; }
  })();
  if (cached && cached.mode) {
    // A cached signed-in state outranks the demo flag (matching the app), but a
    // cache that says "out" while the demo flag is set means the demo row.
    paint(demoNow && cached.mode === 'out'
      ? stateOf({ name: 'Vincent van Gogh', roles: ['buyer', 'artist'] }, true)
      : cached);
    ready();
  } else if (demoNow) {
    paint(stateOf({ name: 'Vincent van Gogh', roles: ['buyer', 'artist'] }, true));
    ready();
  } else {
    // Unknown: hold the nav invisible and let it fade in once, settled.
    // 900ms is a floor against a hung /api/me, not a schedule. The row itself
    // is unhidden even while empty so its reserved line (min-height in
    // header.css) holds the header's height — otherwise the page below drops
    // when the row finally appears on a first-ever mobile visit.
    const box = document.getElementById('acct-links');
    if (box) box.hidden = false;
    setTimeout(ready, 900);
  }

  // -------- async part: the document pages own their fetch ---------------------
  // / and /app fetch /api/me themselves and call ajwHdr.sync; doing it here too
  // would be a duplicate request on every load of the two busiest pages.
  if (document.getElementById('acct-links')) {
    (async () => {
      let user = null;
      try {
        const r = await fetch('/api/me');
        if (r.ok) user = (await r.json()).user;
      } catch { /* static dev server, no API */ }
      let demo = false;
      if (!user && demoNow) {
        demo = true;
        user = { name: 'Vincent van Gogh', roles: ['buyer', 'artist'] };
      }
      const st = stateOf(user, demo);
      // Repaint only when reality disagrees with the preview — an identical
      // repaint is invisible anyway, but skipping it keeps listeners stable.
      const shown = JSON.stringify(cached && cached.mode ? cached : stateOf(
        demoNow ? { name: 'Vincent van Gogh', roles: ['buyer', 'artist'] } : null, demoNow));
      if (JSON.stringify(st) !== shown) paint(st);
      writeCache(st.mode === 'in' ? st : { mode: 'out' });
      ready();

      // the bell's colour is the only live part; its width never changes
      if (st.mode === 'in') {
        fetch('/api/notifications').then((r) => (r.ok ? r.json() : null)).then((d) => {
          const b = document.getElementById('notif-btn');
          if (b && d) b.classList.toggle('has-unread', (d.unread || 0) > 0);
        }).catch(() => { /* grey bell is fine */ });
      }
    })();
  }
})();
