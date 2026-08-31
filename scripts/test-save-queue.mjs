// The autosave serialisation rules, exercised through their real behaviour:
// every save is driven by a controllable promise, so "a reply arrives while
// newer typing is in the buffer" is a thing this file can actually stage rather
// than describe.
import assert from 'node:assert/strict';
import { createSaveQueue } from '../js/save-queue.js';
import { runFinish } from '../js/upload-studio.js';

let ran = 0;
const test = async (name, fn) => {
  try {
    await fn();
    ran += 1;
    console.log(`  PASS ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}`);
    throw error;
  }
};

// A save whose completion the test decides.
function deferredSaver() {
  const calls = [];
  const save = (revision) => {
    let resolve; let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    calls.push({ revision, resolve, reject });
    return promise;
  };
  return { save, calls };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

await test('a save that finishes with nothing newer marks the work saved', async () => {
  const { save, calls } = deferredSaver();
  const q = createSaveQueue({ save });
  q.markDirty();
  const flushed = q.flush();
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].revision, 1, 'the payload carries the revision it was built from');
  assert.equal(q.dirty, true, 'still dirty until the server has answered');
  calls[0].resolve('saved-1');
  assert.equal(await flushed, 'saved-1');
  assert.equal(q.dirty, false);
  assert.equal(q.settled, true);
});

await test('typing during an in-flight save keeps the editor dirty', async () => {
  const { save, calls } = deferredSaver();
  const states = [];
  const q = createSaveQueue({ save, onState: (k) => states.push(k) });
  q.markDirty();                       // revision 1
  const flushed = q.flush();
  await settle();
  q.markDirty();                       // revision 2, typed mid-flight
  calls[0].resolve('saved-1');         // the reply to revision 1 lands
  await settle();
  assert.equal(q.dirty, true, 'revision 2 has not reached the server');
  assert.equal(q.settled, false);
  assert.ok(!states.slice(states.lastIndexOf('unsaved')).includes('saved'),
    'the indicator must not claim "saved" while newer work is unsent');
  // and the follow-up save must go out on its own, without another keystroke
  assert.equal(calls.length, 2, 'a second save was sent for the newer revision');
  assert.equal(calls[1].revision, 2);
  calls[1].resolve('saved-2');
  assert.equal(await flushed, 'saved-2');
  assert.equal(q.dirty, false);
  assert.equal(q.settled, true);
  assert.equal(q.savedRevision, 2);
});

await test('a stale reply cannot overwrite newer editor state', async () => {
  const { save, calls } = deferredSaver();
  const q = createSaveQueue({ save });
  q.markDirty();
  const first = q.flush();
  await settle();
  q.markDirty();
  q.markDirty();                       // two more edits: revision 3
  calls[0].resolve('stale');           // the old reply arrives last
  await settle();
  assert.equal(q.savedRevision, 1, 'the stale reply acknowledges only its own revision');
  assert.equal(q.dirty, true);
  calls[1].resolve('fresh');
  await first;
  assert.equal(q.savedRevision, 3);
  assert.equal(q.dirty, false);
});

await test('two flushes never overlap', async () => {
  const { save, calls } = deferredSaver();
  const q = createSaveQueue({ save });
  q.markDirty();
  const a = q.flush();
  const b = q.flush();
  await settle();
  assert.equal(calls.length, 1, 'the second flush waits rather than racing');
  calls[0].resolve('one');
  await Promise.all([a, b]);
  assert.equal(calls.length, 1, 'and needs no second write, since nothing changed');
  assert.equal(q.dirty, false);
});

await test('a failed save stays dirty and says so', async () => {
  const { save, calls } = deferredSaver();
  const states = [];
  const q = createSaveQueue({ save, onState: (k) => states.push(k) });
  q.markDirty();
  const flushed = q.flush();
  await settle();
  calls[0].reject(new Error('offline'));
  await assert.rejects(flushed, /offline/);
  assert.equal(q.dirty, true, 'a failed save must never look like a finished one');
  assert.equal(q.settled, false);
  assert.equal(states.at(-1), 'failed');
  // and the work is still there to be sent again
  const retry = q.flush();
  await settle();
  calls[1].resolve('ok');
  await retry;
  assert.equal(q.dirty, false);
});

await test('an edit made during a failed save is not lost either', async () => {
  const { save, calls } = deferredSaver();
  const q = createSaveQueue({ save });
  q.markDirty();
  const flushed = q.flush();
  await settle();
  q.markDirty();
  calls[0].reject(new Error('offline'));
  await assert.rejects(flushed, /offline/);
  assert.equal(q.revision, 2);
  assert.equal(q.dirty, true);
  assert.equal(q.savedRevision, -1, 'nothing has ever been acknowledged');
});

await test('Finish during an in-flight autosave waits, and its payload lands last', async () => {
  // The Review step's save is the only one that carries photographs, so it has
  // to be the last word. Before the barrier it called the network directly,
  // past the queue: two writes to the same listing, unordered.
  const sent = [];
  const { save, calls } = deferredSaver();
  const q = createSaveQueue({
    save: (rev) => { sent.push(`autosave r${rev}`); return save(rev); },
  });
  q.markDirty();
  const auto = q.flush();               // an autosave goes out
  await settle();
  assert.equal(sent.length, 1, 'the autosave is in the air');

  // the artist presses Finish while it is still running
  let finishResolve;
  const finishRequest = new Promise((r) => { finishResolve = r; });
  const finish = q.exclusive(() => { sent.push('FINISH (with photos)'); return finishRequest; });
  await settle();
  assert.deepEqual(sent, ['autosave r1'],
    'Finish has NOT gone out yet: it is waiting for the lane');

  calls[0].resolve('autosaved');
  await auto;
  await settle();
  assert.deepEqual(sent, ['autosave r1', 'FINISH (with photos)'],
    'and only then does it go, so the two never overlap');

  finishResolve('finished');
  assert.equal(await finish, 'finished');
  assert.deepEqual(sent, ['autosave r1', 'FINISH (with photos)'],
    'the deliberate payload is the last thing written');
  assert.equal(q.dirty, false);
  assert.equal(q.settled, true);
});

await test('the barrier holds the lane against an autosave started behind it', async () => {
  const sent = [];
  const { save, calls } = deferredSaver();
  const q = createSaveQueue({ save: (rev) => { sent.push(`autosave r${rev}`); return save(rev); } });
  q.markDirty();
  let finishResolve;
  const finish = q.exclusive(() => {
    sent.push('FINISH');
    return new Promise((r) => { finishResolve = r; });
  });
  await settle();
  const late = q.flush();               // a timer fires mid-Finish
  await settle();
  assert.deepEqual(sent, ['FINISH'], 'the autosave waits its turn rather than racing');
  finishResolve('finished');
  assert.equal(await finish, 'finished');
  await settle();
  // nothing changed while Finish ran, so the queued autosave has nothing to do
  assert.deepEqual(sent, ['FINISH'], 'and finds nothing left to send');
  assert.equal(await late, 'finished');
  assert.equal(calls.length, 0, 'no second write to the same listing');
});

await test('an edit made during Finish is not reported as saved', async () => {
  const { save } = deferredSaver();
  const q = createSaveQueue({ save });
  q.markDirty();
  let done;
  const finish = q.exclusive(() => new Promise((r) => { done = r; }));
  await settle();
  q.markDirty();                        // typed while Finish was in the air
  done('finished');
  await finish;
  assert.equal(q.dirty, true, 'the newer edit is still unsent');
  assert.equal(q.settled, false, 'and the indicator must not say saved');
});

/* ---------------------------------------------- the caller, not the queue -- */
// The queue keeping an edit dirty is only half the guarantee. The studio used
// to close the moment the request came back, and closing cancels the pending
// autosave, so a mid-request edit was discarded by the CALLER while the queue
// was still correctly refusing to call it saved. These exercise that caller.

function finishHarness({ published = true, editDuringRequest = false } = {}) {
  const log = [];
  let release;
  const request = new Promise((r) => { release = r; });
  const q = createSaveQueue({ save: async () => 'autosaved' });
  const calls = { frozen: [], closed: 0, saved: [], stillDirty: 0 };
  const finish = runFinish({
    published,
    queue: q,
    save: () => { log.push('save'); return request; },
    submit: async (listing) => { log.push('submit'); return `${listing}+submitted`; },
    freeze: (on) => { calls.frozen.push(on); if (on) log.push('freeze'); else log.push('unfreeze'); },
    close: () => { calls.closed += 1; log.push('close'); },
    onSaved: (l) => calls.saved.push(l),
    fallback: 'fallback',
    onStillDirty: () => { calls.stillDirty += 1; log.push('refused to close'); },
  });
  return { q, log, calls, finish, release, edit: () => q.markDirty(), editDuringRequest };
}

await test('Finish freezes the controls before its request goes out', async () => {
  const h = finishHarness();
  await settle();
  assert.deepEqual(h.log, ['freeze', 'save'], 'frozen first, then sent');
  assert.deepEqual(h.calls.frozen, [true]);
  h.release('saved-listing');
  await h.finish;
  assert.equal(h.calls.closed, 1);
  assert.deepEqual(h.calls.saved, ['saved-listing']);
});

await test('an edit that lands during Finish stops the studio closing', async () => {
  const h = finishHarness();
  await settle();
  h.edit();                       // a control the freeze missed, or a stray change
  h.release('saved-listing');
  const outcome = await h.finish;
  assert.equal(outcome.closed, false, 'the studio must NOT close over an unsaved edit');
  assert.equal(h.calls.closed, 0, 'close() was never called');
  assert.equal(h.calls.stillDirty, 1, 'and the artist is told why');
  assert.deepEqual(h.calls.saved, [], 'nor is it reported as saved');
  assert.deepEqual(h.calls.frozen, [true, false], 'the controls are usable again');
  assert.equal(h.q.dirty, true, 'the edit is still there to be sent');
});

await test('a failed Finish unfreezes and closes nothing', async () => {
  const h = finishHarness();
  await settle();
  const boom = new Error('network went away');
  h.release(Promise.reject(boom));
  await assert.rejects(h.finish, /network went away/);
  assert.equal(h.calls.closed, 0, 'their work stays on screen');
  assert.deepEqual(h.calls.frozen, [true, false]);
  assert.deepEqual(h.calls.saved, []);
});

await test('the draft path saves and submits inside one exclusive turn', async () => {
  const h = finishHarness({ published: false });
  await settle();
  assert.deepEqual(h.log, ['freeze', 'save'], 'submit waits for the save');
  h.release('draft-listing');
  const outcome = await h.finish;
  assert.deepEqual(h.log, ['freeze', 'save', 'submit', 'close']);
  assert.equal(outcome.result, 'draft-listing+submitted');
  assert.equal(h.calls.closed, 1);
});

await test('an autosave cannot start while Finish holds the lane', async () => {
  const h = finishHarness();
  await settle();
  const late = h.q.flush();       // a timer fires mid-Finish
  await settle();
  assert.deepEqual(h.log, ['freeze', 'save'], 'no second request went out');
  h.release('saved-listing');
  await h.finish;
  await late;
  assert.deepEqual(h.log, ['freeze', 'save', 'close']);
});

console.log(`\n${ran} of 14 autosave serialisation checks ran, all passing`);
assert.equal(ran, 14);
