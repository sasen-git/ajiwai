// The vocabulary of a photo-moderation decision, shared by the browser and the
// Worker, in the same spirit as js/listing-rules.js: one place where "what
// counts as a decision" is written down, so the page and the authority cannot
// come to different conclusions about the same word.
//
// Both rules here exist because a permissive reading of "not a decline" made
// approval the default outcome of a mistake.

/** The only two answers. Anything else is a malformed request, not a decision. */
export const PHOTO_DECISIONS = Object.freeze(['approve', 'decline']);

/**
 * Fail closed. The Worker used to test `decide !== 'decline'`, which read a
 * typo, an unexpected value and a missing field alike as APPROVAL: the one
 * outcome that publishes a photograph nobody agreed to publish.
 */
export function isPhotoDecision(value) {
  return typeof value === 'string' && PHOTO_DECISIONS.includes(value);
}

/**
 * What a `prompt()` answer means. `null` is the browser saying the moderator
 * pressed Cancel or Escape, and it must end the interaction: no request, no
 * decision, nothing written. Normalising it to '' first — which is what the
 * moderation card used to do — destroys the only evidence that they cancelled,
 * and the guard that followed could never fire, so Escape declined the
 * photograph anyway.
 *
 * @returns {{send: boolean, note: string}}
 */
export function declineFromPrompt(answer) {
  if (answer === null || answer === undefined) return { send: false, note: '' };
  return { send: true, note: String(answer) };
}
