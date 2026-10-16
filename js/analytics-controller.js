// First-party analytics (anonymous, privacy-respecting).
//
// Moved out of js/app.js with the same event names, batch size, heartbeat,
// engaged-time accounting and sendBeacon path. Owner collection is an explicit
// per-browser preference; display filtering remains a separate Backstage job.
// The endpoint is a constructor argument so tests never need the network.
//
// A random visitor id lives in localStorage (stable across revisits); a session
// id is minted per load. Events batch to /api/track, which stamps coarse geo at
// the edge. No PII, no IPs — just how people move through the demo.
//
// Nothing at module scope touches window, document, navigator, localStorage,
// timers, or fetch. The browser is only reached once init() runs.

// A phone is a phone by its user agent, by the media query the CSS uses, or by
// a viewport narrower than the desktop breakpoint. Any one of the three is
// enough: a desktop browser dragged narrow reads as mobile here, deliberately,
// because that is what the layout is doing.
import { ONBOARDING_EVENTS } from './onboarding-events.js?v=1';

export const MOBILE_UA = /Mobi|Android|iPhone|iPad|iPod|Windows Phone|BlackBerry|Opera Mini|IEMobile/i;
export const MOBILE_QUERY = '(max-width: 820px)';

// Pure: the caller passes the three signals rather than the module reading
// globals, so this can be tested with representative user agents and viewports.
// With no signal at all it answers desktop rather than inventing a phone.
export function isMobileDevice({
  userAgent = '',
  matchMedia = null,
  innerWidth = Number.POSITIVE_INFINITY,
} = {}) {
  if (MOBILE_UA.test(userAgent || '')) return true;
  if (matchMedia && matchMedia(MOBILE_QUERY).matches) return true;
  return innerWidth < 820;
}

// Click labels are clipped so a long paragraph inside a button cannot become
// the event name.
export const MAX_CLICK_LABEL = 40;

export function analyticsEventLabel(value) {
  const label = String(value || '');
  if (/^gsi[_-].*overlay/i.test(label)) return 'Google sign-in prompt';
  if (/^gsi[_-]/i.test(label)) return 'Google sign-in';
  return label;
}

// Pure: what a clicked element is called in an event. Explicit `data-t` wins,
// then a tab's own name, then the id, then trimmed and clipped text, and the
// tag name only when an element has nothing else to identify it. Takes any
// element-like object, so it is testable without a DOM.
export function clickLabel(el) {
  if (!el) return '';
  const id = el.id || '';
  // Google Identity Services creates opaque ids such as
  // gsi_846082_979117-overlay. They are implementation details, not useful
  // behavior labels, and can repeat several times during one sign-in prompt.
  if (/^gsi[_-]/i.test(id)) return analyticsEventLabel(id);
  return el.getAttribute('data-t')
    || (el.dataset && el.dataset.tab && `tab:${el.dataset.tab}`)
    || el.id
    || (el.textContent || '').trim().slice(0, MAX_CLICK_LABEL)
    || el.tagName.toLowerCase();
}

export function createAnalyticsController({ endpoint = '/api/track' } = {}) {
  let visitor, session, isNew = false, curTab = 'match', device = 'desktop';
  let activeMs = 0, activeSince = null; // engaged time: only while the tab is visible
  let queue = [], timer = null;
  let initialized = false, wired = false;
  const engaged = () => activeMs + (activeSince ? Date.now() - activeSince : 0);
  const rid = () => { try { return crypto.randomUUID(); }
    catch { return `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`; } };
  const isMobile = () => isMobileDevice({
    userAgent: navigator.userAgent || '',
    matchMedia: window.matchMedia ? (q) => window.matchMedia(q) : null,
    innerWidth: window.innerWidth,
  });
  function flush(beacon) {
    if (!queue.length || !visitor) return;
    const events = queue; queue = [];
    const body = JSON.stringify({ visitor, session, newv: isNew ? 1 : 0, device,
      ref: document.referrer || '', wd: navigator.webdriver ? 1 : 0,
      trackOwn: trackingOwn() ? 1 : 0, events });
    isNew = false; // only the first batch of a new browser is flagged new
    try {
      if (beacon && navigator.sendBeacon) navigator.sendBeacon(endpoint, new Blob([body], { type: 'text/plain' }));
      // The server recognises us from the session cookie and answers
      // skipped:'own'. Unless the owner has since opted in, nothing more from
      // this browser is worth sending for the rest of the page's life.
      else fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && d.skipped === 'own' && !trackingOwn()) {
            queue = [];
            visitor = undefined;
            activeSince = null;
          }
        })
        .catch(() => {});
    } catch { /* never let tracking break the page */ }
  }
  function push(type, name, extra) {
    if (!visitor) return;
    queue.push({ t: Date.now(), type, name: name || null, frm: extra?.frm ?? null,
      path: location.hash || location.pathname, dur: extra?.dur });
    if (queue.length >= 12) flush(false);
    else if (!timer) timer = setTimeout(() => { timer = null; flush(false); }, 4000);
  }
  function trackingOwn() {
    try { return localStorage.getItem('aj_track_own') === '1'; } catch { return false; }
  }
  function activate() {
    if (visitor || navigator.webdriver) return;
    try {
      visitor = localStorage.getItem('aj_vid');
      if (!visitor) { visitor = rid(); isNew = true; localStorage.setItem('aj_vid', visitor); }
    } catch { visitor = rid(); isNew = true; } // private mode: still track this session
    session = rid();
    activeMs = 0;
    activeSince = document.hidden ? null : Date.now();
    push('pageview', curTab, { frm: null });
    if (wired) return;
    wired = true;
    document.addEventListener('ajiwai:onboarding', (event) => {
      if (ONBOARDING_EVENTS.has(event.detail)) push('onboarding', event.detail);
    });
    setInterval(() => { if (!document.hidden) push('heartbeat', curTab); }, 25000);
    // dur = ENGAGED time (tab visible), not wall-clock — a pinned background
    // tab stops accruing the moment it is hidden.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (activeSince) { activeMs += Date.now() - activeSince; activeSince = null; }
        push('end', curTab, { dur: engaged() });
        flush(true);
      } else if (visitor && !activeSince) {
        activeSince = Date.now();
      }
    });
    window.addEventListener('pagehide', () => {
      if (activeSince) { activeMs += Date.now() - activeSince; activeSince = null; }
      push('end', curTab, { dur: engaged() });
      flush(true);
    });
    document.addEventListener('click', (e) => {
      const el = e.target.closest('[data-t], .tab, button, a, [role="button"]');
      if (!el) return;
      push('click', clickLabel(el), { frm: curTab });
    }, true);
  }
  return {
    init() {
      initialized = true;
      device = isMobile() ? 'mobile' : 'desktop';
      // NB: this used to add `mobile-gated` to <html>, left over from when the
      // whole app was blocked on phones. That class still carried
      // `body { overflow: hidden }`, so mobile could not scroll at all.
      // Desktop-only views are gated per view in switchTab() now, and the
      // landing pageview below is named for the view actually on screen —
      // it used to be hardcoded 'mobile (blocked)' from the same dead gate.
      // ?notrack=1 sets the legacy device opt-out and ?notrack=0 clears it, so
      // it can be done on a phone without going through backstage.
      try {
        const nt = new URLSearchParams(location.search).get('notrack');
        if (nt === '1') {
          localStorage.setItem('aj_notrack', '1');
          localStorage.removeItem('aj_track_own');
        }
        else if (nt === '0') localStorage.removeItem('aj_notrack');
      } catch { /* ignore */ }
      let noTrack = false;
      try { noTrack = localStorage.getItem('aj_notrack') === '1'; } catch { /* ignore */ }
      if (noTrack) return;
      // A driven browser is a test run, not a visit. The server treats this as
      // a bot signal too; returning here saves the request entirely.
      if (navigator.webdriver) return;
      activate(); // curTab is already the landing view: app routing runs first
    },
    page(name, from) { push('pageview', name, { frm: from ?? null }); curTab = name; },
    // Called immediately after an admin session is established. It forces one
    // authenticated batch even when the ordinary four-second timer has not
    // elapsed, so the server can claim this browser and hide its earlier,
    // anonymous part from the analytics readout.
    claimOwnSession() {
      if (visitor) {
        push('identify', curTab);
        flush(false);
      }
      // Owner browsers do not record future activity unless explicitly opted
      // in. The authenticated batch above still lets the server claim and
      // classify anything recorded before sign-in.
      if (!trackingOwn()) {
        try { localStorage.setItem('aj_notrack', '1'); } catch { /* ignore */ }
        queue = [];
        visitor = undefined;
        activeSince = null;
      }
    },
    tab() { return curTab; },
    mobile() { return device === 'mobile'; },
    trackingOwn,
    setTrackingOwn(on) {
      try {
        if (on) {
          localStorage.setItem('aj_track_own', '1');
          localStorage.removeItem('aj_notrack');
        } else {
          localStorage.removeItem('aj_track_own');
          localStorage.setItem('aj_notrack', '1');
        }
      } catch { /* ignore */ }
      if (!on) {
        queue = [];
        visitor = undefined;
        activeSince = null;
        return;
      }
      if (initialized && !navigator.webdriver) {
        activate();
        push('identify', curTab);
        flush(false);
      }
    },
  };
}
