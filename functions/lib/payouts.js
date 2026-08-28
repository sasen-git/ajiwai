import {
  createTransfer, reverseTransfer, retrievePaymentIntent,
  retrieveConnectedAccount, transfersStatus,
} from './stripe.js';
import {
  RELEASE_BLOCKED_ORDER_STATUSES,
  RELEASE_BLOCKED_ORDER_SQL,
} from './order-states.js';

// Payout release for the hold-until-delivered model. Funds sit on the platform
// from checkout; this is where the artist's share finally moves to their
// connected account. Shared by the hourly sweeper Worker and the admin
// run_payouts endpoint so both behave identically. See docs/PAYOUTS_ARCHITECTURE.md.

const STALE_RELEASING_MS = 10 * 60 * 1000; // reclaim a release that crashed mid-flight

const logEvent = (db, orderId, kind, detail) => db.prepare(
  'INSERT INTO financial_events (order_id, kind, detail, created_at) VALUES (?,?,?,?)')
  .bind(orderId, kind, JSON.stringify(detail || {}), Date.now()).run();

// Release exactly one order. Idempotent and safe to re-run: the atomic
// held -> releasing claim stops two callers racing, and the transfer itself is
// idempotency-keyed on the order id so even a crash-and-retry never pays twice.
// `force` skips only the not-due timer check; every safety guard still applies.
export async function releaseOrder(env, db, order, { force = false } = {}) {
  const now = Date.now();

  if (order.payment_status !== 'paid') {
    return { orderId: order.id, result: 'skipped', reason: 'not_paid' };
  }
  if (RELEASE_BLOCKED_ORDER_STATUSES.includes(order.order_status)) {
    return { orderId: order.id, result: 'skipped', reason: `status_${order.order_status}` };
  }
  if (order.payout_status === 'paid_out') {
    return { orderId: order.id, result: 'already_paid_out' };
  }
  if (order.payout_status === 'canceled' || order.payout_status === 'reversed') {
    return { orderId: order.id, result: 'skipped', reason: order.payout_status };
  }
  if (order.payout_status !== 'held') {
    return { orderId: order.id, result: 'skipped', reason: `payout_${order.payout_status}` };
  }
  if (!force && (!order.payout_release_at || order.payout_release_at > now)) {
    return { orderId: order.id, result: 'skipped', reason: 'not_due' };
  }

  // Proof of delivery is required to pay the artist: either a tracking number
  // (the carrier-shipped path) or the buyer having explicitly confirmed receipt
  // (a hand-delivered / couriered piece with no tracking). Neither one present
  // means we never auto-release. An admin force still overrides.
  if (!force && !order.tracking && !order.buyer_confirmed_at) {
    return { orderId: order.id, result: 'skipped', reason: 'no_tracking_or_confirmation' };
  }

  // The artist must be able to receive funds right now. If our cached status is
  // stale, take one live look before giving up so a freshly-onboarded artist is
  // not held back a whole sweep cycle.
  const ca = await db.prepare('SELECT * FROM connected_accounts WHERE user_id = ?')
    .bind(order.artist_id).first();
  if (!ca) return { orderId: order.id, result: 'skipped', reason: 'no_connected_account' };
  let status = ca.transfers_status;
  if (status !== 'active') {
    try {
      const acct = await retrieveConnectedAccount(env, ca.stripe_account_id);
      status = transfersStatus(acct);
      await db.prepare(
        'UPDATE connected_accounts SET transfers_status = ?, updated_at = ? WHERE user_id = ?')
        .bind(status, Date.now(), order.artist_id).run();
    } catch { /* Stripe unreachable: fall through to the not_active skip */ }
  }
  if (status !== 'active') return { orderId: order.id, result: 'skipped', reason: 'artist_not_active' };

  // The transfer draws from the artwork's own charge (source_transaction), so
  // resolve that charge id from the PaymentIntent if we have not cached it yet.
  let chargeId = order.charge_id;
  if (!chargeId && order.payment_intent_id) {
    try {
      const pi = await retrievePaymentIntent(env, order.payment_intent_id);
      chargeId = pi.latest_charge || null;
      if (chargeId) {
        await db.prepare('UPDATE orders SET charge_id = ?, updated_at = ? WHERE id = ?')
          .bind(chargeId, Date.now(), order.id).run();
      }
    } catch { /* proceed without source_transaction rather than block the artist */ }
  }

  // Atomic claim: only the caller that flips held -> releasing proceeds.
  const claim = await db.prepare(
    "UPDATE orders SET payout_status = 'releasing', updated_at = ? WHERE id = ? AND payout_status = 'held'")
    .bind(now, order.id).run();
  if (!claim.meta?.changes) return { orderId: order.id, result: 'skipped', reason: 'not_held' };

  // Artwork share net of commission, plus the buyer-paid shipping in full —
  // commission applies to the artwork alone, and the artist is the one buying
  // the actual label (they keep any saving, they eat any overage).
  const amount = (order.total_cents || 0) - (order.application_fee_cents || 0)
    + (order.shipping_cents || 0);
  if (amount <= 0) {
    await db.prepare(
      "UPDATE orders SET payout_status = 'held', updated_at = ? WHERE id = ? AND payout_status = 'releasing'")
      .bind(Date.now(), order.id).run();
    await logEvent(db, order.id, 'payout_failed', { reason: 'nonpositive_amount', amount });
    return { orderId: order.id, result: 'failed', reason: 'nonpositive_amount' };
  }

  try {
    const tr = await createTransfer(env, {
      amountCents: amount, currency: order.currency,
      destination: ca.stripe_account_id, orderId: order.id, chargeId,
    });
    await db.prepare(
      `UPDATE orders SET payout_status = 'paid_out', transfer_id = ?, transfer_group = ?,
         transfer_amount_cents = ?, transfer_reversed_cents = COALESCE(transfer_reversed_cents, 0),
         payout_reversal_error = '', updated_at = ? WHERE id = ?`)
      .bind(tr.id, order.id, amount, Date.now(), order.id).run();
    await logEvent(db, order.id, 'payout_released', { transferId: tr.id, amount, chargeId });
    return { orderId: order.id, result: 'paid_out', transferId: tr.id, amount };
  } catch (e) {
    // Hand the claim back so the next sweep retries. The transfer is
    // idempotency-keyed, so a retry after a partial failure cannot double-pay.
    await db.prepare(
      "UPDATE orders SET payout_status = 'held', updated_at = ? WHERE id = ? AND payout_status = 'releasing'")
      .bind(Date.now(), order.id).run();
    await logEvent(db, order.id, 'payout_failed', { message: e.message });
    return { orderId: order.id, result: 'failed', reason: e.message };
  }
}

// Sweep every order whose release is due, plus recover any left stuck in
// 'releasing' by a crash. Bounded per run; the index idx_orders_payout_due
// keeps the scan cheap.
export async function releaseDuePayouts(env, db, { now = Date.now(), limit = 50 } = {}) {
  const staleBefore = now - STALE_RELEASING_MS;
  const { results } = await db.prepare(
    `SELECT * FROM orders
      WHERE payment_status = 'paid'
        AND order_status NOT IN (${RELEASE_BLOCKED_ORDER_SQL})
        AND (
          (payout_status = 'held' AND payout_release_at IS NOT NULL AND payout_release_at <= ?)
          OR (payout_status = 'releasing' AND updated_at < ?)
        )
      ORDER BY payout_release_at ASC
      LIMIT ?`).bind(now, staleBefore, limit).all();

  const out = [];
  for (const o of results) {
    if (o.payout_status === 'releasing') {
      // reclaim the stuck row so releaseOrder can take the held -> releasing lock
      await db.prepare(
        "UPDATE orders SET payout_status = 'held', updated_at = ? WHERE id = ? AND payout_status = 'releasing'")
        .bind(now, o.id).run();
      o.payout_status = 'held';
    }
    out.push(await releaseOrder(env, db, o));
  }
  return {
    checked: results.length,
    released: out.filter((r) => r.result === 'paid_out').length,
    failed: out.filter((r) => r.result === 'failed').length,
    results: out,
  };
}

// Reclaim released funds after a refund or dispute. The target is cumulative:
// repeated partial-refund events reverse only the new delta, while a full
// refund/dispute targets the complete artist transfer. A failed Stripe call is
// durable `reversal_pending` state and the webhook is retried.
export async function reversePayout(env, db, order, { targetCents } = {}) {
  const fresh = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(order.id).first() || order;
  if (!fresh.transfer_id) {
    return { orderId: fresh.id, result: 'skipped', reason: 'no_transfer' };
  }

  const transferAmount = Number(fresh.transfer_amount_cents)
    || ((fresh.total_cents || 0) - (fresh.application_fee_cents || 0) + (fresh.shipping_cents || 0));
  const already = Number(fresh.transfer_reversed_cents) || 0;
  const target = Math.min(transferAmount,
    Math.max(already, targetCents == null ? transferAmount : Number(targetCents) || 0));

  if (target <= already) {
    return { orderId: fresh.id, result: 'already_reversed', amount: already };
  }

  const now = Date.now();
  const staleBefore = now - STALE_RELEASING_MS;
  const claim = await db.prepare(
    `UPDATE orders SET payout_status = 'reversing', payout_reversal_error = '', updated_at = ?
     WHERE id = ? AND (
       payout_status IN ('paid_out','reversal_pending')
       OR (payout_status = 'reversing' AND updated_at < ?)
     )`)
    .bind(now, fresh.id, staleBefore).run();
  if (!claim.meta?.changes) {
    return { orderId: fresh.id, result: 'in_progress', reason: `payout_${fresh.payout_status}` };
  }

  const delta = target - already;
  try {
    const rev = await reverseTransfer(env, {
      transferId: fresh.transfer_id,
      orderId: fresh.id,
      amountCents: delta,
      targetCents: target,
    });
    const full = target >= transferAmount;
    await db.prepare(
      `UPDATE orders SET payout_status = ?, transfer_amount_cents = ?,
         transfer_reversed_cents = ?, payout_reversal_error = '', updated_at = ?
       WHERE id = ? AND payout_status = 'reversing'`)
      .bind(full ? 'reversed' : 'paid_out', transferAmount, target, Date.now(), fresh.id).run();
    await logEvent(db, fresh.id, full ? 'payout_reversed' : 'payout_partially_reversed', {
      transferId: fresh.transfer_id, reversalId: rev.id, delta, target, transferAmount,
    });
    return { orderId: fresh.id, result: full ? 'reversed' : 'partially_reversed',
      reversalId: rev.id, amount: delta, totalReversed: target };
  } catch (e) {
    const message = String(e?.message || 'transfer reversal failed').slice(0, 500);
    await db.prepare(
      `UPDATE orders SET payout_status = 'reversal_pending', payout_reversal_error = ?, updated_at = ?
       WHERE id = ? AND payout_status = 'reversing'`)
      .bind(message, Date.now(), fresh.id).run();
    await logEvent(db, fresh.id, 'payout_reversal_failed',
      { message, target, already, transferAmount });
    return { orderId: fresh.id, result: 'failed', reason: message };
  }
}
