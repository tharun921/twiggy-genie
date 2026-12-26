import { randomUUID, timingSafeEqual } from 'node:crypto'
import { type Profile } from './contract.js'
import { credentials, profileSchema } from './schemas.js'
import { canonicalCity, CommerceError, conflicts, normalizeProfile, parse } from './policy.js'
import { lookup } from './catalog.js'
import { digest, openDatabase, passwordHash, randomToken, revokeShare, type DbTx } from './storage.js'

export const db = openDatabase(process.env.DB_PATH || 'data/twiggy.sqlite')

async function session(tx: DbTx, userId: string): Promise<string> {
  const token = randomToken()
  const now = Date.now()
  await tx.run('DELETE FROM sessions WHERE expires <= ?', now)
  await tx.run('INSERT INTO sessions(digest, user_id, expires) VALUES (?, ?, ?)',
    digest(token), userId, now + 7 * 24 * 60 * 60 * 1000)
  return token
}

function defaults(input: unknown) {
  const values = parse(profileSchema.partial(), input)
  const city = canonicalCity(values.city ?? 'Bengaluru')
  return normalizeProfile({
    name: 'Guest', address: city + ' city centre', diet: 'veg', budget: 500, allergens: [],
    ...values, city,
  })
}

export async function evalToken(input: unknown): Promise<string> {
  const profile = defaults(input)
  const id = randomUUID()
  return db.transaction(async tx => {
    await tx.run('INSERT INTO users(id, profile) VALUES (?, ?)', id, JSON.stringify(profile))
    return session(tx, id)
  }, id)
}

export async function signup(input: unknown): Promise<string> {
  const { email, password } = parse(credentials, input)
  const profile = defaults(input)
  const id = randomUUID()
  const salt = randomToken()
  const key = await passwordHash(password, salt)
  return db.transaction(async tx => {
    const { changes } = await tx.run(`
      INSERT INTO users(id, email, salt, password_hash, profile) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(email) DO NOTHING
    `, id, email, salt, key, JSON.stringify(profile))
    if (!changes) throw new CommerceError('EMAIL_TAKEN', 'This email is already registered.', 409)
    return session(tx, id)
  }, 'signup:' + email)
}

export async function login(input: unknown): Promise<string> {
  const { email, password } = parse(credentials, input)
  const user = await db.get<{ id: string; salt: string; password_hash: Uint8Array }>(
    'SELECT id, salt, password_hash FROM users WHERE email = ?', email)
  // Equal work for unknown email addresses and wrong passwords.
  const key = await passwordHash(password, user ? String(user.salt) : randomToken())
  if (!user || !timingSafeEqual(key, Buffer.from(user.password_hash))) {
    throw new CommerceError('INVALID_CREDENTIALS', 'Incorrect email or password.', 401)
  }
  return session(db, String(user.id))
}

export async function authenticate(token: string): Promise<string> {
  const row = token ? await db.get<{ user_id: string }>(
    'SELECT user_id FROM sessions WHERE digest = ? AND expires > ?', digest(token), Date.now()) : undefined
  if (!row) throw new CommerceError('UNAUTHORIZED', 'Please sign in with a valid token.', 401)
  return String(row.user_id)
}

// A paired client gets access to this account's MCP tools only. The browser
// session remains HttpOnly and never needs to be copied to another app.
export async function pairMcp(userId: string) {
  const token = 'mcp_' + randomToken()
  const expires = Date.now() + 24 * 60 * 60 * 1000
  await db.run(`INSERT INTO mcp_tokens(user_id, digest, expires) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET digest = excluded.digest, expires = excluded.expires`,
    userId, digest(token), expires)
  return { token, expires_at: new Date(expires).toISOString() }
}

export async function authenticateMcp(token: string) {
  if (!token.startsWith('mcp_') || token.length === 43) return authenticate(token)
  const row = await db.get<{ user_id: string }>(
    'SELECT user_id FROM mcp_tokens WHERE digest = ? AND expires > ?', digest(token), Date.now())
  if (!row) throw new CommerceError('UNAUTHORIZED', 'Your MCP token expired or was revoked.', 401)
  return row.user_id
}

export async function unpairMcp(userId: string) {
  await db.run('DELETE FROM mcp_tokens WHERE user_id = ?', userId)
}

export async function logout(token: string): Promise<void> {
  await db.run('DELETE FROM sessions WHERE digest = ?', digest(token))
}

export async function getProfile(userId: string, tx: DbTx = db): Promise<Profile> {
  const user = await tx.get<{ profile: string; email: string | null }>(
    'SELECT profile, email FROM users WHERE id = ?', userId)
  if (!user) throw new CommerceError('UNAUTHORIZED', 'Account not found.', 401)
  return { ...JSON.parse(String(user.profile)), email: user.email }
}

export async function invalidatePreview(userId: string, tx: DbTx = db): Promise<void> {
  await tx.run('DELETE FROM confirmations WHERE user_id = ?', userId)
  await tx.run('UPDATE users SET revision = revision + 1 WHERE id = ?', userId)
}

export async function updateProfile(userId: string, input: unknown): Promise<Profile> {
  const patch = parse(profileSchema.partial(), input)
  return db.transaction(async tx => {
    const previous = await getProfile(userId, tx)
    const city = canonicalCity(patch.city ?? previous.city)
    const locationChanged = city !== previous.city || (patch.address && patch.address !== previous.address)
    const profile = normalizeProfile({
      ...previous,
      ...(locationChanged ? { lat: undefined, lng: undefined } : {}),
      ...(city !== previous.city ? { address: city + ' city centre' } : {}),
      ...patch, city,
    })
    await tx.run('UPDATE users SET profile = ? WHERE id = ?', JSON.stringify(profile), userId)
    // A stricter diet or change of city must never leave an unsafe cart behind.
    for (const row of await tx.all<{ dish_id: string }>('SELECT dish_id FROM cart_lines WHERE user_id = ?', userId)) {
      const { dish, restaurant } = lookup(profile, String(row.dish_id))
      if (restaurant.city !== city || !restaurant.is_open || conflicts(profile, dish).length) {
        await tx.run('DELETE FROM cart_lines WHERE user_id = ? AND dish_id = ?', userId, dish.id)
      }
    }
    await invalidatePreview(userId, tx)
    await revokeShare(tx, userId)
    return getProfile(userId, tx)
  }, userId)
}
