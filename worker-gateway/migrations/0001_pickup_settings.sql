-- For databases created from the original schema only.
-- Skip ALTER TABLE if PRAGMA table_info(files) already contains pickup_code.
ALTER TABLE files ADD COLUMN pickup_code TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_files_pickup_code ON files(pickup_code);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_window_start ON rate_limits(window_start);
