import { createHash, randomBytes, scrypt } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

export interface DbTx {
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined>
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>
  run(sql: string, ...params: unknown[]): Promise<{ changes: number }>
}

export interface Db extends DbTx {
  ready(): Promise<void>
  transaction<T>(work: (tx: DbTx) => Promise<T>, lockKey?: string): Promise<T>
}

const sqliteSchema = `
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

  CREATE TABLE IF NOT EXISTS mcp_tokens (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    digest TEXT NOT NULL UNIQUE,
    expires INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS cart_lines (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    seq INTEGER NOT NULL DEFAULT 0,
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
    seq INTEGER NOT NULL DEFAULT 0,
    snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
    cancelled_at INTEGER
  ) STRICT;
  CREATE TABLE IF NOT EXISTS chat_sessions (
    digest TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK(json_valid(state)),
    turns TEXT NOT NULL CHECK(json_valid(turns)),
    touched INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS chat_leases (
    digest TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    expires INTEGER NOT NULL
  ) STRICT;
`

const postgresSchema = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE,
    salt TEXT,
    password_hash BYTEA,
    profile TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    CHECK ((email IS NULL AND salt IS NULL AND password_hash IS NULL)
        OR (email IS NOT NULL AND salt IS NOT NULL AND password_hash IS NOT NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON users(LOWER(email)) WHERE email IS NOT NULL;

  CREATE TABLE IF NOT EXISTS sessions (
    digest TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);

  CREATE TABLE IF NOT EXISTS mcp_tokens (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    digest TEXT NOT NULL UNIQUE,
    expires BIGINT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cart_lines (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    seq BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, dish_id)
  );

  CREATE TABLE IF NOT EXISTS confirmations (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    cart_snapshot TEXT NOT NULL,
    expires BIGINT NOT NULL,
    stage INTEGER NOT NULL CHECK (stage IN (1, 2))
  );

  CREATE TABLE IF NOT EXISTS cart_shares (
    host_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    digest TEXT NOT NULL UNIQUE,
    restaurant_id TEXT NOT NULL,
    expires BIGINT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at BIGINT NOT NULL,
    seq BIGINT NOT NULL DEFAULT 0,
    snapshot TEXT NOT NULL,
    cancelled_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS order_history ON orders(user_id, created_at DESC, seq DESC);

  CREATE TABLE IF NOT EXISTS chat_sessions (
    digest TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    turns TEXT NOT NULL,
    touched BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_leases (
    digest TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    expires BIGINT NOT NULL
  );
`

function toPgSql(sql: string) {
  let idx = 0
  return sql.replace(/\?/g, () => '$' + ++idx)
}

// Before Postgres support the SQLite app sorted cart lines and order ties
// by rowid. Preserve that ordering when upgrading a populated local store.
export function initializeSqlite(db: DatabaseSync) {
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(sqliteSchema)
    for (const table of ['cart_lines', 'orders']) {
      const columns = db.prepare('PRAGMA table_info(' + table + ')').all()
      if (columns.some(column => column.name === 'seq')) continue
      db.exec('ALTER TABLE ' + table + ' ADD COLUMN seq INTEGER NOT NULL DEFAULT 0')
      db.exec('UPDATE ' + table + ' SET seq = rowid')
      if (table === 'orders') db.exec('DROP INDEX IF EXISTS order_history')
    }
    db.exec('CREATE INDEX IF NOT EXISTS order_history ON orders(user_id, created_at DESC, seq DESC)')
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function createSqliteDb(filename: string): Db {
  let sqlite: DatabaseSync | null = null
  let initPromise: Promise<void> | null = null
  let mutex: Promise<unknown> = Promise.resolve()

  const ensure = async () => {
    if (sqlite) return sqlite
    if (!initPromise) {
      initPromise = (async () => {
        const { DatabaseSync } = await import('node:sqlite')
        if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true })
        const instance = new DatabaseSync(filename)
        try {
          initializeSqlite(instance)
          sqlite = instance
        } catch (error) {
          instance.close()
          throw error
        }
      })().catch(error => {
        initPromise = null
        throw error
      })
    }
    await initPromise
    return sqlite!
  }

  const runner = (instance: DatabaseSync): DbTx => ({
    async get<T>(sql: string, ...params: unknown[]) {
      return instance.prepare(sql).get(...(params as never[])) as T | undefined
    },
    async all<T>(sql: string, ...params: unknown[]) {
      return instance.prepare(sql).all(...(params as never[])) as T[]
    },
    async run(sql: string, ...params: unknown[]) {
      const res = instance.prepare(sql).run(...(params as never[]))
      return { changes: Number(res.changes ?? 0) }
    },
  })

  // A statement on the same connection participates in any open transaction.
  // Queue standalone operations too so they can't see or roll back someone
  // else's work while a transaction callback yields between statements.
  function serialize<T>(work: (instance: DatabaseSync) => Promise<T>): Promise<T> {
    const next = mutex.then(async () => work(await ensure()))
    mutex = next.then(() => undefined, () => undefined)
    return next
  }

  return {
    async ready() {
      await ensure()
    },
    async get<T>(sql: string, ...params: unknown[]) {
      return serialize(instance => runner(instance).get<T>(sql, ...params))
    },
    async all<T>(sql: string, ...params: unknown[]) {
      return serialize(instance => runner(instance).all<T>(sql, ...params))
    },
    async run(sql: string, ...params: unknown[]) {
      return serialize(instance => runner(instance).run(sql, ...params))
    },
    async transaction<T>(work: (tx: DbTx) => Promise<T>) {
      return serialize(async instance => {
        instance.exec('BEGIN IMMEDIATE')
        try {
          const result = await work(runner(instance))
          instance.exec('COMMIT')
          return result
        } catch (error) {
          instance.exec('ROLLBACK')
          throw error
        }
      })
    },
  }
}

// pg parses sslmode in the URL after the Pool options. Configure it there
// to keep provider CA settings while guaranteeing remote TLS verification.
export function verifiedPostgresUrl(connectionString: string) {
  if (!URL.canParse(connectionString)) throw new Error('Invalid Postgres URL.')
  const url = new URL(connectionString)
  const host = (url.searchParams.get('host') || url.hostname).toLowerCase()
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) return connectionString
  url.searchParams.set('sslmode', 'verify-full')
  return url.href
}

async function withPgLock<T>(
  pool: import('pg').Pool, key: string, work: (client: import('pg').PoolClient) => Promise<T>,
) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

function createPostgresDb(connectionString: string): Db {
  let poolPromise: Promise<import('pg').Pool> | null = null

  const ensurePool = async () => {
    if (!poolPromise) {
      poolPromise = (async () => {
        const { Pool } = await import('pg')
        const pool = new Pool({
          connectionString: verifiedPostgresUrl(connectionString),
          max: process.env.VERCEL ? 3 : 10,
          connectionTimeoutMillis: 8_000,
        })
        pool.on('error', error => console.error('Idle Postgres connection closed:', error.message))
        try {
          // Different cold starts can race on CREATE TABLE IF NOT EXISTS.
          await withPgLock(pool, 'twiggy:schema', client => client.query(postgresSchema))
          return pool
        } catch (error) {
          await pool.end().catch(() => {})
          throw error
        }
      })().catch(error => {
        // A transient outage must not poison this instance until its next restart.
        poolPromise = null
        throw error
      })
    }
    return poolPromise
  }

  const runner = (queryable: { query: import('pg').Pool['query'] }): DbTx => ({
    async get<T>(sql: string, ...params: unknown[]) {
      const res = await queryable.query(toPgSql(sql), params)
      return res.rows[0] as T | undefined
    },
    async all<T>(sql: string, ...params: unknown[]) {
      const res = await queryable.query(toPgSql(sql), params)
      return res.rows as T[]
    },
    async run(sql: string, ...params: unknown[]) {
      const res = await queryable.query(toPgSql(sql), params)
      return { changes: res.rowCount ?? 0 }
    },
  })

  return {
    async ready() {
      await ensurePool()
    },
    async get<T>(sql: string, ...params: unknown[]) {
      return runner(await ensurePool()).get<T>(sql, ...params)
    },
    async all<T>(sql: string, ...params: unknown[]) {
      return runner(await ensurePool()).all<T>(sql, ...params)
    },
    async run(sql: string, ...params: unknown[]) {
      return runner(await ensurePool()).run(sql, ...params)
    },
    async transaction<T>(work: (tx: DbTx) => Promise<T>, lockKey = 'global') {
      return withPgLock(await ensurePool(), lockKey, client => work(runner(client)))
    },
  }
}

export function openDatabase(filename: string): Db {
  if (filename === ':memory:') return createSqliteDb(filename)
  const pgUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL
  if (pgUrl) return createPostgresDb(pgUrl)
  const resolved = process.env.VERCEL && filename !== ':memory:' ? '/tmp/twiggy.sqlite' : filename
  return createSqliteDb(resolved)
}

export async function revokeShare(tx: DbTx, hostId: string) {
  await tx.run('DELETE FROM cart_shares WHERE host_id = ?', hostId)
}

export const randomToken = () => randomBytes(32).toString('base64url')
export const digest = (token: string) => createHash('sha256').update(token).digest('hex')

export function passwordHash(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key))
  })
}
