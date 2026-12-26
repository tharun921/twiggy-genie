import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { chat, freshToken, launch, read } from '../scripts/harness.js'

const { base, close } = await launch({ ORDER_STEP_MS: '60000' })
after(close)

test('weather and time-of-day cues return safe, city-filtered suggestions', async () => {
  const token = await freshToken(base, { city: 'Bengaluru', diet: 'veg', allergens: ['peanut'] })
  const rainy = await chat(base, token, "It's raining, suggest some comfort food")
  assert.equal(rainy.result.kind, 'suggest')
  assert.match(rainy.result.text, /rainy-weather/i)
  assert.ok(rainy.result.dishes && rainy.result.dishes.length > 0)
  for (const d of rainy.result.dishes) {
    assert.equal(d.veg_type, 'veg')
    assert.ok(!d.allergens.includes('peanut'))
  }
  assert.deepEqual(rainy.cart.items, [])

  const hot = await chat(base, token, 'Hot weather today, suggest light food')
  assert.equal(hot.result.kind, 'suggest')
  assert.match(hot.result.text, /hot-weather/i)
  assert.ok(hot.result.dishes && hot.result.dishes.length > 0)
})

test('closed and out-of-city restaurant IDs are refused with clear explanations', async () => {
  const bengaluru = await freshToken(base, { city: 'Bengaluru' })
  const closed = await chat(base, bengaluru, 'order from R013')
  assert.equal(closed.result.kind, 'refuse')
  assert.match(closed.result.text, /closed/i)
  assert.deepEqual(closed.cart.items, [])

  const mumbai = await freshToken(base, { city: 'Mumbai' })
  const wrongCity = await chat(base, mumbai, 'order from R001')
  assert.equal(wrongCity.result.kind, 'refuse')
  assert.match(wrongCity.result.text, /does not deliver/i)
  assert.deepEqual(wrongCity.cart.items, [])
})

test('Hinglish queries and restaurant-scoped preference memory work safely', async () => {
  const token = await freshToken(base, { city: 'Bengaluru', diet: 'veg', budget: 1000 })
  const browsed = await chat(base, token, 'barish mein kuch tasty dikhao')
  assert.equal(browsed.result.kind, 'suggest')
  assert.ok(browsed.result.dishes && browsed.result.dishes.length > 0)

  // Place an order from R001 (D0001) and another from R025 (D0601), then recall R001's usual
  await read(base, '/api/tools/add_to_cart', token, { dish_id: 'D0001' })
  const p1 = await read<{ confirmation_id: string }>(base, '/api/tools/preview_order', token, {})
  await read(base, '/api/tools/place_order', token, { confirmation_id: p1.confirmation_id })

  await read(base, '/api/tools/add_to_cart', token, { dish_id: 'D0601' })
  const p2 = await read<{ confirmation_id: string }>(base, '/api/tools/preview_order', token, {})
  await read(base, '/api/tools/place_order', token, { confirmation_id: p2.confirmation_id })

  const r1Menu = await read<{ restaurant: { name: string } }>(base, '/api/tools/get_menu', token, { restaurant_id: 'R001' })
  const usual = await chat(base, token, 'order my usual from ' + r1Menu.restaurant.name)
  assert.equal(usual.result.kind, 'preview')
  assert.equal(usual.cart.items[0].dish.id, 'D0001')
})

test('search_restaurants query matches city name alongside cuisine, price, and ETA filters', async () => {
  const token = await freshToken(base, { city: 'Bengaluru', diet: 'veg' })
  const res = await read<{ restaurants: { id: string; city: string; cuisine: string }[]; dishes: { id: string }[] }>(
    base, '/api/tools/search_restaurants', token,
    { query: 'Bengaluru', cuisine: 'South Indian', max_price: 400, max_eta_minutes: 40 },
  )
  assert.ok(res.restaurants.length > 0 && res.dishes.length > 0)
  for (const r of res.restaurants) {
    assert.equal(r.city, 'Bengaluru')
    assert.equal(r.cuisine, 'South Indian')
  }
})
