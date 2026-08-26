-- v28: reports get a kind, a life after "open", and a way to reach Claude.
--
--   kind        bug | idea | feedback. The Beta button now takes all three,
--               because a tester who has just found the words for "this bit
--               confused me" will not go looking for a second place to put it,
--               and a form that only accepts bugs turns that into silence.
--   claude_at   set when the admin hands the report to Claude. NOT a status:
--               handing a bug over does not close it, and a report can be sent,
--               worked on, and only then marked fixed.
--   claude_note whatever the admin adds on the way out. The reporter says what
--               broke; this says what to do about it, which is a different
--               person's knowledge and belongs in a different field.
--   resolved_at when it stopped being open, for both fixed and icebox. `status`
--               says which shelf it is on, this says when it got there.
--
-- `status` already exists from v26 and gains two values: 'fixed' and 'icebox'.
-- No constraint enforces the vocabulary, deliberately: it is CHECK-less in v26
-- and adding one now would rewrite the table, which is exactly the migration
-- v25's header explains this repo cannot do safely mid-flight.
--
-- All four are ADD COLUMN, so the deployed writer keeps working while this
-- lands, and rows written before it read the defaults.
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v28.sql --local
--   node scripts/apply-schema-remote.mjs db/migrations/schema_v28.sql
-- Verify:
--   SELECT COUNT(*) FROM pragma_table_info('bug_reports')
--    WHERE name IN ('kind','claude_at','claude_note','resolved_at');   -- 4

ALTER TABLE bug_reports ADD COLUMN kind        TEXT DEFAULT 'bug';
ALTER TABLE bug_reports ADD COLUMN claude_at   INTEGER;
ALTER TABLE bug_reports ADD COLUMN claude_note TEXT DEFAULT '';
ALTER TABLE bug_reports ADD COLUMN resolved_at INTEGER;

-- backstage opens on "what is still open", and the Claude queue is pulled by
-- claude_at; both are covered by the v26 (status, created_at) index plus this
CREATE INDEX IF NOT EXISTS idx_bug_reports_claude ON bug_reports (claude_at);
