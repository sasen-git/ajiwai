import { releaseDuePayouts } from '../../functions/lib/payouts.js';

// Hourly payout sweep. `scheduled` (the cron) is the real trigger and moves
// money. `fetch` exists only for manual/on-demand runs and is gated: it runs the
// sweep solely when SWEEP_TOKEN is set AND the request presents the matching
// ?token=. With no token configured the HTTP path is inert, so the public
// workers.dev URL can never release a payout. The authenticated admin endpoint
// (POST /api/admin run_payouts) is the primary manual path.
async function run(env) {
  if (!env.STRIPE_SECRET_KEY) return { skipped: 'no_stripe_key' };
  if (!env.DB) return { skipped: 'no_db_binding' };
  try {
    return await releaseDuePayouts(env, env.DB, {});
  } catch (e) {
    return { error: e.message };
  }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(run(env));
  },
  async fetch(request, env) {
    const token = env.SWEEP_TOKEN;
    const given = new URL(request.url).searchParams.get('token');
    if (!token || given !== token) {
      return new Response('payout sweeper alive; cron 0 * * * *; HTTP trigger disabled',
        { status: token ? 403 : 200 });
    }
    const summary = await run(env);
    return new Response(JSON.stringify(summary, null, 2),
      { headers: { 'content-type': 'application/json' } });
  },
};
