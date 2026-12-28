-- Durable campaign bans keyed by Google subject, so deleting and recreating
-- an account cannot bypass a removal. Terms columns already exist on users.
CREATE TABLE IF NOT EXISTS account_bans (
  google_sub TEXT NOT NULL,
  map_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (google_sub, map_id)
);
