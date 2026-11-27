import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

export const LEDGER_DIR = process.env.REA_LEDGER_DIR
  ? resolve(process.env.REA_LEDGER_DIR)
  : join(HERE, "..", "ledger");

export const DB_PATH = join(LEDGER_DIR, "ledger.db");

/**
 * Two tables, deliberately separate:
 *   artifacts — identity is content. sha256 is the primary key, so the same
 *               bytes at two paths is one artifact with two locations.
 *   locations — path is the primary key. A path points at exactly one sha at
 *               a time; re-discovery updates it.
 *
 * That split is what makes "never analyze the same binary twice" true even
 * when the file moves or gets copied around the tree.
 */
const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS artifacts (
  sha256      TEXT PRIMARY KEY,
  size        INTEGER NOT NULL,
  format      TEXT,
  arch        TEXT,
  kind        TEXT,
  status      TEXT NOT NULL DEFAULT 'pending',
  priority    INTEGER NOT NULL DEFAULT 0,
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  evidence_id TEXT,
  first_seen  TEXT NOT NULL,
  last_seen   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_status ON artifacts(status, priority DESC);

CREATE TABLE IF NOT EXISTS locations (
  path        TEXT PRIMARY KEY,
  sha256      TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE CASCADE,
  size        INTEGER NOT NULL,
  mtime       INTEGER NOT NULL,
  last_seen   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_locations_sha ON locations(sha256);

CREATE TABLE IF NOT EXISTS findings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  sha256      TEXT NOT NULL REFERENCES artifacts(sha256) ON DELETE CASCADE,
  category    TEXT NOT NULL,
  value       TEXT NOT NULL,
  weight      INTEGER NOT NULL DEFAULT 0,
  confidence  TEXT NOT NULL DEFAULT 'observed',
  evidence_id TEXT,
  created_at  TEXT NOT NULL,
  UNIQUE(sha256, category, value)
);
CREATE INDEX IF NOT EXISTS idx_findings_category ON findings(category);
CREATE INDEX IF NOT EXISTS idx_findings_sha ON findings(sha256);
CREATE INDEX IF NOT EXISTS idx_findings_weight ON findings(weight DESC);

CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  command     TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  stats       TEXT
);
`;

export const now = () => new Date().toISOString();

export function openLedger() {
  mkdirSync(LEDGER_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(SCHEMA);
  return db;
}

export function startRun(db, command) {
  const info = db
    .prepare("INSERT INTO runs (command, started_at) VALUES (?, ?)")
    .run(command, now());
  return Number(info.lastInsertRowid);
}

export function finishRun(db, id, stats) {
  db.prepare("UPDATE runs SET finished_at = ?, stats = ? WHERE id = ?").run(
    now(),
    JSON.stringify(stats),
    id,
  );
}

export function counts(db) {
  const rows = db
    .prepare("SELECT status, COUNT(*) AS n FROM artifacts GROUP BY status")
    .all();
  const out = { total: 0 };
  for (const r of rows) {
    out[r.status] = r.n;
    out.total += r.n;
  }
  out.findings = db.prepare("SELECT COUNT(*) AS n FROM findings").get().n;
  out.locations = db.prepare("SELECT COUNT(*) AS n FROM locations").get().n;
  return out;
}
