-- Campaign size tracking and per-map size allowances.
-- size_bytes: size of the active revision (NULL for rows written before this migration).
-- size_limit_bytes: operator-set allowance for campaigns that predate the default limit.
ALTER TABLE maps ADD COLUMN size_bytes INTEGER;
ALTER TABLE maps ADD COLUMN size_limit_bytes INTEGER;

-- Fixed-window request counters. Keys never contain raw IP addresses.
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_limits_window
  ON rate_limits (window_start);
