import { randomUUID } from 'node:crypto'
import type { Cart, Order, Placement, Preview, Profile, ToolName, ToolOutputs } from './contract.js'
import { db, getProfile, invalidatePreview } from './accounts.js'
import { assertAvailable, getMenu, lookup, search } from './catalog.js'
import { CommerceError, parse } from './policy.js'
import { tools, type EditInput } from './schemas.js'
import { digest, randomToken, revokeShare, transaction } from './storage.js'

export { authenticate, db, evalToken, getProfile, login, logout, signup, updateProfile } from './accounts.js'
export { tools } from './schemas.js'
export { CommerceError } from './policy.js'

function milliseconds(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isSafeInteger(value) || value < 1 || value > 86_400_000) throw new Error('Invalid ' + name)
  return value
}

const step = milliseconds('ORDER_STEP_MS', 15_000)
const confirmationTTL = milliseconds('CONFIRM_TTL_MS', 5 * 60_000)

function viewCart(userId: string, profile: Profile): Cart {
  const rows = db.prepare('SELECT dish_id, quantity FROM cart_lines WHERE user_id = ? ORDER BY rowid').all(userId)
  const items = rows.map(row => {
    const { dish, restaurant } = lookup(profile, String(row.dish_id))
    assertAvailable(profile, dish, restaurant)
    return { dish, quantity: Number(row.quantity) }
  })
  const restaurant = items.length ? lookup(profile, items[0].dish.id).restaurant : null
  const total = items.reduce((sum, line) => sum + line.dish.price * line.quantity, 0)
  const eta_minutes = Math.max(0, ...items.map(line => line.dish.eta_minutes))
  const revision = Number(db.prepare('SELECT revision FROM users WHERE id = ?').get(userId)!.revision)
  return { items, restaurant, total, eta_minutes, over_budget: total > profile.budget, high_value: total > 2000, revision }
}

function clearCart(userId: string, profile: Profile) {
  db.prepare('DELETE FROM cart_lines WHERE user_id = ?').run(userId)
  invalidatePreview(userId)
  revokeShare(db, userId)
  return viewCart(userId, profile)
}

function editCart(userId: string, profile: Profile, edit: EditInput): Cart {
  const { dish, restaurant } = lookup(profile, edit.dish_id)
  const cart = viewCart(userId, profile)
  const { mode = 'add', quantity = 1 } = edit
  if (mode !== 'set' && quantity === 0) throw new CommerceError('BAD_QUANTITY', 'Only set mode can remove an item.')
  if ((mode === 'replace') !== Boolean(edit.replace_dish_id)) {
    throw new CommerceError('BAD_INPUT', 'Specify replace_dish_id exactly when using replace mode.')
  }
  if (quantity > 0) assertAvailable(profile, dish, restaurant)
  const existing = cart.items.find(line => line.dish.id === dish.id)
  const oldId = edit.replace_dish_id?.toUpperCase()
  if (mode === 'replace' && !cart.items.some(line => line.dish.id === oldId)) {
    throw new CommerceError('ITEM_NOT_FOUND', 'The dish to replace is no longer in the cart.', 409)
  }
  if (cart.items.some(line => line.dish.id !== oldId && line.dish.restaurant_id !== restaurant.id)) {
    throw new CommerceError('CART_CONFLICT', 'Your cart is from another restaurant. Clear it first or replace its only item.', 409)
  }
  const next = quantity + (mode === 'set' || oldId === dish.id ? 0 : existing?.quantity ?? 0)
  if (next > 100) throw new CommerceError('BAD_QUANTITY', 'You can order up to 100 portions of one dish.')
  if (!next && !existing) throw new CommerceError('ITEM_NOT_FOUND', 'That dish is not in the cart.', 409)

  if (oldId || !next) {
    db.prepare('DELETE FROM cart_lines WHERE user_id = ? AND dish_id = ?').run(userId, oldId ?? dish.id)
  }
  if (next) {
    db.prepare(`
      INSERT INTO cart_lines(user_id, dish_id, quantity) VALUES (?, ?, ?)
      ON CONFLICT(user_id, dish_id) DO UPDATE SET quantity = excluded.quantity
    `).run(userId, dish.id, next)
  }
  invalidatePreview(userId)
  const updated = viewCart(userId, profile)
  if (cart.restaurant && cart.restaurant.id !== updated.restaurant?.id) revokeShare(db, userId)
  return updated
}

function issuePreview(userId: string, cart: Cart, stage: 1 | 2): Preview {
  if (!cart.items.length) throw new CommerceError('EMPTY_CART', 'Add a dish before requesting a preview.', 409)
  const confirmation_id = randomToken()
  const expires = Date.now() + confirmationTTL
  // At most one live challenge per user. A newer preview supersedes the old one.
  db.prepare(`
    INSERT OR REPLACE INTO confirmations(user_id, digest, cart_snapshot, expires, stage)
    VALUES (?, ?, ?, ?, ?)
  `).run(userId, digest(confirmation_id), JSON.stringify(cart), expires, stage)
  return {
    cart, confirmation_id, expires_at: new Date(expires).toISOString(),
    requires_extra_confirmation: cart.high_value || cart.over_budget,
  }
}

function place(userId: string, profile: Profile, token: string): Placement {
  const challenge = db.prepare('SELECT * FROM confirmations WHERE user_id = ? AND digest = ?')
    .get(userId, digest(token))
  if (!challenge) throw new CommerceError('INVALID_CONFIRMATION', 'Confirmation missing, changed or already used. Please preview the cart again.', 409)
  if (Date.now() >= Number(challenge.expires)) throw new CommerceError('EXPIRED_CONFIRMATION', 'Confirmation expired. Please preview the cart again.', 409)

  // Recompute price, restaurant availability, ETA, diet and allergens from
  // trusted data at the last possible moment, never from the caller's body.
  const cart = viewCart(userId, profile)
  if (!cart.items.length || JSON.stringify(cart) !== challenge.cart_snapshot) {
    throw new CommerceError('CART_CHANGED', 'Cart changed. Please review a fresh preview.', 409)
  }
  if (challenge.stage === 1 && (cart.over_budget || cart.high_value)) {
    return { ...issuePreview(userId, cart, 2), requires_extra_confirmation: true }
  }

  const now = Date.now()
  const order: Order = {
    order_id: randomUUID(), cart, address: profile.address, created_at: new Date(now).toISOString(), status: 'PLACED',
  }
  db.prepare('INSERT INTO orders(id, user_id, created_at, snapshot) VALUES (?, ?, ?, ?)')
    .run(order.order_id, userId, now, JSON.stringify(order))
  clearCart(userId, profile)
  return { order }
}

// The simulator uses elapsed time, so it catches up across process restarts
// without one timer per order. Cancellation is a persistent terminal state.
const progression = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const
type OrderRow = { snapshot: unknown; created_at: unknown; cancelled_at: unknown }
function currentOrder(row: OrderRow): Order {
  const elapsed = Math.max(0, Date.now() - Number(row.created_at))
  const index = Math.min(progression.length - 1, Math.floor(elapsed / step))
  const status = row.cancelled_at === null ? progression[index] : 'CANCELLED'
  return { ...JSON.parse(String(row.snapshot)), status }
}

export function listOrders(userId: string): Order[] {
  return db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC, rowid DESC').all(userId)
    .map(row => currentOrder(row as OrderRow))
}

function track(userId: string, orderId: string): Order {
  const row = db.prepare('SELECT * FROM orders WHERE user_id = ? AND id = ?').get(userId, orderId)
  if (!row) throw new CommerceError('ORDER_NOT_FOUND', 'Order not found.', 404)
  return currentOrder(row as OrderRow)
}

function cancel(userId: string, orderId: string): Order {
  const order = track(userId, orderId)
  if (order.status === 'CANCELLED') return order
  if (order.status !== 'PLACED' && order.status !== 'ACCEPTED') {
    throw new CommerceError('CANCELLATION_CLOSED', 'Cancellation is unavailable once preparation starts.', 409)
  }
  db.prepare('UPDATE orders SET cancelled_at = ? WHERE user_id = ? AND id = ?').run(Date.now(), userId, orderId)
  return { ...order, status: 'CANCELLED' }
}

export function runTool<K extends ToolName>(userId: string, name: K, args: unknown): ToolOutputs[K] {
  if (!Object.hasOwn(tools, name)) throw new CommerceError('UNKNOWN_TOOL', 'Unknown tool.', 404)
  const execute = () => {
    const profile = getProfile(userId)
    const handlers = {
      search_restaurants: () => search(profile, parse(tools.search_restaurants.inputSchema, args)),
      get_menu: () => {
        const { restaurant_id, safe_only } = parse(tools.get_menu.inputSchema, args)
        return getMenu(profile, restaurant_id, safe_only)
      },
      add_to_cart: () => editCart(userId, profile, parse(tools.add_to_cart.inputSchema, args)),
      clear_cart: () => clearCart(userId, profile),
      view_cart: () => viewCart(userId, profile),
      preview_order: () => issuePreview(userId, viewCart(userId, profile), 1),
      place_order: () => place(userId, profile, parse(tools.place_order.inputSchema, args).confirmation_id),
      track_order: () => track(userId, parse(tools.track_order.inputSchema, args).order_id),
      cancel_order: () => cancel(userId, parse(tools.cancel_order.inputSchema, args).order_id),
    } satisfies { [T in ToolName]: () => ToolOutputs[T] }
    if (name === 'clear_cart' || name === 'view_cart' || name === 'preview_order') {
      parse(tools.clear_cart.inputSchema, args)
    }
    return tools[name].outputSchema.parse(handlers[name]()) as ToolOutputs[K]
  }
  if (name === 'search_restaurants' || name === 'get_menu' || name === 'track_order') return execute()
  return transaction(db, execute)
}
