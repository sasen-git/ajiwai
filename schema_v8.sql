-- v8: record device class (mobile/desktop) on each analytics event, so the
-- admin panel can see mobile attempts (the app is desktop-only for now).
ALTER TABLE analytics_events ADD COLUMN device TEXT;
