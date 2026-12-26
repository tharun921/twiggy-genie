import { Router } from 'express'
import { z } from 'zod'
import { db, getProfile, runTool } from './commerce.js'
import { getMenu } from './catalog.js'
import { CommerceError, conflicts, parse } from './policy.js'
import { digest, randomToken, revokeShare, transaction } from './storage.js'

// The link grants exactly two operations: read a compatible menu and append
// an item. It is not an account session or an order confirmation.
export const groups = Router()
const add = z.strictObject({
  dish_id: z.string().regex(/^D\d{4}$/i),
  quantity: z.number().int().min(1).max(100).default(1),
})
const lifetime = 2 * 60 * 60 * 1000
const inactive = () => new CommerceError('INACTIVE_SHARE', 'This group link has expired or was closed.', 404)

function resolveShare(shareId: string, memberId: string) {
  const row = db.prepare('SELECT host_id, restaurant_id, expires FROM cart_shares WHERE digest = ? AND expires > ?')
    .get(digest(shareId), Date.now())
  if (!row) throw inactive()
  const hostId = String(row.host_id)
  const host = getProfile(hostId)
  const member = getProfile(memberId)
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

groups.post('/', (req, res) => {
  parse(z.strictObject({}), req.body ?? {})
  const hostId: string = res.locals.userId
  const result = transaction(db, () => {
    const cart = runTool(hostId, 'view_cart', {})
    if (!cart.restaurant) throw new CommerceError('EMPTY_CART', 'Add a dish before sharing a group order.', 409)
    const share_id = randomToken()
    const expires = Date.now() + lifetime
    db.prepare('INSERT OR REPLACE INTO cart_shares(host_id, digest, restaurant_id, expires) VALUES (?, ?, ?, ?)')
      .run(hostId, digest(share_id), cart.restaurant.id, expires)
    return { share_id, expires_at: new Date(expires).toISOString() }
  })
  res.json(result)
})

groups.get('/:shareId', (req, res) => {
  const { menu } = resolveShare(req.params.shareId, res.locals.userId)
  res.json(menu)
})

groups.post('/:shareId', (req, res) => {
  const item = parse(add, req.body)
  transaction(db, () => {
    const { hostId, menu } = resolveShare(req.params.shareId, res.locals.userId)
    if (!menu.dishes.some(dish => dish.id === item.dish_id.toUpperCase())) {
      throw new CommerceError('DISH_UNAVAILABLE', 'Choose an available dish from this group menu.', 409)
    }
    runTool(hostId, 'add_to_cart', item)
  })
  res.json({ ok: true })
})

groups.delete('/', (_req, res) => {
  revokeShare(db, res.locals.userId)
  res.json({ ok: true })
})
