// Serialised, revision-stamped saving for the upload studio.
//
// THE BUG THIS EXISTS FOR. The studio autosaves a few seconds after typing
// stops, and the old code awaited that request and then cleared its dirty flag
// unconditionally. Anything typed while the request was in the air was
// therefore marked as saved by the reply to a payload that never contained it:
// the editor said "draft saved" over an edit the server had never seen, and
// closing at that moment threw it away for good. A save is slow and a person
// is not, so this is the ordinary case, not a rare one.
//
// The fix is to give every edit a number.
//
//   * each edit bumps `revision`;
//   * a save records the revision it was built from;
//   * when the reply lands, it may clear the dirty flag ONLY if that revision
//     is still the current one;
//   * if newer edits arrived meanwhile the work stays dirty and a follow-up
//     save runs immediately, so nothing waits on another keystroke;
//   * two saves never overlap, so a slow older reply cannot land after a newer
//     one and describe the wrong state.
//
// No DOM, no fetch: `save` is injected, which is what makes the whole thing
// testable without a browser. `onState` reports 'unsaved' | 'saving' | 'saved'
// so the visible indicator is driven from here rather than guessed at.
export function createSaveQueue({ save, onState = () => {} }) {
  let revision = 0;
  let savedRevision = -1;
  let dirty = false;
  let inFlight = null;
  let lastResult;

  function markDirty() {
    revision += 1;
    dirty = true;
    onState('unsaved');
  }

  async function runOnce() {
    const mine = revision;
    onState('saving');
    let result;
    try {
      result = await save(mine);
    } catch (error) {
      // Still unsaved, and still dirty: a failed save must never look like a
      // finished one.
      dirty = true;
      onState('failed', error);
      throw error;
    }
    // An older reply may acknowledge only its own revision, and may never move
    // the high-water mark backwards.
    if (mine > savedRevision) savedRevision = mine;
    lastResult = result;
    if (revision === mine) {
      dirty = false;
      onState('saved');
    } else {
      dirty = true;
      onState('unsaved');
    }
    return { result, revision: mine, current: revision === mine };
  }

  async function flush() {
    // Wait out whatever is already writing rather than racing it.
    while (inFlight) {
      try { await inFlight; } catch { /* its caller owns that failure */ }
    }
    // Nothing has changed since the server last agreed with us. Pressing save
    // twice, or closing straight after an autosave, should cost nothing: an
    // extra write here is a write that can fail, and a failure with no edit
    // behind it is a warning about nothing.
    if (!dirty && savedRevision === revision) return lastResult;
    let outcome;
    const run = (async () => { outcome = await runOnce(); })();
    inFlight = run;
    try {
      await run;
    } finally {
      inFlight = null;
    }
    // Newer work arrived while that was in the air. Send it now: waiting for
    // another keystroke to schedule an autosave is how an edit gets stranded.
    if (!outcome.current) return flush();
    return outcome.result;
  }

  /**
   * Run one deliberate write with the queue to itself: wait out any autosave
   * already in the air, then hold the lane while `fn` runs so nothing can
   * start behind it. The Review step needs this. Its payload is the one the
   * artist pressed a button for and the only one that includes photographs, so
   * it must be the LAST word; letting it race a background autosave meant two
   * writes to the same listing with no guaranteed order, and the wrong one
   * could land second.
   */
  async function exclusive(fn) {
    while (inFlight) {
      try { await inFlight; } catch { /* its own caller owns that failure */ }
    }
    const mine = revision;
    onState('saving');
    let result;
    const run = (async () => { result = await fn(); })();
    inFlight = run;
    try {
      await run;
    } catch (error) {
      dirty = true;
      onState('failed', error);
      throw error;
    } finally {
      inFlight = null;
    }
    if (mine > savedRevision) savedRevision = mine;
    lastResult = result;
    // Same honesty rule as an ordinary save: only the revision that was current
    // when this went out may call itself saved.
    if (revision === mine) {
      dirty = false;
      onState('saved');
    } else {
      dirty = true;
      onState('unsaved');
    }
    return result;
  }

  return {
    markDirty,
    flush,
    exclusive,
    get dirty() { return dirty; },
    get revision() { return revision; },
    get savedRevision() { return savedRevision; },
    get saving() { return !!inFlight; },
    /** True only when the server has acknowledged the newest edit. */
    get settled() { return !dirty && savedRevision === revision; },
  };
}
