-- Keep campaign bans after the banned account is deleted, so the owner can
-- still review and lift them. user_id becomes the hashed Google subject.
PRAGMA defer_foreign_keys = true;

CREATE TABLE map_blocks_v2 (
  map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  display_name TEXT,
  created_at TEXT NOT NULL,
  player_id TEXT,
  PRIMARY KEY (map_id, user_id)
);

INSERT INTO map_blocks_v2 (map_id, user_id, display_name, created_at, player_id)
SELECT map_id, user_id, display_name, created_at, player_id FROM map_blocks;

DROP TABLE map_blocks;
ALTER TABLE map_blocks_v2 RENAME TO map_blocks;
