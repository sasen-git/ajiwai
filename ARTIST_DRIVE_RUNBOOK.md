# Artist invite drive — runbook

Everything below is built and tested locally. Nothing has been applied to
production. Do the steps in this order.

**Order matters.** Apply the schema *before* deploying the code. The new sign-in
path reads an `invites` table that does not exist in production yet. The code
tolerates its absence (it falls back to the old shared code rather than erroring),
but doing it in the right order avoids a window where new codes silently fail.

---

## Step 1 — Apply the database migration ✅ DONE 2026-08-20

```bash
cd /home/sasenefrem/Art_Deco
node scripts/apply-schema-remote.mjs schema_v11.sql
```

**Do not use `--file=` against `--remote`.** It routes through D1's *import* API,
which an OAuth token from `wrangler login` is not scoped for, and fails with
`Authentication error [code: 10000]` even though the token has `d1 (write)`. The
`--command` path uses the ordinary query API and works, so the script above
splits the schema and sends it statement by statement.

The script is idempotent: "already exists" and "duplicate column" count as
already-applied, so it is safe to re-run after a partial failure.

Additive only: five new tables plus columns on `users`, `artworks` and
`artwork_media`. Nothing is altered or dropped.

Verified in production: all five tables present, all new columns present on
`users`, `artworks` and `artwork_media`, and the 7 existing users untouched.

**Re-verify at any time:**

```bash
npx wrangler d1 execute ajiwai --remote --json \
  --command "SELECT name FROM sqlite_master WHERE type='table'
             AND name IN ('invites','invite_redemptions','email_codes','rate_limits','media_uploads');"
```

All five names should come back. If you see fewer, re-run the script in step 1.

---

## Step 2 — Set up email sending (optional but recommended)

Skip this and everything still works; artists just have to use Google, and the
"email me a code" button returns a polite "not switched on yet".

1. Create an account at <https://resend.com> (free tier is 3,000 emails/month,
   far more than 100 artists need).
2. Add the domain `ajiw.ai` under **Domains → Add Domain**.
3. Resend shows you three DNS records (an MX and two TXT, for SPF and DKIM). Add
   them wherever `ajiw.ai` DNS lives. If that is Cloudflare, it is
   **Dashboard → ajiw.ai → DNS → Records → Add record**, copying each value
   exactly. Verification usually completes within minutes.
4. Create an API key under **API Keys → Create API Key**, scope "Sending access".
5. Store it as a Pages secret:

```bash
npx wrangler pages secret put RESEND_API_KEY --project-name ajiwai
# paste the key when prompted, then:
npx wrangler pages secret put MAIL_FROM --project-name ajiwai
# enter:  Ajiwai <hello@ajiw.ai>
```

`MAIL_FROM` must be on the domain you verified, or Resend will reject the send.

**Shortcut for testing:** skip the domain and use `Ajiwai <onboarding@resend.dev>`
as `MAIL_FROM`. Resend allows that without DNS, but it only delivers to the email
address you signed up with, so it is for your own testing, not for artists.

---

## Step 3 — Retire the shared invite code

`wrangler.toml` line 8 still reads:

```toml
INVITE_CODE = "AJIWAI-FIRSTLOOK"
```

It is deliberately still honoured so nothing breaks between deploys. Once you have
generated real codes in step 5, **delete that line** and deploy again. Until you
do, anyone who ever saw that string can still create an account.

---

## Step 4 — Deploy

```bash
cd /home/sasenefrem/Art_Deco
npm run deploy
```

That stages the site into `dist/` and pushes it. The `functions/` directory is
picked up from the repo root automatically, which is how the current API already
deploys, so the new endpoints come along with it.

**Verify** (replace with your real domain):

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://ajiw.ai/api/artworks   # expect 200
curl -s https://ajiw.ai/api/invites                                     # expect 401, admins only
```

A 401 from `/api/invites` is the correct answer for a signed-out request. It
proves the new endpoint deployed and is protected.

---

## Step 5 — Generate and send the codes

The Invites tab is a contact list, not a pile of anonymous codes. Type each
person's name and email (or press **paste a list** and drop in
`Name, email@example.com` lines), then **generate codes**. Each person gets their
own single-use code.

The table then shows, per person: their code, whether it has been **activated**
and on what date, and their **artist ref** — the user id, which is the same id
shown against their visits in the Analytics tab, so a code traces to real
activity. Click a ref to copy it. **download CSV** exports the whole list.

You do **not** need a code yourself. The gate only applies to creating a NEW
account, and `sasen@live.ca` already exists.

Admin access is decided by the `ADMIN_EMAILS` allowlist in `wrangler.toml`, which
is currently **`sasen@live.ca`**. You must sign in with that Google account to see
the backstage button; signing in as any other address will not show it.

1. Go to `https://ajiw.ai/app` and sign in.
2. Click **backstage** in the header, then the **Invites** tab.
3. Set the count (say 110, to leave headroom), a label like
   `artist drive, batch 1`, and an expiry in days.
4. Press **generate**, then **copy all unused** to put the codes on your clipboard.
5. Paste them somewhere you can track, and send one per artist.

Each code is single-use, so a forwarded code will not let a second person in. The
table shows which codes were redeemed, by which email, and whether that person
went on to become an artist, so you can chase whoever stalled. **revoke** kills a
code instantly, and **restore** brings it back.

---

## Step 6 — Rotate the leaked Google secret

`client_secret_261059103696-….json` in the repo root contains a live Google OAuth
client secret. Nothing in the code uses it (sign-in uses the ID-token flow), and
it is not deployed, but it should not be sitting on disk.

1. Go to <https://console.cloud.google.com/apis/credentials>.
2. Open the OAuth 2.0 Client ID ending `…ful2f25e1g4aht1mvamauhacnug8jknd`.
3. Under **Client secrets**, add a new secret, then delete the old one.
4. Delete the JSON file: `rm client_secret_*.json`

The `GOOGLE_CLIENT_ID` in `wrangler.toml` is public by design and does not change.

---

## What an artist experiences

1. Opens your link, enters their code.
2. Signs in with Google, or "email me a code" (6 digits, valid 10 minutes).
3. Picks the artist role and fills in a short profile.
4. Studio → **+ new listing** opens the Upload Studio:
   - **Photos** — five guided slots, each with a line drawing of the shot: the
     artwork straight on (required), a three-quarter angle showing canvas depth,
     a close detail of the surface, the work hung in a room for scale, and the
     back or signature.
   - **Crop** — drag the corners onto the artwork's edges. Re-cut from the
     untouched original, so nothing degrades.
   - **Details** — title, medium, surface, size in inches (converted to cm live),
     year, price, kind, framing, signature, ships-from, description.
   - **Review** — confirms it is their own human-made work, then submits.
5. You approve it in backstage → Moderation. It then appears in Explore.

---

## Storage layout

Each photo becomes three R2 objects in `ajiwai-media`:

| key prefix | what | access |
|---|---|---|
| `o_<uuid>` | archival original, exactly as shot, up to 30 MB | private: owner or admin only |
| `d_<uuid>` | display variant, 2000 px long edge | public, cached a year |
| `t_<uuid>` | thumbnail, 600 px | public, cached a year |

100 artists × 10 works × 5 photos is roughly 25 GB, about $0.40/month. Egress is
free. Every object is bound to its uploader, so one artist cannot attach another's
photograph, and detaching a photo now deletes it instead of leaking storage.

---

## Provenance of the seeded imagery

`node scripts/tag-provenance.mjs` has stamped every pre-existing item:

- **met** — 72 Met Museum open-access works, public domain. Badged "museum".
- **demo** — 14 Van Gogh demo works, public domain. Badged "demo".
- **stock** — 37 Unsplash/Pexels photographs. **Removed from Explore**, because
  they were shown as artworks for sale under the photographer's name at invented
  prices.

To remove seeded content later, everything non-artist carries `provenance` in
`data/catalog.json`, `data/vangogh.json` and `gallery/photos.json`; real uploads
carry `provenance = 'artist'` in D1.

---

## Turning on purchasing (not done)

The payment code already exists and works: Connect onboarding, Checkout Sessions
as platform charges held until delivery (separate charges and transfers, see
PAYOUTS_ARCHITECTURE.md), a 13% commission (10% platform + ~3% Stripe processing;
connected_accounts.fee_bps is a dormant per-artist override, no automatic grandfather), a
reservation system that cannot double-sell a one-of-one, and HMAC-verified
idempotent webhooks covering completion, expiry, refunds and disputes. What
remains is configuration:

1. `npx wrangler pages secret put STRIPE_SECRET_KEY --project-name ajiwai` (live key)
2. Register the webhook in the Stripe dashboard at
   `https://ajiw.ai/api/webhooks/stripe`, subscribing to
   `checkout.session.completed`, `checkout.session.expired`, `charge.refunded`
   and `charge.dispute.created`; then store its signing secret as
   `STRIPE_WEBHOOK_SECRET`.
3. Activate the Stripe account with real business details.
4. Apply `schema_v19.sql` (adds `connected_accounts.fee_bps`; no data seeding, every
   artist takes the default). Optionally set `PLATFORM_FEE_BPS` (default 1300 = 13%); a
   per-artist `fee_bps` overrides it. Also optional: `IN_TRANSIT_DAYS` (default 7),
   `RETURN_WINDOW_DAYS` (default 7).
5. Each artist completes Connect onboarding from their Studio.

Test the whole path in Stripe test mode first with `stripe listen --forward-to
localhost:8788/api/webhooks/stripe`.

**Two gaps to decide before going live:**

- **Shipping is not costed.** Ship-from, note and lead time are collected, but
  Checkout charges only the artwork price, so the artist pays postage.
- **No sales tax or VAT.** Stripe Tax is not enabled.

---

## Known limits

- Artist accounts are self-declared: anyone with a code can pick the artist role.
  Fine for an invite drive, not for open signup.
- Sessions cannot be revoked individually; a stolen cookie stays valid for 30 days
  unless you rotate `SESSION_SECRET`, which signs everyone out.
