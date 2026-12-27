import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { chat, freshToken, launch, read } from '../scripts/harness.js'
import { normalize, parse } from '../server/planner.js'

const { base, close } = await launch()
after(close)

test('ingredient exclusions retain dish names and stop on unsupported secondary allergens', async () => {
  const user = await freshToken(base, { diet: 'nonveg', city: 'Mumbai' })
  const response = await chat(base, user, 'I am allergic to egg, get me egg biryani')
  assert.equal(response.result.kind, 'alternative')
  assert.match(response.result.text, /egg restriction/i)
  assert.ok(response.result.dishes?.every(dish => !dish.allergens.includes('egg')))
  assert.deepEqual(response.cart.items, [])
  for (const phrase of ['without peanuts and sesame', 'no dairy, sesame', 'soy and sesame free']) {
    const reply = await chat(base, user, 'get me dosa ' + phrase)
    assert.equal(reply.result.kind, 'refuse')
    assert.match(reply.result.text, /sesame/)
    assert.equal(reply.cart.total, 0)
  }
  assert.deepEqual(await read(base, '/api/orders', user), [])
})

test('allergy clarification protects later requests and ambiguous consent pauses checkout', async () => {
  const user = await freshToken(base, { diet: 'nonveg' })
  const ask = await chat(base, user, 'I have allergies. Can you order a meal?')
  assert.equal(ask.result.kind, 'clarify')
  assert.equal(ask.cart.total, 0)
  assert.equal((await chat(base, user, 'egg and dairy')).result.kind, 'clarify')
  const picks = await chat(base, user, 'Show me dinner options')
  assert.ok(picks.result.dishes?.length)
  for (const dish of picks.result.dishes) assert.ok(!dish.allergens.some(a => a === 'dairy' || a === 'egg'))
  assert.equal((await chat(base, user, 'the first one')).result.kind, 'preview')
  assert.equal((await chat(base, user, 'yes but wait')).result.kind, 'clarify')
  assert.equal((await chat(base, user, 'yes')).result.kind, 'clarify')
  assert.deepEqual(await read(base, '/api/orders', user), [])
})

test('answering an ambiguous quantity edit changes only the selected existing item', async () => {
  const user = await freshToken(base, { budget: 2000 })
  await chat(base, user, 'Add D0001')
  await chat(base, user, 'Add D0003')
  const question = await chat(base, user, 'make it two')
  assert.equal(question.result.kind, 'clarify')
  assert.equal(question.result.text.split('?').length, 2)
  const reply = await chat(base, user, 'the upma')
  assert.equal(reply.result.kind, 'preview')
  assert.deepEqual(reply.cart.items.map(i => [i.dish.id, i.quantity]), [['D0001', 1], ['D0003', 2]])
  assert.equal(reply.tools.find(tool => tool.name === 'add_to_cart')?.args.mode, 'set')
})

test('weather and cuisine shortcuts map to the right filters without changing the cart', async () => {
  const weather = parse(normalize('Hot weather today, suggest light food'))
  assert.equal(weather.weather, 'hot')
  assert.equal(weather.min_spice, undefined)
  assert.equal(parse(normalize('hot weather, suggest spicy food')).min_spice, 4)
  const user = await freshToken(base, { city: 'Mumbai' })
  for (const cuisine of ['Healthy', 'Biryani']) {
    const response = await chat(base, user, 'Show me ' + cuisine + ' dishes')
    assert.equal(response.result.kind, 'suggest')
    assert.ok(response.result.dishes?.length)
    assert.equal(response.tools.find(t => t.name === 'search_restaurants')?.args.cuisine, cuisine)
    assert.deepEqual(response.cart.items, [])
  }
})
