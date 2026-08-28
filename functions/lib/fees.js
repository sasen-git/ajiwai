// The authoritative commission calculation used by both checkout accounting
// and the payout-status API. The browser receives the effective value from the
// API; it never maintains another business default.
export const DEFAULT_FEE_BPS = 1300;

export function effectiveFeeBps(env, connectedAccount) {
  const configured = connectedAccount?.fee_bps ?? env?.PLATFORM_FEE_BPS ?? DEFAULT_FEE_BPS;
  const feeBps = Number(configured);
  return Number.isFinite(feeBps) && feeBps >= 0 && feeBps <= 10000
    ? Math.round(feeBps) : DEFAULT_FEE_BPS;
}

export function payoutRates(env, connectedAccount) {
  const feeBps = effectiveFeeBps(env, connectedAccount);
  return { feeBps, artistSharePct: Math.round((10000 - feeBps) / 100) };
}
