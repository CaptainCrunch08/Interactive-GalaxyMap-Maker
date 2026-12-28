-- Self-reported registration eligibility. The submitted age and country are
-- never stored: only which policy was met ("<min age>:<countries>") and when.
ALTER TABLE users ADD COLUMN eligibility_policy TEXT;
ALTER TABLE users ADD COLUMN eligibility_confirmed_at TEXT;

-- Short-lived, single-use proof that this browser passed the eligibility
-- screen, consumed when the account is created. Only a token hash is stored.
CREATE TABLE IF NOT EXISTS registration_eligibility (
  token_hash TEXT PRIMARY KEY NOT NULL,
  policy TEXT NOT NULL,
  confirmed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
