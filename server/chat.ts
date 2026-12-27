import type { Request, Response } from 'express'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { digest, randomToken } from './storage.js'
import { db, getProfile, listOrders, runTool, authenticate } from './commerce.js'
import { respond } from './agent.js'
import { connectGenie } from './mcp.js'
import { CommerceError, parse } from './policy.js'
import type { ChatEvent, Turn } from './contract.js'

type ChatState = { state: Record<string, unknown>; turns: Turn[] }

// The same browser can issue requests to different instances. Never hold a
// DB transaction across MCP / model calls. A crashed worker's lease expires.
async function acquireChat(key: string) {
  const now = Date.now()
  const owner = randomToken()
  const {changes} = await db.run(`INSERT INTO chat_leases(digest, owner, expires) VALUES (?, ?, ?)
    ON CONFLICT(digest) DO UPDATE SET owner=excluded.owner, expires=excluded.expires
    WHERE chat_leases.expires <= ?`, key, owner, now + 90_000, now)
  if (!changes) throw new CommerceError('BUSY', 'Please wait for Genie to finish replying.', 409)
  return () => db.run('DELETE FROM chat_leases WHERE digest = ? AND owner = ?', key, owner)
}

async function conversation(token: string): Promise<ChatState> {
  const key = digest(token)
  const row = await db.get<{ state: string; turns: string }>(
    'SELECT state, turns FROM chat_sessions WHERE digest = ?', key)
  if (!row) return { state: {}, turns: [] }
  return { state: JSON.parse(String(row.state)), turns: JSON.parse(String(row.turns)) }
}

async function saveConversation(token: string, state: Record<string, unknown>, turns: Turn[]) {
  const key = digest(token)
  const trimmed = turns.slice(-30)
  await db.run(`
    INSERT INTO chat_sessions(digest, state, turns, touched) VALUES (?, ?, ?, ?)
    ON CONFLICT(digest) DO UPDATE SET
      state = excluded.state,
      turns = excluded.turns,
      touched = excluded.touched
  `, key, JSON.stringify(state), JSON.stringify(trimmed), Date.now())
}

export async function history(token: string) {
  return (await conversation(token)).turns
}

export async function forget(token: string) {
  await db.run('DELETE FROM chat_sessions WHERE digest = ?', digest(token))
}

export async function chat(req: Request, res: Response) {
  const { userId, token } = res.locals
  const { text } = parse(z.object({ text: z.string().trim().min(1).max(1000) }), req.body)
  const key = digest(token)
  const release = await acquireChat(key)
  let released = false
  res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  function emit(event: ChatEvent) { if (!res.destroyed) res.write(JSON.stringify(event) + '\n') }
  const tools: Turn['tools'] = []
  let client
  try {
    const session = await conversation(token)
    client = await connectGenie(req.socket?.localPort, userId, token, event => { tools.push(event); emit(event) })
    const result = await respond({
      text, profile: await getProfile(userId), orders: await listOrders(userId), call: client.call, state: session.state,
    })
    const cart = await runTool(userId, 'view_cart', {})
    session.turns.push({ text, result, tools, cart, time: Date.now() })
    await saveConversation(token, session.state, session.turns)
    // Send prose in short chunks. Only render the action buttons on "done".
    for (const part of result.text.match(/.{1,16}(?:\s+|$)|\S+\s*|\s+/gs) ?? []) {
      emit({ type: 'delta', text: part })
      if (!res.destroyed) await sleep(12)
    }
    await release()
    released = true
    emit({ type: 'done', result, cart })
  } catch (error) {
    console.error(error)
    emit({ type: 'error', message: 'Genie lost the connection. Check your orders and cart before trying again.' })
  } finally {
    res.end()
    if (!released) await release()
    await client?.close()
  }
}

// Re-read the simulator clock and cart so changes from other MCP clients
// also appear in the app. EventSource handles reconnects automatically.
export function updates(_req: Request, res: Response) {
  const { token, userId } = res.locals
  res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  let previous = ''
  let sending = false
  let closed = false
  async function send() {
    if (sending || closed || res.destroyed) return
    sending = true
    try {
      await authenticate(token)
      const [cart, orders, profile] = await Promise.all([
        runTool(userId, 'view_cart', {}),
        listOrders(userId),
        getProfile(userId),
      ])
      const payload = JSON.stringify({ cart, orders: orders.slice(0, 25), profile })
      if (payload !== previous && !res.destroyed) {
        res.write('data: ' + payload + '\n\n')
        previous = payload
      }
    } catch {
      closed = true
      res.end()
    } finally {
      sending = false
    }
  }
  const intervalMs = process.env.VERCEL ? 2000 : 1000
  const tick = setInterval(() => { void send() }, intervalMs)
  const keepalive = setInterval(() => { if (!res.destroyed) res.write(': ping\n\n') }, 15000)
  const cap = process.env.VERCEL ? setTimeout(() => { closed = true; res.end() }, 45_000) : null
  res.on('close', () => {
    closed = true
    clearInterval(tick)
    clearInterval(keepalive)
    if (cap) clearTimeout(cap)
  })
  void send()
}
