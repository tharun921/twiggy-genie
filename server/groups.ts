import { Router } from 'express'
import { z } from 'zod'
import { db, getProfile, runTool } from './commerce.js'
import { getMenu } from './catalog.js'
import { CommerceError, conflicts, parse } from './policy.js'
import { digest, randomToken, revokeShare, type DbTx } from './storage.js'

// The link grants exactly two operations: read a compatible menu and append
// an item. It is not an account session or an order confirmation.
export const groups = Router()
const add = z.strictObject({
  dish_id: z.string().regex(/^D\d{4}$/i),
  quantity: z.number().int().min(1).max(100).default(1),
})
const lifetime = 2 * 60 * 60 * 1000
const inactive = () => new CommerceError('INACTIVE_SHARE', 'This group link has expired or was closed.', 404)

async function resolveShare(tx: DbTx, shareId: string, memberId: string) {
  const row = await tx.get<{ host_id: string; restaurant_id: string; expires: number | string }>(
    'SELECT host_id, restaurant_id, expires FROM cart_shares WHERE digest = ? AND expires > ?', digest(shareId), Date.now())
  if (!row) throw inactive()
  const hostId = String(row.host_id)
  const host = await getProfile(hostId, tx)
  const member = await getProfile(memberId, tx)
  // Show city-centre estimates so the host's exact delivery distance is private.
  // The host cart and checkout still use the actual saved delivery coordinates.
  const { restaurant, dishes } = getMenu({ ...host, lat: undefined, lng: undefined }, String(row.restaurant_id), true)
  if (!restaurant.is_open || restaurant.city !== host.city) throw inactive()
  const choices = dishes.filter(dish => !conflicts(member, dish).length)
  restaurant.min_price = choices.length ? Math.min(...choices.map(d => d.price)) : undefined
  restaurant.eta_minutes = choices.length ? Math.min(...choices.map(d => d.eta_minutes)) : undefined
  const menu = { restaurant, dishes: choices, expires_at: new Date(Number(row.expires)).toISOString(), is_host: hostId === memberId }
  return { hostId, menu }
}

groups.post('/', async (req, res) => {
  parse(z.strictObject({}), req.body ?? {})
  const hostId: string = res.locals.userId
  const result = await db.transaction(async tx => {
    const cart = await runTool(hostId, 'view_cart', {}, tx)
    if (!cart.restaurant) throw new CommerceError('EMPTY_CART', 'Add a dish before sharing a group order.', 409)
    const share_id = randomToken()
    const expires = Date.now() + lifetime
    await tx.run(`
      INSERT INTO cart_shares(host_id, digest, restaurant_id, expires) VALUES (?, ?, ?, ?)
      ON CONFLICT(host_id) DO UPDATE SET
        digest = excluded.digest,
        restaurant_id = excluded.restaurant_id,
        expires = excluded.expires
    `, hostId, digest(share_id), cart.restaurant.id, expires)
    return { share_id, expires_at: new Date(expires).toISOString() }
  }, hostId)
  res.json(result)
})

groups.get('/:shareId', async (req, res) => {
  const { menu } = await resolveShare(db, req.params.shareId, res.locals.userId)
  res.json(menu)
})

groups.post('/:shareId', async (req, res) => {
  const item = parse(add, req.body)
  const peek = await db.get<{ host_id: string }>(
    'SELECT host_id FROM cart_shares WHERE digest = ? AND expires > ?', digest(req.params.shareId), Date.now())
  if (!peek) throw inactive()
  await db.transaction(async tx => {
    const { hostId, menu } = await resolveShare(tx, req.params.shareId, res.locals.userId)
    if (!menu.dishes.some(dish => dish.id === item.dish_id.toUpperCase())) {
      throw new CommerceError('DISH_UNAVAILABLE', 'Choose an available dish from this group menu.', 409)
    }
    await runTool(hostId, 'add_to_cart', item, tx)
  }, String(peek.host_id))
  res.json({ ok: true })
})

groups.delete('/', async (_req, res) => {
  await revokeShare(db, res.locals.userId)
  res.json({ ok: true })
})
