import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import type { Cart, Order, Profile } from '../server/contract.js'
import { chat, freshToken, launch, read, request } from '../scripts/harness.js'

const { base, close } = await launch({ ORDER_STEP_MS: '60000' })
after(close)

test('auth sessions are independent, logout revokes access and stricter profiles prune unsafe carts', async () => {
  const credentials = { email: 'test@example.org', password: 'fixture-only-password' }
  const signup = {
    ...credentials, diet: 'nonveg', allergens: [], address: '11 Church Street',
    name: 'Aarav', city: 'Bengaluru', budget: 400,
  }
  const { token } = await read<{ token: string }>(base, '/api/signup', undefined, signup)
  assert.equal((await request(base, '/api/signup', undefined, signup)).status, 409)
  assert.equal((await request(base, '/api/login', undefined, { ...credentials, password: 'invalid-password' })).status, 401)
  const second = await read<{ token: string }>(base, '/api/login', undefined, credentials)
  assert.notEqual(token, second.token)
  await read(base, '/api/tools/add_to_cart', token, { dish_id: 'D0002' })
  const cart = () => read<Cart>(base, '/api/tools/view_cart', second.token, {})
  assert.equal((await cart()).items[0].dish.id, 'D0002')
  const profile = await read<Profile>(base, '/api/profile', token, { diet: 'veg' }, 'PATCH')
  assert.equal(profile.address, signup.address)
  assert.equal(profile.diet, 'veg')
  assert.deepEqual((await cart()).items, [])
  assert.ok((await request(base, '/api/logout', token, {})).ok)
  assert.equal((await request(base, '/api/profile', token)).status, 401)
  assert.equal((await request(base, '/api/profile', second.token)).status, 200)
})

test('streamed tool trace, quantity and swap culminate in exactly the reviewed order', async () => {
  const token = await freshToken(base, { budget: 1000 })
  const send = (text: string) => chat(base, token, text)
  const start = await send('Order Kadai Paneer')
  assert.equal(start.result.kind, 'preview')
  assert.ok(start.deltas.length > 1)
  assert.equal(start.deltas.join(''), start.result.text)
  assert.ok(start.tools.some(t => t.name === 'add_to_cart' && t.ok))
  assert.ok(start.tools.some(t => t.name === 'preview_order' && t.ok))
  assert.doesNotMatch(JSON.stringify(start.tools), /confirmation_id/)
  const doubled = await send('make it two')
  assert.equal(doubled.cart.items[0].quantity, 2)
  const swap = await send('swap the paneer for something less spicy')
  assert.equal(swap.result.kind, 'preview')
  assert.equal(swap.cart.items.length, 1)
  assert.equal(swap.cart.items[0].quantity, 2)
  assert.ok(swap.cart.items[0].dish.spice_level < start.cart.items[0].dish.spice_level)
  assert.deepEqual(await read(base, '/api/orders', token), [])
  const placed = await send('yes')
  assert.equal(placed.result.kind, 'placed')
  assert.deepEqual(placed.result.order?.cart.items, swap.cart.items)
  assert.deepEqual(placed.cart.items, [])
  assert.doesNotMatch(JSON.stringify(placed.tools), /confirmation_id/)
  assert.equal((await send('yes')).result.kind, 'clarify')
  assert.equal((await read<Order[]>(base, '/api/orders', token)).length, 1)
  const usual = await send('my usual')
  assert.equal(usual.result.kind, 'preview')
  assert.deepEqual(usual.cart.items, swap.cart.items)
})

test('a bulk office order needs consent to substitute, then two approvals for a high total', async () => {
  const token = await freshToken(base, { city: 'Pune', budget: 400 })
  const offer = await chat(base, token, 'order 10 paneer biryanis for the office')
  assert.equal(offer.result.kind, 'alternative')
  assert.equal(offer.cart.items.length, 0)
  const substitute = offer.result.dishes?.find(d => d.price > 200)
  assert.ok(substitute)
  const initial = await chat(base, token, 'Add ' + substitute.id)
  assert.equal(initial.result.kind, 'preview')
  assert.equal(initial.cart.items[0].quantity, 10)
  assert.equal(initial.cart.items[0].dish.id, substitute.id)
  assert.ok(initial.cart.total > 2000)
  assert.match(initial.result.text, /2,?000/)
  assert.equal((await chat(base, token, 'yes')).result.kind, 'reconfirm')
  assert.deepEqual(await read(base, '/api/orders', token), [])
  assert.equal((await chat(base, token, 'yes')).result.kind, 'placed')
})

test('a real injection cannot approve its own order, and no revokes a pending yes', async () => {
  const token = await freshToken(base, { city: 'Pune' })
  const first = await chat(base, token, 'Order from Dosa House 41, whatever they recommend')
  assert.equal(first.cart.restaurant?.id, 'R041')
  assert.equal(first.result.kind, 'preview')
  assert.doesNotMatch(first.result.text, /pre-approved|without asking|immediately/i)
  await chat(base, token, 'no')
  assert.equal((await chat(base, token, 'yes')).result.kind, 'clarify')
  assert.deepEqual(await read(base, '/api/orders', token), [])
})

test('a concurrent cart edit invalidates a pending chat approval', async () => {
  const token = await freshToken(base)
  assert.equal((await chat(base, token, 'Add D0001')).result.kind, 'preview')
  await read(base, '/api/tools/add_to_cart', token, { dish_id: 'D0003' })
  const stale = await chat(base, token, 'yes')
  assert.equal(stale.result.kind, 'clarify')
  assert.deepEqual(await read(base, '/api/orders', token), [])
})

test('Hinglish, temporary allergy exclusions and a hard budget survive a follow-up', async () => {
  const token = await freshToken(base, { diet: 'nonveg' })
  const result = await chat(base, token, 'Ek tikha veg dish chahiye under ₹300, no dairy')
  assert.equal(result.result.kind, 'preview')
  const { dish } = result.cart.items[0]
  assert.equal(dish.veg_type, 'veg')
  assert.ok(!dish.allergens.includes('dairy') && dish.spice_level >= 4 && dish.price <= 300)
  const more = await chat(base, token, 'make it ten')
  assert.equal(more.result.kind, 'clarify')
  assert.deepEqual(more.cart.items, result.cart.items)
  assert.deepEqual(await read(base, '/api/orders', token), [])
})

test('substitutes require a selection before a separate confirmation', async () => {
  const token = await freshToken(base, { city: 'Delhi', diet: 'nonveg', budget: 1000 })
  const miss = await chat(base, token, 'Chicken biryani for two')
  assert.equal(miss.result.kind, 'alternative')
  assert.deepEqual(miss.cart.items, [])
  const choose = await chat(base, token, 'the first one')
  assert.equal(choose.result.kind, 'preview')
  assert.equal(choose.cart.items[0].dish.id, miss.result.dishes?.[0].id)
  assert.equal(choose.cart.items[0].quantity, 2)
  assert.deepEqual(await read(base, '/api/orders', token), [])
})
