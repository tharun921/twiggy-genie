import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import type { Cart, Dish, Preview, Restaurant } from '../server/contract.js'
import { freshToken, launch, read, request } from '../scripts/harness.js'

const { base, close } = await launch()
after(close)
const path = '/api/groups'
type Menu = { restaurant: Restaurant; dishes: Dish[]; expires_at: string; is_host: boolean }
const cart = (token: string) => read<Cart>(base, '/api/tools/view_cart', token, {})
const add = (token: string) => read<Cart>(base, '/api/tools/add_to_cart', token, { dish_id: 'D0001' })
const invite = async (token: string) => {
  const now = Date.now()
  const link = await read<{ share_id: string; expires_at: string }>(base, path, token, {})
  assert.ok(Date.parse(link.expires_at) >= now + 2 * 60 * 60 * 1000)
  assert.ok(Date.parse(link.expires_at) <= Date.now() + 2 * 60 * 60 * 1000)
  return path + '/' + link.share_id
}

test('group links grant append-only access to a menu compatible with both profiles', async () => {
  const host = await freshToken(base, {
    name: 'Private Host', address: 'Private Address', city: 'Bengaluru', diet: 'veg',
    allergens: ['peanut'], budget: 1307, lat: 13.04221, lng: 77.61355,
  })
  const guest = await freshToken(base, { city: 'Mumbai', diet: 'jain', allergens: ['gluten'] })
  assert.equal((await request(base, path, host, {})).status, 409)
  await add(host)
  const link = await invite(host)
  assert.equal((await request(base, link)).status, 401)
  assert.equal((await request(base, link, undefined, { dish_id: 'D0005' })).status, 401)
  assert.ok((await read<Menu>(base, link, host)).is_host)
  const menu = await read<Menu>(base, link, guest)
  assert.equal(menu.is_host, false)
  assert.equal(menu.restaurant.id, 'R001')
  assert.ok(menu.restaurant.distance_km > 0, 'Host delivery coordinates must remain private')
  assert.ok(menu.dishes.length && menu.dishes.every(d => d.jain_friendly && d.veg_type === 'veg'
    && !d.allergens.includes('peanut') && !d.allergens.includes('gluten')))
  assert.doesNotMatch(JSON.stringify(menu), /Private|host_id|user_id|budget|address|cart|confirmation_id/)
  const preview = await read<Preview>(base, '/api/tools/preview_order', host, {})
  for (const dish_id of ['D0010', 'D0001', 'D0003', 'D0002', 'D0601']) {
    assert.equal((await request(base, link, guest, { dish_id })).status, 409)
  }
  for (const invalid of [{ mode: 'set' }, { quantity: 0 }, { quantity: -2 }, { quantity: 101 }, { confirmation_id: 'bad' }]) {
    assert.equal((await request(base, link, guest, { dish_id: 'D0005', ...invalid })).status, 400)
  }
  assert.deepEqual(await cart(host), preview.cart)
  assert.deepEqual(await read(base, link, guest, { dish_id: 'D0005', quantity: 2 }), { ok: true })
  assert.equal((await cart(host)).items[1].quantity, 2)
  assert.deepEqual((await cart(guest)).items, [])
  assert.equal((await request(base, '/api/tools/place_order', host, { confirmation_id: preview.confirmation_id })).status, 409)
  assert.deepEqual(await read(base, '/api/orders', host), [])
})

test('rotating or revoking a share only affects that host', async () => {
  const host = await freshToken(base)
  const guest = await freshToken(base)
  await add(host)
  const old = await invite(host)
  const link = await invite(host)
  assert.notEqual(old, link)
  assert.equal((await request(base, old, guest)).status, 404)
  await read(base, path, guest, {}, 'DELETE')
  assert.ok((await request(base, link, guest)).ok)
  await read(base, path, host, {}, 'DELETE')
  assert.equal((await request(base, link, guest)).status, 404)
  assert.equal((await request(base, link, guest, { dish_id: 'D0005' })).status, 404)
})

test('links cannot outlive the restaurant, profile or original cart', async () => {
  const guest = await freshToken(base, { diet: 'nonveg' })
  for (const operation of ['switch', 'clear', 'remove', 'profile', 'checkout']) {
    const host = await freshToken(base)
    await add(host)
    const link = await invite(host)
    const attempt = await request(base, link, guest, { dish_id: 'D0002' })
    assert.equal(attempt.status, 409, 'A guest cannot override the host diet')
    if (operation === 'switch') {
      await read(base, '/api/tools/add_to_cart', host, { dish_id: 'D0601', mode: 'replace', replace_dish_id: 'D0001' })
    } else if (operation === 'clear') {
      await read(base, '/api/tools/clear_cart', host, {})
      await add(host)
    } else if (operation === 'remove') {
      await read(base, '/api/tools/add_to_cart', host, { dish_id: 'D0001', mode: 'set', quantity: 0 })
      await add(host)
    } else if (operation === 'profile') {
      await read(base, '/api/profile', host, { budget: 750 }, 'PATCH')
    } else {
      const { confirmation_id } = await read<Preview>(base, '/api/tools/preview_order', host, {})
      await read(base, '/api/tools/place_order', host, { confirmation_id })
      await add(host)
    }
    assert.equal((await request(base, link, guest)).status, 404, operation)
    assert.equal((await request(base, link, guest, { dish_id: 'D0005' })).status, 404, operation)
  }
})
