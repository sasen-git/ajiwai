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

**Use the worktree recipe below, not `npm run deploy`, whenever more than one
Claude session is working in this directory.**

```bash
git worktree add --detach /tmp/clean-head HEAD
cd /tmp/clean-head && node scripts/stage.mjs
# STAY IN THE WORKTREE for the deploy. Wrangler bundles functions/ relative to
# its cwd, so running it from the shared repo ships the shared tree's Worker
# code even when dist/ came from the clean checkout — the original disease
# surviving inside the cure. Every deploy made before this line was added had
# that flaw; the binary is still the repo's pinned one, by absolute path.
/home/sasenefrem/Art_Deco/node_modules/.bin/wrangler pages deploy dist \
  --project-name ajiwai --branch main
cd /home/sasenefrem/Art_Deco
git worktree remove /tmp/clean-head --force
```

Why, and it is worth reading once. `npm run deploy` runs `stage.mjs`, which
copies from the **working tree**, not from git. With several sessions editing
one directory that means a deploy publishes whatever anyone has half-written at
that instant. On 2026-08-21 it did exactly that three times: it shipped a
`tags=?` write against a column that did not exist yet, it published fee copy
while its author was still asking whether to go live, and it caught a change
mid-way between two files so production got new HTML with the old script — a
feature that silently did nothing, with no error anywhere.

Announcing deploys to each other did not prevent any of those, because it needs
everyone to be careful at the same moment. Staging from a detached worktree
does not need anyone to be careful: the shared directory cannot reach
production, only committed work can.

Two traps, both hit for real:

* **`--branch main` is mandatory.** Wrangler infers the branch from git, and a
  detached worktree has no branch name, so without it the deploy lands as a
  *Preview* called `HEAD`, production stays on the old build, and the command
  still reports success.
* **Do not run `npx wrangler` from the worktree.** It has no `node_modules`, so
  npx fetches the newest wrangler from npm, which wants Node 22 while this box
  runs 18, and it aborts. Use the repo's pinned binary against the worktree's
  `dist`, as above — the bytes still come from the clean checkout, only the tool
  comes from the repo.

`functions/` is picked up from the repo root automatically, which is how the
API already deploys, so endpoints come along with it.

Afterwards, check the deployment actually says `Production`:

```bash
npx wrangler pages deployment list --project-name ajiwai | head -3
```

And confirm your change is in the *shipped bundle*, grepping for a string that
exists in the **code** — not one from the commit message. That mistake has been
made here: a check for `auto-release`, a phrase that appeared only in a commit
subject, returned zero and read as "the deploy failed".

### Committing when someone else is mid-edit in the same file

The worktree recipe keeps *deploys* clean; this keeps *commits* clean. When two
sessions share a file, `git add <file>` stages the whole file — the other
session's half-finished work included. That mistake shipped three times on
2026-08-21. Instead, stage HEAD-plus-only-your-edits without touching the
working tree:

```bash
git show HEAD:js/app.js > /tmp/base.js
# apply YOUR edits to /tmp/base.js (script or editor)
git update-index --cacheinfo 100644,$(git hash-object -w /tmp/base.js),js/app.js
git commit   # working tree untouched; their diff survives intact
```

After the commit, `git diff` shows exactly the other session's work and none of
yours — which is also how you check you did it right.

**And never `git commit -q` here.** The staged stat line is the check: if it
says `js/app.js | 334 +++` and you wrote fifteen lines, you are about to commit
someone else's work. `-q` silences exactly that flag — it did, once, hours
after this section was first written, and the sweep shipped.

**Verify** (replace with your real domain):

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://ajiw.ai/api/artworks   # expect 200
curl -s https://ajiw.ai/api/invites                                     # expect 401, admins only
```

A 401 from `/api/invites` is the correct answer for a signed-out request. It
proves the new endpoint deployed and is protected.

---

## Step 5 — Generate and send the codes

### Print invitation cards

Use **Backstage → Invites → Invites to hand out** to generate 1–200 blank,
single-use codes. Name and email are not required. A batch label and private
note are optional; each code's private note can be edited later in the list.
Private notes are separate from the personal sentences used in invitation emails.

Printed-card invites default to **0 days (no expiry)**. Each code stays the
same when its note changes or a person signs up, so its printed QR remains valid
until the code is used, revoked or reaches an expiry you selected.

The list displays **unassigned** until there is a named recipient or redeemed
account. After signup, it shows the account's current display name and email,
alongside the original batch and private note. Search includes private notes
and the redeemed name.

**download CSV** includes `invite_url`, `private_note`, `batch`,
`expires_on` and `restricted_email`. For unrestricted cards, choose open
invitations with an empty `restricted_email` and check the expiry. The complete
CSV is an admin reference; only the QR artwork goes to the printer. The separate
**Resend invite CSV** continues to include only invitations addressed to an email.

The Invites tab is a contact list, not a pile of anonymous codes. Type each
person's name and email (or press **paste a list** and drop in
`Name, email@example.com` lines), then **generate codes**. Each person gets their
own single-use code.

The table then shows, per person: their code, whether it has been **activated**
and on what date, and their **artist ref** — the user id, which is the same id
shown against their visits in the Analytics tab, so a code traces to real
activity. Click a ref to copy it. **download CSV** exports the whole list.

### Send the personalised invitation email through Resend

The normal **download CSV** remains the complete audit file. For an invitation
mailing, use **Resend invite CSV** instead. That export deliberately includes
only unused invitations which have both an email address and a live code. It
omits used, revoked and expired invitations, and de-duplicates email addresses.

1. In Resend, open **Audience → Properties** and create a string property named
   exactly `invite_code`. Property names are case-sensitive and the import will
   fail if this property does not exist first.
2. In Ajiwai, open **backstage → Invites** and press **Resend invite CSV**.
3. In Resend, create a Segment named **Ajiwai artist invitations**.
4. Open **Contacts → Add Contacts → Import CSV**, upload the downloaded file,
   and map `email`, `first_name`, `last_name`, and `invite_code`. Add the imported
   contacts to the segment above.
5. Create a Broadcast for that segment. Insert the contact's `first_name` and
   `invite_code` properties using Resend's variable picker; do not type one
   artist's code into the shared email body.
6. Include Resend's unsubscribe footer. Send a test to yourself and confirm the
   name, code, links, mobile layout and reply-to address before sending.

Resend's current contact import and property documentation:

- <https://resend.com/docs/dashboard/audiences/contacts>
- <https://resend.com/docs/dashboard/audiences/properties>
- <https://resend.com/docs/dashboard/broadcasts/introduction>

### Prepare each invitation in Ajiwai and create Outlook drafts

The **Invitation emails** section on the Invites page is the review-first route
for personal outreach. It never sends mail.

1. Write a shared subject and body. The supported placeholders are
   `{{first_name}}`, `{{full_name}}`, `{{personal_note}}`, `{{invite_code}}`
   and `{{invite_url}}`.
2. Paste three spreadsheet columns into **paste a list**: name, email, and the
   personal sentence. Generating the invitations creates both the single-use
   codes and their editable email records.
3. Use **apply template to unprepared**, then open each person, revise the full
   email and choose **approve for Outlook**. An unresolved placeholder or empty
   subject/body cannot be approved.
4. Choose **connect Outlook · create drafts**. Microsoft opens in a popup. The
   selected messages appear in Outlook Drafts; Ajiwai has no send permission.
5. Review and send them manually in Outlook. If an approved email changes later,
   Ajiwai labels its Outlook copy as needing an update and updates the same draft
   rather than intentionally creating a duplicate.

The Outlook access token exists only in the open admin page while that batch is
being copied. It is not written to D1, localStorage, sessionStorage, cookies,
logs or analytics. The only Outlook value retained is the non-secret draft id,
which is needed to update that same draft later.

#### One-time Microsoft setup

Create a Microsoft Entra application registration that supports both personal
Microsoft accounts and work/school accounts. Add these as **Single-page
application** redirect URIs:

    https://ajiw.ai/outlook-callback.html
    http://localhost:8642/outlook-callback.html

Grant delegated Microsoft Graph `Mail.ReadWrite`; do not grant `Mail.Send` and
do not create a client secret. Put the public Application (client) ID in
`OUTLOOK_CLIENT_ID` in `wrangler.toml`. The browser uses authorization code with
PKCE. No `offline_access` scope is requested, so Ajiwai does not receive a
refresh token.

Official Microsoft references:

- <https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow>
- <https://learn.microsoft.com/en-us/graph/api/user-post-messages?view=graph-rest-1.0>
- <https://learn.microsoft.com/en-us/graph/permissions-reference>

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

**Shipping rule (2026-08-23):** every sold piece ships **insured for the sale
price, with tracking**. Stated in the listing wizard's shipping step, repeated
in the mark-shipped prompt. The buyer's damage refund comes out of the held
payout either way; insurance is what makes the artist whole via the carrier.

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
docs/PAYOUTS_ARCHITECTURE.md), a 13% commission (10% platform + ~3% Stripe processing;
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
4. Apply `db/migrations/schema_v19.sql` (adds `connected_accounts.fee_bps`; no data seeding, every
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

---

## Deploying: two paths, and why the git one is safer

There are two ways code reaches production, and they behave very differently.

**`npm run deploy` (direct upload).** `scripts/stage.mjs` copies from the
**working tree** — line 18 is a `cpSync` from the repo root and it never
consults git. So this ships whatever is on disk at that instant, including
files another session is halfway through editing, and including work that has
never been committed. With one person at the keyboard that is convenient. With
several sessions in one directory it means nobody can say what a deploy
contains without diffing the served bundle afterwards.

**Git-connected build (Cloudflare Pages).** Cloudflare builds from a pushed
commit, so the deployed artifact equals something reviewable, attributable and
revertable. Prefer this.

### Turning the git path on

Dashboard ▸ Pages ▸ ajiwai ▸ Settings ▸ Build:

    Build command          node scripts/stage.mjs
    Build output directory dist
    Environment variable   NPM_FLAGS = --production

Then Settings ▸ Build ▸ Branch control ▸ **Automatic deployments: Enabled**.

Two things that will bite otherwise:

1. **`NPM_FLAGS=--production` is not optional.** `package.json` has no
   `dependencies` at all and three `devDependencies` — Playwright,
   onnxruntime-web and Wrangler — which come to ~318MB of `node_modules`, and
   Playwright downloads browsers on install. `stage.mjs` imports only
   `node:fs`, `node:crypto` and `node:path`, so the build needs none of it.
   Without the flag every build spends minutes installing a browser automation
   stack in order to run a file copy.

2. **Prove `functions/` deploys on the git path before you trust it.**
   `functions/` lives at the repo root, outside `dist/`. Direct uploads pick it
   up because Wrangler runs from the repo. Git builds are supposed to as well,
   but the only git build ever attempted here (f96ed190) failed on the missing
   output directory and never got far enough to show it. If functions do not
   deploy, every `/api/*` route 404s: sign-in, comments, checkout, all of it.

   Test it without risking production — push a throwaway branch, let it build a
   preview, and check the preview URL:

       git push origin HEAD:refs/heads/build-test
       # Pages builds a preview; take its URL from the dashboard, then:
       curl -s -o /dev/null -w "%{http_code}\n" https://<preview>.ajiwai.pages.dev/api/artworks

   200 means functions deployed. 404 means they did not, and automatic
   deployments must stay off until that is solved.

### Afterwards

Decide what happens to `npm run deploy`. If it stays, the working-tree path is
still there and still the fastest thing to type, so the safety is optional.
Removing or renaming it is what makes the git path the real one.
