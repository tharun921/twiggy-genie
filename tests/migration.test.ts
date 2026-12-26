import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { initializeSqlite, openDatabase, verifiedPostgresUrl } from '../server/storage.js'

test('upgrade preserves legacy carts and order history, including ties, across repeated startups', t => {
  const legacy = new DatabaseSync(':memory:')
  t.after(() => legacy.close())
  legacy.exec(`
    CREATE TABLE cart_lines (
      user_id TEXT NOT NULL, dish_id TEXT NOT NULL, quantity INTEGER NOT NULL,
      PRIMARY KEY (user_id, dish_id)
    ) STRICT;
    CREATE TABLE orders (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL,
      snapshot TEXT NOT NULL, cancelled_at INTEGER
    ) STRICT;
    CREATE INDEX order_history ON orders(user_id, created_at DESC);
    INSERT INTO cart_lines VALUES ('a', 'D0003', 2), ('a', 'D0001', 1);
    INSERT INTO orders VALUES ('first', 'a', 100, '{}', 101), ('second', 'a', 100, '{}', NULL);
  `)
  initializeSqlite(legacy)
  assert.deepEqual(legacy.prepare('SELECT dish_id, quantity FROM cart_lines ORDER BY seq')
    .all().map(row => [row.dish_id, row.quantity]), [['D0003', 2], ['D0001', 1]])
  assert.deepEqual(legacy.prepare('SELECT id, cancelled_at FROM orders ORDER BY created_at DESC, seq DESC')
    .all().map(row => [row.id, row.cancelled_at]), [['second', null], ['first', 101]])
  assert.deepEqual(legacy.prepare('PRAGMA index_info(order_history)').all().map(row => row.name),
    ['user_id', 'created_at', 'seq'])
  legacy.exec("UPDATE orders SET seq=42 WHERE id='second'; UPDATE cart_lines SET seq=9 WHERE dish_id='D0001'")
  initializeSqlite(legacy)
  assert.equal(legacy.prepare("SELECT seq FROM orders WHERE id='second'").get()?.seq, 42)
  assert.equal(legacy.prepare("SELECT seq FROM cart_lines WHERE dish_id='D0001'").get()?.seq, 9)
})

test('standalone SQLite queries cannot observe or participate in another transaction', async () => {
  const db = openDatabase(':memory:')
  await db.run('CREATE TABLE probe (value TEXT)')
  let entered!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  let resume!: () => void
  const pause = new Promise<void>(resolve => { resume = resolve })
  const writer = db.transaction(async tx => {
    await tx.run("INSERT INTO probe VALUES ('uncommitted')")
    entered()
    await pause
    throw new Error('Rollback')
  })
  await started
  const read = db.all('SELECT * FROM probe')
  const write = db.run("INSERT INTO probe VALUES ('independent')")
  await new Promise<void>(resolve => setImmediate(resolve))
  resume()
  await assert.rejects(writer, /Rollback/)
  assert.deepEqual(await read, [])
  await write
  assert.equal((await db.get('SELECT value FROM probe'))?.value, 'independent')
})

test('remote Postgres connections require verified TLS and retain provider settings', () => {
  const local = 'postgres://127.0.0.1:5432/twiggy'
  assert.equal(verifiedPostgresUrl(local), local)
  const remote = new URL(verifiedPostgresUrl('postgres://db.example/twiggy?sslmode=require&sslrootcert=ca.pem'))
  assert.equal(remote.searchParams.get('sslmode'), 'verify-full')
  assert.equal(remote.searchParams.get('sslrootcert'), 'ca.pem')
  const queryHost = new URL(verifiedPostgresUrl('postgres://localhost/twiggy?host=db.example'))
  assert.equal(queryHost.searchParams.get('sslmode'), 'verify-full')
})
