# Migrations

Numbered, additive, and applied in order. `schema.sql` is the original base;
`schema_v2` onward are incremental and every one of them is `ALTER TABLE ... ADD
COLUMN` or `CREATE TABLE IF NOT EXISTS`, never a drop or a rewrite. That is what
makes them safe to apply to a live database ahead of the code that needs them,
which is the required order: **schema first, then deploy.** Code that ships
before its column exists takes production down; a column that exists before its
code is inert.

## Applying one

    node scripts/apply-schema-remote.mjs schema_v20.sql --local
    node scripts/apply-schema-remote.mjs schema_v20.sql          # remote

A bare filename resolves to this directory. The wrapper splits the file and
sends each statement through D1's ordinary query API, and it is idempotent:
"already exists" and "duplicate column" count as applied, so re-running after a
partial failure is safe. It is worth re-running after any failure, because the
remote API intermittently returns `Authentication error [code: 10000]` and
succeeds on a straight retry.

Do not use `wrangler d1 execute --remote --file=`. That routes through D1's
*import* API, which an OAuth token from `wrangler login` is not scoped for, and
it fails with the same code 10000 even though the token has `d1 (write)`.

## Claiming a number

Check both the directory **and** the remote before taking the next number:

    ls db/migrations/
    npx wrangler d1 execute ajiwai --remote --command "PRAGMA table_info(artworks);"

v17, v18 and v21 were each silently claimed by two people, and migrations were
overwritten by others with the same filename. The directory alone is not proof,
because an unpushed file looks identical to a free number. Also check the
file's history before claiming:

    git log --oneline -- db/migrations/schema_v21.sql

Repairing an overwrite that has already been COMMITTED: restore from the last
pre-collision commit, never from HEAD — HEAD is the overwrite.

    git restore --source=<pre-collision sha> db/migrations/schema_vNN.sql
