import './env.js'
import express, { type ErrorRequestHandler, type RequestHandler, type Response } from 'express'
import { z } from 'zod'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { authenticate, db, evalToken, getProfile, listOrders, login, logout, runTool, signup, updateProfile } from './commerce.js'
import { browseAvailability } from './catalog.js'
import type { ToolName } from './contract.js'
import { handleMcp } from './mcp.js'
import { CommerceError, parse } from './policy.js'
import { chat, forget, history, updates } from './chat.js'
import { groups } from './groups.js'
import { authenticateMcp, pairMcp, unpairMcp } from './accounts.js'

export const app = express()
const http = createServer(app)
const dev = process.argv.includes('--dev')
const cookie = 'twiggy_session'
app.disable('x-powered-by')
app.use((_req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' })
  if (!dev) res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
  next()
})
app.get('/health', async (_req, res) => {
  res.set('Cache-Control', 'no-store')
  try {
    if (process.env.VERCEL && (!(process.env.DATABASE_URL || process.env.POSTGRES_URL) || process.env.DB_PATH === ':memory:')) {
      res.status(503).json({ ok: false, error: 'Shared Postgres storage is required for a stable deployment.' })
      return
    }
    await db.get('SELECT seq FROM orders LIMIT 1')
    await db.get('SELECT seq FROM cart_lines LIMIT 1')
    res.json({ ok: true })
  } catch {
    res.status(503).json({ ok: false, error: 'Database not ready.' })
  }
})
app.use(['/api', '/mcp'], (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  const origin = req.get('origin')
  const trusted = [
    ...(process.env.PUBLIC_ORIGIN?.split(',').map(s => s.trim()).filter(Boolean) ?? []),
    ...(process.env.VERCEL_URL ? ['https://' + process.env.VERCEL_URL] : []),
    ...(process.env.VERCEL_BRANCH_URL ? ['https://' + process.env.VERCEL_BRANCH_URL] : []),
    ...(process.env.VERCEL_PROJECT_PRODUCTION_URL ? ['https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL] : []),
    'http://' + req.get('host'), 'https://' + req.get('host'),
  ]
  if (req.baseUrl === '/mcp') {
    trusted.push('http://localhost:6274', 'http://127.0.0.1:6274')
    if (origin && trusted.includes(origin)) {
      res.set({
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Expose-Headers': 'mcp-session-id',
      })
      if (req.method === 'OPTIONS') { res.sendStatus(204); return }
    }
  }
  if (origin && !trusted.includes(origin)) throw new CommerceError('ORIGIN', 'Origin not allowed.', 403)
  next()
}, express.json({ limit: '32kb' }), async (_req, _res, next) => {
  await db.ready()
  next()
})

const requireUser: RequestHandler = async (req, res, next) => {
  const bearer = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1]
  const browserToken = req.get('cookie')?.split(/;\s*/).find(v => v.startsWith(cookie + '='))?.slice(cookie.length + 1)
  const token = bearer ?? (req.baseUrl === '/api' && !req.get('authorization') ? browserToken : '') ?? ''
  res.locals.userId = req.baseUrl === '/mcp' ? await authenticateMcp(token) : await authenticate(token)
  res.locals.token = token
  next()
}
app.use('/mcp', requireUser)
app.post('/mcp', handleMcp)
app.all('/mcp', (_req, res) => { res.set('Allow', 'POST').sendStatus(405) })

function startSession(res: Response, token: string) {
  const secure = process.env.COOKIE_SECURE === 'true' || Boolean(process.env.VERCEL)
  res.cookie(cookie, token, {
    httpOnly: true, sameSite: 'strict', secure, maxAge: 7 * 86400000,
  })
  res.json({ token })
}
const attempts = new Map<string, number>()
setInterval(() => attempts.clear(), 60_000).unref()
app.use(['/api/login', '/api/signup'], (req, _res, next) => {
  const key = req.ip || 'unknown'
  const n = (attempts.get(key) ?? 0) + 1
  attempts.set(key, n)
  if (n > 30) throw new CommerceError('RATE_LIMIT', 'Too many attempts. Try again in a minute.', 429)
  next()
})
app.post('/api/signup', async (req, res) => startSession(res, await signup(req.body)))
app.post('/api/login', async (req, res) => startSession(res, await login(req.body)))
app.post('/api/guest', async (_req, res) => startSession(res, await evalToken({})))
app.post('/api/eval/token', async (req, res) => { res.json({ token: await evalToken(req.body ?? {}) }) })
app.use('/api', requireUser)
app.post('/api/mcp/token', async (_req, res) => { res.json(await pairMcp(res.locals.userId)) })
app.delete('/api/mcp/token', async (_req, res) => {
  await unpairMcp(res.locals.userId)
  res.json({ ok: true })
})
app.use('/api/groups', groups)
app.post('/api/logout', async (_req, res) => {
  await forget(res.locals.token)
  await unpairMcp(res.locals.userId)
  await logout(res.locals.token)
  res.clearCookie(cookie).json({ ok: true })
})
app.get('/api/profile', async (_req, res) => { res.json(await getProfile(res.locals.userId)) })
app.patch('/api/profile', async (req, res) => {
  const profile = await updateProfile(res.locals.userId, req.body)
  await forget(res.locals.token)
  res.json(profile)
})
app.get('/api/orders', async (_req, res) => { res.json(await listOrders(res.locals.userId)) })
// Switching restaurants is an explicit browser action. A stale tab or a
// failed addition must never erase a newer cart (including group additions).
app.post('/api/cart/switch', async (req, res) => {
  const {userId} = res.locals
  const input = parse(z.strictObject({
    dish_id:z.string().regex(/^D\d{4}$/i), revision:z.number().int().nonnegative(),
  }), req.body)
  const cart = await db.transaction(async tx=>{
    const current = await runTool(userId,'view_cart',{},tx)
    if(current.revision!==input.revision) throw new CommerceError('CART_CHANGED','Your cart changed. Review it before switching restaurants.',409)
    await runTool(userId,'clear_cart',{},tx)
    return runTool(userId,'add_to_cart',{dish_id:input.dish_id},tx)
  },userId)
  res.json(cart)
})
app.post('/api/tools/:name', async (req, res) => {
  res.json(await runTool(res.locals.userId, req.params.name as ToolName, req.body ?? {}))
})
app.post('/api/browse/availability', async (req, res) => {
  const input = parse(z.strictObject({
    query: z.string().trim().max(100).optional(),
    cuisine: z.string().trim().max(50).optional(),
    max_price: z.number().nonnegative().max(100_000).optional(),
    min_rating: z.number().min(0).max(5).optional(),
    veg: z.boolean().optional(),
  }), req.body ?? {})
  res.json(browseAvailability(await getProfile(res.locals.userId), input))
})
app.get('/api/session', async (_req, res) => {
  const { userId, token } = res.locals
  const [profile, cart, orders, turns] = await Promise.all([
    getProfile(userId),
    runTool(userId, 'view_cart', {}),
    listOrders(userId),
    history(token),
  ])
  res.json({ profile, cart, orders, turns })
})
app.post('/api/chat', chat)
app.delete('/api/chat', async (_req, res) => { await forget(res.locals.token); res.json({ ok: true }) })
app.get('/api/events', updates)
app.use('/api', (_req, res) => { res.status(404).json({ error: 'Route not found.' }) })

if (dev) {
  const vite = await import('vite')
  const frontend = await vite.createServer({ server: { middlewareMode: true, hmr: { server: http } } })
  app.use(frontend.middlewares)
} else if (!process.env.VERCEL) {
  app.use(express.static('dist'))
  app.get(['/', '/join/:shareId'], (_req, res) => res.sendFile(resolve('dist/index.html')))
}
const onError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error)
  if (error instanceof CommerceError) {
    if (error.status === 401) res.set('WWW-Authenticate', 'Bearer realm="Twiggy"')
    res.status(error.status).json({ error: error.message, code: error.code })
  } else if (error.status === 400 || error.status === 413) {
    res.status(error.status).json({ error: 'Invalid or oversized request body.' })
  } else {
    console.error(error)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
}
app.use(onError)

if (!process.env.VERCEL) {
  http.listen(Number(process.env.PORT ?? 3000), process.env.HOST || '127.0.0.1', () => {
    const address = http.address()
    if (typeof address === 'object' && address) console.log('Listening on http://127.0.0.1:' + address.port)
  })
}
