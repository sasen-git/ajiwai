// Order states that prohibit fulfillment confirmation or payout release. Keep
// the array authoritative; the SQL fragment is derived from it so the sweeper
// and request path cannot disagree when another terminal state is added.
export const RELEASE_BLOCKED_ORDER_STATUSES = Object.freeze([
  'disputed', 'refunded', 'cancelled',
]);

export const RELEASE_BLOCKED_ORDER_SQL = RELEASE_BLOCKED_ORDER_STATUSES
  .map((status) => `'${status}'`).join(',');
