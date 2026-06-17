import Database from 'better-sqlite3';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { SCHEMA_SQL } from './schema.js';

let db: Database.Database;

export function getDb(): Database.Database {
  if (!db) {
    throw new Error('Database not initialized. Call initDb() first.');
  }
  return db;
}

export function initDb(): Database.Database {
  const dbDir = process.env.CORTEX_DB_DIR || path.join(os.homedir(), '.cortex');
  const dbPath = path.join(dbDir, 'cortex.db');

  // Ensure directory exists
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  db = new Database(dbPath);

  // Enable WAL mode for concurrent reads + single writer performance
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  // Checkpoint WAL on startup to recover from dirty shutdowns (hibernation, crash, battery loss).
  // This forces any uncommitted WAL transactions to be flushed into the main DB file,
  // preventing corruption and reclaiming the WAL file space.
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
    console.log('[db] WAL checkpoint completed (crash recovery)');
  } catch (err) {
    console.warn('[db] WAL checkpoint failed (non-fatal):', err);
  }

  // Run schema creation
  db.exec(SCHEMA_SQL);

  // Migrations — add columns that may be missing from older schemas
  const migrations = [
    "ALTER TABLE projects ADD COLUMN company TEXT DEFAULT NULL",
    "ALTER TABLE notes ADD COLUMN room_tag TEXT",
    // Token tracking: actual parsed counts from Claude Code output
    "ALTER TABLE session_metrics ADD COLUMN tokens_actual INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE session_metrics ADD COLUMN cost_usd REAL NOT NULL DEFAULT 0",
    // Backfill marker — set when historical data has been compressed into observations
    "ALTER TABLE claude_sessions ADD COLUMN backfilled_at TEXT DEFAULT NULL",
  ];
  for (const sql of migrations) {
    try { db.exec(sql); } catch { /* column already exists */ }
  }

  // Teardown of the removed "project intelligence"/brain layer. These tables are no
  // longer written or read by any code (Cortex is now an orchestration shell). Drop
  // them so they don't linger. SCHEMA_SQL still uses CREATE TABLE IF NOT EXISTS, so
  // they are recreated-then-dropped on each boot — net result: absent. FK enforcement
  // is toggled off for the drop because captured_errors references debug_memory.
  const droppedIntelTables = [
    'project_brain', 'pattern_memory', 'debug_memory', 'knowledge_graph',
    'hook_consults', 'session_observations', 'cross_project_patterns',
    'global_knowledge', 'company_insights', 'context_priorities', 'api_changes',
    'file_index', 'file_imports', 'file_locks', 'aaak_cache',
  ];
  try {
    db.pragma('foreign_keys = OFF');
    for (const t of droppedIntelTables) {
      try { db.exec(`DROP TABLE IF EXISTS ${t}`); } catch { /* ignore */ }
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }

  console.log(`[db] SQLite initialized at ${dbPath}`);
  console.log(`[db] Tables created/verified`);

  return db;
}

export function closeDb(): void {
  if (db) {
    db.close();
    (db as any) = undefined;
    console.log('[db] Connection closed');
  }
}
