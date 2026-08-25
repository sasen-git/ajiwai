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

  // One normalised shape for "what the header shows".
  const stateOf = (user, demo) => (user
    ? {
      mode: demo ? 'demo' : 'in',
      artist: (user.roles || []).includes('artist'),
      admin: !!user.isAdmin,
      name: user.name || user.email || '',
    }
    : { mode: 'out' });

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
    set('settings-btn', on && !(st.mode === 'in' && st.artist)); // artists: gear lives in the Studio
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
      box.innerHTML = '<a class="signin-link" id="signin-btn" href="/app?signin=1">sign in</a>';
      return;
    }
    const demo = st.mode === 'demo';
    const links = []; // saves live in the Studio / profile now, not the header
    if (!demo) links.push('<a href="/app?tab=orders">orders</a>');
    if (st.artist) links.push('<a href="/app?tab=studio">studio</a>');
    if (st.admin) links.push('<a href="/app?tab=admin">backstage</a>');
    links.push(`<a class="who" id="account-name" href="/app?tab=profile"${demo ? ' title="demo view"' : ''}>${esc(st.name)}</a>`);
    links.push(`<a id="notif-btn" href="/app?notifications=1" title="Notifications" aria-label="Notifications">${BELL}</a>`);
    if (!(st.mode === 'in' && st.artist)) {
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

  const paint = (st) => {
    if (document.getElementById('acct-links')) paintLinks(st);
    else paintButtons(st);
  };

  // Pages that manage their own account row (/, /app) call this once their
  // real state is known: it refreshes the cache and reveals the nav.
  window.ajwHdr = {
    // Who is shown what, for every page that does NOT load js/app.js. The hero
    // page used to keep its own copy of these rules and drifted, still offering
    // the gear to artists (whose settings moved into the Studio) and a Saved
    // button retired everywhere else; it now asks here instead.
    //
    // /app is the exception and this file is NOT the authority there. app.js
    // renderAccount (js/app.js ~2050-2057) writes the same buttons directly,
    // and being a module it runs after this classic script, so it paints last
    // and wins. The two rule sets are the same predicates written two ways and
    // agree today, but nothing enforces that: changing a rule HERE alone will
    // appear to do nothing on /app. Change both, or neither.
    paint(user, demo) { paint(stateOf(user, !!demo)); },
    sync(user, demo) {
      const st = stateOf(user, !!demo);
      // "signed out" is cached too — it is the most common state, and without
      // it every page flip while signed out would take the fade path and wait
      // on /api/me before showing any navigation at all. Demo is never cached:
      // it is a per-tab session flag, and the preview derives it live from
      // sessionStorage, so caching it would leak the demo row into new tabs.
      writeCache(st.mode === 'in' ? st : { mode: 'out' });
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
