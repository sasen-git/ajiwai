import { releaseDuePayouts } from '../../functions/lib/payouts.js';
import { cleanupExpiredRoomPhotos } from '../../functions/lib/room-pool-retention.js';

// Hourly payout and room-retention sweep. `scheduled` is the real trigger;
// `fetch` exists only for manual/on-demand runs and is gated: it runs solely
// when SWEEP_TOKEN is set AND the request presents the matching ?token=. With
// no token configured the HTTP path is inert, so the public workers.dev URL can
// never release a payout or mutate retained photos. The authenticated admin
// endpoint (POST /api/admin run_payouts) remains the primary manual payout path.
async function run(env) {
  if (!env.DB) return { skipped: 'no_db_binding' };
  const roomRetention = await cleanupExpiredRoomPhotos(env).catch((e) => ({ error: e.message }));
  if (!env.STRIPE_SECRET_KEY) return { payouts: { skipped: 'no_stripe_key' }, roomRetention };
  try {
    return { payouts: await releaseDuePayouts(env, env.DB, {}), roomRetention };
  } catch (e) {
    return { payouts: { error: e.message }, roomRetention };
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
