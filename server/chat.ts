import type { Request, Response } from 'express'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { digest } from './storage.js'
import { getProfile, listOrders, runTool, authenticate } from './commerce.js'
import { respond } from './agent.js'
import { connectGenie } from './mcp.js'
import { CommerceError, parse } from './policy.js'
import type { ChatEvent, Turn } from './contract.js'

type Chat = {state:Record<string, unknown>; turns:Turn[]; touched:number; busy?:boolean}
// Approval state is scoped to the initiating session. A fresh login cannot
// approve a preview displayed elsewhere, even for the same account.
const chats = new Map<string,Chat>()
setInterval(()=>{
  const cutoff = Date.now() - 60*60*1000
  for (const [key,chat] of chats) if (!chat.busy && chat.touched < cutoff) chats.delete(key)
}, 300_000).unref()

function conversation(token:string) {
  const key = digest(token)
  const chat:Chat = chats.get(key) ?? {state:{},turns:[],touched:Date.now()}
  chat.touched = Date.now()
  chats.set(key,chat)
  return chat
}
export function history(token:string) { return conversation(token).turns }
export function forget(token:string) { chats.delete(digest(token)) }

export async function chat(req:Request,res:Response) {
  const {userId,token} = res.locals
  const {text} = parse(z.object({text:z.string().trim().min(1).max(1000)}),req.body)
  const session = conversation(token)
  if (session.busy) throw new CommerceError('BUSY','Please wait for Genie to finish replying.',409)
  session.busy = true
  res.set({'Content-Type':'application/x-ndjson; charset=utf-8','X-Accel-Buffering':'no'})
  res.flushHeaders()
  function emit(event:ChatEvent) { if (!res.destroyed) res.write(JSON.stringify(event)+'\n') }
  const tools:Turn['tools'] = []
  let client
  try {
    client = await connectGenie(req.socket.localPort!, token, event=>{tools.push(event); emit(event)})
    const result = await respond({
      text, profile:getProfile(userId), orders:listOrders(userId), call:client.call, state:session.state,
    })
    const cart = runTool(userId,'view_cart',{})
    session.turns.push({text,result,tools,cart,time:Date.now()})
    if (session.turns.length>30) session.turns.shift()
    // Send prose in short chunks. Only render the action buttons on "done".
    for (const part of result.text.match(/.{1,16}(?:\s+|$)|\S+\s*|\s+/gs) ?? []) {
      emit({type:'delta',text:part})
      if (!res.destroyed) await sleep(12)
    }
    emit({type:'done',result,cart})
  } catch (error) {
    console.error(error)
    emit({type:'error',message:'Genie lost the connection. Check your orders and cart before trying again.'})
  } finally {
    session.busy = false
    res.end()
    await client?.close()
  }
}

// Re-read the simulator clock and cart so changes from other MCP clients
// also appear in the app. EventSource handles reconnects automatically.
export function updates(_req:Request,res:Response) {
  const {token,userId} = res.locals
  res.set({'Content-Type':'text/event-stream','X-Accel-Buffering':'no'})
  res.flushHeaders()
  let previous = ''
  function send() {
    try {
      authenticate(token)
      const payload = JSON.stringify({
        cart:runTool(userId,'view_cart',{}), orders:listOrders(userId).slice(0,25),profile:getProfile(userId),
      })
      if (payload!==previous) {
        res.write('data: '+payload+'\n\n')
        previous=payload
      }
    } catch { res.end() }
  }
  const tick = setInterval(send,1000)
  const keepalive = setInterval(()=>res.write(': ping\n\n'),15000)
  res.on('close',()=>{clearInterval(tick);clearInterval(keepalive)})
  send()
}
