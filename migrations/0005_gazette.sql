-- TRNC Resmî Gazete monitor: one row per issue the platform has found.
CREATE TABLE IF NOT EXISTS gazette_issues (
  id TEXT PRIMARY KEY,
  year INTEGER NOT NULL,
  no INTEGER NOT NULL,
  url TEXT NOT NULL,
  published_on TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at TEXT,
  items TEXT NOT NULL DEFAULT '[]',
  changes INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  sent_to TEXT NOT NULL DEFAULT '[]',
  mail_error TEXT,
  found_at TEXT NOT NULL,
  analysed_at TEXT,
  UNIQUE (year, no)
);
