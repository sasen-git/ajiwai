// Local, reproducible asset/transition measurements. API and Google are fixtures;
// no remote requests, real accounts or production mutations. These are not
// physical-device measurements or compressed production transfer sizes.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const base = process.env.SMOKE_BASE || 'http://localhost:8642';
assert.ok(['localhost', '127.0.0.1'].includes(new URL(base).hostname), 'local server required');
const browser = await chromium.launch();
const slow = process.argv.includes('--slow');
try {
  for (const path of ['/?invitation=welcome', '/app?tab=gallery&invitation=explore',
    '/app?tab=match&invitation=match', '/app?tab=artist&artist=demo-vangogh&invitation=storefront']) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(base).origin) return route.fulfill({ body: '' });
      if (url.pathname.startsWith('/api/')) return route.fulfill({ contentType: 'application/json',
        body: JSON.stringify(url.pathname === '/api/me' ? { user: null } : {}) });
      return route.continue();
    });
    await page.addInitScript(() => {
      sessionStorage.setItem('ajw_invite', 'AJW-FIXTURE');
      window.loadLongTasks = [];
      new PerformanceObserver((list) => window.loadLongTasks.push(...list.getEntries().map((e) => e.duration)))
        .observe({ type: 'longtask', buffered: true });
    });
    if (slow) {
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150,
        downloadThroughput: 200000, uploadThroughput: 93750 });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    }
    await page.goto(base + path, { waitUntil: 'domcontentloaded' });
    await page.locator('#ii-title').waitFor();
    const controlsReadyMs = await page.evaluate(() => Math.round(performance.now()));
    // Same fixed observation window for before/after local comparison. Avoid
    // waiting for all decorative hero animations to finish (they loop).
    await page.waitForTimeout(1500);
    const result = await page.evaluate(() => {
      const entries = performance.getEntriesByType('resource');
      return { resources: entries.length, assetBytes: entries.reduce((n, e) => n + e.decodedBodySize, 0),
        longTasks: window.loadLongTasks.length,
        longTaskMs: Math.round(window.loadLongTasks.reduce((n, ms) => n + ms, 0)) };
    });
    assert.equal(await page.locator('#ii-next').isEnabled(), true);
    console.log(JSON.stringify({ path, throttled: slow, controlsReadyMs, ...result }));
    await context.close();
  }
} finally { await browser.close(); }
