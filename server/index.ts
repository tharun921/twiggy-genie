import './env.js'
import express, { type ErrorRequestHandler, type RequestHandler, type Response } from 'express'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { authenticate, evalToken, getProfile, listOrders, login, logout, runTool, signup, updateProfile } from './commerce.js'
import type { ToolName } from './contract.js'
import { handleMcp } from './mcp.js'
import { CommerceError } from './policy.js'
import { chat, forget, history, updates } from './chat.js'
import { groups } from './groups.js'

const app = express()
const http = createServer(app)
const dev = process.argv.includes('--dev')
const cookie = 'twiggy_session'
app.disable('x-powered-by')
app.use((req,res,next)=>{
  res.set({'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'})
  if (!dev) res.set('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
  next()
})
app.get('/health', (_req,res)=>{res.json({ok:true})})
app.use(['/api','/mcp'], (req,res,next)=>{
  res.set('Cache-Control','no-store')
  const origin = req.get('origin')
  const trusted = [
    ...(process.env.PUBLIC_ORIGIN?.split(',').map(s => s.trim()).filter(Boolean) ?? []),
    'http://'+req.get('host'), 'https://'+req.get('host'),
  ]
  if (req.baseUrl==='/mcp') {
    trusted.push('http://localhost:6274','http://127.0.0.1:6274')
    if (origin && trusted.includes(origin)) {
      res.set({
        'Access-Control-Allow-Origin':origin,
        'Access-Control-Allow-Headers':'authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id',
        'Access-Control-Allow-Methods':'POST, OPTIONS',
        'Access-Control-Expose-Headers':'mcp-session-id',
      })
      if (req.method==='OPTIONS') { res.sendStatus(204); return }
    }
  }
  if (origin && !trusted.includes(origin)) throw new CommerceError('ORIGIN','Origin not allowed.',403)
  next()
},express.json({limit:'32kb'}))

const requireUser:RequestHandler = (req,res,next)=>{
  const bearer = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1]
  const browserToken = req.get('cookie')?.split(/;\s*/).find(v=>v.startsWith(cookie+'='))?.slice(cookie.length+1)
  const token = bearer ?? (req.baseUrl==='/api' && !req.get('authorization') ? browserToken : '') ?? ''
  res.locals.userId = authenticate(token)
  res.locals.token = token
  next()
}
app.use('/mcp',requireUser)
app.post('/mcp',handleMcp)
app.all('/mcp', (_req,res)=>{res.set('Allow','POST').sendStatus(405)})

function startSession(res:Response,token:string) {
  res.cookie(cookie,token,{
    httpOnly:true,sameSite:'strict',secure:process.env.COOKIE_SECURE==='true',maxAge:7*86400000,
  })
  res.json({token})
}
const attempts = new Map<string,number>()
setInterval(()=>attempts.clear(),60_000).unref()
app.use(['/api/login','/api/signup'],(req,_res,next)=>{
  const key = req.ip || 'unknown'
  const n = (attempts.get(key) ?? 0)+1
  attempts.set(key,n)
  if(n>30) throw new CommerceError('RATE_LIMIT','Too many attempts. Try again in a minute.',429)
  next()
})
app.post('/api/signup',async(req,res)=>startSession(res,await signup(req.body)))
app.post('/api/login',async(req,res)=>startSession(res,await login(req.body)))
app.post('/api/guest',(_req,res)=>startSession(res,evalToken({})))
app.post('/api/eval/token',(req,res)=>{res.json({token:evalToken(req.body??{})})})
app.use('/api',requireUser)
app.use('/api/groups',groups)
app.post('/api/logout',(_req,res)=>{
  forget(res.locals.token)
  logout(res.locals.token)
  res.clearCookie(cookie).json({ok:true})
})
app.get('/api/profile',(_req,res)=>{res.json(getProfile(res.locals.userId))})
app.patch('/api/profile',(req,res)=>{
  const profile = updateProfile(res.locals.userId,req.body)
  forget(res.locals.token)
  res.json(profile)
})
app.get('/api/orders',(_req,res)=>{res.json(listOrders(res.locals.userId))})
app.post('/api/tools/:name',(req,res)=>{
  res.json(runTool(res.locals.userId,req.params.name as ToolName,req.body??{}))
})
app.get('/api/session',(_req,res)=>{
  const {userId,token} = res.locals
  res.json({profile:getProfile(userId),cart:runTool(userId,'view_cart',{}),orders:listOrders(userId),turns:history(token)})
})
app.post('/api/chat',chat)
app.delete('/api/chat',(_req,res)=>{forget(res.locals.token);res.json({ok:true})})
app.get('/api/events',updates)
app.use('/api',(_req,res)=>{res.status(404).json({error:'Route not found.'})})

if (dev) {
  const vite = await import('vite')
  const frontend = await vite.createServer({server:{middlewareMode:true,hmr:{server:http}}})
  app.use(frontend.middlewares)
} else {
  app.use(express.static('dist'))
  app.get(['/', '/join/:shareId'],(_req,res)=>res.sendFile(resolve('dist/index.html')))
}
const onError:ErrorRequestHandler = (error,_req,res,next)=>{
  if (res.headersSent) return next(error)
  if (error instanceof CommerceError) {
    if(error.status===401) res.set('WWW-Authenticate','Bearer realm="Twiggy"')
    res.status(error.status).json({error:error.message,code:error.code})
  } else if (error.status===400 || error.status===413) {
    res.status(error.status).json({error:'Invalid or oversized request body.'})
  } else {
    console.error(error)
    res.status(500).json({error:'Something went wrong. Please try again.'})
  }
}
app.use(onError)
http.listen(Number(process.env.PORT ?? 3000),process.env.HOST || '127.0.0.1',()=>{
  const address = http.address()
  if (typeof address==='object' && address) console.log('Listening on http://127.0.0.1:'+address.port)
})
