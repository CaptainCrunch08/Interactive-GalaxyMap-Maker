-- Immutable campaign revisions. maps.r2_key always names the active revision.
CREATE TABLE IF NOT EXISTS map_revisions (
  map_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (map_id, revision)
);

CREATE UNIQUE INDEX IF NOT EXISTS map_revisions_r2_key
  ON map_revisions (r2_key);

-- Existing maps: their current blob becomes the first tracked revision.
INSERT OR IGNORE INTO map_revisions (map_id, revision, r2_key, created_at)
  SELECT id, revision, r2_key, updated_at FROM maps;

-- R2 objects that may be garbage. An object is deleted only after not_before
-- and only if neither maps nor map_revisions references it.
CREATE TABLE IF NOT EXISTS r2_gc (
  r2_key TEXT PRIMARY KEY NOT NULL,
  not_before TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS r2_gc_not_before
  ON r2_gc (not_before);

CREATE INDEX IF NOT EXISTS maps_r2_key
  ON maps (r2_key);
