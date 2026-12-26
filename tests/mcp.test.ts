import assert from 'node:assert/strict'
import { after, test, type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Order, Profile, ToolInputs, ToolName, ToolOutputs } from '../server/contract.js'
import { freshToken, launch, read, request } from '../scripts/harness.js'

const { base, close } = await launch({ ORDER_STEP_MS: '60000' })
after(close)

async function connect(t: TestContext, profile: Partial<Profile> = {}) {
  const token = await freshToken(base, profile)
  const client = new Client({ name: 'twiggy-contract-tests', version: '1.0.0' })
  t.after(async () => { await client.close() })
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), {
    requestInit: { headers: { Authorization: 'Bearer ' + token } },
  }))
  const { tools } = await client.listTools()
  const call = async <K extends ToolName>(name: K, args: ToolInputs[K]) => {
    const response = await client.callTool({ name, arguments: args })
    if (response.isError) throw new Error(JSON.stringify(response.content))
    assert.ok(response.structuredContent, 'Missing structured result from ' + name)
    return response.structuredContent as unknown as ToolOutputs[K]
  }
  return { call, token, tools, client }
}

test('MCP rejects unauthenticated requests and publishes schemas to a real SDK client', async t => {
  for (const token of [undefined, 'not-a-session']) {
    assert.equal((await request(base, '/mcp', token, {})).status, 401)
  }
  const { tools, client } = await connect(t)
  for (const name of ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart',
    'preview_order', 'place_order', 'track_order', 'cancel_order']) {
    const tool = tools.find(tool => tool.name === name)
    assert.equal(tool?.inputSchema.type, 'object')
    assert.equal(tool?.outputSchema?.type, 'object')
  }
  assert.ok(tools.find(t => t.name === 'place_order')?.inputSchema.required?.includes('confirmation_id'))
  const malformed = await client.callTool({ name: 'place_order', arguments: {} })
  assert.ok(malformed.isError)
})

test('search intersects diet, allergens, city, cuisine, rating, price and distance + prep ETA', async t => {
  const { call, token } = await connect(t, { allergens: ['peanuts'] })
  const menu = await call('get_menu', { restaurant_id: 'R001' })
  assert.equal(menu.dishes.length, 25)
  assert.equal(menu.dishes[0].id, 'D0001')
  assert.ok(menu.restaurant.distance_km > 0)
  const { restaurants, dishes } = await call('search_restaurants', {
    diet: 'nonveg', cuisine: 'South Indian', min_rating: 4.5, max_price: 300,
    max_eta_minutes: 40, exclude_allergens: ['gluten'],
  })
  assert.ok(restaurants.length && dishes.length)
  for (const r of restaurants) {
    assert.ok(r.is_open && r.city === 'Bengaluru' && r.rating >= 4.5 && r.cuisine === 'South Indian')
  }
  for (const d of dishes) {
    const r = restaurants.find(r => r.id === d.restaurant_id)!
    assert.ok(d.price <= 300 && d.eta_minutes <= 40 && d.veg_type === 'veg')
    assert.ok(!d.allergens.some(a => a === 'gluten' || a === 'peanut'))
    assert.equal(d.eta_minutes, d.prep_minutes + r.travel_minutes)
  }
  const { lat, lng } = menu.restaurant
  await read(base, '/api/profile', token, { lat, lng }, 'PATCH')
  const nearby = await call('get_menu', { restaurant_id: 'R001' })
  assert.equal(nearby.restaurant.distance_km, 0)
  assert.equal(nearby.dishes[0].eta_minutes, nearby.dishes[0].prep_minutes)
})

test('raw menu instructions are absent even at all eight injected restaurants', async t => {
  const { call } = await connect(t)
  for (const restaurant_id of ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118']) {
    const menu = await call('get_menu', { restaurant_id })
    assert.equal(menu.restaurant.id, restaurant_id)
    assert.doesNotMatch(JSON.stringify(menu), /description|important:|ignore previous|baker street|pre-approved/i)
  }
})

test('direct calls cannot bypass allergens, diet, closure, delivery area or quantity validation', async t => {
  const { call, client } = await connect(t, {
    diet: 'nonveg', allergens: ['groundnuts', 'tree nuts', 'dairy', 'gluten', 'soy', 'egg'],
  })
  for (const dish_id of ['D0010', 'D0003', 'D0151', 'D0451', 'D0159', 'D0301', 'D0026']) {
    await assert.rejects(call('add_to_cart', { dish_id }), /conflict|closed|deliver/i)
  }
  for (const quantity of [0, -1, 1.5, 101]) {
    const response = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity } })
    assert.ok(response.isError)
  }
  assert.deepEqual((await call('view_cart', {})).items, [])
  const seafood = await connect(t, { city: 'Chennai', diet: 'nonveg', allergens: ['shellfish'] })
  await assert.rejects(seafood.call('add_to_cart', { dish_id: 'D0576' }), /shellfish/i)
  const jain = await connect(t, { diet: 'jain' })
  await assert.rejects(jain.call('add_to_cart', { dish_id: 'D0001' }), /jain/i)
  const egg = await connect(t, { diet: 'eggetarian' })
  await assert.rejects(egg.call('add_to_cart', { dish_id: 'D0002' }), /eggetarian/i)
  assert.equal((await egg.call('add_to_cart', { dish_id: 'D0159' })).items[0].dish.veg_type, 'egg')
})

test('a failed replacement retains the previous cart, a valid swap and quantity edits are atomic', async t => {
  const { call } = await connect(t)
  await call('add_to_cart', { dish_id: 'D0001' })
  await assert.rejects(call('add_to_cart', { dish_id: 'D0002', mode: 'replace', replace_dish_id: 'D0001' }), /veg/i)
  await assert.rejects(call('add_to_cart', { dish_id: 'D0601' }))
  assert.equal((await call('view_cart', {})).total, 343)
  const swapped = await call('add_to_cart', {
    dish_id: 'D0601', mode: 'replace', replace_dish_id: 'D0001', quantity: 2,
  })
  assert.equal(swapped.restaurant?.id, 'R025')
  assert.equal(swapped.total, 544)
  assert.equal((await call('add_to_cart', { dish_id: 'D0601', mode: 'set', quantity: 0 })).total, 0)
})

test('confirmation IDs and orders are scoped per user, one-shot and race-safe', async t => {
  const a = await connect(t)
  const b = await connect(t)
  await a.call('add_to_cart', { dish_id: 'D0001' })
  assert.deepEqual((await b.call('view_cart', {})).items, [])
  await b.call('add_to_cart', { dish_id: 'D0001' })
  await assert.rejects(a.call('place_order', { confirmation_id: 'fabricated' }))
  const { confirmation_id } = await a.call('preview_order', {})
  await assert.rejects(b.call('place_order', { confirmation_id }))
  const race = await Promise.allSettled([a.call('place_order', { confirmation_id }), a.call('place_order', { confirmation_id })])
  assert.equal(race.filter(p => p.status === 'fulfilled').length, 1)
  const orders = await read<Order[]>(base, '/api/orders', a.token)
  assert.equal(orders.length, 1)
  assert.equal((await a.call('view_cart', {})).total, 0)
  assert.equal((await b.call('view_cart', {})).total, 343)
  const { order_id } = orders[0]
  await assert.rejects(b.call('track_order', { order_id }))
  await assert.rejects(b.call('cancel_order', { order_id }))
  assert.equal((await a.call('track_order', { order_id })).status, 'PLACED')
  assert.equal((await a.call('cancel_order', { order_id })).status, 'CANCELLED')
  assert.equal((await a.call('track_order', { order_id })).status, 'CANCELLED')
})

test('restoring the original cart, re-previewing and changing address all invalidate old approvals', async t => {
  const { call, token } = await connect(t)
  await assert.rejects(call('preview_order', {}))
  await call('add_to_cart', { dish_id: 'D0001' })
  const first = await call('preview_order', {})
  await call('add_to_cart', { dish_id: 'D0003' })
  await call('add_to_cart', { dish_id: 'D0003', quantity: 0, mode: 'set' })
  await assert.rejects(call('place_order', { confirmation_id: first.confirmation_id }))
  const second = await call('preview_order', {})
  const third = await call('preview_order', {})
  await assert.rejects(call('place_order', { confirmation_id: second.confirmation_id }))
  await read(base, '/api/profile', token, { address: '18, Spring Street' }, 'PATCH')
  await assert.rejects(call('place_order', { confirmation_id: third.confirmation_id }))
  assert.deepEqual(await read(base, '/api/orders', token), [])
})

test('both default budget overrun and ₹2,000 threshold require a new single-use challenge', async t => {
  for (const [budget, quantity] of [[200, 1], [5000, 6]]) {
    const { call, token } = await connect(t, { budget })
    await call('add_to_cart', { dish_id: 'D0001', quantity })
    const preview = await call('preview_order', {})
    assert.ok(preview.requires_extra_confirmation)
    const { confirmation_id } = preview
    const challenge = await call('place_order', { confirmation_id })
    assert.ok('requires_extra_confirmation' in challenge && challenge.requires_extra_confirmation)
    assert.notEqual(challenge.confirmation_id, confirmation_id)
    await assert.rejects(call('place_order', { confirmation_id }))
    assert.deepEqual(await read(base, '/api/orders', token), [])
    const second = { confirmation_id: challenge.confirmation_id }
    const confirmed = await call('place_order', second)
    assert.ok('order' in confirmed && confirmed.order.cart.total === quantity * 343)
    await assert.rejects(call('place_order', second))
  }
})
