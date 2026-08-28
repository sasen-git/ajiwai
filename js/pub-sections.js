// What a storefront shows, defined ONCE.
//
// There are two doors into this setting: the switches on the storefront itself
// and the list in Settings. There was a third copy on the server. All three
// were correct on the day they were written, and then three keys were added to
// two of them, which is how a hidden bio came back to life: the Settings form
// posted seven fields, the server built nine, and `undefined !== false` made
// the three it never heard about resolve to SHOWN. No error, and the failure
// ran in the un-hiding direction, which is the wrong one for a privacy control.
//
// So the list lives here and the writers stop guessing. A caller sends only
// what it knows about, and mergePubSections lays that over what is stored;
// omitting a key can no longer mean anything.
//
// THE DEFAULTS ARE NOT UNIFORM, which is the other half of why this file
// exists. Four of them default to hidden because they expose other people (who
// follows you) or what you bought. Five default to shown because they are
// things you typed into a field in order to be seen: a link entered under
// "website & social links" was already meant to be found. Anyone writing
// `!!value` across all nine silently hides five of them; anyone writing
// `value !== false` across all nine silently reveals four.
//
// Imported by functions/api/profile.js, functions/api/artists.js and js/app.js.
// It is plain ESM with no DOM and no Worker API, which is what lets one file
// serve all three, the same way js/contact-filter.js does.

export const PUB_DEFAULTS = Object.freeze({
  likes: false,        // pieces you have liked
  follows: false,      // who you follow
  followers: false,    // who follows you
  purchases: false,    // what you have collected
  links: true,         // website and social links
  languages: true,     // languages spoken
  bio: true,           // the bio under your name
  tags: true,          // the chips under your name
  practice: true,      // kept: older rows and the summary line still read it
  // The artist-details panel's own fields. They were collected in the practice
  // step and shown with no way to hide any of them individually; each is now
  // its own switch, because "my materials" and "my statement" are different
  // kinds of exposure and an artist may want one without the other.
  themes: true,        // statement
  inspiration: true,
  medium: true,        // the types of art they make
  training: true,
  experience: true,    // how long they have been working
  materials: true,
  generation: true,    // the birth decade, if they chose to show one
});

export const PUB_KEYS = Object.freeze(Object.keys(PUB_DEFAULTS));

// The subset that is a visible block on the storefront, in the order they
// appear on it. likes/follows/followers/purchases are whole sections with their
// own rendering rules, not a block with a switch on it.
export const PUB_BLOCKS = Object.freeze([
  'bio', 'tags', 'languages', 'links',
  'themes', 'inspiration', 'medium', 'training', 'experience', 'materials', 'generation',
  'practice',
]);

/** Read a stored value, falling back to this key's own default. */
export const pubShows = (pub, key) =>
  (pub && pub[key] !== undefined ? !!pub[key] : PUB_DEFAULTS[key] ?? false);

/**
 * Lay a partial change over what is stored. Keys absent from `patch` keep their
 * stored value; keys absent from BOTH take this key's default. The result is
 * always complete, so what is written is never missing a key that a later
 * reader would have to guess at.
 */
export function mergePubSections(stored, patch) {
  const out = {};
  for (const key of PUB_KEYS) {
    if (patch && patch[key] !== undefined) out[key] = !!patch[key];
    else out[key] = pubShows(stored, key);
  }
  return out;
}
