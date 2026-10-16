// The homepage's account UI must not depend on the decorative hero JSON,
// images, or animation finishing. Authentication itself remains shared.
import { createAuthController } from './auth-controller.js?v=1';
import { createInviteIntroduction } from './invite-introduction.js?v=1';
import { createAnalyticsController } from './analytics-controller.js?v=1';

// The QR homepage needs the same milestone collection and opt-out behavior as
// the app. No third-party pixel or invitation token is sent to analytics.
const analytics = createAnalyticsController();
if (window.ajwInviteArrival?.code || new URLSearchParams(location.search).has('invitation')) {
  analytics.page('home');
  analytics.init();
}

const $ = (id) => document.getElementById(id);
const go = (url) => () => { location.href = url; };
$('site-logo').addEventListener('click', go('/'));
document.querySelectorAll('.tab[data-tab]').forEach((tab) =>
  tab.addEventListener('click', go('/app?tab=' + tab.dataset.tab)));
for (const [id, url] of Object.entries({
  'saved-btn': '/app?tab=saved', 'orders-btn': '/app?tab=orders',
  'studio-btn': '/app?tab=studio', 'admin-btn': '/app?tab=admin',
  'settings-btn': '/app?tab=settings', 'notif-btn': '/app?notifications=1',
})) $(id).addEventListener('click', go(url));

let invitation;
const noop = () => {};
const auth = createAuthController({
  $, switchTab: (view) => {
    if (view === 'match' && !auth.getAccount()) { location.reload(); return; }
    location.href = `/app?tab=${encodeURIComponent(view)}`;
  },
  startWizard: go('/app'), maybeStartWelcomeTour: noop,
  likedSet: new Set(), loadLikes: async () => {}, adoptMediumSel: () => false,
  renderExplore: noop, renderGallery: noop, adoptPins: noop,
  loadNotifications: noop, renderSavedRooms: noop, loadConnect: noop,
  openArtistView: (id) => { location.href = `/app?tab=artist&artist=${encodeURIComponent(id)}`; },
  state: { catalog: [] }, landSignedInAccount: false, deferLinkedInvite: true,
  beforeAuthOpen: () => invitation?.dismiss(),
});
// Capture transient routing before the auth controller scrubs the invitation.
const signin = new URLSearchParams(location.search).has('signin');
auth.initAuthUi();
invitation = createInviteIntroduction({
  getAccount: auth.getAccount, accountReady: auth.accountReady, openAuthPop: auth.openAuthPop,
});
if (signin) {
  auth.openAuthPop({ land: true });
  const url = new URL(location.href);
  url.searchParams.delete('signin');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
} else void invitation.init();

export const whoami = auth.accountReady.then(() => auth.getAccount());
whoami.then((user) => {
  // The public header owns ancillary buttons (notably the bell), while the
  // shared auth controller paints its account/role controls.
  window.ajwHdr?.paint(user, !!user?.demo);
  if (!user || user.demo) return;
  fetch('/api/notifications').then((r) => r.ok ? r.json() : null).then((data) => {
    if (!data) return;
    $('notif-btn').classList.toggle('has-unread', data.unread > 0);
    $('notif-btn').title = data.unread ? `${data.unread} new` : 'Notifications';
  }).catch(() => { /* The header remains usable without a count. */ });
});
