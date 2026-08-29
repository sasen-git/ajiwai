// Deciding what the storefront shows, from the storefront.
//   MYID=<local user id> node dev/check-storefront-visibility.mjs <jar> <shots>
// Also covers the preview bar's teardown on navigation, which is the bug this
// pairs with: a fixed bar that nothing removed when you walked away from the room.
// Lives in dev/ and is not in scripts/stage.mjs, so it never deploys.
import { chromium } from 'playwright';
import { quietContext } from '/Users/sasenefrem/Ajiwai/dev/quiet-page.mjs';
import fs from 'fs';
const cookies = [];
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
  const p = line.replace(/^#HttpOnly_/, '').split('\t');
  if (p.length >= 7) cookies.push({ name: p[5], value: p[6], domain: 'localhost', path: '/' });
}
const fail = [];
const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fail.push(m); };
const b = await chromium.launch();
const ctx = await quietContext(b, { viewport: { width: 1400, height: 980 } });
await ctx.addCookies(cookies);
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 180)));
const ME = process.env.MYID;
// Fail loudly rather than navigating to artist=undefined, getting a 404 and an
// empty page, and reporting it as "no hideable blocks". A missing fixture must
// not look like a broken feature.
if (!ME) { console.error('set MYID: curl -s -b <jar> <base>/api/me'); process.exit(2); }

// make sure there is a bio and links to hide
await page.goto('http://localhost:8788/app', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.evaluate(async () => {
  await fetch('/api/profile', { method: 'POST', headers: { 'content-type': 'application/json' },
    // the basics section refuses to save without a photo, so the fixture brings
    // a 1x1 one rather than discovering that as a mystery 400
    body: JSON.stringify({ section: 'basics', displayName: 'sasen',
      avatar: 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
      bio: 'Painter of quiet rooms.', links: 'https://instagram.com/someone',
      languages: 'English, French', city: 'Montreal', country: 'Canada', showCity: true }) });
});

console.log('\n-- the control --');
await page.goto(`http://localhost:8788/app?tab=artist&artist=${ME}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2600);
const menu = await page.evaluate(() => {
  const open = document.querySelector('.vis-menu .vis-open');
  const items = [...document.querySelectorAll('.vis-menu .vis-item input')].map((i) => i.dataset.k);
  return { present: !!open, label: open?.textContent.trim(), items,
    popHidden: document.querySelector('.vis-menu .vis-pop')?.hidden,
    blocks: document.querySelectorAll('#artist-view [data-vis]').length,
    insideDetails: !!open?.closest('.ad-visibility-row'),
    ownerToolsAtTop: !!document.querySelector('.av-owner-top .av-owner-tools #av-customize')
      && !!document.querySelector('.av-owner-top .av-owner-tools #av-manage'),
    detailsOpen: document.querySelector('.av-more')?.open };
});
console.log('  ' + JSON.stringify(menu));
ok(menu.present, 'there is one control, not a switch per block');
ok(menu.label.startsWith('shown in artist details'), 'the control uses the option 2b label');
ok(menu.insideDetails, 'the visibility control is the last row of artist details');
ok(menu.ownerToolsAtTop, 'the owner tools sit in the top identity band');
ok(!menu.detailsOpen, 'artist details keep the production default (closed)');
// Every field the artist-details panel can show, each its own switch. It was
// five when the panel showed five things; it is eleven now that themes,
// inspiration, medium, training, experience, materials and generation each
// render separately and an artist may want one without the others.
const WANT = ['bio', 'tags', 'languages', 'links', 'themes', 'inspiration',
  'medium', 'training', 'experience', 'materials', 'generation'];
ok(menu.items.join(',') === WANT.join(','),
  `it lists everything hideable, in panel order (${menu.items.length} of ${WANT.length})`);
ok(menu.popHidden, 'and it starts closed');

// Artist details owns this control in option 2b, so open the disclosure first.
await page.locator('.av-more > summary').click();
// it opens by clicking, and stays open while you reach into it
await page.locator('.vis-menu .vis-open').click();
await page.waitForTimeout(250);
ok(!(await page.evaluate(() => document.querySelector('.vis-menu .vis-pop').hidden)), 'clicking opens it');
// the bug this replaces: moving the cursor onto the control must not close it
await page.locator('.vis-menu .vis-item').first().hover();
await page.waitForTimeout(300);
ok(!(await page.evaluate(() => document.querySelector('.vis-menu .vis-pop').hidden)),
  'and it does not vanish as you reach for it');

// hide the bio from the menu
await page.locator('.vis-menu input[data-k="bio"]').uncheck();
// under the confirmation's own lifetime, or this asserts that a note which has
// already faded is showing
await page.waitForTimeout(900);
const afterHide = await page.evaluate(() => ({
  off: document.querySelector('#artist-view [data-vis="bio"]')?.classList.contains('vis-off'),
  saved: !document.querySelector('.vis-menu .vis-foot')?.hidden,
}));
ok(afterHide.off, 'unticking fades the block on your own page');
ok(afterHide.saved, 'and says it saved');
await page.screenshot({ path: process.argv[3] + '/vis-menu.png' });

// it really is hidden from a visitor// close the menu before reaching past it: an open dropdown covers what is under
// it, which is what a dropdown does
await page.keyboard.press('Escape');
await page.waitForTimeout(250);
ok(await page.evaluate(() => document.querySelector('.vis-menu .vis-pop').hidden),
  'Escape closes the menu');

// it really is hidden from a visitor
await page.locator('#av-asvisitor').click();
await page.waitForTimeout(2600);
const asVisitor = await page.evaluate(() => ({
  bio: !!document.querySelector('#artist-view #pf-bio'),
  toggles: document.querySelectorAll('#artist-view .vis-toggle').length,
}));
ok(!asVisitor.bio, 'a visitor does not see the hidden bio');
ok(asVisitor.toggles === 0, 'and sees no switches');

// and the server really dropped it
const api = await page.evaluate(async (id) => {
  const d = await fetch(`/api/artists?id=${id}`).then((r) => r.json());
  return { bio: d.artist.bio, hidden: d.artist.hidden };
}, ME);
console.log('  ' + JSON.stringify(api));
ok(api.bio === '', 'the API blanks it rather than trusting the page to hide it');
ok((api.hidden || []).includes('bio'), 'and says which sections are hidden');

// put it back
await page.locator('#av-exit-visitor').click();
await page.waitForTimeout(2400);
const backOwn = await page.evaluate(() => !!document.querySelector('#artist-view [data-vis="bio"]'));
ok(backOwn, 'the owner can still see it, so it can be brought back');
await page.locator('.av-more > summary').click();
await page.locator('.vis-menu .vis-open').click();
await page.waitForTimeout(250);
await page.locator('.vis-menu input[data-k="bio"]').check();
await page.waitForTimeout(1500);
ok(!(await page.evaluate(() => document.querySelector('#artist-view [data-vis="bio"]').classList.contains('vis-off'))),
  'and bringing it back works');
await page.screenshot({ path: process.argv[3] + '/storefront-vis.png' });
// the menu is still open over the detail fields; shut it before reaching past
await page.keyboard.press('Escape');
await page.waitForTimeout(300);

console.log('\n-- the preview bar lets go --');
await page.locator('#av-customize').click();
await page.waitForTimeout(2600);
await page.locator('#rw-view').click();
await page.waitForTimeout(2400);
ok(await page.evaluate(() => !document.getElementById('rw-preview-bar').hidden), 'previewing');
await page.locator('.tab[data-tab="gallery"]').first().click();
await page.waitForTimeout(1600);
const afterNav = await page.evaluate(() => ({
  bar: !document.getElementById('rw-preview-bar')?.hidden,
  editor: !document.getElementById('room-pop').hidden,
  tab: document.querySelector('.tab.active')?.dataset.tab,
}));
console.log('  ' + JSON.stringify(afterNav));
ok(!afterNav.bar, 'walking to another tab takes the bar with it');
ok(!afterNav.editor, 'and does NOT pop the editor open over that tab');
console.log('\n-- the two doors agree --');
// The bug this replaces: the settings list posted seven fields, the server
// built nine, and `undefined !== false` made the three it never heard about
// resolve to SHOWN. Hiding a bio and then touching any settings switch put it
// back in public. The failure ran in the un-hiding direction, silently.
{
  const post = (body) => page.evaluate((b) => fetch('/api/profile', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ section: 'privacy', ...b }),
  }).then((r) => r.ok), body);
  const bioPublic = () => page.evaluate(async (id) => {
    const d = await fetch(`/api/artists?id=${id}`).then((r) => r.json());
    return !!(d.artist && d.artist.bio);
  }, ME);

  await post({ bio: false });
  ok(!(await bioPublic()), 'hiding the bio hides it');
  await post({ likes: true });
  ok(!(await bioPublic()), 'and an unrelated switch does not bring it back');

  // the payload the OLD settings form sent, verbatim. A browser running cached
  // JS must not be able to trigger this either, which is why the fix is a
  // server-side merge and not just a smaller client payload.
  await post({ publicProfile: true, likes: true, follows: false, followers: false,
    purchases: false, links: true, languages: true });
  ok(!(await bioPublic()), 'nor does the old seven-field payload from a stale client');

  // the same trap in the public_profile column
  await post({ publicProfile: false });
  ok(await page.evaluate(async (id) => (await fetch(`/api/artists?id=${id}`)
    .then((r) => r.json())).error === 'not found', ME), 'a private profile is private');
  await post({ likes: false });
  ok(await page.evaluate(async (id) => (await fetch(`/api/artists?id=${id}`)
    .then((r) => r.json())).error === 'not found', ME),
  'and a patch that never mentions publicProfile does not publish it');
  await post({ publicProfile: true, bio: true });
  ok(await bioPublic(), 'and it all comes back');
}

await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
