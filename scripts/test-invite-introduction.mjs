import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { INVITATION_STEPS, invitationStep, invitationPath, createInviteIntroduction } from '../js/invite-introduction.js';
import { invitationShowcaseKind, ROOM_ILLUSTRATION_NOTE, TASTE_EXAMPLE } from '../js/invitation-showcase.js';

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
test('four concise feature stops explain communities, matching, Tastemaker and the gallery', () => {
  assert.deepEqual(INVITATION_STEPS.map((s) => s.key), ['welcome', 'explore', 'match', 'match-analysis', 'match-results', 'taste', 'taste-room', 'storefront', 'ready']);
  for (const word of ['Black', 'LGBTQ+', 'emerging', 'students', 'country']) {
    assert.ok(INVITATION_STEPS[1].copy.includes(word));
  }
  assert.ok(INVITATION_STEPS[1].copy.startsWith('Buyers can discover New York–based artists, Black artists, LGBTQ+ artists'));
  assert.equal(INVITATION_STEPS[1].detail, 'Artists choose which details to share publicly.');
  assert.ok(INVITATION_STEPS.every((s) => (s.copy + s.detail).split(/\s+/).length < 55));
  assert.equal(INVITATION_STEPS[0].label, '', 'the welcome starts with its title, without an extra invitation label');
  assert.equal(INVITATION_STEPS[0].next, 'Quick tour');
  assert.equal(INVITATION_STEPS.find(s => s.key === 'storefront').next, 'ready to get started?');
  assert.equal(INVITATION_STEPS.at(-1).title, 'create my gallery');
  assert.equal(INVITATION_STEPS.at(-1).nextIconOnly, true, 'signup keeps its accessible name with only an arrow visible');
  assert.equal(INVITATION_STEPS.at(-1).next, 'create my gallery', 'finishing the tour is not described as skipping it');
});
test('room measurement, analysis and results share the same compact companion', () => {
  const steps = INVITATION_STEPS.filter(s => s.key.startsWith('match'));
  assert.equal(steps.length, 3);
  for (const step of steps) {
    assert.equal(step.title, 'Make room for art');
    for (const key of ['copy', 'criteria', 'detail', 'label']) assert.equal(step[key], steps[0][key]);
  }
  assert.equal(steps[0].next, 'analyze this room');
  assert.equal(steps[2].next, 'meet Tastemaker');
});
test('Tastemaker has two concise choices with the supplied paintings and matching bedroom photos', () => {
  const step = INVITATION_STEPS.find(s => s.key === 'taste');
  const roomStep = INVITATION_STEPS.find(s => s.key === 'taste-room');
  assert.equal(step.title, 'Learn my taste');
  assert.ok(step.copy.includes('two parts') && step.copy.includes('What kind of art'));
  assert.equal(step.detail, 'Select your preferred piece to continue.');
  assert.equal(roomStep.title, 'Tune a room');
  assert.ok(roomStep.copy.includes('A piece you love on its own might not be the one you’d choose for a room.'));
  assert.equal(roomStep.next, 'see an example storefront gallery');
  assert.equal(step.path, roomStep.path);
  assert.equal(invitationShowcaseKind('?tab=taste&invitation=taste'), 'taste');
  assert.equal(invitationShowcaseKind('?tab=taste&invitation=taste-room'), 'taste');
  assert.equal(invitationShowcaseKind('?tab=taste'), null);
  assert.equal(invitationShowcaseKind('?tab=gallery&invitation=taste'), null);
  assert.deepEqual(TASTE_EXAMPLE.art.map(item => item.src.split('/').at(-1).split('?')[0]),
    ['cat-still-life.webp', 'blue-still-life.webp']);
  assert.deepEqual(TASTE_EXAMPLE.rooms.map(item => item.src.split('/').at(-1).split('?')[0]),
    ['bedroom-original.webp', 'bedroom-floral.webp']);
  assert.deepEqual(TASTE_EXAMPLE.rooms.map(({ width, height }) => [width, height]), [[800, 966], [800, 966]],
    'Complete bedroom photos retain identical framing, not overlays of the Part 1 paintings');
  assert.match(TASTE_EXAMPLE.roomCredit, /Camila Mae Navas/);
  assert.match(TASTE_EXAMPLE.roomCredit, /variation.*illustration/i);
});
test('Tastemaker web copies are compact, versioned and preserve the full painting proportions', () => {
  let total = 0;
  for (const item of [...TASTE_EXAMPLE.art, ...TASTE_EXAMPLE.rooms]) {
    const [path, query] = item.src.split('?');
    assert.ok(path.startsWith('/assets/invitation/taste/'));
    const bytes = readFileSync(new URL('..' + path, import.meta.url));
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
    assert.equal(new URLSearchParams(query).get('v'), createHash('sha256').update(bytes).digest('hex').slice(0, 8));
    assert.ok(bytes.length < 125000, `One image stays under 125KB: ${path}`);
    assert.equal(item.width, 800);
    total += bytes.length;
  }
  assert.ok(total < 400000, `Four images, not megabyte originals: ${total}`);
  for (const [i, ratio] of [2580 / 2384, 4574 / 3676].entries()) {
    assert.ok(Math.abs(TASTE_EXAMPLE.art[i].width / TASTE_EXAMPLE.art[i].height - ratio) < 0.001);
  }
});
test('room beats share a page and gallery routing is restricted to the demo invitation', () => {
  assert.equal(INVITATION_STEPS[2].path, INVITATION_STEPS[3].path);
  assert.equal(INVITATION_STEPS[3].path, INVITATION_STEPS[4].path);
  assert.equal(invitationShowcaseKind('?tab=match&invitation=match-analysis'), 'room');
  assert.equal(invitationShowcaseKind('?tab=artist&artist=demo-vangogh&invitation=storefront'), 'storefront');
  for (const search of ['?tab=match', '?tab=artist&artist=real&invitation=storefront', '?tab=studio&invitation=match']) {
    assert.equal(invitationShowcaseKind(search), null);
  }
});
test('homepage reveal reuses a credited lightweight room and aligned artwork pair', () => {
  const room = JSON.parse(readFileSync(new URL('../hero/hero-data.json', import.meta.url))).rooms.find((r) => r.id === 'img5');
  assert.ok(room.credit.full.includes('The Modern House'));
  assert.equal(room.aspect, 1.5);
  assert.equal(room.palette.length, 5);
  let size = 0;
  for (const asset of [room.empty, room.overlays[0].img]) {
    size += readFileSync(new URL('../hero/assets/' + asset.split('?')[0], import.meta.url)).length;
  }
  assert.ok(size < 200000, `Visible pair must stay lightweight: ${size} bytes`);
  assert.ok(room.overlays[0].rect.every((n) => n > 0 && n < 1));
  assert.ok(ROOM_ILLUSTRATION_NOTE.includes('not a live recommendation'));
  assert.equal(INVITATION_STEPS[4].detail, '', 'the clarification belongs beneath the card, not inside it');
});
test('constructing the introduction has no side effects', () => {
  assert.deepEqual(Object.keys(createInviteIntroduction()), ['init', 'dismiss']);
});
console.log(`${passed} invitation introduction checks passed`);
