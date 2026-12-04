CREATE TABLE IF NOT EXISTS tiktok_comment_rules (
  id INTEGER PRIMARY KEY,
  business_id TEXT NOT NULL,
  video_id TEXT NOT NULL,
  keyword TEXT NOT NULL,
  reply TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  since INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  UNIQUE (business_id, video_id, keyword)
);

CREATE TABLE IF NOT EXISTS tiktok_comment_attempts (
  business_id TEXT NOT NULL,
  comment_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  rule_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  state TEXT NOT NULL,
  provider_id TEXT,
  PRIMARY KEY (business_id, comment_id)
);
CREATE INDEX IF NOT EXISTS tiktok_comment_sender ON tiktok_comment_attempts(business_id, sender, at);
