import { currentUser, json } from '../lib/session.js';
import {
  createConnectedAccount, retrieveConnectedAccount, createAccountLink,
  transfersStatus, StripeError,
} from '../lib/stripe.js';

// Artist payout setup via Stripe Connect (Accounts v2, recipient/express).
// The platform never sees bank details — Stripe collects and verifies them.

// The artist's effective commission and take-home. A per-artist fee_bps override
// wins if set (dormant for now — reserved for a future founding/loyalty perk);
// otherwise the env default, otherwise 1300 (13%). Surfaced so the Studio shows
// each artist their real share.
function payoutRates(env, row) {
  const feeBps = (row && row.fee_bps != null ? Number(row.fee_bps) : 0)
    || Number(env.PLATFORM_FEE_BPS) || 1300;
  return { feeBps, artistSharePct: Math.round((10000 - feeBps) / 100) };
}

async function syncStatus(env, db, row) {
  // pull the live capability status and cache it on our row
  const acct = await retrieveConnectedAccount(env, row.stripe_account_id);
  const status = transfersStatus(acct);
  const submitted = status === 'active' ? 1 : row.details_submitted;
  await db.prepare(
    'UPDATE connected_accounts SET transfers_status = ?, details_submitted = ?, updated_at = ? WHERE user_id = ?')
    .bind(status, submitted, Date.now(), row.user_id).run();
  return {
    status, detailsSubmitted: !!submitted, accountId: row.stripe_account_id,
    ...payoutRates(env, row),
  };
}

// GET /api/connect — current payout readiness for the signed-in artist.
export async function onRequestGet(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  if (!(user.roles || '').includes('artist')) return json({ error: 'artists only' }, 403);
  if (!context.env.STRIPE_SECRET_KEY) {
    return json({ status: 'unconfigured', ...payoutRates(context.env, null) });
  }

  const row = await context.env.DB.prepare(
    'SELECT * FROM connected_accounts WHERE user_id = ?').bind(user.id).first();
  if (!row) return json({ status: 'none', ...payoutRates(context.env, null) });
  try {
    return json(await syncStatus(context.env, context.env.DB, row));
  } catch {
    // Stripe unreachable — report the last known state rather than error out
    return json({
      status: row.transfers_status, detailsSubmitted: !!row.details_submitted,
      ...payoutRates(context.env, row),
    });
  }
}

// POST /api/connect { action: 'onboard' } — create/reuse the account and return
// a fresh hosted-onboarding URL to redirect the artist to.
export async function onRequestPost(context) {
  const user = await currentUser(context);
  if (!user) return json({ error: 'sign in first' }, 401);
  if (!(user.roles || '').includes('artist')) return json({ error: 'artists only' }, 403);
  if (!context.env.STRIPE_SECRET_KEY) {
    return json({ error: 'payments_not_configured', message: 'Payouts aren’t enabled on this site yet.' }, 501);
  }
  const db = context.env.DB;
  const now = Date.now();
  const origin = new URL(context.request.url).origin;

  try {
    let row = await db.prepare('SELECT * FROM connected_accounts WHERE user_id = ?')
      .bind(user.id).first();
    if (!row) {
      const acct = await createConnectedAccount(context.env, {
        email: user.email,
        displayName: user.artist_display || user.name || '',
      });
      // fee_bps left NULL: every artist takes the platform default (13%). The
      // column stays a manual per-artist override for a future perk.
      await db.prepare(
        `INSERT INTO connected_accounts
           (user_id, stripe_account_id, transfers_status, details_submitted, dashboard, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?)`)
        .bind(user.id, acct.id, transfersStatus(acct), 0, 'express', now, now).run();
      row = { user_id: user.id, stripe_account_id: acct.id, details_submitted: 0 };
    }
    const link = await createAccountLink(context.env, {
      accountId: row.stripe_account_id,
      refreshUrl: `${origin}/?connect=refresh`,
      returnUrl: `${origin}/?connect=return`,
    });
    return json({ url: link.url });
  } catch (e) {
    const status = e instanceof StripeError ? e.status : 502;
    return json({ error: 'connect_failed', message: e.message || 'Could not start payout setup.' }, status);
  }
}
