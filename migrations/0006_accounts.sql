-- Persistent accounts linked to Google, opaque database sessions, and
-- account-based map access. Legacy rows keep their original identity columns
-- (maps.owner_email, map_members) untouched for operator-approved recovery.

-- One row per Google account. `id` is the permanent application identity;
-- `google_sub` links the Google account; email and name are contact/display data only.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL,
  terms_version TEXT,
  terms_accepted_at TEXT
);

-- Only SHA-256 hashes of session tokens are stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  refreshed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions (expires_at);

-- Verified emails allowed to create an account while public registration is off.
CREATE TABLE IF NOT EXISTS beta_testers (
  email TEXT PRIMARY KEY NOT NULL,
  added_at TEXT NOT NULL
);

-- NULL owner = legacy map awaiting operator-approved recovery (inaccessible).
ALTER TABLE maps ADD COLUMN owner_user_id TEXT REFERENCES users(id);

CREATE INDEX IF NOT EXISTS maps_owner_user ON maps (owner_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS map_access (
  map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
  display_name TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (map_id, user_id)
);

CREATE INDEX IF NOT EXISTS map_access_user ON map_access (user_id);
