# Ajiwai workflow contracts

This records the invitation onboarding workflow and the shared components it
uses. It does not certify unrelated legacy screens.

## Product context and evidence

English-language, international art marketplace. The invitation journey is
primarily used on a phone. Visual intent is in `DESIGN.md`; runtime tokens in
`css/style.css` remain canonical. Native date and country autofill behavior is
accepted, with English labels and ISO date-only storage. No custom calendar.

| Domain | Source | UI consequence |
|---|---|---|
| Signup scope | Sasen's October 16, 2026 implementation/deployment request supersedes the earlier mini-tour request | Optional public introduction, essential questions, agreement, then one photo plus price with no second signed-in tour |
| Public introduction | Sasen's revised QR journey, automatic-analysis/full-gallery and two-part Tastemaker requests | Homepage first, real community filters, homepage room reveal, two local taste choices, full Van Gogh gallery, then optional signup |
| Invite permissions | `functions/lib/invites.js`, `functions/api/profile.js` | Existing one-use and buyer-only grants remain enforced |
| Agreement | `js/terms-text.js`, `functions/api/profile.js` | Exact clauses, initially unticked; required acceptance and evidence before upload |
| Publication and billing | Sasen's explicit “Public immediately; checkout after selling details are ready” decision; `functions/lib/first-artwork.js`, `js/listing-readiness.js` | First-piece publication is an explicit act; autosave stays private. Checkout separately requires size, shipping origin and active payouts |
| Starting storefront | Sasen's “your current storefront” follow-up; `js/first-storefront.js` | Save a warm curtain and gold display frame once, preserve existing customization, show the saved room before offering customization |
| Private identity | `functions/lib/session.js`, `js/pub-sections.js` | Short setup never changes omitted visibility settings |
| Recovery | `js/onboarding.js`, `js/profile-setup.js` | Setup progress lives in the account's existing preferences |

## Canonical UI Map

| Capability | Canonical owner | Variants | Verification |
|---|---|---|---|
| Form | `js/profile-controller.js` | Full profile editor; compact `join` setup | Profile regression; phone onboarding exercise |
| Sign-in layout | `css/auth-layout.css`, `js/auth-controller.js` | Homepage and app share email-step spacing, wrapping help/error text and bounded card scrolling; page-specific styles own decoration | `test:auth-layout-browser`, auth regression |
| Date | Native date input in profile controller | ISO date-only, private | Server boundary tests; browser validation |
| Select/Listbox | `js/art-taxonomy.js` | Native country/city dropdowns; compact variant combines state with city; Other supports unlisted towns | Phone selection, country reset, Back, long-option/keyboard checks |
| Scrollbar | `css/header.css` and application stylesheet | Document scroll; bounded dialogs | Narrow, short viewport checks |
| Feedback | Inline `role=alert/status`; existing `showFlash` | Field errors; draft saved; published with purchases pending | Failure and retry tests |
| Upload | `js/upload-studio.js` | Full listing; `quickStart` one-photo publication | Media and save-queue suites; browser exercise |
| Storefront preview | `js/storefront-controller.js` | Compact saved-room preview shares the drape CSS, palette and ornate-frame renderer with visitor view | Phone screenshot, persisted defaults, actual visitor-view check |
| Room customization | `js/storefront-controller.js` | Same worktable for real artists and demo; native disclosures, shared wall/frame study, existing full visitor preview | Mobile editing, preview return, failed save, discard protection and saved visitor state |
| Tour | `js/welcome-tour-controller.js` | Artist/buyer; existing one-time flag | Tour suite; onboarding browser test |
| Public invitation | `js/invite-arrival.js`, `js/invite-introduction.js` | Shared non-modal companion; gallery variant is a fixed collapsible disclosure, using native hidden/aria-expanded and normal document focus order | Introduction unit/browser suites; phone onboarding exercise |
| Invited homepage rooms | Existing carousel in `index.html`, scoped presentation in `css/invite-introduction.css` | Finished-room belt fills the space above the welcome; no analysis preload, auto-expansion or hover expansion; pause/reduced motion, natural-flow welcome on short screens | Introduction browser checks, ordinary-home regression |
| Invitation showcase | `js/invitation-showcase.js` | Credited room and interactive, unsaved Tastemaker preview choices; canonical full Van Gogh visitor renderer with shared per-artwork frame defaults | Introduction browser checks, timer cancellation, stale-response checks |
| Community discovery | `js/explore-filters.js`, `js/discovery-controller.js`, `js/discovery-filters.js`, `functions/lib/discovery.js` | One Explore filter disclosure in the bar under the banner, native checkboxes, every facet fully ticked by default (fully ticked = unrestricted); ticked values within a facet are alternatives, facets intersect; same predicates for artists and artwork; existing public serializers | Real-handler privacy/pagination tests; phone and desktop state-matrix checks |

## Flow and recovery

- Existing printed `/app?invite=...` QR codes arrive at the real homepage.
  The invitation is captured before external assets load, removed from the
  address bar and retained in this tab's session storage. It is not validated
  or consumed by touring; the existing authentication endpoint owns that gate.
- A white, non-modal welcome companion leaves the homepage visible. Next visits
  actual Explore, a Match My Room illustration, two Tastemaker choices, and the full Van Gogh visitor
  storefront. This does not create a demo account. Back, skip and dismiss remain.
  The redundant header account row is hidden while this public guide is active,
  then restored on dismissal. Guide signup actions remain available throughout.
- Sasen's invited-home carousel refinement uses the existing finished-room WebP
  images between the tagline and welcome. The belt moves at a gentle pace,
  pauses when sign-in opens, has a keyboard-focus-only pause/resume control, and respects
  changes to reduced motion. No pause icon is visible during pointer/touch use.
  No room caption or extra “An invitation for you”
  eyebrow appears. “Quick tour” uses a solid cobalt button with a gently pulsing
  glow, not sparkles. Its hit target and text remain still and fully opaque;
  focus, hover, busy state and reduced motion stop the glow. The larger welcome
  heading starts near the card's top without overlapping its close control.
  It never opens or downloads the ordinary homepage's analysis on arrival or
  hover. Auth and touring do not wait for images; failed imagery explains the
  problem without losing the invitation. The original floating welcome width
  and bottom placement return when they fit; on short screens or with enlarged
  text the document scrolls instead of overlapping the welcome and heading.
  The ordinary homepage keeps its demonstration.
- The room reuses `img5` from `hero/hero-data.json`, including its original credit,
  empty room, aligned art overlay and palette. It never loads the detector,
  uploads a photo, modifies a working room or writes a saved project. It is
  explicitly an illustration, not a real-time match, price or purchasable listing.
  After the prepared images decode (with a five-second failure bound), analysis
  lasts two seconds and automatically reveals art. No Next click is needed.
  Back/skip/dismiss cancel that transition, including pending preparation.
  Results replace the intermediate history entry; Back returns to measurement.
  Refresh during analysis restarts the brief example. Reduced motion removes
  palette/loading/wipe animation without changing access or navigation.
- The full gallery uses `js/storefront-controller.js`, including its normal
  pagination, visitor dressing and artwork interactions. All 14 demo works,
  including sold works, receive distinct curated frames from `storefront-room.js`.
  The first is gold. Missing legacy choices receive defaults; explicit styles
  and explicit `none` remain untouched. Demo-editor removals persist as `none`
  so reopening never silently reapplies a default. Defaults are presentation-only
  and never write canonical data or affect real artists. The demo does not need the unrelated
  liked-art catalogue. A late gallery response cannot supersede Back or signup.
  Historical gallery captures are no longer used in the tour.
- Van Gogh's dressed visitor room (tour and ordinary visit) fades its banner,
  identity and each complete framed artwork in over 1.1 seconds, without moving
  or scaling them. Image decode and frame-atlas decode precede the artwork fade;
  warm cache still fades. Build the cached frame atlas alongside its picture
  request using recorded pixel proportions, rather than waiting for image decode.
  Reserve the demo's recorded pixel proportions and defer
  lower grid photos until within 600px of the viewport (native lazy fallback).
  A frame has a five-second failure bound after artwork decode; a late frame
  cannot jump onto an already revealed image. Image errors leave the caption and
  navigation available. No gallery-wide loading gate delays Back, signup or the
  plus guide. Reduced motion removes the fade, even when changed during arrival;
  focusing a profile control reveals its surface immediately. Replaced gallery
  nodes cannot be mutated by late readiness callbacks. Existing frame choices,
  explicit no-frame/no-arrival choices, pagination and the plain Studio survive.
- “Learn my taste” and “Tune a room” are two short, explicitly unfinished
  Tastemaker preview steps. Sasen's supplied cat still life and blue still life
  appear alone first. Part 2 uses two complete bedroom photographs: the original
  `Demo_Pic/img13.jpg` and supplied `bedroom_flower.png`, with identical framing
  and no cropped or overlaid replacements. Reproducible 800px-wide WebP copies
  live in `assets/invitation/taste`, with a 400KB combined budget; originals
  remain untouched. Part 1 never requests either bedroom or the hero manifest.
  Selection is local and never saved, never calls
  taste-voting handlers and never loads the full catalogue. The room asset is
  deferred until the second step. Both choices must decode before enabling them,
  with a five-second failure bound and a visible continue-without-choosing path.
  The pairs are labelled “Tastemaker: Part 1” and “Tastemaker: Part 2”. Native buttons pulse alternately
  from white to the neutral line grey with stationary hit targets, and selection
  instructions are cobalt. Confirmation and failure messages return to dark ink.
  A single synchronous selection latch
  disables both, adds a soft lime halo around the white chosen surface and
  labels it “your choice”. No solid green fill and no
  checkmarks. In Part 1, the other exits first, then the chosen surface exits; after 850ms
  the first step advances automatically. On the second, only the unselected
  room fades away (300ms). A selected left room stays still; a selected right
  room then slides into the left slot (450ms). The existing Next button moves
  into the right slot as “see an example storefront gallery”, with wrapping
  text and the shared cobalt action treatment. No typographic completion replaces
  the room. Preserve scene height, scroll and guide geometry. Restore that same
  button to its guide before navigation/dismissal, keeping one handler and one
  focus target. Back restores both choices; image failure still permits Next
  from the guide. Reduced motion uses a still selection and a short 180ms
  confirmation, with no slide; changing the preference finishes the selection.
  Back, skip, dismissal and stale preparation invalidate selection callbacks
  and cancel pending exits. Choices never block signup. Dismissal restores
  ordinary Tastemaker. The preview does not claim to have learned a preference.
- On phones, room guidance follows the picture in natural flow. The whole
  illustration scales for short viewports, and “analyze this room” stays on one
  line and in view on standard phone sizes without scrolling the page or bubble.
  The example criteria follow “space.” inline within the white card's body copy,
  in readable grey, without a forced line break. The illustrated-example
  clarification and photo credit live farther down the document, below the
  first screen on all viewports and reachable by scrolling. They are not
  attached to the floating guide. Omit the redundant result caption and its asterisk. There
  is no empty-wall comparison button or working-room link competing with signup.
  The analyze and “meet Tastemaker” actions use the shared cobalt pill and gentle glow, with no pulse
  under reduced motion. The progress row never says “At your own pace”. The row
  marks exactly one of Measure / Analyse / Find art with a lime background,
  dark text, an underline and `aria-current="step"`; inactive steps stay neutral.
  Equal label padding keeps the row still as the highlight advances or goes Back. Analysis
  preserves the visitor's scroll position and the room, card and action geometry;
  loading status replaces the label in the disabled action without a card fade.
  On completion, the old room companion fades out for 220ms before changing
  its action, then the result companion fades in for 700ms, including
  criteria, while the below-fold credits remain independent. All three phases
  retain “Make room for art”, the same copy and card geometry. The phone image
  uses the freed space up to full content width, without cropping. The room image,
  action footprint and scroll position remain unchanged across the reveal.
  Back/skip/dismiss cancel a pending handoff; changing to reduced motion
  completes it immediately. This result-reveal variant does not delay signup.
  There is no automatic scroll to the picture. Exiting the room example restores
  the untouched workspace; dismissing gallery guidance leaves the live page.
- The storefront guide starts collapsed as a fixed white circular plus in the
  upper-right banner area. Its panel opens below without moving the handle.
  A slow outward halo marks the collapsed handle as an action, without moving
  its tap target. Opening stops the pulse; reduced motion shows a still halo.
  It follows document scrolling without blocking the gallery. The same
  handle, header close and Escape collapse an open panel; collapsing restores
  focus to the handle, while opening focuses the title without scrolling.
  Apart from the room-result handoff above, public bubbles enter with one 500ms opacity-only fade, including reopened
  storefront guidance and restored filter guidance. Collapse fades out for
  220ms before hiding, without shrinking the panel or moving the handle; its
  controls become inert immediately. Rapid reversals retain current opacity;
  navigation and dismissal cancel obsolete callbacks. Reduced motion finishes
  pending transitions immediately. Analysis remains an in-place status update,
  not a new bubble entrance.
  Escape from the collapsed handle dismisses the introduction. The final ready
  step opens expanded so signup remains explicit. The storefront action says
  “ready to get started?” and opens “create my gallery”, whose arrow-only
  cobalt action opens sign-in. The storefront footer has only Back and Next;
  no skip link or duplicate 4 / 4 beneath the existing step label. The final
  action retains that accessible name, the
  shared gentle glow and reduced-motion behavior. Back restores the text action.
  It is non-modal: no backdrop,
  focus trap or inert background. Keep it below auth and artwork dialogs, bounded
  to the viewport, with internal panel scrolling when the screen is short.
- Community, career-stage and country filters are available publicly in Explore.
  The introduction explains them and its “try” action focuses the actual controls.
  The privacy note follows the country sentence on its own lighter-grey line;
  the redundant “Try the filters above” sentence is absent. The centred filter
  action shares Quick tour's cobalt pill and glow. Opening the real filters
  stops the pulse and leaves a quiet “show the guide” action; restoring the guide
  restores the primary treatment without resetting filter choices.
  Choosing a nonempty community promotes Next to the same cobalt pulsing action,
  with a 500ms opacity fade and no geometry or focus change. A transient boolean
  records participation only; never persist the selected community for this cue.
  Back retains the cue, dismissal removes the change listener, and reduced motion
  removes both fade and pulse. Next remains available before selection and when
  filtered results are empty or fail. This cue never auto-advances the tour.
  Identity matches require exact self-selected values with `vis = show`; private,
  matching-only, missing and malformed values never count. No identities are
  inferred from names, photos, biographies, free-form tags, or country. Career
  stage respects the public practice switch; country means public country of
  residence, not nationality, heritage or a hidden city. Empty groups stay empty,
  rather than borrowing museum/demo artists or making up identities.
  “New York–based artists” appears first in the community menu and tour copy.
  It means New York City and its five boroughs, matched against the artist's
  public city and US country, never a biography or hidden city. It is a
  location group, not an inferred identity; country and career filters still
  intersect with it.
  Regression coverage includes public borough aliases, hidden-city and private
  profile exclusions, conflicting countries, and matching before pagination.
- These three filters intersect and run before server pagination, with 24 items
  per page and explicit “show more”. Existing signed-in artwork search, medium,
  price, tags, saves and picks compose with them. Relevance and For You order the
  loaded matching works; additional pages may re-rank that loaded set. Filtered
  artist search explicitly searches public names. Unfiltered Explore retains its
  existing behavior. Signed-out artwork keeps its existing account teaser.
- Selected community affinities are sensitive, transient browsing state. They
  are deliberately NOT persisted in page URLs or browser storage, and chip
  analytics use a generic label, not the selected value. This is an intentional
  exception to shareable URL filter state. Refresh resets these three controls;
  ordinary in-app navigation retains them. API requests necessarily carry the
  selection to the same-origin server for matching.
- Changing filters cancels pending requests and invalidates late responses.
  Failures retain selections and already-loaded results with a retry. Empty
  results explain that artists must share these details publicly. Removing one
  chip preserves other filters; clear resets only these three. Native menus
  retain platform keyboard/touch behavior, with explicit labels and focus.
- “Try the filters” folds the introduction into a small Next/Back companion;
  “show the guide” restores its explanation. On short screens, focusing another
  filter scrolls it above the companion instead of leaving it covered.
- Introduction routes contain only fixed public step keys, never the invite.
  Reload preserves the current stop. Dismiss removes its routing key while
  retaining the code for a later deliberate sign-in. An existing real account
  is not interrupted. If session storage is blocked, the same-origin homepage
  handoff immediately scrubs the code and offers same-page signup from memory
  instead of navigating away and losing it. Refresh cannot retain that fallback.
- Feature-to-feature introduction navigation stays inside the existing app
  document, reusing loaded modules and images. Back and refresh still resolve the
  explicit step URL; the homepage remains its own document. Newly entered views
  start at the top. Back, skip and sign-in never wait for an animation. Only the
  sample analysis replaces Next with its brief automatic transition; Tastemaker
  uses the explicit choice to advance, with Back and signup always available.
- Cold room/gallery introduction views defer the ordinary catalogue and hidden Explore
  artwork until the visitor leaves the preview for a working view. Explore
  retains its full catalogue and real filters, but invitation images beyond the
  first six load only as they approach the viewport. The homepage warms the
  room currently opening, not every full-size room in the carousel. Existing
  account behavior, the real room tool and the interactive gallery remain intact.
- Signup stays on the current page until authentication succeeds. Google is
  first; email codes remain an alternative. Homepage auth initializes separately
  from the optional hero data/animation so a failed preview cannot block joining.
  Ordinary sign-in keeps invitation entry and email in native keyboard-operable
  disclosures, leaving the demo visible without scrolling on a standard phone.
  Scanned invitations stay ready automatically. Invalid invitations reopen their
  field; email responses reopen verification/error content even if collapsed
  during the request. Toggling a disclosure never discards typed content.
  Verification messages and long addresses wrap above the code input with a
  real layout gap. Enlarged text and short screens scroll inside the sign-in
  card; browser zoom remains enabled. The homepage illustration follows the
  document and stays below its heading when scrolling or text reflow occurs.
  Compact sign-in verification: 110 mocked Chromium layout/interaction checks
  pass across homepage/app, 320px phones, short viewports, desktop and enlarged
  text. Auth-controller and 14 introduction checks pass; staging succeeds.
  DESIGN lint has 0 errors (18 existing warnings). Strict static audit reports
  196 findings versus 195 previously: the added homepage change-invitation
  button increases the literal-button heuristic count; its shared-controller
  handler and the sign-in/demo paths are behaviorally tested. This is not a
  clean project-wide audit. Real Google OAuth and physical Safari are not
  exercised by these mocked browser checks.
- New accounts receive `prefs.onboarding.version = 1`. Existing accounts are
  not enrolled. Reload resumes the earliest unfinished required step.
- Role and each essential answer save before moving forward. Pending requests
  disable duplicate actions; errors preserve input and expose a retry.
- Fresh compact artist signup suggests United States and New York, NY. Both
  native dropdowns remain editable. Existing saved locations, in-progress answers
  and deliberately cleared fields are never replaced by those suggestions.
- Back preserves answers within the current wizard. Only confirmed steps are
  promised to survive reload. Private dates are not copied to browser storage.
- The existing agreement remains visible and explicit. Finishing setup records
  `completedAt` and the artist's deferred-profile reminder together.
- The welcome offers “Quick tour” and a clearly visible “skip to making my
  gallery” alternative. The final tour action remains “create my gallery”. No second tour runs after compact signup, regardless of
  whether the public introduction was finished, skipped or never opened.
  Completion atomically retires the legacy tour on the account. The client also
  excludes older compact-onboarded accounts lacking that timestamp. Artists go
  directly to one-photo upload after the agreement; buyers go to Explore.
  The legacy tour remains only for legacy accounts and deliberate local previews.
- Quick upload autosaves a private draft using the existing save queue. Publishing
  requires a positive USD price and an explicit originality confirmation. The
  first-piece server action is restricted to an invited artist with completed
  onboarding. An atomic claim prevents two different first pieces being published
  concurrently, and retries do not republish paused or sold pieces.
- A public piece is not necessarily purchasable. Both the public feed and checkout
  enforce selling readiness; missing size/shipping details are never guessed.
- After publication, “Your current storefront” says “Your gallery has begun”
  and shows the saved curtain and gold frame. “Make it yours” is primary;
  sharing and “do this later” are secondary. The display frame
  is not represented as included in the sale. Existing designs are not overwritten.
- Live one-photo listings can be edited without requiring a second photograph.
  Additional photos retain the existing media moderation rules. The ordinary
  listing submission path and existing accounts keep their previous gates.
- Profile, draft and artwork reminders remain unread while unresolved. One
  persistent profile strip uses benefit-led language and never blocks the site.
  The artwork notice prioritizes “Enable purchases” until size, shipping and
  payouts are ready. Only then does it suggest optional discovery improvements.
  Optional community identity is never counted as a requirement to sell.
- Fixed onboarding milestones use the existing first-party analytics and its
  owner, automation and opt-out controls. Backstage shows distinct browsers per
  milestone within the selected period, not a sequential conversion rate.
  No field answers, invite tokens, community selections, filenames or raw errors
  are included. Historical activity cannot be reconstructed by these milestones.
- Dialogs retain keyboard focus, expose their title, and restore page interaction
  on close. Short signup screens permit page scrolling within the viewport.
  Required setup cannot be escaped into a completed account.
- The public companion is intentionally not a dialog: page navigation remains
  usable, there is no focus trap, and each step focuses its heading. Escape
  dismisses it and restores sign-in focus. Short viewports scroll the card;
  mobile bottom spacing preserves access to the page behind it. Reduced motion
  removes its arrival animation.
- Room customization keeps all controls mounted inside native disclosures.
  Wall and frame choices update a local study without saving; the existing full
  preview retains unsaved field values on return. Save waits for the server,
  prevents duplicate writes, and preserves the design on failure. Closing with
  edits offers “keep playing” or “discard changes”. The editor contains focus
  and temporarily makes the background inert, releasing it for full preview.
  Frame options are rendered only when the artwork section is opened.

## Research and implementation plan

The implementation uses focused groups of questions, not one long profile form.
[GOV.UK question pages](https://design-system.service.gov.uk/patterns/question-pages/)
support focused steps; [NN/g progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/)
supports deferring secondary choices. Existing answers are reused following
[WCAG redundant entry guidance](https://www.w3.org/WAI/WCAG22/Understanding/redundant-entry.html).
The production Google control continues to use the
[Google Identity Services button](https://developers.google.com/identity/gsi/web/guides/display-button).

1. Establish account-backed progress without a schema migration.
2. Add compact questions inside the existing profile controller and retain the agreement.
3. Go directly from the agreement to a one-photo variant of Upload Studio.
4. Add persistent reminders and verify legacy profile, listing, and authentication paths.
5. Exercise mobile success, failure, back, reload, and repeat-login behavior.

Browser automation substitutes the Google SDK and media transport. It does not
prove a real Google OAuth session, physical iPhone keyboard, HEIC conversion,
or in-app browser restrictions. Those need device acceptance testing.

## Review and verification

Run `node scripts/preview-onboarding.mjs` for a disposable loopback-only preview
at `http://localhost:8643/app?invite=AJW-PREVIEW-ONLY` (override with `PREVIEW_PORT`).
Its sign-in is simulated; uploads and publication live only in disposable local
storage. It cannot send email, take payments, or publish anything to production. The
"start again" link starts a fresh fictional account. Stop it to discard its data.
The existing printed QR codes and PDF are not changed by this feature.

Checks completed October 11–12, 2026:

- All 20 release-listed suites passed. They include 12 real-handler onboarding checks and 11
  first-publication checks against disposable D1/R2. The first-publication checks
  cover eligibility, ownership, consent, concurrent calls, retries and checkout gates.
- 109 focused Chromium phone checks pass at 320/390px, including short 400px
  viewport height, failure/retry, Back, reload, consent order, lost publish
  responses, saved curtain/frame, selling-detail edits and visitor purchase state.
  Room checks cover focus containment, named colour/frame selections, live wall
  previews, folded field retention, unsaved-close protection and failed-save retry.
  Desktop and phone screenshots were visually reviewed.
- All 25 browser-smoke checks pass under Node 20, including both demo-customizer
  entry points. Deferring the frame catalog until the artwork section opens
  resolves the previous entry timeouts. The earlier Node 22 Undici abort was not
  re-evaluated; this is not a claim of Node 22 browser-smoke compatibility.
- Syntax, staging and diff checks are local build checks, not a deployment.
- Design document lint: zero errors, 18 token-reference warnings. The broader
  legacy-screen static audit is not clean; it is not a release certification.
  The audit reports 193 findings versus the prior 192. The added finding labels
  the featured-frame “apply to all” button actionless, but its `.rw-fr-all`
  click handler is present immediately after the row rendering in the controller.
  This is a static-parser false positive, not an unimplemented control.
  New changed lines introduce no native dialogs, inline click attributes or
  dummy links. Native date picker ownership is intentional.

Physical-device acceptance must check real Google sign-in and photo selection on
iPhone Safari. The October 16 deployment is explicitly requested so Sasen can
perform that check; it is not covered by the automated Chromium runs.
JPEG/PNG/WebP are supported; this tranche does not add HEIC decoding.
Optional profile information and extra listing photos remain deferred, not
removed. The ordinary submission/review path is unchanged outside the explicit
first-piece exception approved above.

### Public introduction verification, October 15, 2026

- All 21 release-listed suites passed; the added `test:introduction` covers
  seven arrival/routing invariants. The welcome-tour suite now counts its actual
  14 checks instead of printing a stale hard-coded total.
- `npm run test:onboarding-browser`: 134 checks passed at 320/390px, including
  the real-page introduction, refresh and Back, preserved invitation, reduced
  post-signup tour, agreement, first-piece publication and room customization.
- `npm run test:introduction-browser`: 24 checks passed, including hero failure,
  a delayed account response, existing accounts, keyboard/Escape, blocked
  storage, expired invite correction, 320×400 bounds and normal-motion imagery.
- `npm run test:browser-smoke`: all 25 checks passed on Node 22.23.2. Its readiness
  probe now consumes the response body before launching Chromium. Leaving that
  response unread reproduced an Undici paused-parser assertion with the local
  HTTP/1.0 server on Node 22 and 24; the product browser flows were not the cause.
- Desktop and phone screenshots were reviewed. Homepage auth and the public
  introduction share the existing visual language, while remaining independent
  of the decorative hero's data load.
- Design lint remains zero errors and 18 warnings. The broad static project
  audit remains at 193 findings, unchanged from the prior baseline; it is not
  a clean audit. Syntax, staging and whitespace checks passed. None of these
  checks constitute a deployment or physical iPhone Safari verification.

The Explore introduction now describes the implemented opt-in community filters;
its earlier “coming next” qualifier has been removed.

### Community discovery verification, October 16, 2026

- All 22 release-listed suites passed, including 14 new real-handler discovery
  checks against disposable D1. They cover opt-in privacy, hidden practice,
  malformed identity data, country aliases, intersecting filters, older matches
  beyond the legacy feed limits, pagination, invalid filters, and legacy routes.
- 51 focused Chromium browser checks passed at desktop, 390×844, 320×844 and
  320×400. They exercise loading, a late superseded response, failure/retry,
  pagination, empty results, chip removal/clear, existing price/saves controls,
  artist name search and visitor links, native keyboard typeahead, focused-control
  visibility, and the full/compact tour. The native menu was also opened in the
  interactive review browser. Native OS arrow-key popup behavior is not simulated
  by the headless test; typeahead and Tab are tested instead.
- The existing introduction (24), onboarding (134), and browser-smoke (25)
  checks passed. Physical iPhone Safari remains unverified.
- Desktop and phone screenshots were reviewed. Design lint is zero errors and
  18 existing token-reference warnings. The static project audit reports 195
  findings against the previous 193; its two added actionless-button reports
  refer to the new filter-clear and search-clear controls. Their actual cross-file
  handlers are exercised by the browser suite. This is not a clean legacy audit.
  Evidence is in `/tmp/ajiwai-discovery-audit.json`, outside the release tree.
- No migration is required. No commit, push, remote data change or deployment
  was performed as part of this implementation.

### Lightweight invitation showcase verification, October 16, 2026

- All 22 release-listed suites passed. The introduction suite now has nine
  checks, including strict route eligibility and generated example/asset budgets.
- 94 introduction browser checks passed at 320, 390 and 1280px, including
  320×400 recovery, measure/analysis/results, example selection by keyboard,
  refresh and browser Back, responsive captures, failed images, dismissal,
  retained invites and explicit navigation to the real gallery. Requests confirm
  no full sample PNG/model and no full Van Gogh artwork set during the showcases.
- All 134 phone onboarding checks passed, retaining the agreement, reduced
  post-setup tour, first-piece publication, checkout gate and customization.
  All 25 browser-smoke checks passed on an isolated rerun. The initial run
  alongside the other suites timed out waiting for app startup in case 8;
  no timeout was extended and no assertions were weakened for the passing rerun.
- The phone gallery capture is about 97 KB (desktop 214 KB). The room is about
  50 KB versus its 2 MB source PNG; its three thumbnails total about 66 KB.
  These are asset weights, not a claim of measured real-device load latency.
- Desktop and phone screenshots were reviewed. Syntax, staging (74 hashed
  references), and whitespace checks passed. Design lint remains zero errors
  and 18 token-reference warnings. The broad static audit remains at 195
  findings, unchanged; evidence is `/tmp/ajiwai-showcase-audit.json`.
- Physical iPhone Safari and real cellular latency remain device-acceptance
  checks. This work does not commit, push, migrate or deploy anything.

### Invitation loading and transition pass, October 16, 2026

- Feature stops now share one app document. Cold room/gallery examples defer
  hidden catalogue work, invitation Explore images load near the viewport, and
  the homepage stops preloading every full-size room. Initial and subsequent
  companion fades no longer overlap. Back after dismissing the tour opens the
  actual requested view instead of leaving stale preview content under its URL.
- All 22 release-listed suites passed, plus 111 invitation, 134 onboarding,
  51 discovery and 25 general browser-smoke checks. The invitation regressions verify one app module
  request across feature stops, no hidden catalogue requests on a cold room
  preview, deferred images loading on scroll, history and signup recovery.
- `node scripts/measure-invitation-load.mjs` provides a reproducible local check.
  Fresh 390×844 Chromium contexts, fixture API/Google responses, and a fixed
  1.5-second observation window after the guide is ready recorded these
  approximate decoded resource totals (MB decimal, excluding the HTML document):

  | Cold entry | Before | After |
  |---|---:|---:|
  | Welcome/home | 3.17 MB | 1.18 MB |
  | Explore | 4.97 MB | 2.46 MB |
  | Room example | 2.12 MB | 1.51 MB |
  | Gallery capture | 2.07 MB | 1.49 MB |

  These are local asset observations, not compressed production transfers or
  real-device latency. Google is stubbed, the hero is animated, and images can
  continue loading after the window. The `--slow` diagnostic uses 1.6 Mbps,
  150ms latency and 4× CPU throttling. All guides remained usable, but cold app
  entry still took roughly 9–12 seconds against the uncompressed development
  server. The shared app bundle remains a candidate for a separate code-splitting
  tranche; this pass does not claim that cellular startup is solved.
- Design lint: zero errors and 18 existing warnings. The static audit reports
  the same 195 finding identities as the preceding pass, not a clean audit.
  Evidence: `/tmp/ajiwai-tour-performance-audit.json`. Syntax, whitespace and
  staging checks passed; screenshots and the interactive local preview were
  reviewed. No physical iPhone Safari or live Google verification is claimed.

### Signup handoff and release verification, October 16, 2026

- Compact signup now retires the signed-in tour atomically on the account when
  the agreement and essentials are complete. A client guard also covers older
  version-one setup records without the timestamp. Neither finishing nor skipping
  the public introduction can trigger a second tour. Legacy/manual previews remain.
- Artists go directly to one photo and a price; buyers go to Explore. A saved
  private one-photo draft resumes that compact editor without downgrading richer
  drafts or previously published work. Confirmed publication updates local account
  state, so later listings use the ordinary editor and moderation path.
- The reveal offers customization, sharing the exact public piece, and doing it
  later. Notices separate required purchase details from optional discovery work.
  Allowlisted first-party journey events contain no form answers or invite codes;
  Backstage counts distinct browsers per milestone, not a cohort conversion rate.
- All 22 release-listed suites passed. Focused checks include 14 onboarding,
  11 first-publication and 15 welcome-tour cases. The real-handler analytics check
  covers admin authorization, distinct browsers, time range, bots and owner views.
- All 325 Chromium browser checks passed: 138 onboarding, 111 introduction,
  51 discovery and 25 general smoke checks. A DOM observer confirms no second-tour
  flash after either public entry path. Coverage includes buyer/artist/both,
  320/390px widths, short viewports, draft recovery, failures, publication retries,
  consent, sharing, customization and public checkout gating.
- The updated 320/390px gallery reveal screenshots were visually reviewed.
  All 51 staged JavaScript files passed syntax checks, the staged credential scan
  and whitespace checks passed, and staging generated 82 content-hashed references.
  Design lint remains zero errors/18 existing warnings; the broad static audit
  remains at 195 legacy findings, not a clean audit.
- Physical iPhone Safari, actual Google authentication and cellular behavior are
  still device-acceptance checks. See `docs/PHONE_INVITATION_TEST.md`. Sasen has
  requested deployment to perform these checks. Private printable invitation QR
  exports remain on disk, excluded from Git and the deployed site.

### Sign-in text-overlap verification, October 16, 2026

- Shared email-step geometry keeps the confirmation, input and actions separate
  on the homepage and app. Long addresses wrap without clipping; enlarged text
  keeps the complete signup wordmark inside its card without separating Beta.
- All 68 focused Chromium layout checks passed at 320/390/1280px, including
  doubled root text size, a 400px-high viewport, failed-code recovery, keyboard
  dismissal and document scrolling. The original committed CSS failed the
  message-gap and long-address checks. With the same controlled scroll range,
  the original homepage scrolled 90px while its fixed analysis moved 0px;
  the repaired illustration scrolls with the text and follows text reflow.
- Auth-controller and introduction unit suites passed, as did all 124 public
  introduction and 138 phone-onboarding browser checks. Screenshots were reviewed;
  inline JavaScript syntax, staging and whitespace checks passed.
- The strict static audit retains the same 195 legacy findings (193 violations,
  two unresolved ownership reports), with no new finding identities. It is not
  a clean project audit. Evidence: `/tmp/ajiwai-auth-layout-audit.json`.
- These checks use mocked email/Google responses and disposable onboarding data.
  No email was sent or real invitation consumed. Chromium viewport resizing is
  not a physical iPhone keyboard test; Safari device acceptance remains needed.
  These are pre-release checks; deployment is tracked separately by the release
  commit and production verification.

### Invitation refinements, October 16, 2026

- The homepage's credited yellow-sofa empty/art pair now illustrates matching.
  Analysis advances automatically after two seconds, with Back/skip/dismiss
  cancellation, bounded image loading, reduced motion and a before/after button.
  The full canonical Van Gogh visitor page replaces the capture, with a gold
  first display frame and phone guidance below the painting. No demo settings
  are saved and no real invitation is consumed by the introduction.
- Fresh compact signup suggests editable United States and New York, NY.
  Saved answers and a city deliberately cleared while using Back are retained.
- 143 public-introduction, 142 phone-onboarding, 68 sign-in-layout and 51 community-discovery Chromium
  browser checks passed. Phone and desktop screenshots were reviewed. The
  introduction checks include automatic timing, failed imagery, cancellation,
  stale gallery responses, same-document navigation and a real framed gallery.
- Design lint has zero errors and the same 18 token-reference warnings. The
  strict static audit retains the same 195 legacy finding identities, with no
  new findings; evidence is `/tmp/ajiwai-tour-refinement-audit.json`. It is not
  a clean project-wide audit. Physical iPhone Safari remains a device check.

### Tour companion and sparkle verification, October 16, 2026

- Room clarifications and credits now follow the white card; the result caption
  carries an asterisk. Comparison and working-room detours are removed. Welcome
  and analyze buttons reuse the existing nudge sparkles, with reduced motion.
- The real storefront starts with a fixed circular plus on the left. Its guide
  expands and collapses with keyboard or pointer, restores focus, scrolls
  internally on short screens, and leaves signup reachable. The initial CSS
  fade cannot restart and stack with a subsequent step's transition.
- All 182 introduction, 142 phone-onboarding and 79 discovery Chromium browser
  checks passed, plus 11 introduction unit checks and the 19 storefront-room
  checks. Screenshots at 320/390/1280px and 320×400 were visually reviewed.
  Syntax and whitespace checks passed; staging hashed 83 asset references.
- Design lint remains zero errors/18 existing warnings. The strict static audit
  retains the same 195 legacy finding identities, with no new findings; evidence
  is `/tmp/ajiwai-tour-disclosure-audit.json`. This is not a clean project audit.
- Tests use mocked authentication and disposable data, not real email or invite
  consumption. Physical iPhone Safari remains unverified. This refinement is
  local and uncommitted; deployment requires a separate release.
- Follow-up placement revision: the existing handle is now upper-right, with
  the panel beneath it and stable open/closed geometry. On phones its arrival
  position clears both navigation and the artist name. All 190 updated public
  introduction browser checks and 11 unit checks passed; narrow, desktop and
  short-screen screenshots were reviewed. Staging and syntax checks passed.
  Design lint and the static finding identities are unchanged; current audit
  evidence is `/tmp/ajiwai-tour-position-audit.json`. Still not deployed.

### Invited-home carousel verification, October 16, 2026

- The existing finished-room belt now fills the space between the homepage
  tagline and welcome. It uses the existing WebP images, no analysis assets,
  and a slower continuous glide with a keyboard-operable pause control.
  Reduced-motion changes take effect without reloading; sign-in pauses the belt.
- All 233 public-introduction and 68 shared sign-in-layout Chromium checks
  passed in the final complete runs. Coverage includes 320/390/1280px widths,
  short screens, enlarged text, motion preference changes, delayed/partial/
  failed imagery, printed QR routing, signup, and the unchanged feature tour.
  Phone and desktop screenshots were reviewed. Navigation wraps on the invited
  homepage when text is enlarged rather than widening the document.
- Homepage script syntax and whitespace checks passed; staging hashed 83
  asset references. Design lint has zero errors and 18 existing warnings.
  The strict static audit retains the same 195 legacy finding identities,
  with no new findings: `/tmp/ajiwai-invited-carousel-audit.json`.
- These tests use mocked API/Google responses; no invitation was consumed or
  email sent. Physical iPhone Safari remains a device acceptance check.
  Deployment is verified separately by the release command and production hash.

### Invitation refinements and Tastemaker verification, October 16, 2026

- The welcome returns to its compact floating layout, with a flow fallback for
  short screens or enlarged text. Redundant labels and the tour's account row
  are removed. The carousel retains an icon-only pause control; reduced motion
  stops the belt and hides that control through CSS.
- The room action fits without manual scrolling at 320×568, 375×667 and 390×700.
  The storefront guide has a slow halo around a stationary hit target, stops
  pulsing when opened, and stays static under reduced motion.
- One quick “Tastemaker (the AI)” stop illustrates art preferences and art in
  spaces together. It reuses two small artwork images (32,958 bytes combined)
  and the preceding room image. It saves no choices, does not load the working
  catalogue or recommendation flow, and clearly identifies the early preview.
- Final complete Chromium runs passed 282 public-introduction browser checks
  and 143 phone-onboarding checks. Coverage includes all three account roles,
  required agreements, no second tour after signup, image failures and stale
  responses, small/short screens, enlarged text and reduced motion. The 12
  introduction unit cases, auth suite and 22 combined app-shell cases passed.
- Syntax, whitespace and staging checks passed (83 asset references hashed).
  Design lint remains zero errors/18 existing warnings. The strict static audit
  retains the same 195 legacy finding identities, with no new identities:
  `/tmp/ajiwai-invitation-refinement-audit.json`. This is not a clean project audit.
- Checks use fictional accounts, mocked authentication and disposable local
  data. No email was sent or real invite consumed. Physical iPhone Safari is
  still a device acceptance check. This pass is local, uncommitted and not
  deployed; concurrent Backstage analytics edits were preserved separately.

### Welcome action polish, October 16, 2026

- Welcome now offers a cobalt “Quick tour” button with a slow glow and the
  explicit “skip to making my gallery” alternative. The enlarged heading sits
  higher without colliding with the close control. Room-analysis sparkles and
  the final “create my gallery” action are unchanged.
- All 289 public-introduction browser checks and 12 introduction unit cases
  passed. The browser checks cover stationary pulse geometry, runtime reduced
  motion, 320/390/1280px layouts, short screens, enlarged text and both signup
  paths. Phone and desktop screenshots, keyboard focus and hover were reviewed.
- Syntax, staging (83 hashed references) and whitespace checks passed. Design
  lint has zero errors/18 existing warnings. The strict audit retains the same
  195 legacy finding identities, with no additions; evidence is
  `/tmp/ajiwai-quick-tour-audit.json`. Local only, not committed or deployed.

### Explore guide polish, October 16, 2026

- The privacy note now follows the country sentence in accessible lighter grey.
  The centred filter button and Quick tour share one cobalt-pulse style; using
  filters stops the pulse and preserves the quiet return-to-guide control.
- All 117 discovery browser checks and 12 introduction unit cases passed,
  including 320/390/1280px and short-phone layouts, contrast, reduced motion,
  keyboard use, filter selection and guide restoration. A separate browser
  check confirmed shared welcome/filter styling and ordinary Next restoration.
  Phone and desktop screenshots were reviewed; syntax, staging and whitespace
  checks passed. Lint retains zero errors/18 existing warnings, and the strict
  audit retains the same 195 legacy identities with no additions:
  `/tmp/ajiwai-filter-button-audit.json`. Still local and not deployed.

### Room action polish, October 16, 2026

- “analyze this room” now shares the cobalt pill and subtle glow used by Quick
  tour and the community-filter action. The white label, arrow and tap target
  stay still; hover, keyboard focus and reduced motion stop the glow.
- Superseded by Sasen's inline-copy refinement: the exact example criteria now
  follow “space.” in grey within the white card, with no forced line break. Clarification and
  photo credit stay below it. Criteria are removed when leaving the room and
  restored once on Back. The complete room image scales on short phones so the
  action remains visible at 320×568, 375×667 and 390×700 without scrolling; its
  measurement label remains inside the image.
- Regression testing also caught the Explore-only filter action being shown
  and keyboard-focusable on the standalone welcome page. Its hidden state is
  now explicit in the shared stylesheet, consistent with the app stylesheet.
- All 303 public-introduction browser checks, 117 discovery browser checks and
  12 introduction unit cases passed. Phone and desktop screenshots were reviewed;
  these are Chromium checks, not physical iPhone Safari acceptance. Syntax,
  whitespace and staging checks passed (83 hashed references). Design lint has
  zero errors/18 existing warnings; the strict audit retains the same 195 legacy
  finding identities with no additions: `/tmp/ajiwai-room-button-audit.json`.
  The existing localhost preview serves the changes. Not committed or deployed.

### Stationary room analysis, October 16, 2026

- Removed the analysis step's explicit `scrollIntoView` and phase-dependent
  phone-image sizing. Loading now keeps the existing room, criteria, heading,
  copy, card and action geometry. A disabled action shows “analyzing…” in place;
  the illustration supplies progress. No card fade or automatic scroll runs.
- Added regression checks for identical viewport coordinates before and during
  loading, including short phones and an already-scrolled normal-motion page.
  Back restores the enabled action without moving the room. The full public
  invitation browser suite passed 315 checks; the introduction unit suite passed
  12 cases. This remains local work, not committed or deployed.

### Two-part Tastemaker preview, October 16, 2026

- Replaced the simultaneous read-only examples with “Learn my taste” and
  “Tune a room”. Native choices pulse alternately, acknowledge selection with
  a soft green halo around white and the words “your choice”, then exit in
  sequence. No checkmarks or solid green fill. The second step reveals the
  shared blue “see a storefront” action. No account ratings are written.
- Reused two contrasting homepage art samples (23,960 bytes together) and
  deferred the different leather-chair room until the second step. Preserved
  credits and the unfinished-preview disclaimer. Back, signup and dismissal
  invalidate all pending preparation and exit callbacks.
- The complete invitation browser suite passed 350 checks. Following the final
  enlarged-text button-wrap adjustment, all 33 focused Tastemaker checks passed,
  including failure, slow decoding, double taps, keyboard focus, reduced motion,
  and Back/skip/dismiss during selection. Introduction unit cases passed 12/12;
  app-shell regressions also passed. Native-touch Chromium at 375×667 and
  screenshots at 320/390/1280px were checked. This does not certify physical
  iPhone Safari.
- Syntax, whitespace and staging passed (83 hashed references). Design lint
  remains zero errors/18 existing warnings; strict audit retains the same 195
  legacy finding identities with no additions, not a clean project-wide audit.
  Evidence: `/tmp/ajiwai-taste-choices-audit.json`. Local only; no commit or deploy.

### Curated Van Gogh frames, October 16, 2026

- All 14 demo works, including the sold paintings, now have distinct frame
  defaults from the existing library. Starry Night keeps its gold frame; other
  works mix ornate golds, pale woods and darker woods. The same artwork-id map
  serves the ordinary visitor room, invitation tour and demo customizer.
- Explicit saved choices are preserved. Demo frame removal records `none`,
  so a reload does not restore a default the visitor deliberately removed.
  The bulk selector leaves every swatch unselected for a mixed-frame wall.
  Real artists' rooms are unchanged; loading the demo writes no account data.
- Storefront unit checks passed 22/22 and introduction unit checks passed
  12/12. Focused Chromium checks verified all 14 painted frame atlases across
  pagination in both tour and regular visitor mode at 390px and 1280px, without
  horizontal overflow or uncaught errors. The demo editor's mixed state,
  per-piece and entrance removals, save and reload also passed. Screenshots
  were visually reviewed. Physical iPhone Safari was not tested.
- Strict audit retains the same 195 legacy finding identities with no additions
  (`/tmp/ajiwai-vangogh-frames-audit.json`); design lint has zero errors and 18
  existing warnings. Syntax, whitespace and staging checks passed. Local only;
  nothing committed or deployed.

### Gallery signup handoff, October 16, 2026

- The storefront's “ready to get started?” action leads to “create my gallery”.
  Signup uses a 48px arrow-only circle with the existing cobalt glow and a full
  accessible name. Back restores the text label; authentication is unchanged.
- `npm run test:introduction` passed 12 cases. The 25 focused browser checks
  added to `scripts/test-introduction-browser.mjs` passed at 320/390/1280px,
  covering layout, keyboard signup, invitation retention, Back, focus and motion.
  The phone screenshot was reviewed. Syntax, whitespace and staging passed;
  design lint remains zero errors/18 existing warnings and the strict audit
  has no new finding identities (`/tmp/ajiwai-signup-arrow-audit.json`).
  Local only; no commit or deployment.

### Gentle public bubble fades, October 16, 2026

- The existing invitation controller owns one opacity-only entrance for every
  companion bubble, including restored filter guidance and the storefront
  disclosure. The handle remains anchored; collapse fades before hiding and
  disables its controls immediately. Rapid reversals continue from the current
  opacity, and dismissal or navigation cancels obsolete callbacks.
- All 26 focused Chromium checks passed at 390px and 1280px, covering initial
  entrances, repeated open/close, focus, width and scroll stability, navigation
  during a fade, signup cleanup and live reduced-motion preference changes.
  The complete invitation browser suite also passed all 409 checks, including
  narrow/short screens, enlarged text, image failures and signup recovery.
  Phone and desktop screenshots were visually reviewed. Physical iPhone Safari
  was not tested. Introduction unit cases, app-shell and storefront-room checks
  also passed; syntax, whitespace and local staging passed (83 hashed references).
- Design lint remains zero errors/18 existing warnings. The strict audit keeps
  the same 195 legacy finding identities with no additions, not a clean
  project-wide audit (`/tmp/ajiwai-bubble-fade-audit.json`). Local only; no commit
  or deployment.

### Room-result handoff, October 16, 2026

- Replaced the abrupt loading-to-result copy/height swap with the documented
  220ms exit and 700ms result entrance in the canonical invitation controller.
  Criteria and credits fade with the card; the artwork reveals alongside it.
  Other bubbles retain their existing entrance and disclosure behavior.
- All 18 focused browser checks passed at 390px and 1280px, including a scrolled
  page, paused intermediate frames, Back during exit, signup during entrance,
  and a live reduced-motion preference change. Screenshots were reviewed.
  All 74 selected existing tour regressions also passed: the complete 320px
  room-to-gallery journey and the shared phone/desktop bubble-motion checks.
  Introduction unit cases passed 12/12; syntax, whitespace and staging passed.
- Strict audit has no new finding identities (195 existing findings); design
  lint remains zero errors and 18 existing warnings. Evidence is in
  `/tmp/ajiwai-result-handoff-audit.json`. No physical iPhone Safari test,
  commit or deployment.

### Van Gogh gallery arrival, October 16, 2026

- The shared visitor renderer now coordinates the 1.6-second demo reveal with
  artwork and frame decoding. It preserves live framing/customization, uses
  recorded photo proportions and defers lower grid images near the viewport.
  Local cold-load art/frame transfers fell from 7,626,423 to 3,308,199 bytes;
  this is a resource-size comparison, not an elapsed-time or whole-site claim.
- All 55 new focused Chromium checks passed, covering 320/390/1280px, slow
  artwork and frames, failed imagery, bounded frame fallback, no late-frame
  pop-in, scroll geometry, focus, live reduced-motion changes and cached returns.
  Phone/desktop screenshots were reviewed. The existing 390px tour-to-gallery
  journey and stale-data check passed; all four saved-frame checks passed on
  retry with a longer frame-picker timeout. The complete browser suite was not
  rerun this round. No physical iPhone Safari test was performed.
- Storefront-room and introduction unit suites, syntax, whitespace and local
  staging passed (83 hashed references). Design lint remains zero errors and
  18 existing warnings; strict audit retains the same 195 legacy identities,
  with no additions (`/tmp/ajiwai-demo-fade-audit.json`). Local only, not committed
  or deployed.
