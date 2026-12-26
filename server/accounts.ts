import { randomUUID, timingSafeEqual } from 'node:crypto'
import { type Profile } from './contract.js'
import { credentials, profileSchema } from './schemas.js'
import { canonicalCity, CommerceError, conflicts, normalizeProfile, parse } from './policy.js'
import { lookup } from './catalog.js'
import { digest, openDatabase, passwordHash, randomToken, revokeShare, transaction } from './storage.js'

export const db = openDatabase(process.env.DB_PATH || 'data/twiggy.sqlite')

function session(userId: string): string {
  const token = randomToken()
  const now = Date.now()
  db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now)
  db.prepare('INSERT INTO sessions(digest, user_id, expires) VALUES (?, ?, ?)')
    .run(digest(token), userId, now + 7 * 24 * 60 * 60 * 1000)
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

export function evalToken(input: unknown): string {
  const profile = defaults(input)
  const id = randomUUID()
  return transaction(db, () => {
    db.prepare('INSERT INTO users(id, profile) VALUES (?, ?)').run(id, JSON.stringify(profile))
    return session(id)
  })
}

export async function signup(input: unknown): Promise<string> {
  const { email, password } = parse(credentials, input)
  const profile = defaults(input)
  const id = randomUUID()
  const salt = randomToken()
  const key = await passwordHash(password, salt)
  return transaction(db, () => {
    const { changes } = db.prepare(`
      INSERT INTO users(id, email, salt, password_hash, profile) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(email) DO NOTHING
    `).run(id, email, salt, key, JSON.stringify(profile))
    if (!changes) throw new CommerceError('EMAIL_TAKEN', 'This email is already registered.', 409)
    return session(id)
  })
}

export async function login(input: unknown): Promise<string> {
  const { email, password } = parse(credentials, input)
  const user = db.prepare('SELECT id, salt, password_hash FROM users WHERE email = ?').get(email)
  // Equal work for unknown email addresses and wrong passwords.
  const key = await passwordHash(password, user ? String(user.salt) : randomToken())
  if (!user || !timingSafeEqual(key, user.password_hash as Uint8Array)) {
    throw new CommerceError('INVALID_CREDENTIALS', 'Incorrect email or password.', 401)
  }
  return session(String(user.id))
}

export function authenticate(token: string): string {
  const row = token && db.prepare('SELECT user_id FROM sessions WHERE digest = ? AND expires > ?')
    .get(digest(token), Date.now())
  if (!row) throw new CommerceError('UNAUTHORIZED', 'Please sign in with a valid token.', 401)
  return String(row.user_id)
}

export function logout(token: string): void {
  db.prepare('DELETE FROM sessions WHERE digest = ?').run(digest(token))
}

export function getProfile(userId: string): Profile {
  const user = db.prepare('SELECT profile, email FROM users WHERE id = ?').get(userId)
  if (!user) throw new CommerceError('UNAUTHORIZED', 'Account not found.', 401)
  return { ...JSON.parse(String(user.profile)), email: user.email }
}

export function invalidatePreview(userId: string): void {
  db.prepare('DELETE FROM confirmations WHERE user_id = ?').run(userId)
  db.prepare('UPDATE users SET revision = revision + 1 WHERE id = ?').run(userId)
}

export function updateProfile(userId: string, input: unknown): Profile {
  const patch = parse(profileSchema.partial(), input)
  return transaction(db, () => {
    const previous = getProfile(userId)
    const city = canonicalCity(patch.city ?? previous.city)
    const locationChanged = city !== previous.city || (patch.address && patch.address !== previous.address)
    const profile = normalizeProfile({
      ...previous,
      ...(locationChanged ? { lat: undefined, lng: undefined } : {}),
      ...(city !== previous.city ? { address: city + ' city centre' } : {}),
      ...patch, city,
    })
    db.prepare('UPDATE users SET profile = ? WHERE id = ?').run(JSON.stringify(profile), userId)
    // A stricter diet or change of city must never leave an unsafe cart behind.
    for (const row of db.prepare('SELECT dish_id FROM cart_lines WHERE user_id = ?').all(userId)) {
      const { dish, restaurant } = lookup(profile, String(row.dish_id))
      if (restaurant.city !== city || !restaurant.is_open || conflicts(profile, dish).length) {
        db.prepare('DELETE FROM cart_lines WHERE user_id = ? AND dish_id = ?').run(userId, dish.id)
      }
    }
    invalidatePreview(userId)
    revokeShare(db, userId)
    return getProfile(userId)
  })
}
