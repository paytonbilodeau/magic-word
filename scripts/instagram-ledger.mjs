import { DatabaseSync } from 'node:sqlite';
import { constants, closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { check } from './instagram-transport.mjs';

export function openLedger(directory) {
  let file = ':memory:';
  if (directory !== ':memory:') {
    directory ||=
      process.env.MAGICWORD_RUNNER_DIR ||
      join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'magic-word', 'instagram');
    mkdirSync(directory, { mode: 0o700, recursive: true });
    const ownerOnly = (s) =>
      process.platform === 'win32' || (!(s.mode & 0o077) && s.uid === process.getuid());
    const parent = lstatSync(directory);
    check(
      parent.isDirectory() && ownerOnly(parent),
      'Use a private runner directory readable only by its owner.',
    );
    file = join(directory, 'ledger.sqlite');
    closeSync(openSync(file, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW || 0), 0o600));
    const entry = lstatSync(file);
    check(entry.isFile() && ownerOnly(entry), 'Use an owner-only regular runner ledger.');
  }
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS campaign(
      id INTEGER PRIMARY KEY, scope TEXT NOT NULL, reel TEXT NOT NULL, flow INTEGER NOT NULL,
      binding TEXT NOT NULL, pin TEXT NOT NULL, word TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
      state TEXT NOT NULL, cursor TEXT, head_scans INTEGER NOT NULL DEFAULT 0);
    CREATE UNIQUE INDEX IF NOT EXISTS live_word ON campaign(scope,reel,word) WHERE state='active';
    CREATE UNIQUE INDEX IF NOT EXISTS live_flow ON campaign(scope,reel,flow) WHERE state='active';
    CREATE TABLE IF NOT EXISTS event(
      scope TEXT NOT NULL, comment TEXT NOT NULL, campaign INTEGER NOT NULL, reel TEXT NOT NULL, flow INTEGER NOT NULL,
      actor TEXT NOT NULL, handle TEXT NOT NULL, recipient TEXT NOT NULL, comment_at INTEGER NOT NULL,
      state TEXT NOT NULL, attempt_at INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0,
      opening_mid TEXT, reply_mid TEXT, reply_at INTEGER, detected_at INTEGER, final_mid TEXT,
      PRIMARY KEY(scope,comment), UNIQUE(scope,reel,flow,actor), UNIQUE(scope,opening_mid), UNIQUE(scope,reply_mid), UNIQUE(scope,final_mid));
    CREATE UNIQUE INDEX IF NOT EXISTS pending_user ON event(scope,actor)
      WHERE state IN ('opening_attempt','format_refused','waiting','delivery_attempt','unknown');
    CREATE UNIQUE INDEX IF NOT EXISTS pending_recipient ON event(scope,recipient)
      WHERE state IN ('opening_attempt','format_refused','waiting','delivery_attempt','unknown');
    CREATE TABLE IF NOT EXISTS ambiguous_comment(scope TEXT NOT NULL, comment TEXT NOT NULL, PRIMARY KEY(scope,comment));
    CREATE TABLE IF NOT EXISTS attempt(scope TEXT,comment TEXT,stage TEXT,format TEXT,at INTEGER,state TEXT,finished INTEGER,
      PRIMARY KEY(scope,comment,stage,format));
    CREATE TABLE IF NOT EXISTS usage(scope TEXT,at INTEGER,kind TEXT);
    CREATE INDEX IF NOT EXISTS usage_time ON usage(scope,at);
    CREATE TABLE IF NOT EXISTS cooldown(scope TEXT PRIMARY KEY,until INTEGER);
  `);
  return db;
}

export function atomic(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function expire(db, now) {
  db.prepare("UPDATE campaign SET state='expired' WHERE state='active' AND end<=?").run(now);
  db.prepare(
    "UPDATE event SET state='closed' WHERE state IN ('waiting','format_refused') AND (attempt_at<=? OR EXISTS(SELECT 1 FROM campaign c WHERE c.id=event.campaign AND c.state!='active'))",
  ).run(now - 7 * 86400000);
}

export function status(db, scope, reel, flow) {
  const selected = db
    .prepare(
      'SELECT id,reel,flow,pin,start,end,state FROM campaign WHERE scope=? AND (? IS NULL OR reel=?) AND (? IS NULL OR flow=?) ORDER BY id DESC LIMIT 100',
    )
    .all(scope, reel, reel, flow, flow);
  return {
    campaigns: selected.map((c) => ({
      ...c,
      start: new Date(c.start).toISOString(),
      end: new Date(c.end).toISOString(),
      events: db
        .prepare('SELECT state,count(*) AS count FROM event WHERE campaign=? GROUP BY state')
        .all(c.id),
      attempts: db
        .prepare(
          'SELECT a.stage,a.format,a.state,count(*) AS count FROM attempt a JOIN event e ON (e.scope=a.scope AND e.comment=a.comment) WHERE e.campaign=? GROUP BY a.stage,a.format,a.state',
        )
        .all(c.id),
      recent_timings: db
        .prepare(
          `SELECT
      e.attempt_at-e.comment_at AS comment_to_attempt_ms,
      a.finished-a.at AS request_ms,
      CASE WHEN a.stage='opening' THEN a.finished-e.comment_at END AS comment_to_accept_ms,
      CASE WHEN a.stage='delivery' THEN e.detected_at-e.reply_at END AS reply_to_detection_ms,
      CASE WHEN a.stage='delivery' THEN a.finished-e.reply_at END AS reply_to_accept_ms,
      a.stage,a.format FROM event e JOIN attempt a ON a.scope=e.scope AND a.comment=e.comment
      WHERE e.campaign=? AND a.state='accepted' ORDER BY a.finished DESC LIMIT 6`,
        )
        .all(c.id),
    })),
  };
}
