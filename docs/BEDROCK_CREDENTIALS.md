# Amazon Bedrock credentials

This file is safe to commit. It records the NAMES of the variables and where
each one lives. It contains no values and must never contain any.

## The rule

A Bedrock key is a live credential: anyone holding it can spend money on your
AWS account. So it goes in exactly two places, neither of them git:

| where | what holds it | committed? |
|---|---|---|
| local development | `.dev.vars` | no, gitignored at `.gitignore:5` |
| production | Cloudflare Pages secrets | no, encrypted at Cloudflare |

**Not `wrangler.toml`.** That file IS committed. Its `[vars]` block is public
configuration, which is why `SESSION_SECRET` appears there only as a comment
pointing somewhere else. The same applies here.

**Not `functions/` or `js/`.** Anything under `js/` is shipped to the browser,
so a key there is readable by every visitor with developer tools open.

## Variable names

Bedrock issues credentials in two shapes. Use whichever you were given.

A Bedrock API key, which is a single long-lived bearer token:

    AWS_BEARER_TOKEN_BEDROCK

Or classic IAM credentials:

    AWS_ACCESS_KEY_ID
    AWS_SECRET_ACCESS_KEY
    AWS_REGION            (not secret; us-east-1 unless you chose otherwise)

`AWS_REGION` is ordinary configuration rather than a credential, so it may sit
in `wrangler.toml` under `[vars]` if that is more convenient than a secret.

## Setting it locally

Open `.dev.vars` and paste the value after the `=` on the matching line. The
placeholders are already there. Nothing else is needed: `wrangler pages dev`
reads that file automatically, and the binding appears on `env` inside a
function as `env.AWS_BEARER_TOKEN_BEDROCK`.

## Setting it in production

One command per secret. It prompts for the value rather than taking it as an
argument, which keeps the key out of your shell history:

    npx wrangler pages secret put AWS_BEARER_TOKEN_BEDROCK --project-name ajiwai

Or, for classic credentials:

    npx wrangler pages secret put AWS_ACCESS_KEY_ID --project-name ajiwai
    npx wrangler pages secret put AWS_SECRET_ACCESS_KEY --project-name ajiwai

Confirm afterwards. This lists names only, never values:

    npx wrangler pages secret list --project-name ajiwai

## Before you push

Two checks. The first proves the file is still ignored, the second proves no
staged change contains anything key-shaped:

    git check-ignore -v .dev.vars
    npm run check:secrets

The first must print a `.gitignore` line. The second must print nothing and
exit 0.

The check matches the SHAPE of a value, not the name of one: an AWS key id is
`AKIA` or `ASIA` followed by sixteen uppercase characters, and a pasted secret
is a variable name followed by at least twenty non-space characters. Matching
the names alone was the first version, and it failed immediately by matching
this very file, which documents the names. A check that cries wolf is a check
people learn to skip.

## If a key does reach a commit

Rotating it is the fix, not deleting the file. A secret that has been committed
is compromised even after the commit is removed, because any clone or fork made
in between still holds it, and on a pushed branch that includes GitHub's own
caches. Removing it from history rewrites every commit after it, which is
disruptive and still does not un-leak the value.

So: revoke the key in the AWS console first, issue a new one, and only then
worry about tidying history. This project has been here once already, with a
Google client secret in the repository root, and rotation was the answer that
time too.
