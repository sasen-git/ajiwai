# Claude implementation brief — decompose the Ajiwai frontend safely

Work in the existing Ajiwai working tree. This is an incremental architecture
refactor, not a redesign and not a framework migration.

## Non-negotiable constraints

1. Preserve every pre-existing uncommitted change. Before editing, run
   `git status --short` and inspect overlapping diffs. Do not overwrite,
   restore, stash, or reformat unrelated work.
2. Do not commit, push, migrate, deploy, install a framework, or change the
   production route/API/database contracts unless I explicitly ask later.
3. Read `DESIGN.md`, `docs/AJIWAI_PRODUCT_ARCHITECTURE_BRIEF.md`, and the
   existing storefront modules before moving code.
4. Keep the current vanilla ES-module architecture and Cloudflare Pages model.
   Do not introduce React, Vue, a bundler, TypeScript, a state library, or a
   client-side routing dependency.
5. Preserve the exact current UI and behavior. Do not rename controls, change
   layout, rewrite copy, alter permissions, or “clean up” visual details as
   part of extraction.
6. Demo Van Gogh, real owners, and public visitors must continue to use the
   shared storefront renderer. Never create demo-only layout markup.
7. One extraction must be complete, tested, and reviewable before beginning
   the next. Avoid a single huge rewrite.

## Current architecture to work from

- `js/app.js`: approximately 10,357 lines / 444 KB. It currently owns Match My
  Room, account/authentication, profile onboarding, Explore, artwork detail,
  comments, Studio, orders, administration, Tastemaker, navigation, analytics,
  and initialization.
- `js/storefront-controller.js`: approximately 1,639 lines. This is the pattern
  to follow: a domain controller receives explicit runtime dependencies and
  exposes a small public interface.
- `js/storefront-room.js`: pure/testable storefront presentation and crop rules.
- `css/style.css`: approximately 4,597 lines / 182 KB.
- `app.html`: approximately 1,011 lines and still contains a large inline style
  block plus markup for every application view.
- The direct storefront currently creates about 1,575 DOM nodes and keeps 12
  other sections hidden. Splitting files alone will not improve initial load;
  later phases must stop loading and mounting unrelated views.

## Required working method

For every extraction:

1. Identify the exact source section and every value it reads or mutates.
2. Write down the proposed module’s public API before moving code.
3. Move code mechanically first. Do not combine the move with behavior changes.
4. Pass dependencies explicitly through a controller factory. Do not replace
   one monolith with globals, `window.*`, circular imports, or a generic service
   locator.
5. Keep pure data/rules in a separate pure module when they can be tested
   without DOM globals.
6. Add a regression test that imports the module in Node and verifies its public
   surface and pure decisions.
7. Run all gates listed below. Only then continue.

## First implementation tranche — do this now

Complete only this tranche, then report the diff and stop for review.

### 1. Extract first-party analytics

Move the analytics IIFE currently near the `// --- first-party analytics` marker
in `js/app.js` into `js/analytics-controller.js`.

Required API:

```js
export function createAnalyticsController({ endpoint = '/api/track' } = {})
```

It must return exactly these methods:

```js
{ init, page, tab, mobile, excluded, setExcluded }
```

Requirements:

- Preserve event names, batching, heartbeat timing, engaged-time behavior,
  `sendBeacon`, the `navigator.webdriver` exclusion, localStorage keys, and the
  server response behavior for `{ skipped: 'own' }` exactly.
- Keep the endpoint injectable for tests but default it to `/api/track`.
- Put pure helpers such as device classification and event-label normalization
  outside the factory and export only helpers that are genuinely testable.
- Do not change `functions/api/track.js` or migration files during this tranche.
- `js/app.js` should import the factory, create one analytics instance, and use
  the same method calls it uses today.

Add `scripts/test-analytics-controller.mjs`. At minimum test:

- mobile versus desktop classification with representative user agents and
  viewport matches;
- event label clipping/normalization if exported;
- the controller exposes only the six methods above;
- importing the module does not touch `window`, `document`, `navigator`,
  localStorage, timers, or fetch before `init()` is called.

### 2. Extract navigation/view presentation rules

Create `js/app-shell.js` for pure rules only. Move or introduce pure functions
for:

- the canonical view list;
- whether a view is desktop-only at a given width;
- parsing the initial `?tab=artist&artist=<id>` route;
- producing the next URL state when switching views;
- determining whether the page is in full-room mode.

Do not move DOM wiring yet. `switchTab()` may remain in `app.js` for this tranche,
but it must consume the pure rules from `app-shell.js` rather than duplicating
the view list and route decisions.

Add `scripts/test-app-shell.mjs`. Test at minimum:

- all current views remain in the canonical list;
- Match My Room and saved rooms are desktop-gated below 820px;
- Studio, storefront, orders, settings, and Backstage are not accidentally
  mobile-gated;
- an artist share URL resolves directly to the artist view and preserves the
  artist id;
- leaving the artist view removes the artist query parameter;
- only a visible artist view enters room-full mode.

### 3. Wire and verify without redesigning

- Import both modules from `js/app.js` with normal version query parameters;
  `scripts/stage.mjs` will replace them with content hashes in `dist/`.
- Add `test:analytics` and `test:app-shell` package scripts.
- Add both tests to the release command’s regression list.
- Keep `window.__art` and `window.__artFns` unchanged for existing test drivers.
- Do not change `app.html` or CSS in this first tranche unless an import requires
  a strictly mechanical edit.

## Later tranches — propose these after the first review

Do not implement these all at once. Use this order because it moves the most
self-contained domains before touching the tightly coupled canvas workspace.

1. **Authentication/account controller** — current `// --- accounts` section,
   roughly lines 2033–2559. Own account loading, Google/email sign-in, invite
   gate, demo account entry, and auth modal behavior. Expose account readiness
   and an explicit account-change callback; do not expose a writable global.
2. **Profile/onboarding controller** — current profile wizard and profile page,
   roughly lines 2560–3766. Separate pure field normalization/validation from
   DOM rendering. Preserve every per-field privacy rule.
3. **Explore/artwork/comments controller** — roughly lines 3767–4716. Own live
   artwork loading, search/filtering, artwork detail, saves, comments, and
   mention behavior. Keep search scoring in a pure module.
4. **Studio/commerce controller** — roughly lines 4735–5999. Own Studio tabs,
   listings, payout status, shipping, orders, reviews, and the listing wizard.
   Do not move payment authority to the browser; server state remains canonical.
5. **Admin controller** — roughly lines 6001–7116. Split analytics display,
   invitations, moderation, and photo review into submodules if any controller
   approaches 1,500 lines. Preserve admin checks in the API; client hiding is
   presentation only.
6. **Tastemaker controller** — roughly lines 7117–8090. Separate pair-selection
   rules, room comparison, perspective math, and export behavior.
7. **Match My Room controller** — the state and rendering sections at the start
   of `app.js` plus roughly lines 8091–9854. Do this last. First extract pure
   geometry, projection, matching, and persistence rules; then move DOM/canvas
   orchestration behind a controller. Do not duplicate the `state` object.
8. **Application shell controller** — once domain renderers have small public
   APIs, move `switchTab`, header measurement, route synchronization, and global
   initialization out of `app.js`. The shell should know view names and call
   `mount/render/leave`; it should not know domain internals.

## Performance phase after module boundaries are stable

Static imports alone still download every module. After the extraction tests are
green, introduce a route registry using dynamic `import()` so the initial route
loads only its shell plus its domain controller.

Target behavior:

- a direct public storefront does not import Match My Room, Admin, Studio,
  onboarding, or Tastemaker code;
- a visitor page does not mount all hidden application sections;
- the current `?tab=` and `?artist=` URLs remain backward compatible;
- a failed lazy import produces a visible retryable error, never a blank page;
- prefetch likely next routes only after the current view becomes interactive;
- the direct storefront DOM should move from roughly 1,575 nodes toward fewer
  than 600 before artwork rows are progressively revealed;
- initial JavaScript for a public storefront should move below 250 KB
  uncompressed, excluding code loaded after interaction.

Only after route loading works should CSS be split into:

- `css/tokens.css`
- `css/shell.css`
- `css/storefront.css`
- `css/explore.css`
- `css/studio.css`
- `css/admin.css`
- `css/match.css`

Move the large inline `app.html` style block into the owning stylesheet during
that phase. Preserve source order and selector specificity; the existing CSS
contains documented order-dependent fixes.

## Mandatory verification gates after every tranche

Run:

```sh
node --check <every changed .js/.mjs file>
npm run test:release
npm run test:storefront-room
npm run test:filter
npm run test:taxonomy
npm run test:payments
npm run test:boundaries
npm run check:secrets
git diff --check
node scripts/stage.mjs
```

Also inspect the staged HTML and confirm every new module reference has a
content-derived eight-character version hash.

Browser verification must cover both 1280×720 and 390×844 with no console
errors and no horizontal overflow. Check these routes:

- `?tab=artist&artist=demo-vangogh`
- `?tab=gallery`
- `?tab=studio`
- `?tab=settings`
- default Match My Room landing on desktop
- the mobile gate for Match My Room

For the demo storefront verify both transitions: visitor view → exit preview →
plain artist-facing Studio layout → view as visitor. The banner, crop, and
storefront markup must remain shared with the real artist path.

## Definition of done for the first tranche

- Analytics and pure shell rules live outside `js/app.js`.
- `js/app.js` is smaller, with no compatibility wrapper duplicating the moved
  implementation.
- New modules have explicit, narrow APIs and no import-time browser side effects.
- New unit tests and every existing regression pass.
- The staged build content-hashes the new imports.
- All six browser route checks pass at both viewports.
- No unrelated file was changed.
- Stop and report exact files, line-count reduction, test results, and remaining
  coupling discovered. Do not continue into authentication until reviewed.
