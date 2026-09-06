// Application-shell rules, with no DOM in them.
//
// These are the decisions switchTab() and init() were making inline: which
// views exist, which ones a phone cannot run, where a share link lands, what
// the URL should say afterwards, and when the artist's room owns the whole
// page. (Nothing is desktop-only today; see DESKTOP_ONLY below.) They are pure so they can be tested without a browser; the wiring that
// hides sections, measures the header, and calls history.replaceState still
// lives in js/app.js.

// Every switchable view in app.html. The order is the order the shell hides
// them in, which is not meaningful, but the membership is: a view missing here
// is a view that never gets hidden when you navigate away from it.
export const VIEWS = [
  'match', 'gallery', 'profile', 'saved', 'taste',
  'studio', 'artist', 'admin', 'rooms', 'orders', 'settings',
];

// Views that genuinely need a pointer and a wide canvas.
//
// This is empty, and the emptiness is the point: nothing in the product is
// desktop-only any more. Match My Room used to live here — it detects walls and
// hangs art on a canvas, and both were built for a mouse — but the canvas work
// is fractional and the interactions are pointer events, so it adapts rather
// than needing a second implementation. See the (max-width: 820px) block in
// css/style.css and the coarse-pointer branches in js/app.js.
//
// Backstage was never gated: checking who redeemed an invite from a phone is a
// real need during the artist drive, and the wide tables scroll.
//
// The mechanism stays because the next wide-table view will want it: add a
// view name here with its authored message and the shell gates it again.
export const DESKTOP_ONLY = {};

// The one breakpoint the gate uses. The CSS media query and the analytics
// device split use the same number, but they answer different questions and
// each owns its own copy rather than importing this one.
export const NARROW_MAX_WIDTH = 820;

export const isNarrowWidth = (width) => width < NARROW_MAX_WIDTH;

// Own properties only. A view name arrives from ?tab= — inherited keys like
// `constructor` are not views and must not resolve to one.
const gateFor = (view) => (Object.prototype.hasOwnProperty.call(DESKTOP_ONLY, view)
  ? DESKTOP_ONLY[view]
  : '');

export function isDesktopOnly(view, width) {
  return Boolean(gateFor(view)) && isNarrowWidth(width);
}

// The message to show in place of the view, or '' when the view should render
// normally. Authored here, never user input, so its small amount of markup is
// intentional.
export function desktopOnlyMessage(view, width) {
  return isDesktopOnly(view, width) ? gateFor(view) : '';
}

// Where a cold load lands.
//
// A shared room link (?tab=artist&artist=<id>) walks straight into that
// artist's room and keeps the id, which is why `openArtist` is separate from
// `view`: the shell opens the room through the storefront rather than merely
// switching to an empty section. Any other ?tab is honoured as-is, including
// one that names no real view — that is what the shell already did, and
// deciding otherwise is a routing change, not an extraction.
//
// With no ?tab at all every screen gets null, meaning "leave the view app.html
// marked active" — which is Match My Room. A narrow screen used to be diverted
// to Explore because Match My Room was gated off; now that it runs on a phone,
// diverting would hide the landing view from exactly the visitors the mobile
// work was for. The one exception is a direct sign-in link: its neutral
// background is Explore, never an unrelated Match My Room session. `narrow` is
// still accepted so callers need not care.
export function initialRoute(search, { narrow = false } = {}) {
  void narrow;
  const params = new URLSearchParams(search);
  const tab = params.get('tab') || '';
  const artist = params.get('artist') || '';
  const artwork = params.get('art') || '';
  if (tab === 'artist' && artist) return {
    view: 'artist', artist, artwork, openArtist: true,
  };
  if (tab) return { view: tab, artist: null, artwork: '', openArtist: false };
  if (params.has('signin')) return {
    view: 'gallery', artist: null, artwork: '', openArtist: false,
  };
  return { view: null, artist: null, artwork: '', openArtist: false };
}

// The URL a view switch should leave behind, or null when the address bar
// already says the right thing. Recording the view makes a refresh come back
// here instead of falling back to whichever tab app.html marks active, and it
// makes every tab linkable.
//
// Leaving the artist view drops ?artist: the id belongs to the room, and
// carrying it onto Explore would make a stale share link out of a page that is
// not that artist's. Staying on the artist view keeps it, because nothing in
// the query changed.
export function nextRouteUrl(href, view) {
  const url = new URL(href);
  if (url.searchParams.get('tab') === view) return null;
  url.searchParams.set('tab', view);
  if (view !== 'artist') {
    url.searchParams.delete('artist');
    url.searchParams.delete('art');
  }
  return url.toString();
}

// A visitor-facing artist room owns the whole page: it starts at the top of the
// document behind a floating header and always reaches the fold. The artist's
// Studio presentation uses this same route and section, but it is deliberately
// the neutral application shell, so route name alone cannot decide the chrome.
// Visibility still matters so a gated/hidden artist view never owns the page.
export function isRoomFull(view, artistViewHidden, artistLayout = 'visitor') {
  return view === 'artist' && !artistViewHidden && artistLayout === 'visitor';
}
