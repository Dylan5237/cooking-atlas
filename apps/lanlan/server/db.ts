import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import type * as NodeSqlite from 'node:sqlite'

const nodeRequire = createRequire(import.meta.url)
const { DatabaseSync } = nodeRequire('node:sqlite') as typeof NodeSqlite

export type Db = NodeSqlite.DatabaseSync

export const SCHEMA_VERSION = 1

type Migration = { version: number; up: (db: Db) => void }

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    up(db) {
      db.exec(`
        CREATE TABLE restaurants (
          id TEXT PRIMARY KEY,
          revision INTEGER NOT NULL DEFAULT 0,
          doc TEXT NOT NULL,
          invite_code TEXT,
          invite_expires_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX idx_restaurants_invite_code
          ON restaurants(invite_code)
          WHERE invite_code IS NOT NULL;

        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
          username TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX idx_users_restaurant ON users(restaurant_id);

        CREATE TABLE sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX idx_sessions_user ON sessions(user_id);

        CREATE TABLE idempotency (
          restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          request_hash TEXT NOT NULL,
          created_revision INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (restaurant_id, request_id)
        );

        CREATE TABLE photos (
          id TEXT PRIMARY KEY,
          restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
          mime TEXT NOT NULL,
          width INTEGER NOT NULL,
          height INTEGER NOT NULL,
          bytes BLOB NOT NULL,
          thumb BLOB NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX idx_photos_restaurant ON photos(restaurant_id);
      `)
    },
  },
]

export function openDatabase(dbPath: string): Db {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true })
  }
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('PRAGMA busy_timeout = 5000')
    if (dbPath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA synchronous = FULL')
    }
    migrate(db)
    return db
  } catch (err) {
    try {
      db.close()
    } catch {
      // ignore close failure while unwinding open error
    }
    throw err
  }
}

export function schemaVersion(db: Db): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
  return Number(row?.user_version ?? 0)
}

export function migrate(db: Db): void {
  const current = schemaVersion(db)
  if (current > SCHEMA_VERSION) {
    throw new Error(`数据库版本 ${current} 高于当前程序支持的版本 ${SCHEMA_VERSION}`)
  }
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue
    db.exec('BEGIN IMMEDIATE')
    try {
      migration.up(db)
      db.exec(`PRAGMA user_version = ${migration.version}`)
      db.exec('COMMIT')
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // ignore rollback failure
      }
      throw err
    }
  }
}

/** 同步事务：node:sqlite 为同步 API，事务内不要 await。 */
export function transaction<T>(db: Db, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // ignore rollback failure
    }
    throw err
  }
}
