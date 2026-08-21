// Artist-authored tags on a listing: one comma-separated line in the form, a
// JSON array in the database.
//
// Shared by the upload forms and by functions/api/listings.js, for the same
// reason the contact filter is shared: if the browser and the Worker normalise
// differently, the chips an artist sees are not the tags that get stored, and
// the tag someone filters by never matches.

export const MAX_TAGS = 12;
export const MAX_TAG_LEN = 32;
export const SUGGESTED_TAGS = 5;   // what the form asks for, not a rule

/**
 * @param {string|string[]} raw the typed line, or an array from an older client
 * @returns {string[]} trimmed, de-duplicated, capped
 */
export function parseTags(raw) {
  const parts = Array.isArray(raw) ? raw : String(raw ?? '').split(',');
  const seen = new Set();
  const out = [];
  for (const part of parts) {
    // a leading # is how half the world writes a tag; keep the word, drop the hash
    const tag = String(part ?? '').replace(/^\s*#/, '').replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_LEN);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** Whatever is stored, as an array: the own-listing shape hands back raw JSON. */
export function readTags(value) {
  if (Array.isArray(value)) return parseTags(value);
  if (typeof value !== 'string') return [];
  const text = value.trim();
  if (text.startsWith('[')) {
    try { return parseTags(JSON.parse(text)); } catch { return []; }
  }
  return parseTags(text);
}

/** The line the artist edits. */
export const tagLine = (tags) => readTags(tags).join(', ');

/** What the form says under the box. Counts up to the suggestion, then praises. */
export function tagHint(n) {
  if (!n) return 'Comma separated. Five or more helps: tags are how buyers find this piece.';
  if (n < SUGGESTED_TAGS) {
    const left = SUGGESTED_TAGS - n;
    return `${n} tag${n === 1 ? '' : 's'}. ${left} more and this piece turns up in more searches.`;
  }
  return `${n} tags. Good: more tags, more ways for someone to find this piece.`;
}
