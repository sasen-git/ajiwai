-- v45: remember when an invitation draft left as an email.
--
-- Sending happens in Outlook, not here, so the only way to know is to ask:
-- Graph's isDraft flips to false once a message has been sent. Recording the
-- answer lets the review list put sent invitations away without asking again on
-- every render, and without an Outlook token in hand.
--
-- Two columns, because "not sent" and "never asked" are different states and
-- collapsing them would make an unchecked draft look like an unsent one:
--   outlook_sent_at     when Outlook says the message was sent, null if not
--   outlook_checked_at  when we last asked, null if never
--
-- Additive and inert until the matching admin UI is deployed. Apply schema
-- before code, per db/migrations/README.md.
--   node scripts/apply-schema-remote.mjs schema_v45.sql --local
--   node scripts/apply-schema-remote.mjs schema_v45.sql
-- Verify:
--   SELECT COUNT(*) FROM pragma_table_info('invite_email_drafts')
--    WHERE name IN ('outlook_sent_at','outlook_checked_at');   -- expect 2

ALTER TABLE invite_email_drafts ADD COLUMN outlook_sent_at INTEGER;
ALTER TABLE invite_email_drafts ADD COLUMN outlook_checked_at INTEGER;
