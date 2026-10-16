import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { INVITATION_STEPS, invitationStep, invitationPath, createInviteIntroduction } from '../js/invite-introduction.js';
import { invitationShowcaseKind } from '../js/invitation-showcase.js';
import { ROOM_EXAMPLE } from '../js/invitation-example-data.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`PASS ${name}`); };
const source = readFileSync(new URL('../js/invite-arrival.js', import.meta.url), 'utf8');
function arrival(href, unavailable = false) {
  const data = new Map([['ajw_invite_intro_done', '1']]);
  const result = { data, redirect: null, clean: null, window: {} };
  vm.runInNewContext(source, {
    URL, window: result.window,
    location: { href, replace: (path) => { result.redirect = path; } },
    history: { replaceState: (_, __, path) => { result.clean = path; } },
    sessionStorage: {
      setItem: (k, v) => { if (unavailable) throw new Error('blocked'); data.set(k, v); },
      getItem: (k) => data.get(k), removeItem: (k) => data.delete(k),
    },
  });
  return result;
}
test('printed app QR links arrive at home without leaking the code into the destination', () => {
  const r = arrival('https://ajiw.ai/app?invite=ajw-test&tab=match');
  assert.equal(r.redirect, '/?invitation=welcome');
  assert.equal(r.clean, '/app?tab=match');
  assert.equal(r.data.get('ajw_invite'), 'AJW-TEST');
  assert.equal(r.data.has('ajw_invite_intro_done'), false);
});
test('direct homepage invitations are scrubbed and retained in memory', () => {
  const r = arrival('https://ajiw.ai/?invite=AJW-TEST');
  assert.equal(r.redirect, null);
  assert.equal(r.clean, '/');
  assert.equal(r.window.ajwInviteArrival.code, 'AJW-TEST');
});
test('printed invitation links override direct sign-in on every supported entry page', () => {
  for (const path of ['/', '/index.html', '/app', '/app.html']) {
    for (const unavailable of [false, true]) {
      const r = arrival(`https://ajiw.ai${path}?signin=1&invite=ajw-test&utm_source=card#top`, unavailable);
      assert.equal(r.clean, `${path}?utm_source=card#top`);
      assert.equal(r.window.ajwInviteArrival.code, 'AJW-TEST');
      assert.equal(r.window.ajwInviteArrival.canPersist, !unavailable);
      assert.equal(r.redirect, path.startsWith('/app')
        ? unavailable ? '/?invite=AJW-TEST' : '/?invitation=welcome' : null);
    }
  }
});
test('ordinary direct sign-in is unchanged without a nonblank invitation', () => {
  for (const query of ['?signin=1', '?signin=1&invite=', '?signin=1&invite=%20']) {
    const r = arrival(`https://ajiw.ai/${query}`);
    assert.equal(r.clean, null);
    assert.equal(r.redirect, null);
    assert.equal(r.window.ajwInviteArrival, undefined);
  }
});
test('blocked storage retains the code through the same-origin home handoff', () => {
  const r = arrival('https://ajiw.ai/app?invite=AJW-TEST', true);
  assert.equal(r.redirect, '/?invite=AJW-TEST');
  const home = arrival('https://ajiw.ai' + r.redirect, true);
  assert.equal(home.redirect, null);
  assert.equal(home.clean, '/');
  assert.equal(home.window.ajwInviteArrival.code, 'AJW-TEST');
  assert.equal(home.window.ajwInviteArrival.canPersist, false);
});
test('ordinary navigation and introduction steps never restart a scan', () => {
  for (const path of ['/app?tab=studio', '/app?tab=gallery&invitation=explore', '/']) {
    const r = arrival('https://ajiw.ai' + path);
    assert.equal(r.redirect, null); assert.equal(r.clean, null);
  }
});
test('tour routes are fixed local pages and reject arbitrary keys', () => {
  INVITATION_STEPS.forEach((step, i) => {
    assert.equal(invitationStep(new URL(invitationPath(i), 'https://ajiw.ai').search), i);
    assert.ok(invitationPath(i).startsWith('/'));
  });
  assert.equal(invitationStep('?invitation=https://elsewhere.test'), -1);
  assert.equal(invitationPath(-1), null);
});
test('three concise feature stops explain community filters and the gallery', () => {
  assert.deepEqual(INVITATION_STEPS.map((s) => s.key), ['welcome', 'explore', 'match', 'match-analysis', 'match-results', 'storefront', 'ready']);
  for (const word of ['Black', 'LGBTQ+', 'emerging', 'students', 'country']) {
    assert.ok(INVITATION_STEPS[1].copy.includes(word));
  }
  assert.ok(INVITATION_STEPS.every((s) => (s.copy + s.detail).split(/\s+/).length < 55));
});
test('room beats share a page and screenshot routing is restricted to the demo invitation', () => {
  assert.equal(INVITATION_STEPS[2].path, INVITATION_STEPS[3].path);
  assert.equal(INVITATION_STEPS[3].path, INVITATION_STEPS[4].path);
  assert.equal(invitationShowcaseKind('?tab=match&invitation=match-analysis'), 'room');
  assert.equal(invitationShowcaseKind('?tab=artist&artist=demo-vangogh&invitation=storefront'), 'storefront');
  for (const search of ['?tab=match', '?tab=artist&artist=real&invitation=storefront', '?tab=studio&invitation=match']) {
    assert.equal(invitationShowcaseKind(search), null);
  }
});
test('example assets retain honest museum attribution, budget and calibrated size constraints', () => {
  assert.equal(ROOM_EXAMPLE.matches.length, 3);
  assert.ok(ROOM_EXAMPLE.palette.every((color) => /^rgb\(/.test(color)));
  const catalog = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url))).works;
  for (const work of ROOM_EXAMPLE.matches) {
    const original = catalog.find((w) => w.id === work.id);
    assert.equal(original.forSale, false);
    assert.equal(original.license, 'public-domain');
    assert.equal(original.source, work.source);
    assert.ok(work.price <= ROOM_EXAMPLE.criteria.budget);
    assert.ok(Math.abs(work.fit.effW - 100) <= 25 && Math.abs(work.fit.effH - 80) <= 20);
    assert.ok(readFileSync(new URL('..' + work.image, import.meta.url)).length < 35000);
  }
  assert.ok(readFileSync(new URL('../assets/invitation/room.webp', import.meta.url)).length < 60000);
  assert.ok(readFileSync(new URL('../assets/invitation/storefront-phone.jpg', import.meta.url)).length < 120000);
});
test('constructing the introduction has no side effects', () => {
  assert.deepEqual(Object.keys(createInviteIntroduction()), ['init', 'dismiss']);
});
console.log(`${passed} invitation introduction checks passed`);
