// Runs before third-party scripts, analytics and first paint on both entry pages.
// Printed /app?invite= links remain valid. Only a fresh scan goes home; the
// introduction's later app visits never redirect or create a demo account.
(() => {
  const url = new URL(location.href);
  const code = String(url.searchParams.get('invite') || '').trim().slice(0, 40).toUpperCase();
  if (!code) return;
  let canPersist = false;
  try {
    sessionStorage.setItem('ajw_invite', code);
    sessionStorage.removeItem('ajw_invite_intro_done');
    canPersist = sessionStorage.getItem('ajw_invite') === code;
  } catch { /* Keep the invitation in memory when storage is unavailable. */ }
  window.ajwInviteArrival = { code, canPersist };
  url.searchParams.delete('invite');
  // Some printed cards use /?signin=1&invite=… . A fresh invitation must open
  // the welcome first, not the direct-sign-in shortcut. Leave ordinary
  // ?signin=1 links untouched when no invitation was supplied.
  url.searchParams.delete('signin');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  if (/^\/app(?:\.html)?\/?$/.test(url.pathname)) {
    // Same-origin fallback carries the code only to home, where it is scrubbed
    // immediately. Without tab storage, signup stays on that document.
    const home = canPersist ? '/?invitation=welcome' : '/?invite=' + encodeURIComponent(code);
    location.replace(home);
  }
})();
