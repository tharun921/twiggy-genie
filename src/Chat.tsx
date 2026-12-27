import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp, ArrowUpRight, AudioLines, Check, ChevronDown, ChevronRight, Clock3, CodeXml, Flame, LoaderCircle,
  Mic, Minus, Plus, ShieldCheck, ShoppingBag, SlidersHorizontal, Sparkles, Square, Star, Trash2, UsersRound,
  Volume2, VolumeX, WandSparkles, CloudRain, Languages, RefreshCw, Utensils, Leaf, MapPin,
} from 'lucide-react'
import type { ReactNode } from 'react'
import type { Cart, Dish, Order, ToolEvent, Turn } from '../server/contract'
import { amount, count, dietLabels, meal, photos, type Panel, type Session } from './api'

type Actions = { send:(text:string)=>void; open:(panel:Panel)=>void; busy:boolean }
export function Genie({className=''}:{className?:string}) {
  return <span aria-hidden className={'genie '+className}/>
}
export function Welcome({session,send,open,busy,children,cuisines}:Actions & {
  session:Session; children:ReactNode; cuisines:string[]
}) {
  const {profile,orders}=session
  const [more,setMore] = useState(false)
  const mealtime=meal()
  const usual = orders.some(order=>order.status!=='CANCELLED')
  return <>
    <div className="hero">
      <div className="intro">
        <div className="greeting"><Sparkles size={19} fill="currentColor"/> {profile.name==='Guest'?'Hey, I’m Genie!':'Hey, '+profile.name.split(' ')[0]+'!'}</div>
        <h1>What are you<br/><em>craving</em> today?</h1>
        <p>Tell me your mood, budget or dietary needs.</p>
      </div>
      <div className="illustration"><Genie/></div>
    </div>
    {children}
    <div className="quick">
      {!more?<>
        <button onClick={()=>send('Something spicy under ₹300')} disabled={busy}><Flame className="red"/>Spicy under ₹300</button>
        <button onClick={()=>send('Ready in 30 minutes')} disabled={busy}><Clock3 className="green"/>In 30 minutes</button>
        <button onClick={()=>send('Suggest something good for '+mealtime)} disabled={busy}><Utensils className="gold"/>{mealtime[0].toUpperCase()+mealtime.slice(1)} picks</button>
      </>:<>
        <button onClick={()=>send("It's raining, suggest some comfort food")} disabled={busy}><CloudRain className="purple"/>Rainy day picks</button>
        <button onClick={()=>send('Ek tikha veg dish chahiye under ₹300')} disabled={busy}><Languages className="red"/>Tikha under ₹300</button>
        <button onClick={()=>send('Show me Jain dishes')} disabled={busy}><Leaf className="green"/>Jain picks</button>
      </>}
      <button onClick={()=>send(usual?'Order my usual':'Surprise me')} disabled={busy}><WandSparkles className="purple"/>{usual?'My usual':'Surprise me'}</button>
      <button className="swap-prompts" onClick={()=>setMore(!more)} title="More ideas" aria-label="More ideas"><RefreshCw/></button>
    </div>
    <section className="explore">
      <div className="section-heading"><h2>Explore cuisines</h2><button onClick={()=>open('browse')}>View all <ChevronRight size={16}/></button></div>
      <div className="tiles">
        {cuisines.map(c=><button key={c} disabled={busy} onClick={()=>send('Show me '+c+' dishes')}>
          <span className={'photo '+photos[c]}/><span className="tile-text">{c} <ArrowUpRight size={17}/></span>
        </button>)}
        {!cuisines.length && <button className="no-options" onClick={()=>open('settings')}>Review food preferences</button>}
      </div>
    </section>
  </>
}

interface Recognition {
  start():void;stop():void;lang:string;interimResults:boolean
  onresult:(event:{results:{transcript:string}[][]})=>void
  onerror:(event:{error:string})=>void;onend:()=>void
}
declare global {
  interface Window {SpeechRecognition?:new()=>Recognition; webkitSpeechRecognition?:new()=>Recognition}
}
export function Composer({session,send,busy,open,sound,setSound,notify}:Actions & {
  session:Session;sound:boolean;setSound:(on:boolean)=>void;notify:(message:string)=>void
}) {
  const [text,setText]=useState('')
  const [listening,setListening]=useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const recognition = useRef<Recognition|null>(null)
  const {profile}=session
  const submit=()=>{
    if (busy) return
    if (!text.trim()) { field.current?.focus();return }
    recognition.current?.stop()
    send(text.trim())
    setText('')
  }
  useEffect(()=>()=>recognition.current?.stop(),[])
  function dictation() {
    if (listening) {recognition.current?.stop();return}
    const Recognition=window.SpeechRecognition??window.webkitSpeechRecognition
    if(!Recognition) return notify('Speech input needs a compatible browser such as Chrome.')
    window.speechSynthesis?.cancel()
    const rec = new Recognition()
    recognition.current=rec
    rec.lang='en-IN'
    rec.interimResults=true
    rec.onresult=e=>setText(e.results[0][0].transcript.slice(0,1000))
    rec.onerror=e=>notify(e.error==='not-allowed'?'Allow microphone access to dictate your order.':'Couldn’t hear you. Try again or type your request.')
    rec.onend=()=>{setListening(false);recognition.current=null;field.current?.focus()}
    try {rec.start(); setListening(true)} catch {notify('Voice input is unavailable. Please type your request.')}
  }
  return <div className="composer">
    <textarea ref={field} rows={2} maxLength={1000} aria-label="Message Genie" value={text}
      onChange={e=>setText(e.target.value)}
      placeholder={listening?'Listening…':session.turns.length?'Message Genie…':'Try “Something spicy under ₹300, no peanuts”'}
      onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();submit()}}}/>
    <div className="compose-bar">
      <button className="pref" onClick={()=>open('settings')}><SlidersHorizontal size={16}/>Preferences</button>
      <button className="diet-label" onClick={()=>open('settings')}><span className={'diet-dot '+profile.diet}/>{dietLabels[profile.diet]}{profile.allergens.length>0?' +'+profile.allergens.length:''}</button>
      <span className="spacer"/>
      <button className={'round voice-toggle '+(sound?'on':'')} aria-pressed={sound} title={sound?'Mute Genie':'Read replies aloud'} aria-label="Read replies aloud"
        onClick={()=>{if(!window.speechSynthesis) return notify('Speech playback isn’t supported here.'); window.speechSynthesis.cancel();setSound(!sound)}}>
        {sound?<Volume2/>:<VolumeX/>}
      </button>
      <button className={'round mic '+(listening?'on':'')} title={listening?'Stop listening':'Use microphone'} aria-label="Use microphone" onClick={dictation}>
        {listening?<Square fill="currentColor" size={16}/>:<Mic/>}
      </button>
      <button className="round send" disabled={busy} aria-label="Send message" onClick={submit}>
        {busy?<LoaderCircle className="spin"/>:listening?<AudioLines/>:<ArrowUp strokeWidth={2.6}/>}
      </button>
    </div>
  </div>
}

export function MenuItem({dish,onAdd,disabled,label,kitchen,quantity=1}:{dish:Dish;onAdd:()=>void;disabled?:boolean;label?:string;kitchen?:string;quantity?:number}) {
  return <div className="menu-item">
    <div>
      <b><span className={'diet-dot '+dish.veg_type}/>{quantity>1?quantity+' × ':''}{dish.name}</b>
      {kitchen&&<small>{kitchen}</small>}
      <small><Star size={12} fill="currentColor"/> {dish.rating} · {dish.eta_minutes} min · Spice {dish.spice_level}/5</small>
      {dish.allergens.length>0&&<small>Contains {dish.allergens.join(', ').replaceAll('_',' ')}</small>}
    </div>
    <strong>{amount(dish.price*quantity)}</strong>
    <button className="add" onClick={onAdd} disabled={disabled} aria-label={(label??'Add')+' '+dish.name}>{label??'Add'} {label!=='Blocked'&&<Plus size={14}/>}</button>
  </div>
}
const progress = ['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED']
export function Tracker({order,send,busy,compact=false}:{order:Order;send:Actions['send'];busy:boolean;compact?:boolean}) {
  const cancelled = order.status==='CANCELLED'
  const step = progress.indexOf(order.status)
  return <div className="tracker">
    <div className="between"><strong>{order.cart.restaurant?.name}</strong><b>{amount(order.cart.total)}</b></div>
    <small>{order.cart.items.map(i=>i.quantity+' × '+i.dish.name).join(', ')}</small>
    <div className="between">
      <strong className={cancelled?'red':'green'}>{order.status.toLowerCase().replaceAll('_',' ')}</strong>
      {!cancelled&&step<2&&<button className="quiet" disabled={busy} onClick={()=>send('Cancel order '+order.order_id)}>Cancel order</button>}
    </div>
    {!cancelled&&<div className="progress">{progress.map((s,i)=><span key={s} title={s} className={i<=step?'filled':''}/>)}</div>}
    {!compact&&<small>#{order.order_id.slice(0,8)} · {new Date(order.created_at).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'})} · {order.address}</small>}
  </div>
}
function Trace({tools}:{tools:ToolEvent[]}) {
  if(!tools.length) return null
  return <details className="trace" onToggle={e => {
    if (e.currentTarget.open) e.currentTarget.closest('.turn')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }}>
    <summary>
      <CodeXml size={15}/>
      <span>{tools.length} tool call{tools.length===1?'':'s'}</span>
      <span className="trace-pills">
        {tools.map((t,i)=><code key={i} className={t.ok?'ok':'fail'}>{t.name}</code>)}
      </span>
      <ChevronDown size={14}/>
    </summary>
    {tools.map((t,i)=><div key={i}><code>{t.name}</code> <small>{t.ms} ms</small>
      <p className={!t.ok?'red':''}>{t.summary}</p>
      {Object.keys(t.args).length>0&&<code className="args">{JSON.stringify(t.args)}</code>}
    </div>)}
  </details>
}
function Review({turn}:{turn:Turn}) {
  const {cart,result}=turn
  const preview=result.preview!
  return <>
    <div className="order-review">
      <div className="between"><b>{cart.restaurant?.name}</b><small><Clock3 size={14}/>{cart.eta_minutes} min</small></div>
      {cart.items.map(({dish,quantity})=><div className="review-line" key={dish.id}>
        <div className="between"><span>{quantity} × {dish.name}</span><b>{amount(dish.price*quantity)}</b></div>
        <small><span className={'diet-dot '+dish.veg_type}/>{dish.veg_type==='veg'?'Veg':dish.veg_type==='egg'?'Egg':'Non-veg'}{dish.jain_friendly?' · Jain-friendly':''} · Spice {dish.spice_level}/5
          {dish.allergens.length>0?' · Contains '+dish.allergens.join(', ').replaceAll('_',' '):''}</small>
      </div>)}
      <div className="between"><strong>Order total</strong><strong>{amount(cart.total)}</strong></div>
      <div className="review-destination"><MapPin size={16}/>Deliver to {preview.address}</div>
      {preview.warning&&<div className="warning">{preview.warning}</div>}
    </div>
    <p className="answer">{preview.question}</p>
  </>
}

function readableMessage(turn:Turn,previous?:Turn) {
  const match=turn.text.match(/^Add (D\d{4})$/)
  const dish=previous?.result.dishes?.find(d=>d.id===match?.[1])
  return dish?'Add '+dish.name:turn.text
}

export function Messages({session,send,busy,pending}:Actions & {session:Session;pending:Turn|null}) {
  const turns=pending?[...session.turns,pending]:session.turns
  const latest=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const el=latest.current
    if(el) el.scrollIntoView({block:'nearest',behavior:'instant'})
  },[turns.at(-1)?.time,!!pending])
  const expires=turns.at(-1)?.result.preview?.expires_at
  const [expired,setExpired]=useState('')
  useEffect(()=>{
    if(!expires) return
    const timer=window.setTimeout(()=>setExpired(expires),Math.max(0,Date.parse(expires)-Date.now()))
    return ()=>window.clearTimeout(timer)
  },[expires])
  return <div className="messages" aria-live="polite">
    {turns.map((turn,i)=>{
      const {result}=turn
      const current=i===turns.length-1
      const active=current&&!busy
      const preview=['preview','reconfirm'].includes(result.kind)
      const valid=turn.cart.revision===session.cart.revision && (!result.preview||result.preview.revision===turn.cart.revision)
      const stale=!!expires && (expired===expires || Date.parse(expires)<=Date.now())
      const order=session.orders.find(o=>o.order_id===result.order?.order_id)??result.order
      const cancel=result.kind==='clarify'&&result.text.startsWith('Cancel order')
      return <div className="turn" key={turn.time} ref={current?latest:null}>
        <p className="question">{readableMessage(turn,turns[i-1])}</p>
        <div className="reply">
          <Genie/>
          <div>
            <div className="sender"><strong>Genie</strong><Trace tools={turn.tools}/></div>
            {preview&&result.preview?.revision===turn.cart.revision?<Review turn={turn}/>:result.text?<p className="answer">{result.text}</p>:<span className="dots">Thinking…</span>}
            {result.dishes?.map(dish=><MenuItem key={dish.id} dish={dish} disabled={!active}
              kitchen={result.kitchens?.[dish.restaurant_id]} quantity={result.quantity}
              onAdd={()=>send('Add '+dish.id)}/>)}
            {active&&(preview&&valid&&!stale||cancel)&&<div className="choices">
              <button className="primary" onClick={()=>send('Yes')}><Check size={16}/>{cancel?'Yes, cancel':result.kind==='reconfirm'?'Yes, confirm total':turn.cart.high_value||turn.cart.over_budget?'Yes, continue':'Yes, place order'}</button>
              <button className="pill" onClick={()=>send('No')}>{cancel?'Keep order':'Not yet'}</button>
            </div>}
            {active&&preview&&(!valid||stale)&&<div className="choices">
              <small>{!valid?'Your cart changed.':'This preview expired.'}</small>
              {session.cart.items.length>0&&<button className="pill" onClick={()=>send('Preview my cart')}>Refresh preview</button>}
            </div>}
            {order&&<Tracker order={order} send={send} busy={busy}/>}
            {active&&order&&result.kind==='placed'&&<small>Live simulation · No payment or real delivery</small>}
          </div>
        </div>
      </div>
    })}
  </div>
}

export function CartPanel({session,send,busy,open,edit,clear}:Actions & {session:Session;edit:(id:string,n:number)=>void;clear:()=>void}) {
  const {cart}=session
  const n=count(cart)
  return <aside className="cart">
    <div className="cart-head"><ShoppingBag size={23}/><h2>Your cart</h2><span>{n} item{n!==1?'s':''}</span></div>
    {n===0?<div className="empty">
      <div className="basket" aria-hidden/>
      <h3>Your cart is empty</h3>
      <p>Tell Genie what you’re craving<br/>to get started.</p>
    </div>:<div className="cart-main">
      <div className="between"><h3>{cart.restaurant?.name}</h3><button className="round" aria-label="Clear cart" onClick={clear} disabled={busy}><Trash2 size={17}/></button></div>
      <small><Clock3 size={14}/> {cart.eta_minutes} min · {session.profile.address}</small>
      {cart.items.map(({dish,quantity})=><div className="line" key={dish.id}>
        <div className="between">
          <b><span className={'diet-dot '+dish.veg_type}/>{dish.name}</b>
          <small className="muted">{amount(dish.price)} ea</small>
        </div>
        <div className="between">
          <div className="stepper">
            <button disabled={busy} onClick={()=>edit(dish.id,quantity-1)} aria-label={'Decrease '+dish.name}><Minus size={14}/></button>
            {quantity}
            <button disabled={busy} onClick={()=>edit(dish.id,quantity+1)} aria-label={'Increase '+dish.name}><Plus size={14}/></button>
          </div>
          <b>{amount(dish.price*quantity)}</b>
        </div>
      </div>)}
      <div className="between total">Total <span>{amount(cart.total)}</span></div>
      {(cart.over_budget||cart.high_value)&&<small className="warning">{cart.high_value?'Above ₹2,000':'Over your '+amount(session.profile.budget)+' budget'}. You’ll need to confirm twice.</small>}
      <button className="primary wide" disabled={busy} onClick={()=>send('Preview my cart')}>Review order <ChevronRight size={18}/></button>
      <button className="share" disabled={busy} onClick={()=>open('share')}><UsersRound size={17}/> Invite friends</button>
    </div>}
    <div className="safe">
      <ShieldCheck size={22}/>
      <div>
        <strong>You’re in control</strong>
        <p>Genie always asks before placing your order.{session.profile.allergens.length>0?' Blocking: '+session.profile.allergens.map(a=>a.replaceAll('_',' ')).join(', ')+'.':''}</p>
      </div>
    </div>
  </aside>
}
