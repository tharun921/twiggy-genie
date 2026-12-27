import assert from 'node:assert/strict'
import { after, test, type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { chat, freshToken, launch, read, request } from '../scripts/harness.js'
import type { Cart, Order } from '../server/contract.js'

const { base, close } = await launch({ ORDER_STEP_MS: '60000' })
after(close)

async function pair(session: string) {
  const issued = await read<{ token: string; expires_at: string }>(base, '/api/mcp/token', session, {})
  assert.notEqual(issued.token, session)
  assert.ok(Date.parse(issued.expires_at) > Date.now())
  return issued.token
}

async function connect(t: TestContext, token: string) {
  const client = new Client({ name: 'twiggy-pairing-tests', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), {
    requestInit: { headers: { Authorization: 'Bearer ' + token } },
  }))
  return client
}

test('a paired assistant shares the current cart and follows live account restrictions', async t => {
  const session = await freshToken(base, { budget: 1000 })
  const other = await freshToken(base, { budget: 1000 })
  const token = await pair(session)
  const client = await connect(t, token)
  const tool = (name: string, args = {}) => client.callTool({ name, arguments: args })
  const web = await read<Cart>(base, '/api/tools/add_to_cart', session, { dish_id: 'D0001' })
  assert.deepEqual((await tool('view_cart')).structuredContent, web)
  const edited = await tool('add_to_cart', { dish_id: 'D0003' })
  assert.ok(!edited.isError)
  const cart = await read<Cart>(base, '/api/tools/view_cart', session, {})
  assert.equal(cart.items.length, 2)
  assert.deepEqual(edited.structuredContent, cart)
  assert.deepEqual((await read<Cart>(base, '/api/tools/view_cart', other, {})).items, [])

  // Keep the same client connection while the browser tightens the profile.
  await read(base, '/api/profile', session, { allergens: ['gluten'] }, 'PATCH')
  const current = (await tool('view_cart')).structuredContent as unknown as Cart
  assert.deepEqual(current.items.map(line => line.dish.id), ['D0001'])
  assert.ok((await tool('add_to_cart', { dish_id: 'D0003' })).isError)
  assert.ok((await tool('add_to_cart', { dish_id: 'D0002' })).isError)
  assert.deepEqual((await tool('view_cart')).structuredContent, current)

  // The standalone token cannot edit the profile, mint another token, or
  // log in to the browser API with its broader account permissions.
  assert.equal((await request(base, '/api/profile', token, { diet: 'nonveg' }, 'PATCH')).status, 401)
  assert.equal((await request(base, '/api/mcp/token', token, {})).status, 401)
  assert.equal((await request(base, '/api/session', token)).status, 401)
  assert.equal((await request(base, '/api/mcp/token', undefined, {})).status, 401)
})

test('rotation, revocation and logout deny old paired tokens on the very next request', async t => {
  const session = await freshToken(base)
  const first = await pair(session)
  const client = await connect(t, first)
  const second = await pair(session)
  assert.notEqual(first, second)
  await assert.rejects(client.callTool({ name: 'view_cart', arguments: {} }))
  for (const invalid of [first, second + 'wrong', 'mcp.invalid']) {
    assert.equal((await request(base, '/mcp', invalid, {})).status, 401)
  }
  const secondClient = await connect(t, second)
  assert.ok((await secondClient.listTools()).tools.some(tool => tool.name === 'view_cart'))
  await read(base, '/api/mcp/token', session, undefined, 'DELETE')
  assert.equal((await request(base, '/mcp', second, {})).status, 401)
  const third = await pair(session)
  await connect(t, third)
  await read(base, '/api/logout', session, {})
  assert.equal((await request(base, '/mcp', third, {})).status, 401)
})

test('overlapping chat approval is rejected until the preview stream completes', async () => {
  const session = await freshToken(base)
  // Headers are flushed once the lease is held, before the first MCP call.
  const preview = await request(base, '/api/chat', session, { text: 'Add D0001' })
  assert.equal(preview.status, 200)
  const early = await request(base, '/api/chat', session, { text: 'Yes' })
  assert.equal(early.status, 409)
  assert.equal((await early.json()).code, 'BUSY')
  assert.match(await preview.text(), /"kind":"preview"/)
  assert.deepEqual(await read(base, '/api/orders', session), [])
  assert.equal((await chat(base, session, 'Yes')).result.kind, 'placed')
  assert.equal((await read<Order[]>(base, '/api/orders', session)).length, 1)
})
