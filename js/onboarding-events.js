// Fixed milestones only. Never accept form values, invitation codes, selected
// communities, filenames or free-text errors as telemetry. Delivery uses the
// existing first-party tracker and its owner/automation/opt-out controls.
export const ONBOARDING_EVENTS = new Set([
  'Invitation opened', 'Public tour started', 'Signup started',
  'Authentication completed', 'Account setup completed',
  'First artwork published', 'Account save needs retry', 'Publication needs retry',
]);

export function recordOnboardingEvent(name) {
  if (!ONBOARDING_EVENTS.has(name)) return;
  try { document.dispatchEvent(new CustomEvent('ajiwai:onboarding', { detail: name })); }
  catch { /* Telemetry can never interrupt registration or publication. */ }
}
