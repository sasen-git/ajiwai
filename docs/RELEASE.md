# Production release

Use one command:

    npm run release

It releases the exact commit at `HEAD`; it never publishes uncommitted files.
The command refuses to start unless the working tree is clean and the checked
out branch is `main`.

## Required preparation

1. Review the complete diff.
2. Commit the intended files with a meaningful message.
3. Make sure Wrangler is authenticated and `node_modules` is installed.
4. Run `npm run release` from the repository root.

Do not manually run `npm run deploy` for a production release. That legacy
command stages the mutable working tree and cannot prove which revision it
published.

## What the command guarantees

In order, it:

1. refuses a dirty tree, detached HEAD, or a branch other than `main`;
2. fetches `origin/main` and refuses a behind or diverged local branch;
3. scans the release commit range for credential-shaped values;
4. rejects whitespace errors and runs every regression suite;
5. stages `HEAD` in a temporary detached worktree and records the content-hashed
   `js/app.js` URL it expects production to serve;
6. checks every content-ledger migration from v31 onward and applies any new
   additive migration **before** code is pushed or deployed;
7. pushes the exact commit to `origin/main` when necessary;
8. deploys the detached worktree with the commit hash and a clean-worktree flag;
9. verifies the production app serves the expected bundle, the public artwork
   API responds, and the Van Gogh banner is available;
10. removes the temporary worktree whether the release succeeds or fails.

Production predates the migration ledger. Migrations v2-v30 are its verified
legacy baseline; the hashed ledger starts at v31. The release command therefore
checks and applies the ledger-backed tail only. Never move that boundary merely
to bypass a hash or migration failure.

## Safe local rehearsal

After the release command itself is committed and the tree is clean:

    npm run release -- --dry-run

This runs the secret scan and regression suites, stages the exact commit in a
detached worktree, and verifies its content hash. It performs no network writes,
database changes, push, or deployment.

## Failure behavior

Every step is fail-closed. Tests do not deploy. A migration error does not push
or deploy. A push mismatch does not deploy. A successful upload whose production
smoke checks fail is reported as a failed release rather than a success.

Migrations are additive and intentionally run first: an unused new column or
table is inert, while code arriving before a required column can take production
down.
