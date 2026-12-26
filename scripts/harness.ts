import { spawn } from 'node:child_process'
import type { ChatEvent, Profile } from '../server/contract.js'

// Use the same listener, transport, auth and persistence path as deployment. Each
// harness has its own SQLite database. Never read a developer's paid model key.
export async function launch(options: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, ['.build/server/index.js'], {
    // An empty value also prevents process.loadEnvFile from filling a key.
    // A developer's Postgres connection must never receive test orders.
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0', DB_PATH: ':memory:',
      DATABASE_URL: '', POSTGRES_URL: '', VERCEL: '', COOKIE_SECURE: 'false',
      ORDER_STEP_MS: '15000', CONFIRM_TTL_MS: '300000', LLM_API_KEY: '', ...options,
    },
    windowsHide: true,
  })
  const close = () => { child.kill() }
  process.once('exit', close)
  child.once('exit', () => process.off('exit', close))
  let logs = ''
  try {
    const base = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server startup timed out\n' + logs)), 30_000)
      child.once('error', error => { clearTimeout(timer); reject(error) })
      child.once('exit', code => {
        clearTimeout(timer)
        reject(new Error(`Server exited (${code})\n${logs}`))
      })
      child.stderr.on('data', chunk => { logs = (logs + chunk).slice(-4096) })
      child.stdout.on('data', chunk => {
        logs = (logs + chunk).slice(-4096)
        const url = /Listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(logs)?.[1]
        if (url) { clearTimeout(timer); resolve(url) }
      })
    })
    return { base, close }
  } catch (error) {
    close()
    throw error
  }
}

export function request(base: string, path: string, token?: string, body?: unknown, method?: string) {
  return fetch(new URL(path, base), {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
}

export async function read<T>(...args: Parameters<typeof request>): Promise<T> {
  const res = await request(...args)
  if (!res.ok) throw new Error(`${args[1]} returned ${res.status}: ${await res.text()}`)
  return res.json() as Promise<T>
}

export async function freshToken(base: string, profile: Partial<Profile> = {}) {
  const { token } = await read<{ token: string }>(base, '/api/eval/token', undefined, {
    city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500, ...profile,
  })
  if (!token) throw new Error('Missing bearer token')
  return token
}

export async function chat(base: string, token: string, text: string) {
  const start = performance.now()
  const response = await request(base, '/api/chat', token, { text })
  const payload = await response.text()
  const ms = performance.now() - start
  if (!response.ok) throw new Error(`Chat returned ${response.status}: ${payload}`)
  const events: ChatEvent[] = payload.trim().split(/\r?\n/).map(line => JSON.parse(line))
  const error = events.find(event => event.type === 'error')
  if (error) throw new Error(error.message)
  const end = events.at(-1)
  if (end?.type !== 'done') throw new Error('Incomplete chat stream')
  const deltas = events.filter(event => event.type === 'delta').map(event => event.text)
  const tools = events.filter(event => event.type === 'tool')
  return { result: end.result, cart: end.cart, tools, deltas, ms }
}
