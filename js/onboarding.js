// The invitation path is recorded on the account, not on a device. Older
// accounts without this record retain their existing profile editor and flow.
export const NEW_ONBOARDING = { version: 1, completedAt: null };
export function onboardingRecord(user) {
  let prefs = user?.prefs || {};
  if (typeof prefs === 'string') {
    try { prefs = JSON.parse(prefs); } catch { prefs = {}; }
  }
  return prefs?.onboarding || {};
}
export const needsOnboarding = (user) => !!user && !user.demo
  && onboardingRecord(user).version === 1 && !onboardingRecord(user).completedAt;

// Only the first, still-private one-photo draft can use the compact editor.
// A richer draft or a previously published listing keeps the full editor.
export function canStartFirstArtwork(user, listing = null) {
  const record = onboardingRecord(user);
  if (!user || user.demo || !user.roles?.includes('artist') || record.version !== 1
    || !record.completedAt || record.firstArtworkId) return false;
  return !listing || (listing.status === 'draft' && !listing.published_at
    && (listing.photos || []).length <= 1
    && (listing.photos || []).every((photo) => photo.role === 'front'));
}

export function birthDateError(value, today = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return 'Enter your date of birth.';
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return 'Check your date of birth.';
  }
  let age = today.getUTCFullYear() - date.getUTCFullYear();
  if (today.getUTCMonth() < date.getUTCMonth()
    || (today.getUTCMonth() === date.getUTCMonth() && today.getUTCDate() < date.getUTCDate())) age--;
  if (age < 13) return 'You must be at least 13 to use ajiwai.';
  if (age > 120) return 'Check your date of birth.';
  return '';
}
