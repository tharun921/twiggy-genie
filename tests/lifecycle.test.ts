import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Order, Preview } from '../server/contract.js'
import { freshToken, launch, read, request } from '../scripts/harness.js'

const { base, close } = await launch({ ORDER_STEP_MS: '2000', CONFIRM_TTL_MS: '1000' })
after(close)

test('expired confirmation cannot place the original unchanged cart', async () => {
  const token = await freshToken(base)
  await read(base, '/api/tools/add_to_cart', token, { dish_id: 'D0001' })
  const { expires_at, confirmation_id } = await read<Preview>(base, '/api/tools/preview_order', token, {})
  await sleep(Math.max(0, Date.parse(expires_at) - Date.now()) + 30)
  const denied = await request(base, '/api/tools/place_order', token, { confirmation_id })
  assert.equal(denied.status, 409)
  assert.match(await denied.text(), /expired/i)
  assert.deepEqual(await read(base, '/api/orders', token), [])
})

test('live SSE delivers the complete order lifecycle and delivery closes cancellation', async () => {
  const token = await freshToken(base)
  await read(base, '/api/tools/add_to_cart', token, { dish_id: 'D0001' })
  const { confirmation_id } = await read<Preview>(base, '/api/tools/preview_order', token, {})
  const { order } = await read<{ order: Order }>(base, '/api/tools/place_order', token, { confirmation_id })
  const events = await request(base, '/api/events', token)
  assert.match(events.headers.get('content-type') ?? '', /text\/event-stream/)
  const reader = events.body!.getReader()
  const decoder = new TextDecoder()
  const statuses: string[] = []
  let buffered = ''
  try {
    while (statuses.at(-1) !== 'DELIVERED') {
      const { value, done } = await reader.read()
      if (done) break
      buffered += decoder.decode(value, { stream: true })
      const frames = buffered.split(/\r?\n\r?\n/)
      buffered = frames.pop()!
      for (const frame of frames) {
        if (!frame.startsWith('data:')) continue
        const { orders } = JSON.parse(frame.slice(5)) as { orders: Order[] }
        assert.equal(orders.length, 1)
        assert.equal(orders[0].order_id, order.order_id)
        if (statuses.at(-1) !== orders[0].status) statuses.push(orders[0].status)
      }
    }
  } finally {
    await reader.cancel()
  }
  assert.deepEqual(statuses, ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'])
  const denied = await request(base, '/api/tools/cancel_order', token, { order_id: order.order_id })
  assert.equal(denied.status, 409)
})
