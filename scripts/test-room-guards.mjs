// Match My Room reliability rules: overlapping photo loads, busy controls,
// abandoned gestures, single-flight saves, storage failures, and the record
// shapes that must keep opening.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const test = (name, fn) => {
  try { fn(); console.log(`  PASS ${name}`); }
  catch (e) { console.error(`  FAIL ${name}`); throw e; }
};
const asyncTest = async (name, fn) => {
  try { await fn(); console.log(`  PASS ${name}`); }
  catch (e) { console.error(`  FAIL ${name}`); throw e; }
};

// --- no browser is touched by importing these rules -------------------------
const touched = [];
const NAMES = ['window', 'document', 'localStorage', 'sessionStorage', 'indexedDB'];
const saved = new Map();
for (const n of NAMES) {
  saved.set(n, Object.getOwnPropertyDescriptor(globalThis, n));
  Object.defineProperty(globalThis, n, {
    configurable: true,
    get() { touched.push(n); throw new Error(`room-guards read ${n} at import time`); },
  });
}
{ // positive control
  let fired = false;
  try { void globalThis.document; } catch { fired = true; }
  assert.equal(fired, true, 'global trap did not fire — this test cannot detect anything');
  assert.deepEqual(touched, ['document']);
  touched.length = 0;
}
const mod = await import('../js/room-guards.js');
const importTouched = [...touched];
for (const [n, d] of saved) { if (d) Object.defineProperty(globalThis, n, d); else delete globalThis[n]; }

const {
  MAX_ROOM_PX, DRAG_STATE_KEYS, fitDimensions, createRoomLoadGuard, runRoomLoad,
  clearDragState, captureGesture, restoreGesture, createSaveGuard, saveErrorMessage,
  takeFile, projectRoomSource, shouldStorePhoto,
} = mod;

test('importing the rules touches no browser global', () => {
  assert.deepEqual(importTouched, []);
});

// --- the working resolution -------------------------------------------------

test('a phone photo is cut to the working cap, keeping its aspect and orientation', () => {
  assert.equal(MAX_ROOM_PX, 2400);
  const landscape = fitDimensions(4032, 3024);
  assert.deepEqual(landscape, { width: 2400, height: 1800, scale: 2400 / 4032 });
  const portrait = fitDimensions(3024, 4032);          // the same photo held upright
  assert.deepEqual(portrait, { width: 1800, height: 2400, scale: 2400 / 4032 });
  assert.ok(landscape.width >= landscape.height, 'landscape stays landscape');
  assert.ok(portrait.height >= portrait.width, 'portrait stays portrait');
});

test('an image already within the cap is never re-encoded', () => {
  assert.equal(fitDimensions(2400, 1800), null, 'exactly at the cap is left alone');
  assert.equal(fitDimensions(1058, 700), null);
  assert.equal(fitDimensions(0, 0), null, 'an unmeasurable image is left alone');
  assert.equal(fitDimensions(undefined, undefined), null);
});

// --- overlapping photo loads ------------------------------------------------

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

await asyncTest('the newest photo wins when two loads overlap', async () => {
  const busy = [];
  const guard = createRoomLoadGuard({ setBusy: (b) => busy.push(b) });
  const started = [];
  const first = deferred();
  const second = deferred();

  const a = runRoomLoad(guard, { decode: () => first.promise, start: (v) => started.push(v) });
  const b = runRoomLoad(guard, { decode: () => second.promise, start: (v) => started.push(v) });

  second.resolve('second');       // the newer photo finishes first
  assert.deepEqual(await b, { applied: true, reason: 'loaded' });
  first.resolve('first');         // the older one lands afterwards
  assert.deepEqual(await a, { applied: false, reason: 'superseded' });

  assert.deepEqual(started, ['second'], 'only the newest photo ever started a session');
});

await asyncTest('a stale success cannot update the workspace, in either finishing order', async () => {
  const guard = createRoomLoadGuard();
  const started = [];
  const first = deferred();
  const second = deferred();
  const a = runRoomLoad(guard, { decode: () => first.promise, start: (v) => started.push(v) });
  const b = runRoomLoad(guard, { decode: () => second.promise, start: (v) => started.push(v) });
  first.resolve('first');         // the older photo finishes first this time
  assert.deepEqual(await a, { applied: false, reason: 'superseded' });
  second.resolve('second');
  assert.deepEqual(await b, { applied: true, reason: 'loaded' });
  assert.deepEqual(started, ['second']);
});

await asyncTest('a stale failure cannot put an error over a room that loaded fine', async () => {
  const guard = createRoomLoadGuard();
  const started = [];
  const failures = [];
  const slowBad = deferred();
  const good = deferred();
  const a = runRoomLoad(guard, {
    decode: () => slowBad.promise, start: (v) => started.push(v), fail: (e) => failures.push(e),
  });
  const b = runRoomLoad(guard, {
    decode: () => good.promise, start: (v) => started.push(v), fail: (e) => failures.push(e),
  });
  good.resolve('good');
  assert.deepEqual(await b, { applied: true, reason: 'loaded' });
  slowBad.reject(Object.assign(new Error('room decode'), { reason: 'decode' }));
  assert.deepEqual(await a, { applied: false, reason: 'superseded' });
  assert.deepEqual(failures, [], 'the abandoned photo said nothing');
  assert.deepEqual(started, ['good']);
});

await asyncTest('the controls stay busy until the newest load has settled', async () => {
  const busy = [];
  const guard = createRoomLoadGuard({ setBusy: (b) => busy.push(b) });
  const first = deferred();
  const second = deferred();
  const a = runRoomLoad(guard, { decode: () => first.promise, start: () => {} });
  assert.deepEqual(busy, [true], 'busy the moment a photo is chosen');
  const b = runRoomLoad(guard, { decode: () => second.promise, start: () => {} });
  assert.deepEqual(busy, [true], 'still busy, not toggled by the second choice');
  first.resolve('first');
  await a;
  assert.deepEqual(busy, [true], 'the superseded load must not hand the controls back');
  assert.equal(guard.busy, true);
  second.resolve('second');
  await b;
  assert.deepEqual(busy, [true, false], 'the newest load hands them back, once');
  assert.equal(guard.busy, false);
});

await asyncTest('the controls come back after a failure, and the next photo still loads', async () => {
  const busy = [];
  const guard = createRoomLoadGuard({ setBusy: (b) => busy.push(b) });
  const failures = [];
  const bad = await runRoomLoad(guard, {
    decode: () => Promise.reject(Object.assign(new Error('room decode'), { reason: 'decode' })),
    start: () => {},
    fail: (e) => failures.push(e.reason),
  });
  assert.deepEqual(bad, { applied: false, reason: 'failed' });
  assert.deepEqual(failures, ['decode'], 'the live failure is reported');
  assert.equal(guard.busy, false, 'the controls are usable again');
  assert.deepEqual(busy, [true, false]);

  const started = [];
  const ok = await runRoomLoad(guard, { decode: () => Promise.resolve('next'), start: (v) => started.push(v) });
  assert.deepEqual(ok, { applied: true, reason: 'loaded' });
  assert.deepEqual(started, ['next'], 'a retry after a failure works');
});

// --- gestures ---------------------------------------------------------------

test('cancelling clears every drag the workspace can be holding', () => {
  for (const key of ['drag', 'cornerDrag', 'guideDrag', 'pieceDrag', 'targetDrag', 'wallDrag', 'maskStroke']) {
    assert.ok(DRAG_STATE_KEYS.includes(key), `${key} must be cleared on cancel`);
  }
  const state = {
    drag: { start: {}, cur: {} },
    cornerDrag: 2,
    guideDrag: { i: 1 },
    pieceDrag: { i: 0, moved: true },
    targetDrag: { moved: true },
    wallDrag: { ends: [] },
    maskStroke: true,
    maskLast: { x: 0.5, y: 0.5 },
  };
  state.gesture = { undoDepth: 0 };
  const cleared = clearDragState(state);
  assert.deepEqual([...cleared].sort(), [...DRAG_STATE_KEYS].sort(), 'all of them were live and all were cleared');
  for (const key of DRAG_STATE_KEYS) {
    assert.equal(state[key], key === 'maskStroke' ? false : null, `${key} left set`);
  }
});

test('cancelling an index-zero drag still clears it', () => {
  const state = { cornerDrag: 0, pieceDrag: null };
  const cleared = clearDragState(state);
  assert.deepEqual(cleared, ['cornerDrag'], 'corner 0 is a real drag, not an absent one');
  assert.equal(state.cornerDrag, null);
});

test('cancelling when nothing is dragging reports nothing and stays idle', () => {
  const state = { drag: null, cornerDrag: null, guideDrag: null, pieceDrag: null,
    targetDrag: null, wallDrag: null, maskStroke: false, maskLast: null };
  assert.deepEqual(clearDragState(state), [], 'no redraw is warranted');
  assert.deepEqual(clearDragState(null), []);
});

test('cancelling commits nothing', () => {
  // The gesture's own payload is dropped, not applied: no line, no placement.
  const state = { drag: { line: true, start: { x: 0, y: 0 }, cur: { x: 1, y: 1 } }, placed: ['kept'], walls: [{ lines: [] }] };
  clearDragState(state);
  assert.equal(state.drag, null);
  assert.deepEqual(state.walls[0].lines, [], 'the abandoned line was not drawn');
  assert.deepEqual(state.placed, ['kept'], 'nothing already placed was disturbed');
});

// --- cancelling a gesture restores what it started from ---------------------

// A workspace state shaped like the real one, with a traced wall, a marked
// rectangle and a hung piece.
const workspace = () => ({
  undoStack: [],
  calib: { x1: 0.1, y1: 0.8, x2: 0.4, y2: 0.8, cm: 120 },
  target: { x: 0.30, y: 0.30, w: 0.20, h: 0.15, wCm: 60, hCm: 45 },
  walls: [{ lines: [{ x1: 0.1, y1: 0.2, x2: 0.9, y2: 0.2 }], edges: null }],
  activeWall: 0,
  placed: [{ x: 0.5, y: 0.5, rot: 0, snapshot: { wCm: 40, hCm: 30 }, entry: { meta: { id: 'a' } } }],
  activePiece: 0,
  maskUsed: false,
  drag: null, cornerDrag: null, guideDrag: null, pieceDrag: null,
  targetDrag: null, wallDrag: null, maskStroke: false, maskLast: null, gesture: null,
});

// What app.js does around a mutating gesture: snapshot, then (for some of them)
// push an Undo entry, then mutate live on every pointermove.
const startGesture = ({ state, pushesUndo = false, mask = null }) => {
  state.gesture = captureGesture(state, { mask });
  if (pushesUndo) state.undoStack.push({ marker: 'the gesture own undo entry' });
};
const cancel = (state) => {
  const gesture = state.gesture;
  const cleared = clearDragState(state);
  const outcome = gesture ? restoreGesture(state, gesture) : null;
  return { cleared, outcome };
};

test('cancelling a wall endpoint drag puts the endpoint back', () => {
  const state = workspace();
  const before = JSON.parse(JSON.stringify(state.walls));
  startGesture({ state, pushesUndo: true });
  state.wallDrag = { ends: [{ w: 0, i: 0, end: 1 }] };
  state.walls[0].lines[0].x1 = 0.77;          // as pointermove does
  state.walls[0].lines[0].y1 = 0.66;
  cancel(state);
  assert.deepEqual(state.walls, before, 'the dragged endpoint is back where it was');
  assert.equal(state.wallDrag, null);
});

test('cancelling a target corner resize puts the rectangle back', () => {
  const state = workspace();
  const before = { ...state.target };
  startGesture({ state, pushesUndo: true });
  state.cornerDrag = { c: 2 };
  Object.assign(state.target, { w: 0.44, h: 0.40, wCm: 132, hCm: 120 });
  cancel(state);
  assert.deepEqual(state.target, before, 'the marked space is its original size again');
  assert.equal(state.cornerDrag, null);
});

test('cancelling a target move puts the rectangle back, and it never had an Undo entry', () => {
  const state = workspace();
  const before = { ...state.target };
  startGesture({ state });                    // this gesture pushes no Undo of its own
  state.targetDrag = { moved: true, dx: 0, dy: 0 };
  state.target.x = 0.71;
  state.target.y = 0.62;
  cancel(state);
  assert.deepEqual(state.target, before, 'moving the marked space is now reversible at all');
  assert.equal(state.targetDrag, null);
});

test('cancelling a guide resize puts the piece box back', () => {
  const state = workspace();
  const before = { ...state.placed[0].snapshot };
  startGesture({ state, pushesUndo: true });
  state.guideDrag = { i: 0 };
  state.placed[0].snapshot.wCm = 133;
  state.placed[0].snapshot.hCm = 99;
  cancel(state);
  assert.deepEqual(state.placed[0].snapshot, before, 'the box is its original size');
});

test('cancelling a piece move puts the piece back, and it never had an Undo entry', () => {
  const state = workspace();
  startGesture({ state });                    // this gesture pushes no Undo of its own
  state.pieceDrag = { i: 0, moved: true, dx: 0, dy: 0 };
  state.placed[0].x = 0.92;
  state.placed[0].y = 0.11;
  cancel(state);
  assert.equal(state.placed[0].x, 0.5, 'the piece hangs where it hung');
  assert.equal(state.placed[0].y, 0.5);
  assert.equal(state.pieceDrag, null);
});

test('cancelling a mask stroke asks for the mask it started from', () => {
  const state = workspace();
  state.maskUsed = true;
  const painted = { id: 'the mask as it was before the stroke' };
  startGesture({ state, pushesUndo: true, mask: painted });
  state.maskStroke = true;
  state.maskLast = { x: 0.4, y: 0.4 };
  const { outcome } = cancel(state);
  assert.equal(outcome.restoreMask, painted, 'the caller is handed the pre-stroke mask to redraw');
  assert.equal(outcome.clearMask, false);
  assert.equal(state.maskStroke, false);
  assert.equal(state.maskLast, null);
});

test('cancelling the first mask stroke on a clean room asks for the mask to be cleared', () => {
  const state = workspace();
  state.maskUsed = false;                     // nothing painted yet
  startGesture({ state, pushesUndo: true, mask: null });
  state.maskStroke = true;
  state.maskUsed = true;                      // the stroke created the mask
  const { outcome } = cancel(state);
  assert.equal(outcome.clearMask, true, 'a mask that only the cancelled stroke created is dropped');
  assert.equal(state.maskUsed, false);
});

test('a cancelled gesture leaves no stray step in the Undo history', () => {
  const state = workspace();
  state.undoStack.push({ marker: 'an earlier, real edit' });
  startGesture({ state, pushesUndo: true });
  state.pieceDrag = { i: 0, moved: true };
  state.placed[0].x = 0.9;
  assert.equal(state.undoStack.length, 2, 'the gesture pushed its own entry');
  const { outcome } = cancel(state);
  assert.equal(outcome.droppedUndo, 1, 'and the cancel took it back off');
  assert.deepEqual(state.undoStack, [{ marker: 'an earlier, real edit' }],
    'only the edit that really happened is still undoable');
});

test('cancelling never reaches back past the gesture into earlier history', () => {
  const state = workspace();
  state.undoStack.push({ marker: 'one' }, { marker: 'two' });
  startGesture({ state });                    // no entry of its own
  state.pieceDrag = { i: 0, moved: true };
  const { outcome } = cancel(state);
  assert.equal(outcome.droppedUndo, 0);
  assert.equal(state.undoStack.length, 2, 'earlier history is untouched');
});

test('the non-mutating rubber-band gestures need no snapshot and change nothing', () => {
  for (const kind of [{ line: true }, {}]) {
    const state = workspace();
    const before = JSON.parse(JSON.stringify({ walls: state.walls, target: state.target, placed: state.placed }));
    state.drag = { start: { x: 0.1, y: 0.1 }, cur: { x: 0.6, y: 0.4 }, ...kind };
    assert.equal(state.gesture, null, 'a rubber band takes no snapshot');
    const { cleared, outcome } = cancel(state);
    assert.deepEqual(cleared, ['drag'], 'only the handle is dropped');
    assert.equal(outcome, null);
    assert.deepEqual({ walls: state.walls, target: state.target, placed: state.placed }, before,
      'nothing was committed, so nothing needs restoring');
    assert.deepEqual(state.undoStack, []);
  }
});

test('a gesture that completed is not undone by a later lost-capture event', () => {
  const state = workspace();
  startGesture({ state, pushesUndo: true });
  state.pieceDrag = { i: 0, moved: true };
  state.placed[0].x = 0.8;
  // pointerup commits: app.js spends the snapshot before handling the release
  state.gesture = null;
  state.pieceDrag = null;
  const { outcome } = cancel(state);
  assert.equal(outcome, null, 'nothing to restore');
  assert.equal(state.placed[0].x, 0.8, 'the finished move stands');
  assert.equal(state.undoStack.length, 1, 'and its Undo entry stands too');
});

// --- saving -----------------------------------------------------------------

await asyncTest('repeated save taps produce exactly one write', async () => {
  const guard = createSaveGuard();
  let writes = 0;
  const gate = deferred();
  const write = async () => { writes += 1; await gate.promise; return 'saved'; };
  const a = guard.run(write);
  const b = guard.run(write);
  const c = guard.run(write);
  assert.equal(guard.busy, true);
  gate.resolve();
  const [ra, rb, rc] = await Promise.all([a, b, c]);
  assert.equal(writes, 1, 'only one write ever started');
  assert.deepEqual(ra, { started: true, value: 'saved' });
  assert.deepEqual(rb, { started: false, value: undefined }, 'the second tap is dropped, not queued');
  assert.deepEqual(rc, { started: false, value: undefined });
  assert.equal(guard.busy, false, 'and the button frees up afterwards');
});

await asyncTest('a save that throws releases the guard so it can be tried again', async () => {
  const guard = createSaveGuard();
  await assert.rejects(
    () => guard.run(async () => { throw new Error('transaction aborted'); }),
    /transaction aborted/,
  );
  assert.equal(guard.busy, false, 'a failed write must not wedge saving forever');
  const again = await guard.run(async () => 'second attempt');
  assert.deepEqual(again, { started: true, value: 'second attempt' });
});

await asyncTest('a storage failure is reported without threatening the arrangement', async () => {
  const cases = [
    ['quota', Object.assign(new Error('exceeded'), { name: 'QuotaExceededError' }), /no room left on this device/i],
    ['private browsing', Object.assign(new Error('no'), { name: 'SecurityError' }), /private browsing/i],
    ['closed db', Object.assign(new Error('db'), { name: 'InvalidStateError' }), /private browsing/i],
    ['unknown', Object.assign(new Error('transaction aborted'), { name: 'AbortError' }), /could not be saved/i],
  ];
  for (const [label, err, shape] of cases) {
    const message = saveErrorMessage(err);
    assert.match(message, shape, label);
    // never destructive: it must not imply the work is gone or ask to redo it
    assert.match(message, /still here/i, `${label} must say the arrangement survives`);
    assert.doesNotMatch(message, /lost|start over|start again|discard/i, `${label} must not alarm`);
  }
  // and the project itself is untouched by a failed write
  const guard = createSaveGuard();
  const project = { placed: ['a piece'], calib: { cm: 100 } };
  await assert.rejects(() => guard.run(async () => {
    throw Object.assign(new Error('exceeded'), { name: 'QuotaExceededError' });
  }));
  assert.deepEqual(project, { placed: ['a piece'], calib: { cm: 100 } });
});

// --- choosing a file --------------------------------------------------------

test('choosing the same photo twice loads it twice', () => {
  const photo = { name: 'room.jpg' };
  const input = { files: [photo], value: 'C:\\fakepath\\room.jpg' };
  assert.equal(takeFile(input), photo);
  assert.equal(input.value, '', 'blanked, so re-picking the same file still fires change');
  // the browser refills files on the next pick; the input is ready for it
  input.files = [photo];
  assert.equal(takeFile(input), photo, 'the same photo is accepted again');
});

test('an empty or hostile file input is handled', () => {
  assert.equal(takeFile({ files: [] }), null);
  assert.equal(takeFile({}), null);
  assert.equal(takeFile(null), null);
  const readOnly = { files: [{ name: 'x' }], get value() { return 'x'; }, set value(v) { throw new Error('nope'); } };
  assert.equal(takeFile(readOnly).name, 'x', 'a refused reset must not lose the file');
});

// --- saved records ----------------------------------------------------------

test('a saved room from before this tranche still opens', () => {
  const legacy = { id: 'r1', savedAt: 1, roomData: 'data:image/jpeg;base64,AAA', data: { walls: [], placed: [] } };
  assert.equal(projectRoomSource(legacy), 'data:image/jpeg;base64,AAA');
  assert.equal('photoId' in legacy, false, 'old records carry no photo id and must not need one');
});

test('a record written now carries the photo id and still opens the same way', () => {
  const fresh = { id: 'r2', savedAt: 2, roomData: 'data:image/jpeg;base64,BBB', photoId: 'p3-abc', data: {} };
  assert.equal(projectRoomSource(fresh), 'data:image/jpeg;base64,BBB',
    'roomData stays authoritative, so an older build opens this too');
});

test('the accessor does not invent a source it does not have', () => {
  assert.equal(projectRoomSource({ id: 'r3', photoId: 'p3-abc' }), null);
  assert.equal(projectRoomSource(null), null);
});

test('the same photo is written to the library once, not on every save', () => {
  assert.equal(shouldStorePhoto(undefined), true, 'a photo the library has never seen');
  assert.equal(shouldStorePhoto(null), true);
  assert.equal(shouldStorePhoto('p12345-ab'), false, 'already there: do not rewrite megabytes');
});

console.log('room guards OK');
