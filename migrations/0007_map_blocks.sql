-- Players removed by the owner cannot rejoin through an invite link until the
-- owner allows them back.
CREATE TABLE IF NOT EXISTS map_blocks (
  map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (map_id, user_id)
);
