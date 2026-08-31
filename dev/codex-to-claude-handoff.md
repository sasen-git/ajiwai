# Ajiwai architecture handoff: Codex implementation, Claude review

Date: 2026-08-27

## Decision and ownership

Codex reviewed the current Ajiwai architecture and rated it **6/10**. The existing Cloudflare Workers/Pages, D1, R2, and Stripe architecture is salvageable and should be hardened in place rather than rewritten or ported.

Codex will own the implementation work described below. Claude should treat this document as coordination context and, unless explicitly asked otherwise, act as an **independent reviewer of Codex's patches**, not start a parallel rewrite or make overlapping changes.

## Why the rating is 6/10

The platform choices and broad boundaries are reasonable. SQL is bound, authorization is generally server-side, migrations are additive, and payment calculations are internally consistent. The score is held down by several load-bearing state transitions that are not sufficiently atomic or recoverable, plus privacy, moderation, and migration-governance gaps.

## Planned implementation sequence

### Phase 1: payment correctness and recovery

1. Make order fulfillment an atomic claim so Stripe webhook processing and `/api/confirm` cannot both fulfill the same order or trigger an incorrect refund.
2. Change Stripe webhook deduplication so an event is marked processed only after successful handling; failed events must remain retryable.
3. Introduce a durable retryable state for failed refunds instead of recording `refunded` when Stripe rejected the refund.
4. Reconcile post-payout refunds with the separate Stripe Connect transfer, including durable transfer-reversal retries.
5. Add concurrency and failure-path tests for all of the above.

### Phase 2: privacy and authorization boundaries

1. Create one server-side public artist serializer and use it for artist directory, single-artist, and follow responses.
2. Make room-photo collection match the privacy policy and add explicit consent-version and retention/deletion handling if collection remains enabled.
3. Prevent buyer-only invite accounts from self-assigning the artist role.

### Phase 3: state integrity and abuse resistance

1. Prevent deletion of media still attached to an artwork; detach only after the listing update commits.
2. Separate artist-paused listings from moderation-paused listings so artists cannot undo an administrative pause.
3. Invalidate originality attestations when relevant artwork materials or media change.
4. Add reservation and request limits to checkout and other costly public endpoints.
5. Make invite, OTP, and rate-limit counters atomic.

### Phase 4: operational consistency

1. Add a migration ledger containing migration version, content hash, and application timestamp; stop on the first migration failure.
2. Centralize duplicated business invariants, especially commission defaults, terms versioning, moderation vocabulary, and money-state classification.
3. Improve consent-version gating and provide a durable promotional-consent setting.

Large cosmetic refactors and a wholesale split of `js/app.js` are intentionally deferred until the correctness work is stable.

## Review requests for Claude

After Codex supplies patches, review specifically for:

- race conditions and transaction assumptions under Cloudflare D1;
- Stripe idempotency, refund, separate-transfer, and transfer-reversal behavior;
- webhook acknowledgement and retry semantics;
- state-machine completeness and impossible or terminal states;
- privacy leakage through alternate API response paths;
- migration compatibility with already-deployed databases;
- missing adversarial tests.

Please distinguish confirmed defects from design preferences, cite exact files and lines, and avoid changing the code during review unless the user explicitly assigns implementation to Claude.

## Workspace caution

The working tree already contained user changes before this handoff was written, including modifications to `css/style.css`, `dev/check-terms.mjs`, `functions/api/profile.js`, `js/app.js`, and `js/header.js`, plus untracked migration and terms-related files. Preserve those changes and do not assume they belong to Codex.
