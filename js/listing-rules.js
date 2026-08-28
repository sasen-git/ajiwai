// Listing lifecycle and moderation vocabulary shared by the browser and both
// Worker authorities. Plain ESM only: no DOM and no Worker-specific APIs.
export const LISTING_STATUS_LABEL = Object.freeze({
  draft: 'draft',
  submitted: 'in review',
  changes_requested: 'needs a little more',
  live: 'live',
  paused: 'paused',
  moderation_paused: 'paused by Ajiwai',
  sold: 'sold',
  archived: 'archived',
});

export const ARTIST_LISTING_TRANSITIONS = Object.freeze({
  submit: { from: ['draft', 'changes_requested'], to: 'submitted' },
  pause: { from: ['live'], to: 'paused' },
  resume: { from: ['paused'], to: 'live' },
  archive: {
    from: ['draft', 'changes_requested', 'paused', 'moderation_paused', 'live'],
    to: 'archived',
  },
});

export const ADMIN_LISTING_TRANSITIONS = Object.freeze({
  approve: { from: ['submitted'], to: 'live' },
  changes: { from: ['submitted'], to: 'changes_requested' },
  pause: { from: ['live'], to: 'moderation_paused' },
  resume: { from: ['moderation_paused'], to: 'live' },
});

export const MODERATION_FEEDBACK_ITEMS = Object.freeze({
  photos: 'a clearer photo of the work',
  dims: 'the size (width × height)',
  price: 'a price',
  medium: 'the medium and materials',
  year: 'the year it was made',
  description: 'a short description',
  shipping: 'where it ships from',
  attestation: 'the originality attestation',
  edition: 'edition details',
});
