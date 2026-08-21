# Ajiw.ai — Architecture Audit (Phase 0 of the Product Brief)

Read-only audit performed 2026-08-05 against `AJIWAI_PRODUCT_ARCHITECTURE_BRIEF.md`.

## 1. Current technology stack

- **Frontend**: static single-page app — vanilla ES-module JS (`js/app.js` ~3.4k lines),
  one `index.html`, plain CSS. No framework, no build step. Georgia serif design system,
  Romla display face, cobalt/green/purple accents.
- **Backend**: Cloudflare Pages Functions (`functions/` dir) on the same deploy.
- **Database**: Cloudflare **D1** (SQLite) — database `ajiwai`
  (`8520290f-bd9a-46bb-a1d5-53bf45d4cf09`), bound as `DB`.
- **Auth**: Google Identity Services on the client; server verifies ID token via
  Google tokeninfo (aud/iss/email_verified checks) → HMAC-signed stateless session in an
  `httpOnly Secure SameSite=Lax` cookie (`ajw_sess`, 30 days). No passwords stored.
  Secret: `SESSION_SECRET` (Pages secret, set). Local dev uses `DEV_FAKE_AUTH=1`.
- **Storage**: room photos stay **in-browser** (IndexedDB `ajiwai/projects`), avatars are
  512px client-resized data-URLs in D1. R2 bucket `ajiwai-media` created 2026-08-05
  (empty, not yet wired).
- **Payments**: **none**. No Stripe code exists yet (the "Stripe integration" in the
  brief's §3 list was aspirational).
- **Email/analytics/error monitoring**: none.
- **Deploy**: `npm run deploy` → `wrangler pages deploy dist` (project "ajiwai",
  live at ajiw.ai). `wrangler.toml` carries bindings; functions ship automatically.
- **Tests**: Playwright e2e scripts (session scratchpad, not in repo) covering room flow,
  onboarding, privacy visibility, likes/follows. No unit tests, no CI.

## 2. Existing route tree

Static SPA views (no router — sections toggled): match (room tool), gallery, profile.
Pages: `/` `/about` `/privacy`.

API (Pages Functions):
| Route | Methods | Auth |
|---|---|---|
| `/api/auth/google` | POST | public (verifies Google token / dev fake) |
| `/api/auth/logout` | POST | public |
| `/api/me` | GET | session |
| `/api/profile` | POST | session (sections: roles/basics/practice/identity/tags/prefs) |
| `/api/likes` | GET/POST | session (POST) |
| `/api/follows` | GET/POST | session (POST) |
| `/api/artists` | GET | public (visibility-respecting cards) |

## 3. Database tables (D1, after db/migrations/schema.sql + db/migrations/schema_v2.sql)

- `users` — auth identity + the whole profile: roles CSV, avatar dataURL, pronouns,
  full_name/show_full_name, dob/show_age, city/show_city/country, bio, links, languages,
  practice JSON, identity JSON (per-field `{values, custom, vis}`), tags JSON,
  prefs JSON, public_profile.
- `likes` — (user_id, work_id) PK.
- `follows` — (follower_id, artist_id) PK.

Mapping to the brief's conceptual model (per §16, "map, don't rename"):
| Brief entity | Current home |
|---|---|
| users + profiles + artist_profiles + buyer_preferences + sensitive attrs + tag assignments | single `users` table (columns + JSON) |
| saves | `likes` |
| follows | `follows` |
| artworks/orders/taste/etc. | **absent** — added by `db/migrations/schema_v3.sql` |

Known migration gotcha: one remote `d1 execute` silently no-oped; every migration is
verified with `pragma_table_info` counts afterwards.

## 4. Account & role model

Roles: `buyer`, `artist`, or both — one account, CSV column. Anonymous users get the
whole room tool (by design: photos never leave the browser). No moderator/admin role
yet (added in v3 via `ADMIN_EMAILS` env allowlist).

## 5. Storage & image flow

- Room photos: browser-only (privacy promise on the footer). Cloud rooms = future opt-in.
- Avatars: client-resize → dataURL → D1 (validated server-side: `data:image/`, ≤ ~300 KB).
- Artwork images: Met catalog ships as static files under `art/`. Artist listing media →
  R2 via `/api/media` (new in this build; controlled delivery through a Function, keys
  are UUIDs, MIME sniffed from magic bytes, 8 MB cap).

## 6. Stripe flow

None existed. This build adds the *scaffolding only*: reservations, orders/payments/
financial_events tables, `/api/checkout/start` (creates a reservation; returns 501
`payments_not_configured` until `STRIPE_SECRET_KEY` is set), and an idempotent,
signature-verifying `/api/webhooks/stripe` skeleton. **Stripe Connect onboarding, real
Checkout Sessions, and payouts require account keys — product-owner integration.**

## 7. Authorization & privacy enforcement

- All writes require the session cookie; ownership enforced in SQL (`WHERE user_id = ?`).
- Sensitive identity: per-field `show / discover / private` enforced **server-side** in
  `artistCard()` — public payloads never include discover/private values (tested).
- D1 has no row-level security; the Functions layer is the only DB client, so
  server-side checks are the enforcement point (documented deviation from the brief's
  RLS ideal; acceptable while every query goes through `functions/`).

## 8. Differences vs the brief (highlights)

- Naming: "Gallery" tab → **Explore**; likes+follows → **Saved**; no "My Gallery"
  concept exists (nothing to audit — it was never built). Fixed in this build.
- No artwork-detail or public artist-profile surfaces → added.
- No Artist Studio, listings, moderation, taste voting, checkout → added in this build
  (listings/moderation/taste complete; checkout scaffolded pending keys).
- SPA uses view switches, not path routes. The brief allows "framework syntax may
  differ"; canonical *concepts* are preserved and documented here. True path routing
  is a future migration if/when the app moves to a framework.
- Rooms remain device-local (brief §11 allows this for prototype).
- `profiles` split into normalized tables: deliberately deferred — D1 + single-table is
  sound at this scale; the mapping table above is the contract.

## 9. Highest-risk issues (pre-build)

1. ~~No inventory model~~ → v3 adds server-side listing state machine + reservations
   with expiry; one-of-one concurrency guarded by a unique active-reservation index.
2. Payments must never confirm client-side → webhook-only confirmation is built into
   the scaffold from day one.
3. Avatar/media dataURLs in D1 could bloat the DB → artwork media moved to R2.
4. Silent migration no-ops → every migration now ends with a verification query.
5. No staging environment → **owner decision needed** (Pages preview deploys can serve
   as staging; separate D1 recommended before real transactions).

## 10. Milestones in this build (all reversible, additive)

1. `db/migrations/schema_v3.sql` — artworks, artwork_media, checkout_reservations, orders, payments,
   financial_events, taste_votes, taste_profiles, moderation_cases, webhook_events.
2. IA rename: Explore nav, Saved surface, artwork detail, public artist profiles.
3. Artist Studio: dashboard-lite + chunked listing wizard + state machine + R2 media.
4. Admin moderation (`ADMIN_EMAILS` allowlist): approve / request changes / pause.
5. Tune My Taste: pairwise voting, reason chips, summary, undo.
6. Checkout scaffold: reservation + graceful 501 + idempotent webhook skeleton.

## 11. Owner decisions still open (brief §26)

Stripe keys + Connect setup; platform commission %; shipping/label provider; tax /
seller-of-record; return policy; `ADMIN_EMAILS` value; notification + analytics
providers; whether anonymous taste sessions persist; staging D1; whether discovery-only
identity powers visible filters (current build: internal ranking only, no visible
identity filters).
