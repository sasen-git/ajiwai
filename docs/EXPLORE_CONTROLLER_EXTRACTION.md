# Explore, artwork, and comments extraction plan

Prepared from the working tree on 2026-08-31 while the buyer-onboarding and
browser-smoke tranche was in progress. This is a dependency map and test plan,
not authorization to begin the extraction. It deliberately does not touch
`js/app.js`, the profile controller, package scripts, or browser tests.

## Why this boundary needs two modules

The old roadmap describes one Explore/artwork/comments controller. The current
code no longer has one clean owner:

- Explore owns filtering, search, feeds, the artwork detail dialog, and the
  public comment thread.
- Profile and Studio Saved render from the same combined artwork inventory.
- Storefront receives the listing/catalog adapters, image renderer, artwork
  dialog, and live-listing loader as dependencies.
- Studio invalidates the live-listing cache after a listing transition and
  mounts the same comment thread under an artist's own listing.
- Tastemaker builds its pool from the combined inventory and opens the same
  artwork dialog. Explore reads Tastemaker picks and taste features.
- The application bootstrap resolves `?work=<id>` through Explore inventory.

Moving all of that behind one UI controller would require a large public API
and make the controller a new service locator. The safe target is:

1. `js/artwork-inventory.js`: item normalization, live/gallery loading,
   explicit cache invalidation, and pure inventory queries.
2. `js/explore-controller.js`: Explore state and controls, artwork detail,
   comments, mentions, and navigation into Match My Room.

The inventory module is shared application data. The controller owns a user
workflow. Neither should own account authentication, taste voting, storefront
rendering, Studio listing transitions, or room/canvas state.

## Current source and state

The main contiguous region starts at the marketplace marker around
`js/app.js:2828` and runs through `seeInRoom()` around line 3795. The following
state currently lives there:

| State | Correct future owner | Cross-domain consumers |
| --- | --- | --- |
| `liveArtworks`, `liveLoaded` | artwork inventory | Explore, Studio, Admin, Storefront, Taste, bootstrap |
| `galleryPhotos` | artwork inventory | Explore, Saved/Profile, Taste |
| `exploreFeed`, `exploreQ`, `exploreScope`, `exploreTag` | Explore controller | shell UI wiring, Taste recommendations |
| `mediumSel` and persistence timer | Explore controller | auth profile adoption |
| `artistsDirCache` | Explore controller | artist-search mode |
| `talk`, `mentionTimer` | Explore controller | artwork dialog and Studio listing dialog |
| `tasteState` | **not Explore** | Tastemaker owns writes; Explore reads picks/features |

Important references outside the contiguous region:

- `exploreItemsAll()` and Profile likes around `js/app.js:2710`.
- Studio listing cache invalidation around `js/app.js:3992`.
- Studio Saved around `js/app.js:4428`.
- Studio listing comments around `js/app.js:4111`.
- Admin cache invalidation around `js/app.js:6238`.
- Taste pool and recommendations from `js/app.js:6300` onward.
- Explore control wiring around `js/app.js:7000`.
- `renderGallery()` and first-paint settling around `js/app.js:9176`.
- Auth and storefront dependency injection around `js/app.js:9540`.
- `?work=<id>` bootstrap lookup around `js/app.js:9480`.

Line numbers are navigation aids only. Use symbol searches before moving code.

## Module 1: artwork inventory

### Responsibilities

- Fetch `/api/artworks` once until explicitly invalidated.
- Fetch `/gallery/photos.json` once.
- Normalize listing, catalog, and optional photography records into one item
  shape.
- Return complete inventory without applying account-specific Explore filters.
- Find one item by stable string id for notification/deep-link handling.
- Keep cache mutation private and expose a named invalidation operation.

### Proposed factory

```js
export function createArtworkInventory({
  fetchImpl,
  getCatalog,
  getGallerySelection,
  includeStockPhotos = false,
})
```

Return exactly:

```js
{
  load,
  all,
  find,
  invalidateListings,
  listingItem,
  catalogItem,
}
```

`load()` should accept an explicit source set or provide named methods only if
the call sites prove necessary. Do not expose writable arrays, `liveLoaded`, or
the internal fetch promises.

### Pure item contract

Every item returned to consumers must preserve these established fields:

```text
kind, id, title, artistName, artistId, image, priceCents,
widthCm, heightCm, styles, tags, medium, description, pxW, pxH
```

Source-specific references (`listing`, `entry`, or `photo`) may remain, because
the artwork detail and Match My Room adapters currently need them. Document
them as optional rather than asking each consumer to infer the source again.

### Invalidation rule

Studio and Admin currently write `liveLoaded = false`. Replace both with
`inventory.invalidateListings()` in the same extraction. A listing mutation
must never clear the static catalog or gallery cache.

## Module 2: Explore controller

### Responsibilities

- Own feed, query, search scope, price, tag, and medium-selection state.
- Wire the Explore controls once through `init()`.
- Render artwork and artist-search results.
- Persist and adopt medium preferences without owning account state.
- Open and close the shared artwork detail dialog.
- Mount exactly one active comment thread, including replies, likes, mentions,
  optimistic rollback, and stale-work protection.
- Navigate an artwork into Match My Room through an injected callback.
- Expose the shared artwork dialog and comment mount used by Studio and
  Tastemaker without exposing the controller's state objects.

### Proposed factory dependencies

```js
export function createExploreController({
  $,
  inventory,
  getAccount,
  getCatalogReady,
  getTasteSignals,
  likedSet,
  loadLikes,
  toggleLike,
  mediumGroups,
  mediumMatches,
  checkComment,
  maxComment,
  artistCardEl,
  pagedGrid,
  heartBtn,
  openAuth,
  openArtist,
  openPhotoViewer,
  openSellerReport,
  switchView,
  placeInRoom,
  roomIsReady,
  setRoomHint,
  showFlash,
  escapeHtml,
  formatWhen,
})
```

Prefer specific capability callbacks over passing the global `state` object.
In particular, `seeInRoom()` needs only three facts—whether a room, calibration,
and target exist—plus `placeInRoom()` and `setRoomHint()`.

Return exactly:

```js
{
  init,
  render,
  renderGallery,
  openArtwork,
  closeArtwork,
  mountComments,
  setFeed,
  setTag,
  adoptMediumSelection,
}
```

If a consumer needs an operation not listed here, first decide whether it
belongs on `inventory`. Do not expose `talk`, `mediumSel`, `exploreQ`, or DOM
helpers merely to make the move compile.

## Cross-controller contracts

### Tastemaker

Tastemaker remains the owner of vote history and feature accumulation. Explore
receives a read-only `getTasteSignals()` result:

```js
{ pickIds: [], styles: [] }
```

Tastemaker may call `explore.setFeed('foryou')` before switching views. It must
not write `exploreFeed` or trigger Explore DOM updates directly.

### Studio and Admin

After a successful listing state transition, call
`inventory.invalidateListings()`. Studio may call
`explore.mountComments(listingId, 'work-talk')`; closing the Studio dialog must
unmount or invalidate that active work explicitly so a late response cannot
paint into a later dialog.

### Storefront

Storefront should receive `inventory`, `explore.openArtwork`, and a shared
image-presentation helper. It should no longer receive six separate Explore
implementation functions.

### Auth

After profile load, Auth may call `explore.adoptMediumSelection(savedValue)` and
`explore.render()`. It must not receive or modify the underlying selection
sets.

### Application shell

The shell calls `explore.init()` once, `explore.renderGallery()` when entering
Explore, and `inventory.find(workId)` for a work deep link. It owns URL cleanup
and view switching.

## Image presentation boundary

`artImgTag()`, `revealArtImgs()`, and the document-wide `MutationObserver` are
presentation infrastructure reused outside Explore. Do not hide them inside
the controller just because they are textually adjacent today.

Choose one explicit owner during implementation:

- preferred: `js/artwork-images.js` with `artImgTag`, `revealArtImgs`, and an
  inert `initArtworkImageObserver()`; or
- temporarily leave them in the shell for this tranche and inject them into
  Explore and Storefront.

The observer must not run at module import time. An import-in-Node regression
must prove no access to `document`, `MutationObserver`, timers, storage, or
network occurs before initialization.

## Characterization tests required before the move

Create `scripts/test-explore-controller.mjs` and register it only when the new
module exists. Tests should cover at least:

### Pure inventory and search

- Listing and catalog records preserve the established item shape.
- Pixel dimensions come from the photograph, never physical artwork size.
- Search tokenization is case-insensitive, whitespace-safe, AND-based, and
  capped at eight tokens.
- Exact/prefix title relevance outranks artist, metadata, and description.
- A missing token rejects the item.
- Tag matching is case-insensitive and exact.
- Signed-out inventory ignores stale account-only feed/filter state.
- `invalidateListings()` refetches listings but not catalog/gallery data.
- Two concurrent loads cannot let an older forced response replace newer
  inventory.

### Medium state

- Selecting a whole group clears its individual entries.
- Unticking one item from a selected group expands the remaining items.
- Selecting every item collapses back to the group.
- Stale or unknown saved values are discarded.
- Device persistence failure does not break filtering.

### Artwork and comments

- Signed-out detail hides artist, price, dimensions, and purchase controls but
  leaves the read-only conversation visible.
- Demo-only works retain their established detail behavior.
- Like failure restores the exact previous boolean and count.
- A comments response for work A cannot paint after work B is mounted.
- API error JSON renders a load failure rather than an empty thread.
- An offline dropped connection keeps the existing quiet fallback.
- Mention results cannot paint after the query or active work changes.
- Posting sends only known mentioned artist ids.
- Studio and Explore never leave duplicate comment DOM ids mounted.

### Browser behavior

- Search, scope, price, medium, and tag filters remain operable at desktop and
  phone widths.
- Artist-search mode replaces the artwork grid and returns cleanly.
- Artwork photo rail, next/previous, touch swipe, and full viewer still work.
- Save, see-in-room, artist link, seller report, and checkout preflight preserve
  their current destinations.
- Comment reply, cancel, like rollback, mention selection, and keyboard submit
  preserve focus and visible feedback.
- `?work=<id>` opens the intended artwork after inventory settles.

## Behaviors to preserve during the mechanical extraction

- Logged-out Explore is a plain newest-work wall with account-only controls
  hidden and stale filters ignored.
- Search uses AND semantics and relevance ordering.
- Tastemaker picks are chronological from the server-provided pick order.
- The first visible images reserve their aspect ratio and are eagerly loaded;
  later images remain lazy.
- Broken or slow first-paint images cannot hold view settlement indefinitely.
- Only one comment thread owns the shared inner ids at a time.
- Checkout remains server-authoritative and redirects only to the returned
  Stripe URL.

## Known follow-up hardening—do not mix into the move

These are real issues, but changing them during a mechanical extraction would
make regressions harder to attribute:

1. `removeComment()` still uses native `confirm()` for moderation. Replace it
   later with the application's accessible confirmation dialog.
2. Mention search has a debounce but no abort/sequence guard. A stale artist
   response can replace a newer query's menu. Harden it after the move with a
   monotonic request revision or `AbortController`.
3. Explore search is delayed but has no explicit clear control in this region.
   Confirm the current markup owner before changing the interaction.
4. The artwork artist link uses `href="#"`; convert it to an honest route or
   action after extraction, with route behavior reviewed separately.
5. Import-time image observation prevents a fully inert module. Move observer
   startup behind `init()` as its own reviewed behavior-preserving change.

## Safe implementation sequence

1. Start only from a clean reviewed tree after the onboarding/browser tranche
   is committed or otherwise resolved.
2. Add characterization tests for pure search, normalization, medium-state
   transitions, and listing invalidation.
3. Extract `artwork-inventory.js`; replace every direct `liveLoaded = false` in
   the same commit-sized tranche.
4. Run all release suites and browser checks; stop for review.
5. Extract `explore-controller.js` mechanically, including shell control wiring.
6. Replace cross-domain direct state writes with the contracts above.
7. Run all release suites plus desktop/phone Explore, Studio Saved, Tastemaker,
   Storefront, Studio comments, and `?work=` deep-link checks.
8. Only after that review, address the five hardening items individually.

Do not combine this work with Studio/commerce extraction, dynamic imports, CSS
splitting, a router, visual redesign, or API/schema changes.
