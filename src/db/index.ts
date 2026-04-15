import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';
import { config } from '../config';
import fs from 'fs';
import path from 'path';

const dbPath = path.resolve(config.DB_PATH);
const dbDir = path.dirname(dbPath);

if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

export const sqlite = new Database(dbPath);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('foreign_keys = ON');

// Khởi tạo schema nếu chưa có
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS users (
    user_id   INTEGER PRIMARY KEY,
    username  TEXT,
    full_name TEXT    NOT NULL,
    is_admin  INTEGER NOT NULL DEFAULT 0,
    is_banned INTEGER NOT NULL DEFAULT 0,
    joined_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    session_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    session_type TEXT    NOT NULL CHECK(session_type IN ('cau', 'pick')),
    session_date TEXT    NOT NULL,
    max_slots    INTEGER NOT NULL,
    venue        TEXT,
    status       TEXT    NOT NULL DEFAULT 'open'
                         CHECK(status IN ('open', 'finalized', 'calculated')),
    total_cost   REAL,
    cost_per_person REAL,
    message_id   INTEGER,
    chat_id      INTEGER,
    created_by   INTEGER NOT NULL REFERENCES users(user_id),
    created_at   TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS registrations (
    reg_id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id     INTEGER NOT NULL REFERENCES sessions(session_id),
    user_id        INTEGER NOT NULL REFERENCES users(user_id),
    vote_order     INTEGER NOT NULL,
    status         TEXT    NOT NULL DEFAULT 'registered'
                           CHECK(status IN ('registered', 'cancelled', 'finalized')),
    registered_at  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    cancelled_at   TEXT,
    added_by_admin INTEGER NOT NULL DEFAULT 0,
    UNIQUE(session_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS payments (
    payment_id   INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id   INTEGER NOT NULL REFERENCES sessions(session_id),
    user_id      INTEGER NOT NULL REFERENCES users(user_id),
    amount       REAL    NOT NULL,
    status       TEXT    NOT NULL DEFAULT 'pending'
                         CHECK(status IN ('pending', 'transferred', 'confirmed')),
    transferred_at TEXT,
    confirmed_at   TEXT,
    confirmed_by   INTEGER REFERENCES users(user_id),
    UNIQUE(session_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS idx_reg_session  ON registrations(session_id);
  CREATE INDEX IF NOT EXISTS idx_reg_user     ON registrations(user_id);
  CREATE INDEX IF NOT EXISTS idx_pay_session  ON payments(session_id);
  CREATE INDEX IF NOT EXISTS idx_pay_user     ON payments(user_id);
  CREATE INDEX IF NOT EXISTS idx_sess_date    ON sessions(session_date);
`);

// Migration: thêm các cột mới nếu chưa có
try { sqlite.exec('ALTER TABLE sessions ADD COLUMN shuttle_cost REAL'); } catch {}
try { sqlite.exec('ALTER TABLE sessions ADD COLUMN shuttle_buyer_id INTEGER'); } catch {}
try { sqlite.exec("ALTER TABLE sessions ADD COLUMN session_time TEXT"); } catch {}
try { sqlite.exec('ALTER TABLE users ADD COLUMN balance REAL NOT NULL DEFAULT 0'); } catch {}
try { sqlite.exec('ALTER TABLE registrations ADD COLUMN guest_count INTEGER NOT NULL DEFAULT 0'); } catch {}
try { sqlite.exec("CREATE TABLE IF NOT EXISTS kv_store (key TEXT PRIMARY KEY, value TEXT NOT NULL)"); } catch {}

export const db = drizzle(sqlite, { schema });
