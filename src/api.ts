import type { Cart, Order, Profile, Turn, ChatEvent, ToolInputs, ToolName, ToolOutputs } from '../server/contract'

export type Session = {profile:Profile;cart:Cart;orders:Order[];turns:Turn[]}
export type Panel = 'login'|'signup'|'settings'|'location'|'orders'|'cart'|'browse'|'share'|'join'|'account'|'mcp'
export const amount = (n:number) => '₹'+n.toLocaleString('en-IN')
export const count = (cart:Cart) => cart.items.reduce((sum,item)=>sum+item.quantity,0)
export const dietLabels = {veg:'Vegetarian',eggetarian:'Eggetarian',jain:'Jain',nonveg:'Non-veg'}
export const cities = ['Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune']
export const allergens = ['peanut','tree_nut','dairy','egg','soy','gluten','shellfish']

async function request(path:string,data?:unknown,method?:string):Promise<Response> {
  const response = await fetch('/api/'+path, {
    method:method??(data===undefined?'GET':'POST'),
    headers:data===undefined?{}:{'Content-Type':'application/json'},
    body:JSON.stringify(data),
  })
  if (response.status===401 && !['session','login','signup','guest'].includes(path)) {
    // Never replay a cart change or confirmation as another identity.
    window.dispatchEvent(new Event('twiggy-session-expired'))
    throw new Error('Your session expired. Sign in again to continue.')
  }
  if (!response.ok) {
    const error = await response.json().catch(()=>null)
    throw Object.assign(new Error(error?.error??'Could not connect to Twiggy.'),{status:response.status})
  }
  return response
}
export async function api<T=unknown>(path:string,data?:unknown,method?:string):Promise<T> {
  return (await request(path,data,method)).json()
}
export function tool<K extends ToolName>(name:K,args:ToolInputs[K]):Promise<ToolOutputs[K]> {
  return api('tools/'+name,args)
}
export async function boot() {
  try {return await api<Session>('session')}
  catch (e) {
    if ((e as {status:number}).status!==401) throw e
    await api('guest',{})
    return api<Session>('session')
  }
}
export async function sendChat(text:string,update:(event:ChatEvent)=>void) {
  const response = await request('chat',{text})
  const stream = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  while (true) {
    const chunk = await stream.read()
    if (chunk.done) throw new Error('Chat disconnected. Check your cart and orders before retrying.')
    const lines = (pending+chunk.value).split('\n')
    pending = lines.pop()!
    for (const line of lines) {
      const event:ChatEvent = JSON.parse(line)
      if (event.type==='error') throw new Error(event.message)
      update(event)
      if (event.type==='done') {
        while (!(await stream.read().catch(() => ({ done: true }))).done) {}
        return
      }
    }
  }
}
export function meal() {
  const hour = Number(new Date().toLocaleTimeString('en-GB',{hour:'2-digit',hourCycle:'h23',timeZone:'Asia/Kolkata'}))
  return hour<11?'breakfast':hour<16?'lunch':hour<19?'snack':'dinner'
}
export const photos:Record<string,string> = {
  'North Indian':'north','South Indian':'south','Street Food':'street',Desserts:'sweet',
  Biryani:'rice',Healthy:'light',Seafood:'fish',Chinese:'chinese',
}
