ALTER TABLE channel_rules ADD COLUMN tiktok_question TEXT;
ALTER TABLE channel_rules ADD COLUMN tiktok_button TEXT;
ALTER TABLE channel_events ADD COLUMN tiktok_button_id TEXT;
ALTER TABLE channel_events ADD COLUMN tiktok_answer TEXT;
ALTER TABLE channel_events ADD COLUMN tiktok_tap TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS tiktok_tap_once ON channel_events(tiktok_tap) WHERE tiktok_tap IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tiktok_button_event ON channel_events(tiktok_button_id) WHERE tiktok_button_id IS NOT NULL;

-- Rotated credentials are encrypted with a key derived from this app's private secret.
CREATE TABLE IF NOT EXISTS tiktok_grants (
  grant_id TEXT PRIMARY KEY,
  encrypted TEXT,
  expires INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);
