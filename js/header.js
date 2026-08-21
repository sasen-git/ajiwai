// The account row for the pages that are documents rather than the app:
// /about, /faq and /privacy. It mirrors the app's own header for a real
// sign-in or the persisted demo view, as plain links back into /app.
//
// One copy, shared by all three. It used to live inline in about.html only,
// which is how that page ended up with a grey gear where every other page has
// a blue one, and no sign-out link at all.
//
// The ids matter: css/header.css styles the gear by #settings-btn and puts the
// sign-out link on its own line by #signout-btn, exactly as it does for the
// buttons the app and the home page render server-side.
(async () => {
  const box = document.getElementById('acct-links');
  if (!box) return;

  let user = null;
  try {
    const r = await fetch('/api/me');
    if (r.ok) user = (await r.json()).user;
  } catch { /* static dev server, no API */ }

  let demo = false;
  if (!user && sessionStorage.getItem('ajw_demo') === '1') {
    demo = true;
    user = { name: 'Vincent van Gogh', roles: ['artist'] };
  }

  if (!user) {
    box.innerHTML = '<a class="signin-link" id="signin-btn" href="/app?signin=1">sign in</a>';
    box.hidden = false;
    return;
  }

  const links = [];
  links.push('<a href="/app?tab=saved">♥ saved</a>');
  if (!demo) links.push('<a href="/app?tab=orders">orders</a>');
  if ((user.roles || []).includes('artist')) links.push('<a href="/app?tab=studio">studio</a>');
  if (user.isAdmin) links.push('<a href="/app?tab=admin">backstage</a>');
  links.push(`<a class="who" id="account-name" href="/app?tab=profile"${demo ? ' title="demo view"' : ''}>${(user.name || user.email || '').replace(/[<>&]/g, '')}</a>`);
  links.push('<a id="settings-btn" href="/app?tab=settings" title="Settings">⚙</a>');
  links.push('<a id="signout-btn" href="#">sign out</a>');
  box.innerHTML = links.join('');
  box.hidden = false;

  document.getElementById('signout-btn').addEventListener('click', async (e) => {
    e.preventDefault();
    if (sessionStorage.getItem('ajw_demo') === '1') {
      sessionStorage.removeItem('ajw_demo');
      location.reload();
      return;
    }
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  });
})();
