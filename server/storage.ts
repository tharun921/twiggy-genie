import { createHash, randomBytes, scrypt } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function openDatabase(filename: string) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true })
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT COLLATE NOCASE UNIQUE,
      salt TEXT,
      password_hash BLOB,
      profile TEXT NOT NULL CHECK(json_valid(profile)),
      revision INTEGER NOT NULL DEFAULT 0,
      CHECK ((email IS NULL AND salt IS NULL AND password_hash IS NULL)
          OR (email IS NOT NULL AND salt IS NOT NULL AND password_hash IS NOT NULL))
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);

    CREATE TABLE IF NOT EXISTS cart_lines (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      dish_id TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      PRIMARY KEY (user_id, dish_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS confirmations (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      digest TEXT NOT NULL,
      cart_snapshot TEXT NOT NULL,
      expires INTEGER NOT NULL,
      stage INTEGER NOT NULL CHECK (stage IN (1, 2))
    ) STRICT;

    CREATE TABLE IF NOT EXISTS cart_shares (
      host_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE,
      restaurant_id TEXT NOT NULL,
      expires INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
      cancelled_at INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS order_history ON orders(user_id, created_at DESC);
  `)
  return db
}

// No awaits in this block. Checks, confirmation consumption, order insertion
// and cart clearing form one serialized transition even across processes.
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  // A group contribution checks the link and calls add_to_cart in one
  // transaction. Inner errors propagate to the outer rollback.
  if (db.isTransaction) return work()
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function revokeShare(db: DatabaseSync, hostId: string) {
  db.prepare('DELETE FROM cart_shares WHERE host_id = ?').run(hostId)
}

export const randomToken = () => randomBytes(32).toString('base64url')
export const digest = (token: string) => createHash('sha256').update(token).digest('hex')

export function passwordHash(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key))
  })
}
