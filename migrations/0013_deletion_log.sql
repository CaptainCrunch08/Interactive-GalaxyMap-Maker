-- Which accounts and campaigns were deleted, so restoring an older backup can
-- leave them out. Holds only internal ids and times: no email, name, Google id,
-- or content. Rows are purged after 120 days, longer than the scheduled life of
-- any backup.
CREATE TABLE IF NOT EXISTS deletion_log (
  kind TEXT NOT NULL CHECK (kind IN ('account', 'campaign')),
  id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  PRIMARY KEY (kind, id)
);
