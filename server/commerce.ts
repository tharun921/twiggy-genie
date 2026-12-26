import { randomUUID } from 'node:crypto'
import type { Cart, Order, Placement, Preview, Profile, ToolName, ToolOutputs } from './contract.js'
import { db, getProfile, invalidatePreview } from './accounts.js'
import { assertAvailable, getMenu, lookup, search } from './catalog.js'
import { CommerceError, parse } from './policy.js'
import { tools, type EditInput } from './schemas.js'
import { digest, randomToken, revokeShare, type DbTx } from './storage.js'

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

async function viewCart(userId: string, profile: Profile, tx: DbTx = db): Promise<Cart> {
  const rows = await tx.all<{ dish_id: string; quantity: number }>(
    'SELECT dish_id, quantity FROM cart_lines WHERE user_id = ? ORDER BY seq ASC, dish_id ASC', userId)
  const items = rows.map(row => {
    const { dish, restaurant } = lookup(profile, String(row.dish_id))
    assertAvailable(profile, dish, restaurant)
    return { dish, quantity: Number(row.quantity) }
  })
  const restaurant = items.length ? lookup(profile, items[0].dish.id).restaurant : null
  const total = items.reduce((sum, line) => sum + line.dish.price * line.quantity, 0)
  const eta_minutes = Math.max(0, ...items.map(line => line.dish.eta_minutes))
  const revRow = await tx.get<{ revision: number | string }>('SELECT revision FROM users WHERE id = ?', userId)
  const revision = Number(revRow!.revision)
  return { items, restaurant, total, eta_minutes, over_budget: total > profile.budget, high_value: total > 2000, revision }
}

async function clearCart(userId: string, profile: Profile, tx: DbTx = db) {
  await tx.run('DELETE FROM cart_lines WHERE user_id = ?', userId)
  await invalidatePreview(userId, tx)
  await revokeShare(tx, userId)
  return viewCart(userId, profile, tx)
}

async function editCart(userId: string, profile: Profile, edit: EditInput, tx: DbTx = db): Promise<Cart> {
  const { dish, restaurant } = lookup(profile, edit.dish_id)
  const cart = await viewCart(userId, profile, tx)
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
    await tx.run('DELETE FROM cart_lines WHERE user_id = ? AND dish_id = ?', userId, oldId ?? dish.id)
  }
  if (next) {
    const seqRow = await tx.get<{ m: number | string }>('SELECT COALESCE(MAX(seq), 0) AS m FROM cart_lines WHERE user_id = ?', userId)
    const nextSeq = Number(seqRow?.m ?? 0) + 1
    await tx.run(`
      INSERT INTO cart_lines(user_id, dish_id, quantity, seq) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, dish_id) DO UPDATE SET quantity = excluded.quantity
    `, userId, dish.id, next, nextSeq)
  }
  await invalidatePreview(userId, tx)
  const updated = await viewCart(userId, profile, tx)
  if (cart.restaurant && cart.restaurant.id !== updated.restaurant?.id) await revokeShare(tx, userId)
  return updated
}

async function issuePreview(userId: string, cart: Cart, stage: 1 | 2, tx: DbTx = db): Promise<Preview> {
  if (!cart.items.length) throw new CommerceError('EMPTY_CART', 'Add a dish before requesting a preview.', 409)
  const confirmation_id = randomToken()
  const expires = Date.now() + confirmationTTL
  // At most one live challenge per user. A newer preview supersedes the old one.
  await tx.run(`
    INSERT INTO confirmations(user_id, digest, cart_snapshot, expires, stage)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      digest = excluded.digest,
      cart_snapshot = excluded.cart_snapshot,
      expires = excluded.expires,
      stage = excluded.stage
  `, userId, digest(confirmation_id), JSON.stringify(cart), expires, stage)
  return {
    cart, confirmation_id, expires_at: new Date(expires).toISOString(),
    requires_extra_confirmation: cart.high_value || cart.over_budget,
  }
}

async function place(userId: string, profile: Profile, token: string, tx: DbTx = db): Promise<Placement> {
  const challenge = await tx.get<{ cart_snapshot: string; expires: number | string; stage: number | string }>(
    'SELECT * FROM confirmations WHERE user_id = ? AND digest = ?', userId, digest(token))
  if (!challenge) throw new CommerceError('INVALID_CONFIRMATION', 'Confirmation missing, changed or already used. Please preview the cart again.', 409)
  if (Date.now() >= Number(challenge.expires)) throw new CommerceError('EXPIRED_CONFIRMATION', 'Confirmation expired. Please preview the cart again.', 409)

  // Recompute price, restaurant availability, ETA, diet and allergens from
  // trusted data at the last possible moment, never from the caller's body.
  const cart = await viewCart(userId, profile, tx)
  if (!cart.items.length || JSON.stringify(cart) !== challenge.cart_snapshot) {
    throw new CommerceError('CART_CHANGED', 'Cart changed. Please review a fresh preview.', 409)
  }
  if (Number(challenge.stage) === 1 && (cart.over_budget || cart.high_value)) {
    return { ...(await issuePreview(userId, cart, 2, tx)), requires_extra_confirmation: true }
  }

  const now = Date.now()
  const seqRow = await tx.get<{ m: number | string }>('SELECT COALESCE(MAX(seq), 0) AS m FROM orders WHERE user_id = ?', userId)
  const nextSeq = Number(seqRow?.m ?? 0) + 1
  const order: Order = {
    order_id: randomUUID(), cart, address: profile.address, created_at: new Date(now).toISOString(), status: 'PLACED',
  }
  await tx.run('INSERT INTO orders(id, user_id, created_at, seq, snapshot) VALUES (?, ?, ?, ?, ?)',
    order.order_id, userId, now, nextSeq, JSON.stringify(order))
  await clearCart(userId, profile, tx)
  return { order }
}

// The simulator uses elapsed time, so it catches up across process restarts
// without one timer per order. Cancellation is a persistent terminal state.
const progression = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const
type OrderRow = { snapshot: unknown; created_at: unknown; cancelled_at: unknown }
function currentOrder(row: OrderRow): Order {
  const elapsed = Math.max(0, Date.now() - Number(row.created_at))
  const index = Math.min(progression.length - 1, Math.floor(elapsed / step))
  const status = row.cancelled_at === null || row.cancelled_at === undefined ? progression[index] : 'CANCELLED'
  return { ...JSON.parse(String(row.snapshot)), status }
}

export async function listOrders(userId: string): Promise<Order[]> {
  const rows = await db.all<OrderRow>('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC, seq DESC', userId)
  return rows.map(currentOrder)
}

async function track(userId: string, orderId: string, tx: DbTx = db): Promise<Order> {
  const row = await tx.get<OrderRow>('SELECT * FROM orders WHERE user_id = ? AND id = ?', userId, orderId)
  if (!row) throw new CommerceError('ORDER_NOT_FOUND', 'Order not found.', 404)
  return currentOrder(row)
}

async function cancel(userId: string, orderId: string, tx: DbTx = db): Promise<Order> {
  const order = await track(userId, orderId, tx)
  if (order.status === 'CANCELLED') return order
  if (order.status !== 'PLACED' && order.status !== 'ACCEPTED') {
    throw new CommerceError('CANCELLATION_CLOSED', 'Cancellation is unavailable once preparation starts.', 409)
  }
  await tx.run('UPDATE orders SET cancelled_at = ? WHERE user_id = ? AND id = ?', Date.now(), userId, orderId)
  return { ...order, status: 'CANCELLED' }
}

export async function runTool<K extends ToolName>(userId: string, name: K, args: unknown, tx?: DbTx): Promise<ToolOutputs[K]> {
  if (!Object.hasOwn(tools, name)) throw new CommerceError('UNKNOWN_TOOL', 'Unknown tool.', 404)
  const execute = async (runner: DbTx) => {
    const profile = await getProfile(userId, runner)
    const handlers = {
      search_restaurants: async () => search(profile, parse(tools.search_restaurants.inputSchema, args)),
      get_menu: async () => {
        const { restaurant_id, safe_only } = parse(tools.get_menu.inputSchema, args)
        return getMenu(profile, restaurant_id, safe_only)
      },
      add_to_cart: () => editCart(userId, profile, parse(tools.add_to_cart.inputSchema, args), runner),
      clear_cart: () => clearCart(userId, profile, runner),
      view_cart: () => viewCart(userId, profile, runner),
      preview_order: async () => issuePreview(userId, await viewCart(userId, profile, runner), 1, runner),
      place_order: () => place(userId, profile, parse(tools.place_order.inputSchema, args).confirmation_id, runner),
      track_order: () => track(userId, parse(tools.track_order.inputSchema, args).order_id, runner),
      cancel_order: () => cancel(userId, parse(tools.cancel_order.inputSchema, args).order_id, runner),
    } satisfies { [T in ToolName]: () => Promise<ToolOutputs[T]> }
    if (name === 'clear_cart' || name === 'view_cart' || name === 'preview_order') {
      parse(tools.clear_cart.inputSchema, args)
    }
    return tools[name].outputSchema.parse(await handlers[name]()) as ToolOutputs[K]
  }
  if (tx) return execute(tx)
  if (name === 'search_restaurants' || name === 'get_menu' || name === 'track_order') return execute(db)
  return db.transaction(execute, userId)
}
