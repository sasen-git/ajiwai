// Saved once for a new artist, not an unsaved onboarding-only illustration.
export function firstStorefront(artworkId) {
  return { wall: 'bone', hang: 'eyeline', featured: artworkId,
    featuredList: [{ id: artworkId, frame: 'u_15' }], frames: { [artworkId]: 'u_15' },
    reveal: true, goldCord: true, chrome: 'auto', logoColor: 'cobalt' };
}
