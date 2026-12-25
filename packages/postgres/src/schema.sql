-- Schema for inplace-cms Postgres adapter
-- Safe to run repeatedly on startup (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS inplace_cms_keys (
  key TEXT PRIMARY KEY,
  current_version INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inplace_cms_versions (
  key TEXT NOT NULL REFERENCES inplace_cms_keys(key) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  type TEXT NOT NULL,
  value JSONB NOT NULL,
  author TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (key, version)
);

CREATE INDEX IF NOT EXISTS idx_inplace_cms_versions_key_ver
  ON inplace_cms_versions (key, version DESC);
