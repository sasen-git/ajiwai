// The house rules: asked once, never again, and never from settings.
//
//   node dev/check-terms.mjs <cookie-jar> <shots-dir>
//
// Reset the fixture between runs (the whole point is that it is asked ONCE):
//   wrangler d1 execute ajiwai --local --command \
//     "UPDATE users SET terms_at=NULL, consent_train=0, consent_promo=0"
//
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
const ctx = await quietContext(b, { viewport: { width: 1300, height: 1000 } });
await ctx.addCookies(cookies);
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 180)));

await page.goto('http://localhost:8788/app', { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

// This suite's whole subject is "asked once", so it cannot run against an
// account that has already agreed. Say so, rather than failing six assertions
// in a way that reads like the feature is broken.
const already = await page.evaluate(async () =>
  !!(await fetch('/api/me').then((r) => r.json())).user?.termsAt);
if (already) {
  console.error('  this account has already agreed. Reset the fixture first:\n'
    + '    wrangler d1 execute ajiwai --local --command '
    + '"UPDATE users SET terms_at=NULL, consent_train=0, consent_promo=0"');
  await b.close();
  process.exit(2);
}

const seen = await page.evaluate(() => ({
  open: !document.getElementById('wizard').hidden,
  title: document.querySelector('#wizard .auth-title')?.textContent,
  boxes: [...document.querySelectorAll('#wizard .tm-row input')].map((i) => i.id),
  nextDisabled: document.getElementById('wz-next')?.disabled,
}));
console.log('  ' + JSON.stringify(seen));
ok(seen.open && /before you start/i.test(seen.title || ''), 'an account that never agreed is asked on arrival');
ok(seen.boxes.join(',') === 'tm-rules,tm-original,tm-train,tm-promo', `four statements (${seen.boxes.length})`);
ok(seen.nextDisabled, 'and cannot continue until they are ticked');
const gate = await page.evaluate(() => ({
  x: document.getElementById('auth-close')?.hidden,
  out: !!document.getElementById('tm-signout'),
}));
ok(gate.x, 'the X is gone, so it cannot be dismissed unread');
ok(gate.out, 'but signing out is offered, so nobody is trapped');

// the optional one alone is not enough
await page.locator('#tm-promo').check();
await page.waitForTimeout(200);
ok(await page.evaluate(() => document.getElementById('wz-next').disabled),
  'the optional one does not unlock it');
for (const id of ['tm-rules', 'tm-original', 'tm-train']) {
  await page.locator(`#${id}`).check();
  await page.waitForTimeout(150);
}
ok(!(await page.evaluate(() => document.getElementById('wz-next').disabled)),
  'all three do');
await page.screenshot({ path: process.argv[3] + '/terms.png' });

await page.locator('#wz-next').click();
await page.waitForTimeout(1800);
const saved = await page.evaluate(async () => {
  const u = (await fetch('/api/me').then((r) => r.json())).user;
  return { at: !!u.termsAt, version: u.termsVersion, train: u.consentTrain, promo: u.consentPromo };
});
console.log('  ' + JSON.stringify(saved));
ok(saved.at && saved.train, 'agreeing is recorded');
ok(!!saved.version, `with the wording's version (${saved.version})`);
ok(saved.promo === true, 'and the optional answer is kept as given');

// never again
await page.goto('http://localhost:8788/app', { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
ok(await page.evaluate(() => document.getElementById('wizard').hidden), 'and it is not asked twice');

// and it is not a settings panel
const inSettings = await page.evaluate(() => {
  const btns = [...document.querySelectorAll('#sf-edits button, #pf-edits button')];
  return btns.map((x) => x.textContent.trim().toLowerCase());
});
console.log('  edit buttons: ' + JSON.stringify(inSettings));
ok(!inSettings.some((t) => /rule|terms|before you start/.test(t)), 'it never appears as an edit panel');

// the server refuses a forged partial agreement
const forged = await page.evaluate(async () => {
  const r = await fetch('/api/profile', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ section: 'terms', version: 'x', rules: true, original: false, training: true }) });
  return r.status;
});
ok(forged === 400, `a client that skips one is refused server-side (${forged})`);
await b.close();
console.log(fail.length ? `\n${fail.length} FAILED` : '\nall passed');
process.exit(fail.length ? 1 : 0);
