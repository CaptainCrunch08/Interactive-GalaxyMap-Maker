-- Gameplay actions applied by the server. A retried action finds its id here
-- and is not applied twice. Rows are written in the same batch as the commit.
CREATE TABLE IF NOT EXISTS map_actions (
  map_id TEXT NOT NULL,
  action_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (map_id, action_id)
);

CREATE INDEX IF NOT EXISTS map_actions_created ON map_actions (map_id, created_at);
