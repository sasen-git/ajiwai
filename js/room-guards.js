// Guards that keep one room session consistent.
//
// These are the decisions that made Match My Room unreliable on a phone:
// which of two overlapping photo loads is allowed to speak, when the upload
// controls are busy, what counts as an abandoned gesture, and whether a second
// tap on save starts a second write. They are rules, not rendering: pure or
// injected, so they can be tested in Node. The DOM and canvas wiring that uses
// them stays in js/app.js.

// The largest photo the workspace has any use for.
//
// Nothing downstream wants more: the spec sheet renders at 2000px, the
// occlusion mask at 1400, the Tastemaker pool copy at 1600, the wall detector
// at 512, and the canvas itself at 1058 at its very widest. A phone, meanwhile,
// hands over 12 megapixels, and a 4032x3024 photo is a ~48MB decoded bitmap.
export const MAX_ROOM_PX = 2400;

// The size a photo should be worked at, or null when it is already small
// enough to keep exactly as it arrived. Null matters: an image under the cap
// is never re-encoded, so what gets saved stays byte-for-byte what was chosen.
export function fitDimensions(width, height, max = MAX_ROOM_PX) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  const long = Math.max(w, h);
  if (!w || !h || long <= max) return null;
  const scale = max / long;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale,
  };
}

// Newest selection wins.
//
// Two photos chosen in quick succession used to race: both decoded, both called
// startRoomSession, and whichever finished last owned the workspace even if it
// was the one chosen first. Worse, a slow failure from the abandoned photo
// still put an error on screen over a room that had loaded fine.
//
// Every load takes a token. Only the newest token may touch state, the canvas,
// the analysis strip, the controls, or an error message, and only the newest
// may hand the controls back.
export function createRoomLoadGuard({ setBusy = () => {} } = {}) {
  let issued = 0;
  let newest = 0;
  let busy = false;
  return {
    begin() {
      issued += 1;
      newest = issued;
      if (!busy) { busy = true; setBusy(true); }
      return issued;
    },
    isCurrent(token) { return token === newest && token !== 0; },
    // Hand the controls back only for the load that still owns them; an older
    // one finishing late must not unlock a newer one that is still working.
    settle(token) {
      if (token !== newest) return false;
      if (busy) { busy = false; setBusy(false); }
      return true;
    },
    get busy() { return busy; },
  };
}

// The order one photo load must follow, with its effects injected so the rule
// itself can be tested without a browser. Only the newest load may start a
// session, only the newest may report a failure, and the controls are handed
// back exactly once whether it succeeded, failed, or was superseded.
export async function runRoomLoad(guard, { decode, start, fail = () => {} }) {
  const token = guard.begin();
  try {
    const image = await decode();
    if (!guard.isCurrent(token)) return { applied: false, reason: 'superseded' };
    start(image);
    return { applied: true, reason: 'loaded' };
  } catch (error) {
    if (!guard.isCurrent(token)) return { applied: false, reason: 'superseded' };
    fail(error);
    return { applied: false, reason: 'failed' };
  } finally {
    guard.settle(token);
  }
}

// Every piece of in-progress gesture state on the workspace. A gesture can end
// without a pointerup — the system takes the pointer (a call, a notification,
// an edge swipe), the element loses capture, or the view changes underneath it
// — and any of those used to leave a drag latched on, so the next tap silently
// continued a move the person had already abandoned.
export const DRAG_STATE_KEYS = [
  'drag', 'cornerDrag', 'guideDrag', 'pieceDrag', 'targetDrag', 'wallDrag',
  'maskStroke', 'maskLast', 'gesture',
];

// Abandon every in-progress gesture. Returns the names of the ones that were
// actually live, so the caller can skip a redraw when there was nothing to
// clear. This never commits: a cancelled drag leaves no line, no placement and
// no resize behind, which is the difference between it and pointerup.
export function clearDragState(state, keys = DRAG_STATE_KEYS) {
  const cleared = [];
  if (!state) return cleared;
  for (const key of keys) {
    const blank = key === 'maskStroke' ? false : null;
    if (state[key] !== blank && state[key] !== undefined) cleared.push(key);
    state[key] = blank;
  }
  return cleared;
}

// Cancelling a gesture restores the state it started from.
//
// The policy, chosen deliberately: **a cancelled gesture is undone, not
// finalised.** Clearing the drag handle alone was not enough, because most of
// these gestures mutate geometry on every pointermove — a wall endpoint, the
// marked rectangle's corner or position, a piece's box or position, the
// occlusion mask — so dropping the handle left the half-dragged geometry
// applied with no gesture in progress to explain it, and with the match list
// still describing the geometry from before the drag.
//
// Restoring is preferred over finalising because a cancel is not a decision:
// the system took the pointer away, the finger left the glass, or the view
// changed. Finalising would commit a position nobody chose.
//
// Two of these gestures (moving the marked rectangle, moving a hung piece)
// never pushed an Undo entry at all, so before this they could not even be
// undone deliberately. The snapshot covers them too.
//
// The two rubber-band gestures — tracing a wall line, and dragging out a
// measurement or a rectangle — mutate nothing until pointerup, so they need no
// snapshot: cancelling them correctly does nothing but drop the handle.
//
// undoDepth is recorded BEFORE the gesture's own pushUndo, so a cancel can
// drop that entry and leave no stray step in the Undo history.
export function captureGesture(state, { mask = null } = {}) {
  return {
    undoDepth: state.undoStack?.length ?? 0,
    calib: state.calib ? { ...state.calib } : null,
    target: state.target ? { ...state.target } : null,
    walls: (state.walls ?? []).map((w) => ({
      lines: (w.lines ?? []).map((l) => ({ ...l })), edges: null,
    })),
    activeWall: state.activeWall,
    placed: (state.placed ?? []).map((p) => ({ ...p, snapshot: { ...p.snapshot } })),
    activePiece: state.activePiece,
    // A cloned mask canvas, or null when the gesture is not a mask stroke. The
    // cloning needs a DOM, so the caller does it and hands the result in.
    mask,
    maskUsed: !!state.maskUsed,
  };
}

// Put the geometry back exactly, and drop the Undo entry the gesture pushed.
// The mask canvas itself is restored by the caller, which owns the DOM; this
// reports what it should do through the returned flags.
export function restoreGesture(state, gesture) {
  if (!gesture) return null;
  state.calib = gesture.calib;
  state.target = gesture.target;
  state.walls = gesture.walls;
  state.activeWall = gesture.activeWall;
  state.placed = gesture.placed;
  state.activePiece = gesture.activePiece;
  state.maskUsed = gesture.maskUsed;
  let droppedUndo = 0;
  if (Array.isArray(state.undoStack) && state.undoStack.length > gesture.undoDepth) {
    droppedUndo = state.undoStack.length - gesture.undoDepth;
    state.undoStack.length = gesture.undoDepth;
  }
  return {
    droppedUndo,
    restoreMask: gesture.mask ?? null,
    clearMask: gesture.mask === null && !gesture.maskUsed,
  };
}

// One write at a time.
//
// Save renders a spec sheet, a thumbnail and a mid-size sheet copy before it
// writes, so it is slow enough on a phone to be tapped twice. Two overlapping
// runs wrote the same several-megabyte record through two IndexedDB
// transactions at once. The second tap is dropped rather than queued: it would
// only write the same thing again.
export function createSaveGuard() {
  let running = null;
  return {
    get busy() { return running !== null; },
    async run(fn) {
      if (running !== null) return { started: false, value: undefined };
      running = true;
      try {
        return { started: true, value: await fn() };
      } finally {
        running = null;          // released even when the write threw
      }
    },
  };
}

// What to tell someone whose save did not land. Every one of these leaves the
// arrangement untouched and on screen, so the wording says so: nothing here
// asks them to start again.
export function saveErrorMessage(error) {
  const name = error?.name ?? '';
  const message = error?.message ?? '';
  if (name === 'QuotaExceededError' || /quota|storage full/i.test(message)) {
    return 'There is no room left on this device for another saved room. '
      + 'Remove one from Rooms and try again — this arrangement is still here.';
  }
  if (name === 'SecurityError' || name === 'InvalidStateError' || name === 'UnknownError') {
    return 'This browser will not save rooms in private browsing. '
      + 'Your arrangement is still here; try again in a normal window.';
  }
  return 'That room could not be saved. Your arrangement is still here — please try again.';
}

// A file input does not fire `change` when the same file is chosen a second
// time, because its value has not changed. Taking the file and blanking the
// input makes re-picking the photo you just picked work, which is exactly what
// someone does after a load fails.
export function takeFile(input) {
  const file = input?.files?.[0] ?? null;
  try { if (input) input.value = ''; } catch { /* older browsers refuse */ }
  return file;
}

// Where a saved project's room photo comes from.
//
// Projects have always carried the photo inline as `roomData`, and the same
// photo is also put in the `photos` library under a content-derived id. New
// records additionally carry that id as `photoId`, so a later change can drop
// the duplicate without guessing. `roomData` stays authoritative and is still
// written, so a record saved today opens in an older build and a record saved
// by an older build opens here.
export function projectRoomSource(rec) {
  if (!rec) return null;
  return rec.roomData ?? null;
}

// Whether the library already holds this photo, given the key lookup's answer.
// Re-putting a multi-megabyte data URL on every save of the same room only
// burns quota on the device the tranche is trying to keep alive.
export function shouldStorePhoto(existingKey) {
  return existingKey === undefined || existingKey === null;
}
