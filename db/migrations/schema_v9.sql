-- v9: capture enough to tell bots from real people.
--   ua  = User-Agent string (from the request header)
--   asn = network / ISP name (Cloudflare's request.cf.asOrganization)
--   bot = 1 when the hit looks automated (bot UA, verified crawler, or a
--         datacenter network rather than a residential ISP)
-- Apply with:
--   node scripts/apply-schema-remote.mjs schema_v9.sql --local
--   node scripts/apply-schema-remote.mjs schema_v9.sql
--   (never `wrangler --remote --file=`: that routes through D1's import API,
--    which an OAuth login token cannot use — Authentication error 10000)

ALTER TABLE analytics_events ADD COLUMN ua TEXT;
ALTER TABLE analytics_events ADD COLUMN asn TEXT;
ALTER TABLE analytics_events ADD COLUMN bot INTEGER DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_ae_bot ON analytics_events(bot);
