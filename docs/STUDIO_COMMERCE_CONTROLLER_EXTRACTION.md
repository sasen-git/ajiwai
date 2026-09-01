# Studio and commerce extraction plan

Prepared from the working tree on 2026-08-31 while another session owned the
buyer-onboarding and browser-smoke changes. This document changes no runtime
behavior and does not authorize an extraction, commit, migration, or deploy.

## Executive decision

Do not extract the current `js/app.js:3796–5100` region into one controller.
It contains three concerns with different risk and ownership:

1. **Artist Studio presentation** — storefront summary, listing cards, Studio
   tabs, Saved, followed artists, Rooms, and settings entry points.
2. **Commerce presentation** — Connect/payout state, seller sales, shipping,
   buyer orders, receipt confirmation, and two-sided reviews.
3. **A retired listing wizard** — `openListingWizard()` and `resizeToBlob()` are
   declared around lines 4875–5100 but have no call sites. The live flows use
   `openUploadStudio()` and `openBulkUpload()` from existing modules.

The safe target is two controllers plus a separate dead-code removal:

- `js/studio-controller.js`
- `js/commerce-controller.js`
- later deletion of the unused legacy wizard, proven by its own diff and gates

Do not move payment authority, order transitions, inventory authority, or
Connect truth into the browser. The Functions APIs remain canonical.

## Current ownership and coupling

### Artist Studio state

| State/helper | Current consumers | Correct owner |
| --- | --- | --- |
| `studioLandTab`, `studioTab()` | Saved redirect, shell, Auth returns | Studio controller |
| Studio listing render and actions | Studio, upload callbacks | Studio controller |
| `pinned`, pin persistence | Studio Saved/Artists, Auth profile adoption | Studio controller |
| `renderStudioSaved/Artists/Rooms()` | Studio tabs | Studio controller |
| `pagedGrid()` | Explore artist results and Studio tabs | shared UI helper, not Studio |
| `showFlash()` | many application domains | shared feedback primitive, not Studio |
| `openWorkPop()/closeWorkPop()` | listings, sales, Admin moderation | shared work-detail dialog or shell |

### Commerce state

| State/helper | Current consumers | Correct owner |
| --- | --- | --- |
| `ARTIST_SHARE_PCT` | listing copy, payout banner, sale calculations | commerce controller, read-only accessor |
| `connectPromise`, `loadConnect()` | Auth warm-up, Studio, Settings | commerce controller |
| `renderPayoutBanner()` | Studio | commerce controller |
| `renderStudioShipping()` | Studio shipping tab | commerce controller |
| `renderStudioOrders()` | Studio sales tab | commerce controller |
| `renderOrders()` | buyer Orders view | commerce controller |
| `ORDER_STATUS`, `payoutInfo()` | seller and buyer order presentation | pure commerce rules module or controller-private |
| `promptReviewOrder` | buyer receipt/review flow | commerce controller |
| `pendingStudioReturn`, `pendingOrdersReturn` | Auth/shell return routing | shell-owned return intent, passed by capability |
| `mountOrderReview()` | buyer and seller review surfaces | commerce controller |

### Existing external modules to preserve

- `js/upload-studio.js` owns the current listing editor, draft autosave, Finish
  serialization, photography replacement, and submit behavior.
- `js/bulk-upload.js` owns bulk listing creation.
- `js/save-queue.js` owns serialized autosave and deliberate Finish exclusion.
- `js/storefront-controller.js` owns visitor/owner storefront presentation and
  the room editor.

Do not absorb any of these into the Studio controller. Studio invokes them
through explicit callbacks and refreshes after their completion.

## Module 1: Studio controller

### Responsibilities

- Enforce the artist/demo eligibility presentation gate after account readiness.
- Render the neutral Studio storefront summary through existing shared
  storefront/profile capabilities.
- Render demo listings and demo sales without creating a parallel public
  storefront implementation.
- Render real listing cards and invoke the existing upload/bulk editors.
- Request listing transitions from `/api/listings` and refresh only after an
  acknowledged response.
- Own Studio tab selection and one-shot landing tab requests.
- Own pin preference presentation for Saved and Artists.
- Delegate shipping, sales, and payout presentation to Commerce.
- Explicitly invalidate the shared artwork inventory after successful listing
  mutations.

### Proposed factory

```js
export function createStudioController({
  $,
  accountReady,
  getAccount,
  switchView,
  inventory,
  commerce,
  explore,
  storefront,
  profileEditButtons,
  openUploadStudio,
  openBulkUpload,
  getHomeCities,
  loadVanGogh,
  openDemoWork,
  renderSavedRooms,
  loadFollowing,
  artistCardEl,
  pagedGrid,
  heartButton,
  flash,
  escapeHtml,
  formatDimensions,
})
```

Return exactly:

```js
{
  init,
  render,
  selectTab,
  landOn,
  adoptPins,
  openListing,
}
```

`landOn(name)` records a one-shot destination such as `saved`; it must not
expose `studioLandTab`. `selectTab(name)` owns tab state and may call Commerce
renderers for `sales` and `shipping`.

### Listing transition contract

```text
click action
  -> disable only that action while pending
  -> POST /api/listings with exact action + listing id
  -> on success invalidate inventory and refresh Studio
  -> on failure restore the control and show an inline/shared error
```

The controller must never infer a new listing status locally. It displays the
next server response. Editing `submitted` remains unavailable; `draft`,
`changes_requested`, `live`, and `paused` remain editable under current rules.

## Module 2: Commerce controller

### Responsibilities

- Cache `/api/connect` truth without allowing a rejected/failed request to
  poison future retries.
- Render payout readiness and the effective artist share returned by the API.
- Start Stripe Connect onboarding through the returned URL only.
- Render seller shipping actions and seller sales.
- Render buyer purchases after best-effort server reconciliation.
- Present payout, payment, fulfillment, tracking, and order status without
  inventing state transitions.
- Confirm buyer receipt only after the established irreversible-action
  confirmation flow.
- Render and upsert buyer/seller reviews with the existing aliasing rules.
- Accept return intents from Auth/shell without parsing or rewriting URLs
  itself.

### Proposed factory

```js
export function createCommerceController({
  $,
  accountReady,
  getAccount,
  switchView,
  openWorkDetail,
  closeWorkDetail,
  openPhotoViewer,
  confirmIrreversible,
  flash,
  escapeHtml,
  formatDimensions,
})
```

Return exactly:

```js
{
  warmConnect,
  refreshConnect,
  getArtistSharePercent,
  renderPayoutBanner,
  renderSellerShipping,
  renderSellerSales,
  renderBuyerOrders,
  consumeReturnIntent,
}
```

The public surface intentionally contains no `setOrderStatus`, `releasePayout`,
or `markPaid`. Those operations do not belong in the client.

## Shared work-detail dialog

`openWorkPop()` currently renders both owner listing detail and seller sale
detail, and Admin also closes it. It also mounts Explore comments for an
artist's listing. Moving it into either controller would create a circular
dependency.

Preferred owner:

```text
js/work-detail-dialog.js
  createWorkDetailDialog({ $, openPhotoViewer, onTag, escapeHtml })
  -> { open, close }
```

The caller supplies structured title/status/shots/facts/extra content. The
dialog does not fetch listing, order, or comment data. Studio asks Explore to
mount comments after opening a listing. Closing must invalidate the active
comment mount so late responses cannot repaint a later dialog.

If this shared extraction would make the first Studio tranche too large, leave
the dialog in the shell temporarily and inject `openWorkDetail`/`closeWorkDetail`.

## Return-routing contract

Auth currently receives mutable accessors for `pendingStudioReturn` and
`pendingOrdersReturn`. Do not move URL parsing into Commerce as a shortcut.

The later shell controller should own:

```js
{ studioConnectReturn: boolean, buyerCheckoutReturn: boolean }
```

Auth decides when the signed-in account is eligible to consume each intent.
The destination controller receives a one-shot `consumeReturnIntent(kind)`.
Preserve the existing rule that when both intents are present, Studio handling
runs first and Orders is the final visible destination.

## Pure rules worth separating

Create `js/commerce-rules.js` only if the first tests demonstrate value. Pure
exports may include:

- `orderPresentation(orderStatus)` from `ORDER_STATUS`.
- `payoutPresentation(order, now)` from `payoutInfo()`.
- `artistShareDisplay(order, effectivePercent)`.
- `canConfirmReceived(order)`.
- `canReviewOrder(order)`.
- `listingActions(status)` for edit/submit/pause/resume/archive visibility.

Do not export server transition rules as client authority. These helpers decide
what to display or offer; the server still decides what is allowed.

## Characterization tests required before moving code

Create separate suites so a low-risk Studio change does not require importing
all payment presentation:

- `scripts/test-studio-controller.mjs`
- `scripts/test-commerce-controller.mjs`

### Studio tests

- Importing and constructing the controller touch no browser global, network,
  timer, or storage.
- The controller exposes only its intended surface.
- A non-artist is redirected to Explore and sees no Studio data request.
- Demo Studio uses Van Gogh fixture data, hides payout/new-listing controls,
  and never calls listing or Connect mutation APIs.
- Listing action visibility matches every known listing status.
- Submitted listings cannot be edited.
- A failed listing action neither changes local status nor invalidates
  inventory.
- A successful listing action invalidates listings exactly once and refreshes.
- Editor completion refreshes; editor cancellation does not invent a save.
- `landOn('saved')` is consumed exactly once.
- Unknown saved pin ids are harmless and never create cards.

### Commerce tests

- Connect requests deduplicate while in flight and can retry after failure.
- Effective artist share comes only from `/api/connect` or exact per-sale net;
  no stale hard-coded percentage appears after a failed request.
- Every order and payout state maps to its established label and explanation.
- Shipping submission requires the established tracking/fulfillment inputs and
  restores controls after failure.
- Receipt confirmation is unavailable outside the established statuses.
- Cancellation of confirmation sends no request.
- Duplicate receipt taps cannot produce parallel requests.
- Buyer order reconciliation failure does not erase an otherwise loadable
  purchase list.
- Review save failure retains stars, body, alias choice, and retry ability.
- Buyer and seller review copy and anonymity defaults remain distinct.
- Return intents are consumed once and only by an eligible signed-in account.

### Cross-domain browser checks

- Real artist: Studio listings, edit, submit/pause/resume/archive failure and
  success feedback, Saved, Artists, Rooms, Sales, Shipping, Settings.
- Demo artist: neutral Studio presentation, demo sales, no payout mutation,
  and the shared visitor-view transition.
- Buyer: checkout return, Orders, confirm received, and review prompt.
- Artist: Connect return, payout banner, shipping/tracking, sale detail, and
  seller review.
- Listing opened in Studio mounts the same comments as Explore without duplicate
  ids or stale responses.
- Desktop 1280×720 and phone 390×844, including no horizontal overflow and
  reachable tab/action rows.

Use local fixtures and fake/local provider responses. Never run a real Stripe
Checkout, Connect mutation, email, remote D1 mutation, payout, refund, or
shipping transition during browser automation.

## Dead legacy listing wizard

`openListingWizard()` has no call sites anywhere in JavaScript or HTML.
`resizeToBlob()` is called only from that unused function. The live listing
buttons invoke imported `openUploadStudio()` and `openBulkUpload()`.

Remove these two functions in a dedicated cleanup after confirming:

```sh
rg -n "openListingWizard|resizeToBlob" .
```

returns only their declarations/internal reference and any new test explaining
their retirement. Do not migrate this old wizard into a controller. Its data
shape predates the current photography review, autosave queue, crop, and
replacement rules; reviving it would bypass current safeguards.

## Known hardening items—separate from extraction

The following should be fixed, but not hidden inside a mechanical move:

1. Listing-action failures use native `alert()`.
2. Shipping tracking uses native `window.prompt()`.
3. Buyer receipt confirmation uses native `window.confirm()` despite moving
   money and requiring an accessible app-owned confirmation.
4. Several commerce writes need an explicit visible busy state and duplicate
   submission guard verified at the controller boundary.
5. `showFlash()` is an application-wide feedback primitive still living in
   `app.js`; give it one shared owner before injecting it everywhere.
6. `pagedGrid()` is shared by Explore and Studio and should become a neutral UI
   helper, not be duplicated by either controller.

Treat the receipt confirmation replacement as a high-risk money-flow change:
its wording, default focus, cancellation, focus restoration, duplicate guard,
and failure recovery require focused review.

## Safe implementation sequence

1. Begin only from a clean tree after the onboarding/browser-smoke tranche is
   reviewed and committed or removed.
2. Add pure commerce presentation and listing-action characterization tests.
3. Delete the unreachable legacy listing wizard as a standalone cleanup; run
   every release suite and the live upload-studio regressions.
4. Extract Commerce first because its authority boundary can be tested without
   moving the entire Studio DOM.
5. Stop for review. Do not combine the extraction with native-dialog changes.
6. Extract Studio using injected Commerce and artwork inventory capabilities.
7. Replace direct listing-cache writes with
   `inventory.invalidateListings()` when the inventory module exists.
8. Run all release suites plus the complete cross-domain browser matrix.
9. Only after both controllers are stable, address the hardening list in small
   reviewed changes.

Do not combine this work with Explore extraction, Admin extraction, dynamic
imports, CSS splitting, route changes, a framework migration, schema changes,
or deployment.
