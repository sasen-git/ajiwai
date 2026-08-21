-- v10: manually hidden analytics visitors (admin "hide" button).
-- Hidden visitors are excluded from all admin analytics unless bots=show;
-- hiding is instant, retroactive, and survives the visitor returning.
-- Apply with:
--   node scripts/apply-schema-remote.mjs schema_v10.sql --local
--   node scripts/apply-schema-remote.mjs schema_v10.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)

CREATE TABLE IF NOT EXISTS hidden_visitors (
  visitor TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
