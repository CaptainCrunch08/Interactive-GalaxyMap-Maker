-- Secret invite links for share-link multiplayer (guest or Access identities).
CREATE TABLE IF NOT EXISTS map_share_links (
  token TEXT PRIMARY KEY NOT NULL,
  map_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  FOREIGN KEY (map_id) REFERENCES maps(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS map_share_links_map
  ON map_share_links (map_id);

-- Optional display name for members (guests and Access emails).
ALTER TABLE map_members ADD COLUMN display_name TEXT;
