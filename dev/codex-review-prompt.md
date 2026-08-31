# Deep review request: Ajiwai

You are reviewing a live, single-developer art marketplace. It has paying
infrastructure wired up and real (if small) production data. I want an
architectural and correctness review, not a style pass.

## What it is

Ajiwai (ajiw.ai) matches original artwork to a photo of your room. Buyers
upload a room photo, the app analyses palette and proportions in the browser,
and suggests pieces. Artists get an invite-gated account, list original work,
and have a "storefront" page they can dress like a room. There is a 13%
commission, Stripe Connect payouts held until delivery, buyer/seller reviews,
comments, follows, and an admin backstage for moderation.

## Stack and constraints

- **Cloudflare Pages + Workers Functions.** `functions/api/*.js` are the
  endpoints; there is no server framework and no ORM.
- **D1 (SQLite)** for everything relational. **R2** for images.
- **No build step for app code.** `scripts/stage.mjs` copies the site into
  `dist/` and content-hashes every `?v=` cache-buster. Browsers load the JS
  directly as ES modules; there is no bundler, no TypeScript, no JSX.
- **Vanilla JS, no framework.** No React, no state library. DOM is written by
  template strings and `innerHTML`.
- **Deploys** are `wrangler pages deploy dist --branch main` from a detached
  git worktree of HEAD.
- Some files are shared by both the browser and the Workers runtime
  (`js/contact-filter.js`, `js/pub-sections.js`). They must stay free of DOM
  and Worker-only APIs.

Assume all of the above is deliberate and is not changing. Do not recommend
adopting a framework, a bundler, TypeScript, or an ORM as a finding. If you
believe one of those is genuinely load-bearing for a specific defect, say so
once, at the end, with the defect it would prevent.

## Shape and size

```
js/app.js            12,035 lines   the entire SPA: routing, rendering, wizards,
                                    studio, explore, checkout UI, admin panels
js/upload-studio.js     740
js/bulk-upload.js       694
js/ornate-frames.js     587
js/art-taxonomy.js      579
js/header.js            563         the shared header, loaded by all 5 pages
functions/           41 files, 5,171 lines
css/                  4,594 lines
db/migrations/           28 files   schema_v1 .. schema_v29
dev/check-*.mjs          11         Playwright checks, run by hand
```

No CI. No linter config. Two `npm test` scripts (`test:filter`,
`test:taxonomy`), both plain node scripts. The eleven Playwright checks need a
local `wrangler pages dev` plus a hand-made cookie jar, and some need a `MYID`
env var.

## Where I most want your attention

Ranked by how much I expect is wrong, not by how much code there is.

### 1. One rule, more than one copy

This is the failure mode this codebase actually produces. In a single day of
work we found five instances, each shipped and each correct on the day it was
written:

- header nav rules written in both `js/header.js` and `js/app.js` renderAccount
- a `LIMIT 200` that meant "open reports" and silently became "all reports",
  so the oldest *open* one aged out of the response first
- one function that both hid a preview bar and reopened an editor, so nothing
  could do the first without the second
- the nine storefront-visibility keys and their per-key defaults written in
  three places; adding three keys to two of them silently republished content a
  user had hidden
- a global "Escape closes any modal" handler, plus a modal added later that
  must not be dismissible, which was therefore dismissible

**Please sweep for this class specifically.** Any invariant, vocabulary,
default, or limit expressed in more than one place. Client and server copies of
the same validation are the highest-value instances. For each, say what breaks
when only one copy changes.

### 2. What is enforced only in a browser

Most invariants live in `js/app.js`. The server is thin and trusting in places.
As of now, only `functions/api/listings.js` checks that an artist accepted the
house rules; everything else assumes the client asked.

Tell me which invariants a hostile or merely stale client can violate, ranked
by consequence. Note that a *stale* client is the common case here: there is no
service worker, but returning browsers can hold an old `app.js` for a while,
and the cache-busting only helps once `app.html` itself is re-fetched.

### 3. Money

`functions/api/checkout.js`, `connect.js`, `confirm.js`, `orders.js` and the
payout sweeper. Stripe Connect, commission split, funds held until delivery.
None of these have rate limiting. I want to know about: webhook signature
verification and replay, idempotency on retried requests, whether an order can
be double-paid, double-refunded or double-released, whether commission and
payout arithmetic can drift from each other, and whether any state machine
allows a sale to be confirmed twice or released before delivery.

### 4. Auth, sessions and the invite gate

`functions/lib/session.js`, `functions/api/auth/{google,email}.js`,
`functions/lib/invites.js`. Signed cookie sessions, a 6-digit email code whose
hash only is stored, Google Sign-In, invite codes that gate account creation.
Look for: session fixation, cookie flags, the email-code brute-force window and
its rate limits, whether a known email can bypass the invite gate, whether an
invite bound to one address can be redeemed by another, and privilege
boundaries (`isAdmin` is an env var email list).

### 5. D1 schema evolution

28 migrations applied by `scripts/apply-schema-remote.mjs`, which sends
statements one at a time and treats "already exists" as success. **There is no
migrations table**: nothing records which migrations have run against which
database. The discipline is that migrations must be additive so they can be
applied *before* the deploy that needs them. Tell me where that discipline is
violated, where the absence of a migrations ledger will bite, and whether local
and production schemas can silently diverge.

### 6. `js/app.js` at 12,000 lines

I am not asking you to propose splitting it into modules as a finding on its
own. I am asking: which *specific* parts of it are dangerous because of where
they sit? Where does a change in one region silently affect another? Which
functions have more than one responsibility in a way that has already caused,
or will cause, the failure in section 1? Name the seams that matter, in
priority order, and what the smallest safe extraction would be for each.

### 7. XSS and injection

DOM is built by template strings. There is an `esc()` helper, applied by hand.
Find every path where user-controlled text reaches `innerHTML` unescaped, and
every place a URL from user input becomes an `href` or `src`. Also check the
D1 queries for anywhere a value is interpolated rather than bound.

### 8. The demo path

`isDemo` / the Van Gogh demo account threads a parallel data path through
rendering, the studio editor and the storefront. Parallel paths diverge. Tell
me where the demo path and the real path have already drifted, and where a
demo visitor can reach something they should not.

### 9. Rate limiting coverage

Only six endpoints call `tooMany`: bug, comments, media, report, and the two
auth routes. Tell me which unprotected endpoints are worth abusing and what it
costs me when someone does.

### 10. Consent and privacy

`schema_v29` added `terms_at`, `terms_version`, `consent_match`,
`consent_promo`. `js/pub-sections.js` defines what a storefront shows, with
non-uniform defaults (four hide by default, five show). `functions/api/
artists.js` blanks hidden fields server-side. Check that a hidden field cannot
leak through any other endpoint, that consent is recorded accurately, and that
the defaults cannot flip.

## What not to spend time on

- Formatting, naming, comment style. The comments are deliberately long and
  explain *why*; do not propose trimming them.
- Suggesting tests exist that should — I know. Tell me the *highest value*
  three to five tests that do not exist, and what specific bug each would have
  caught.
- The absence of TypeScript, a framework, a bundler, or an ORM.
- `dev/` scripts are local tooling and never deploy. Review them only where a
  check gives false confidence.

## How to report

For each finding:

1. **One sentence** stating the defect.
2. **`file:line`** for every claim. If you cannot point at a line, say you are
   speculating.
3. **A concrete failure scenario**: specific inputs or sequence of actions →
   the wrong outcome. "Could be a problem" is not a finding.
4. **Severity**, and be honest about exposure: this has 9 accounts and one
   person who can currently sign in. A theoretical exploit that needs a second
   authenticated user is worth reporting, but say so.
5. **The smallest fix** that closes it, not the ideal refactor.

Rank everything in one list, most severe first, across all areas. I would
rather have 15 findings I can act on this week than 60 I cannot. If a section
above is genuinely clean, say so in one line and move on — that is useful
information and I will believe you.

Please verify claims by reading the code rather than inferring from names. In
this codebase, several functions do something other than what they are called.
