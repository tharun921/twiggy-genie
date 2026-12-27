import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { chat, freshToken, launch, read } from '../scripts/harness.js'
import { estimateNutrition } from '../server/nutrition.js'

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

test('unsupported locations with typos do not silently order in another city, and nutrition/info Q&A works', async () => {
  const mumbai = await freshToken(base, { city: 'Mumbai', diet: 'veg', budget: 1000 })
  const ongole = await chat(base, mumbai, 'i need an spicey prodcut from south indian in andhrapradshesh and praksaam didstricj in ongole')
  assert.equal(ongole.result.kind, 'refuse')
  assert.match(ongole.result.text, /Bengaluru.*Mumbai.*Chennai/i)
  assert.deepEqual(ongole.cart.items, [])

  const village = await chat(base, mumbai, 'spicy south indian in gudluru village nellore district')
  assert.equal(village.result.kind, 'refuse')
  assert.match(village.result.text, /Bengaluru.*Mumbai.*Chennai/i)
  assert.deepEqual(village.cart.items, [])

  const dishInfo = await chat(base, mumbai, 'how much protein is in Masala Dosa?')
  assert.equal(dishInfo.result.kind, 'info')
  assert.match(dishInfo.result.text, /protein/i)
  assert.match(dishInfo.result.text, /kcal/i)
  assert.deepEqual(dishInfo.cart.items, [])

  const allergensInfo = await chat(base, mumbai, 'what allergens do you block?')
  assert.equal(allergensInfo.result.kind, 'info')
  assert.match(allergensInfo.result.text, /peanut.*shellfish/i)

  const citiesInfo = await chat(base, mumbai, 'which cities do you deliver to?')
  assert.equal(citiesInfo.result.kind, 'info')
  assert.match(citiesInfo.result.text, /Bengaluru.*Mumbai.*Delhi.*Hyderabad.*Pune.*Chennai/i)

  const preview = await chat(base, mumbai, 'Order Masala Dosa')
  assert.equal(preview.result.kind, 'preview')
  const cartNutrition = await chat(base, mumbai, 'how much protein in my cart?')
  assert.equal(cartNutrition.result.kind, 'info')
  assert.match(cartNutrition.result.text, /Total estimated macros/i)
  assert.match(cartNutrition.result.text, /protein/i)
})

test('browse availability identifies local, closed, and cross-city cuisines and covers all 3,000 dishes', async () => {
  const mumbai = await freshToken(base, { city: 'Mumbai', diet: 'veg' })
  const mumbaiRes = await fetch(base + '/api/browse/availability', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + mumbai, 'Content-Type': 'application/json' },
    body: JSON.stringify({ cuisine: 'North Indian' }),
  })
  assert.equal(mumbaiRes.status, 200)
  const mumbaiAvail = await mumbaiRes.json() as {
    localCuisines: { cuisine: string; count: number }[]
    otherCuisines: { cuisine: string; cities: { city: string; count: number }[] }[]
    closedHere: string[]
    matchingCities: { city: string; count: number }[]
  }
  assert.equal(mumbaiAvail.localCuisines.some(x => x.cuisine === 'North Indian'), false)
  assert.ok(mumbaiAvail.localCuisines.some(x => x.cuisine === 'South Indian'))
  assert.ok(mumbaiAvail.otherCuisines.some(x => x.cuisine === 'North Indian'))
  assert.deepEqual(
    mumbaiAvail.matchingCities.map(x => x.city).sort(),
    ['Bengaluru', 'Delhi', 'Pune'],
  )

  const chennai = await freshToken(base, { city: 'Chennai', diet: 'nonveg' })
  const chennaiRes = await fetch(base + '/api/browse/availability', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + chennai, 'Content-Type': 'application/json' },
    body: JSON.stringify({ cuisine: 'North Indian' }),
  })
  const chennaiAvail = await chennaiRes.json() as typeof mumbaiAvail
  assert.ok(chennaiAvail.closedHere.some(name => name.includes('Tadka Junction 78')))

  const allDishes = JSON.parse(readFileSync('dishes.json', 'utf8')) as { name: string }[]
  assert.equal(allDishes.length, 3000)
  for (const dish of allDishes) {
    const info = estimateNutrition(dish.name)
    assert.notEqual(info.highlights, 'Freshly prepared dish', `Missing nutrition entry for ${dish.name}`)
  }
})
