// Public visibility is independent of checkout eligibility. Shared by the
// public feed, persistent setup reminders and the authoritative checkout gate.
export function sellingDetailsReady(a) {
  return Number.isSafeInteger(a.price_cents) && a.price_cents > 0
    && Number.isFinite(a.width_cm) && a.width_cm > 0
    && Number.isFinite(a.height_cm) && a.height_cm > 0
    && typeof a.ship_from === 'string' && !!a.ship_from.trim();
}

export function checkoutReady(a) {
  return a.status === 'live' && sellingDetailsReady(a) && a.transfers_status === 'active';
}
