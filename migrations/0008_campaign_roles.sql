-- Campaign roles (game master / player / spectator), campaign-specific player
-- ids, expiring invite links, and save idempotency.
--
-- Player ids identify a person inside one campaign (faction seats, turn
-- order, display names) so campaign JSON never carries account ids.

PRAGMA defer_foreign_keys = true;

CREATE TABLE map_access_v2 (
  map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('gm', 'player', 'viewer')),
  display_name TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (map_id, user_id),
  UNIQUE (map_id, player_id)
);

-- Existing editors joined through "plays turns" links: they become players.
INSERT INTO map_access_v2 (map_id, user_id, player_id, role, display_name, created_at)
SELECT map_id, user_id, lower(hex(randomblob(9))),
       CASE role WHEN 'viewer' THEN 'viewer' ELSE 'player' END,
       display_name, created_at
FROM map_access;

DROP TABLE map_access;
ALTER TABLE map_access_v2 RENAME TO map_access;
CREATE INDEX IF NOT EXISTS map_access_user ON map_access (user_id);

ALTER TABLE maps ADD COLUMN owner_player_id TEXT;
ALTER TABLE maps ADD COLUMN owner_display_name TEXT;
UPDATE maps SET owner_player_id = lower(hex(randomblob(9)))
WHERE owner_user_id IS NOT NULL AND owner_player_id IS NULL;

-- Client-chosen id of the save that produced the current revision, so a
-- retried request whose first attempt committed is recognised.
ALTER TABLE maps ADD COLUMN last_save_id TEXT;

ALTER TABLE map_blocks ADD COLUMN player_id TEXT;

-- Links are role-scoped ('editor' rows are player invites) and expire.
ALTER TABLE map_share_links ADD COLUMN expires_at TEXT;
UPDATE map_share_links
SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+7 days')
WHERE expires_at IS NULL;
