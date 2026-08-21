// Test-only Playwright helper: pages that never appear in first-party analytics.
//
// Verification runs against https://ajiw.ai used to register as bot visitors
// (headless Chromium is correctly flagged, but the rows still cluttered the
// admin panel). The app already supports an opt-out — analytics.init() returns
// early when localStorage aj_notrack === '1' — so we set that flag via
// addInitScript, which runs before any page script and therefore before
// init() reads it. Nothing is sent; no visitor id is ever minted.
//
// Usage:
//   import { quietContext } from '/home/sasenefrem/Art_Deco/dev/quiet-page.mjs';
//   const ctx = await quietContext(browser, { viewport: { width: 1280, height: 900 } });
//   const page = await ctx.newPage();
//
// This file lives in dev/ and is not in scripts/stage.mjs, so it never deploys.

export const NO_TRACK_INIT = () => {
  try { localStorage.setItem('aj_notrack', '1'); } catch { /* private mode: nothing to do */ }
};

// A browser context whose pages opt out of analytics before app code runs.
export async function quietContext(browser, options = {}) {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript(NO_TRACK_INIT);
  return ctx;
}

// Same, for when a context already exists.
export async function quietPage(ctx) {
  await ctx.addInitScript(NO_TRACK_INIT);
  return ctx.newPage();
}

// Assert a run stayed silent: attach before navigating, call after.
export function trackWatcher(page) {
  const hits = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/track')) hits.push(r.method() + ' ' + r.url());
  });
  return { hits, assertSilent() {
    if (hits.length) throw new Error(`analytics beacons sent: ${hits.length}`);
    return true;
  } };
}
