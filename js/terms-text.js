// The house rules, as data, in one place.
//
// This file is the ONLY copy of the wording. The browser renders these clauses
// and the Worker hashes them, so what a person was shown and what the record
// says they agreed to cannot drift apart: there is nothing to keep in step.
//
// WHY A HASH AND NOT JUST A VERSION STRING. "They accepted version 2026-08-1"
// is worth little on its own, because the words behind that label live in a
// file anyone can edit. Storing a digest of the exact text alongside each
// acceptance means the record answers the only question that matters later:
// not "did they agree" but "agreed to WHAT". Change a comma and the digest
// changes, so an altered document cannot be passed off as the one signed.
//
// WHEN THE WORDING CHANGES: bump VERSION. Everyone is asked again, because
// `users.terms_at` is compared against the current version, and the new
// acceptance is a new row. Old rows are never touched. Keep superseded wordings
// in this file's history; git is the archive.
//
// Plain ESM, no DOM and no Worker APIs, so both runtimes can import it. Same
// arrangement as js/contact-filter.js and js/pub-sections.js.

export const TERMS_VERSION = '2026-08-27';

/**
 * Each clause is presented as its own tick.
 *   required: cannot continue without it
 *   key:      what the server stores the answer under
 */
export const TERMS_CLAUSES = [
  {
    key: 'rules',
    required: true,
    title: 'Sales that begin on Ajiwai stay on Ajiwai.',
    body: "You're always free to sell your work elsewhere. We simply ask that "
      + 'when a collector discovers you or your work through Ajiwai, the purchase '
      + 'is completed here. This keeps receipts, delivery protection and support '
      + 'in place for both artist and collector, and helps us continue bringing '
      + 'artists new opportunities. Taking Ajiwai introductions off-platform may '
      + 'result in account removal. Please also treat fellow artists and their '
      + 'work with care in messages, reviews and anything you share.',
  },
  {
    key: 'original',
    required: true,
    title: 'I only upload work I have created.',
    body: 'Everything you share should be original to you, not copied from '
      + "another artist or primarily generated using generative tools. If you "
      + "didn't create it, please don't upload it.",
  },
  {
    key: 'matching',
    required: true,
    title: 'My work may be analysed to help the right collectors discover it.',
    body: 'Ajiwai uses secure visual-matching technology to understand qualities '
      + 'such as colour, scale and mood, helping collectors find art that suits '
      + 'their spaces. Your work is never used to create new artwork, train image '
      + 'generators or make reproductions. It remains within Ajiwai and is used '
      + 'only to support discovery and matching.',
  },
  {
    key: 'promo',
    required: false,
    title: 'Optional: Ajiwai may feature my work, with full credit.',
    body: 'With your permission, we may share your work on Ajiwai’s own '
      + 'channels, always crediting you and linking back to your profile. Leave '
      + "this unticked if you'd prefer not to take part; you can change your "
      + 'choice at any time.',
  },
];

/**
 * The exact document, flattened to text, for hashing and for producing later.
 *
 * The format is fixed and boring on purpose: it is the thing being hashed, so
 * it must serialise identically in both runtimes forever. Do not "tidy" it.
 */
export function termsDocument() {
  return [
    `Ajiwai house rules, version ${TERMS_VERSION}`,
    ...TERMS_CLAUSES.map((c) =>
      `[${c.required ? 'required' : 'optional'}] ${c.title}\n${c.body}`),
  ].join('\n\n');
}

/** SHA-256 of the document, lowercase hex. Available in both runtimes. */
export async function termsHash() {
  const bytes = new TextEncoder().encode(termsDocument());
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const REQUIRED_KEYS = TERMS_CLAUSES.filter((c) => c.required).map((c) => c.key);
