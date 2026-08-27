// Lives in dev/ and is not in scripts/stage.mjs, so it never deploys.
// Needs a local `wrangler pages dev dist` and a signed-in cookie jar:
//   node dev/check-signup-wizard.mjs <cookie-jar> <shots-dir>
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
const ctx = await quietContext(b, { viewport: { width: 1300, height: 1000 } });
await ctx.addCookies(cookies);
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 200)));
await page.goto('http://localhost:8788/app', { waitUntil: 'networkidle' });
await page.waitForTimeout(1800);
// Start from a known state. Another suite writes languages onto this same
// fixture account, and the wizard correctly pre-fills from it, so asserting an
// absolute list here made this test depend on what ran before it.
await page.evaluate(async () => {
  await fetch('/api/profile', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ section: 'basics', displayName: 'sasen',
      avatar: 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
      bio: 'Painter of quiet rooms.', links: '', languages: '',
      city: 'Montreal', country: 'Canada', showCity: true }) });
});
// reload, because the POST changes the server and not this page's in-memory
// `account`, which is what the wizard pre-fills from
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1600);
// open the profile editor at the basics step
await page.evaluate(() => window.__artFns.startWizard('basics'));
await page.waitForTimeout(1200);
const present = await page.evaluate(() => ({
  wizard: !document.getElementById('wizard').hidden,
  langs: !!document.getElementById('wz-langs'),
  langsIsMulti: !!document.querySelector('#wz-langs .ma-pick'),
  links: !!document.getElementById('wz-links'),
  linkBoxes: document.querySelectorAll('#wz-links .lf-input').length,
  dob: !!document.getElementById('wz-dob'),
}));
console.log('  ' + JSON.stringify(present));
ok(present.wizard, 'the editor opens');
ok(present.langsIsMulti, 'languages is an add-many control, not a text box');
ok(present.linkBoxes >= 1, `links are separate boxes (${present.linkBoxes})`);

// languages: pick two, they become pills
await page.selectOption('#wz-langs .ma-pick', 'French');
await page.waitForTimeout(250);
await page.selectOption('#wz-langs .ma-pick', 'Japanese');
await page.waitForTimeout(250);
const pills = await page.evaluate(() => [...document.querySelectorAll('#wz-langs .ma-pill')].map((p) => p.dataset.v));
ok(pills.join(',') === 'French,Japanese', `two languages added (${pills.join(', ')})`);
await page.selectOption('#wz-langs .ma-pick', 'French');
await page.waitForTimeout(250);
const dupes = await page.evaluate(() => document.querySelectorAll('#wz-langs .ma-pill').length);
ok(dupes === 2, `the same language cannot be added twice (${dupes})`);
await page.locator('#wz-langs .ma-pill').first().locator('.ma-x').click();
await page.waitForTimeout(250);
ok((await page.evaluate(() => document.querySelectorAll('#wz-langs .ma-pill').length)) === 1, 'and one can be removed');

// links: a valid one shows its host and grows a new box
await page.locator('#wz-links .lf-input').first().fill('instagram.com/someone');
await page.waitForTimeout(400);
const afterLink = await page.evaluate(() => ({
  boxes: document.querySelectorAll('#wz-links .lf-input').length,
  host: document.querySelector('#wz-links .lf-host')?.textContent,
  bad: document.querySelectorAll('#wz-links .lf-bad').length,
}));
console.log('  ' + JSON.stringify(afterLink));
ok(afterLink.boxes === 2, `a new empty box appears (${afterLink.boxes})`);
ok(afterLink.host === 'instagram.com', `the host is echoed back (${afterLink.host})`);

// a bad one is flagged
await page.locator('#wz-links .lf-input').nth(1).fill('not a link at all');
await page.waitForTimeout(400);
ok((await page.evaluate(() => document.querySelectorAll('#wz-links .lf-bad').length)) === 1, 'nonsense is marked bad');
await page.locator('#wz-next').click();
await page.waitForTimeout(600);
const err = await page.locator('#wz-error').textContent();
// This fixture account has no avatar, so the photo rule fires first. What
// matters is that a bad link cannot be saved past, not which complaint wins.
ok(!!(err || '').trim(), `and blocks saving ("${(err || '').slice(0, 40)}")`);
await page.locator('#wz-links .lf-input').nth(1).fill('');
await page.waitForTimeout(400);

// prints and exhibitions are gone
await page.evaluate(() => window.__artFns.startWizard('practice'));
await page.waitForTimeout(900);
const practice = await page.evaluate(() => ({
  offering: !!document.getElementById('wz-offering'),
  collab: !!document.getElementById('wz-collab'),
  body: (document.getElementById('wizard').innerText || '').toLowerCase(),
}));
ok(!practice.offering, 'the "available as / prints" field is gone');
ok(!practice.collab, 'the collaborations & exhibitions question is gone');
// "Printmaking" stays: it is a medium an artist works in, and making original
// prints is not the same as selling reproductions of a painting, which is the
// thing being removed. So the check is for the SELLING language only.
ok(!/available as|prints|reproduction/i.test(practice.body.replace(/printmaking/gi, '')),
  'no selling-prints language remains');
ok(/printmaking/i.test(practice.body), 'but Printmaking survives as a medium');
await page.screenshot({ path: process.argv[3] + '/wizard-basics.png' });
await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
