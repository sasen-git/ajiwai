// Shared artist-profile completion rules. The profile API decides when setup
// can honestly be called complete, while the notification API decides whether
// the persistent reminder still belongs in the bell. Keeping both decisions
// here prevents the reminder and the actual requirements from drifting.

const objectValue = (value) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value || '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
};

const rolesOf = (user) => Array.isArray(user?.roles)
  ? user.roles
  : String(user?.roles || '').split(',').map((role) => role.trim()).filter(Boolean);

export function profileSetupRecord(user) {
  return objectValue(user?.prefs).profileSetup || {};
}

export function artistBasicsComplete(user) {
  return rolesOf(user).includes('artist')
    && !!String(user?.name || user?.artist_display || '').trim()
    && !!String(user?.avatar || '').trim()
    && !!String(user?.dob || '').trim()
    && !!String(user?.city || '').trim()
    && !!String(user?.country || '').trim();
}

export function artistPracticeComplete(user) {
  const practice = objectValue(user?.practice);
  return Array.isArray(practice.types) && practice.types.length > 0
    && String(practice.materials || '').trim().length >= 3
    && Array.isArray(practice.styles) && practice.styles.length > 0
    && String(practice.themes || '').trim().length >= 3
    && !!String(practice.training || '').trim()
    && !!String(practice.stage || '').trim();
}

export function artistProfileSetupPending(user) {
  const setup = profileSetupRecord(user);
  return rolesOf(user).includes('artist') && !!setup.deferredAt && !setup.completedAt;
}

export function withProfileSetup(prefs, state, now = Date.now()) {
  const current = objectValue(prefs);
  const prior = current.profileSetup || {};
  return {
    ...current,
    profileSetup: state === 'complete'
      ? { deferredAt: prior.deferredAt || null, completedAt: now }
      : { deferredAt: prior.deferredAt || now, completedAt: null },
  };
}
