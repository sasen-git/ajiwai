-- v10: manually hidden analytics visitors (admin "hide" button).
-- Hidden visitors are excluded from all admin analytics unless bots=show;
-- hiding is instant, retroactive, and survives the visitor returning.
CREATE TABLE IF NOT EXISTS hidden_visitors (
  visitor TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
