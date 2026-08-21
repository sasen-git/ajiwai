import { releaseDuePayouts } from '../../functions/lib/payouts.js';

// Hourly payout sweep. `scheduled` is the cron entry point; `fetch` runs the
// same sweep on demand for local testing (`wrangler dev` then curl the Worker).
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
    const summary = await run(env);
    return new Response(JSON.stringify(summary, null, 2),
      { headers: { 'content-type': 'application/json' } });
  },
};
