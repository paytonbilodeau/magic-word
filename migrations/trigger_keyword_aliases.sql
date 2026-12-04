-- Existing comma-separated keywords keep their meaning. Empty arrays leave old rules untouched.
ALTER TABLE triggers ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]';
ALTER TABLE channel_rules ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tiktok_comment_rules ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]';
