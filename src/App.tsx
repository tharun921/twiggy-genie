import { useEffect, useRef, useState } from 'react'
import {
  ChevronDown, Compass, MapPin, PackageCheck, PlugZap, RotateCcw, ShoppingBag, UserRound, UsersRound,
} from 'lucide-react'
import type { Order, Turn } from '../server/contract'
import { api, boot, count, sendChat, tool, type Panel, type Session } from './api'
import { CartPanel, Composer, Messages, Welcome } from './Chat'
import { PanelModal } from './Panels'

function readShareParam(): string {
  const params = new URLSearchParams(window.location.search)
  const q = params.get('share')
  if (q) return q
  const match = window.location.pathname.match(/^\/join\/([^/]+)$/)
  return match ? decodeURIComponent(match[1]) : ''
}

export function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [cuisines, setCuisines] = useState<string[]>([])
  const [pending, setPending] = useState<Turn | null>(null)
  const [busy, setBusy] = useState(false)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [shareCode, setShareCode] = useState('')
  const [sound, setSound] = useState(false)
  const [toast, setToast] = useState('')
  const [bootError, setBootError] = useState('')
  const toastTimer = useRef<number | null>(null)
  const sendingRef = useRef(false)
  const orderStatuses = useRef<Map<string, Order['status']>>(new Map())

  function notify(message: string) {
    setToast(message)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 4200)
  }

  async function refreshCuisines() {
    try {
      // All matching restaurants are returned independently of dish limit.
      const res = await tool('search_restaurants', { limit: 1 })
      setCuisines([...new Set(res.restaurants.map(r => r.cuisine))])
    } catch {
      setCuisines([])
    }
  }

  async function reloadSession() {
    const next = await boot()
    for (const o of next.orders) orderStatuses.current.set(o.order_id, o.status)
    setSession(next)
    await refreshCuisines()
  }

  useEffect(() => {
    const expired = () => {
      setSession(null)
      setPanel(null)
      setBootError('Your session expired. Reopen Twiggy and sign in to continue with your saved cart.')
    }
    window.addEventListener('twiggy-session-expired',expired)
    let cancelled = false
    void (async () => {
      try {
        await Promise.resolve()
        if (cancelled) return
        await reloadSession()
        const initialShare = readShareParam()
        if (initialShare) {
          setShareCode(initialShare)
          setPanel('join')
        }
      } catch (err) {
        setBootError(err instanceof Error ? err.message : 'Unable to connect to Twiggy.')
      }
    })()
    return () => {cancelled=true;window.removeEventListener('twiggy-session-expired',expired)}
  }, [])

  // Subscribe to SSE live order and cart updates (G3 + cross-client MCP sync)
  const authIdentity = session ? (session.profile.email ?? session.profile.name) : ''
  useEffect(() => {
    if (!session) return
    const es = new EventSource('/api/events')
    es.onmessage = event => {
      try {
        const update = JSON.parse(event.data) as Pick<Session, 'cart' | 'orders' | 'profile'>
        for (const o of update.orders) {
          const prev = orderStatuses.current.get(o.order_id)
          if (prev && prev !== o.status) {
            notify('Order #' + o.order_id.slice(0, 8) + ' is now ' + o.status.toLowerCase().replaceAll('_', ' '))
          }
          orderStatuses.current.set(o.order_id, o.status)
        }
        setSession(current => current && current.profile.email===update.profile.email
          ? { ...current, ...update, cart:update.cart.revision>=current.cart.revision?update.cart:current.cart }
          : current)
      } catch {
        // Ignore malformed SSE keepalive frames
      }
    }
    return () => es.close()
  }, [Boolean(session), authIdentity])

  function speak(text: string) {
    if (!sound || !window.speechSynthesis) return
    window.speechSynthesis.cancel()
    const utterance = new SpeechSynthesisUtterance(text.replace(/₹/g, 'rupees '))
    utterance.lang = 'en-IN'
    window.speechSynthesis.speak(utterance)
  }

  async function send(text: string) {
    if (sendingRef.current || busy || !session) return
    sendingRef.current = true
    setBusy(true)
    const draft: Turn = {
      text,
      result: { text: '', kind: 'info' },
      tools: [],
      cart: session.cart,
      time: Date.now(),
    }
    setPending(draft)
    try {
      await sendChat(text, event => {
        if (event.type === 'tool') {
          draft.tools = [...draft.tools, event]
          setPending({ ...draft })
        } else if (event.type === 'delta') {
          draft.result = { ...draft.result, text: draft.result.text + event.text }
          setPending({ ...draft })
        } else if (event.type === 'done') {
          const completed: Turn = {
            text,
            result: event.result,
            tools: draft.tools,
            cart: event.cart,
            time: draft.time,
          }
          setPending(null)
          setSession(current => {
            if (!current) return current
            const orders = event.result.order
              ? [event.result.order, ...current.orders.filter(o => o.order_id !== event.result.order!.order_id)]
              : current.orders
            if (event.result.order) orderStatuses.current.set(event.result.order.order_id, event.result.order.status)
            return {
              ...current,
              cart: event.cart.revision>=current.cart.revision?event.cart:current.cart,
              orders,
              turns: [...current.turns, completed].slice(-30),
            }
          })
          speak(event.result.text)
        }
      })
    } catch (err) {
      setPending(null)
      notify(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      sendingRef.current = false
      setBusy(false)
    }
  }

  async function editCart(dishId: string, quantity: number) {
    if (busy) return
    setBusy(true)
    try {
      const cart = await tool('add_to_cart', { dish_id: dishId, mode: 'set', quantity: Math.max(0, quantity) })
      setSession(current => current ? { ...current, cart } : current)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update cart.')
    } finally { setBusy(false) }
  }

  async function clearCart() {
    if (busy) return
    try {
      const cart = await tool('clear_cart', {})
      setSession(current => current ? { ...current, cart } : current)
      notify('Cart cleared.')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to clear cart.')
    }
  }

  async function resetChat() {
    if (busy) return
    try {
      await api('chat', undefined, 'DELETE')
      setSession(current => current ? { ...current, turns: [] } : current)
      window.scrollTo({top:0})
    } catch { notify('Could not start a new chat. Please retry.') }
  }

  if (bootError) {
    return (
      <div className="loading-screen">
        <p className="error-box">{bootError}</p>
        <button className="primary" onClick={() => window.location.reload()}>Retry</button>
      </div>
    )
  }

  if (!session) {
    return (
      <div className="loading-screen">
        <span className="genie" style={{ width: 64, height: 64 }} />
        <p>Waking up Twiggy Genie…</p>
      </div>
    )
  }

  const activeOrders = session.orders.filter(o => !['DELIVERED', 'CANCELLED'].includes(o.status))
  const latestActive = activeOrders[0]
  const cartItems = count(session.cart)
  const inConversation = session.turns.length > 0 || pending !== null

  return (
    <div className={'shell '+(inConversation?'chatting':'home')}>
      <header className="topbar">
        <div className="topbar-inner">
          <button className="brand" onClick={() => { setPanel(null);window.scrollTo({top:0,behavior:'smooth'}) }}>
            <img src="/mark.svg" alt="" />
            <span>Twiggy</span>
            <span className="brand-badge">Genie</span>
          </button>

          <button className="loc-btn" onClick={() => setPanel('location')} title="Change city or delivery address">
            <MapPin size={17} />
            <span><strong>{session.profile.city}</strong> · {session.profile.address===session.profile.city+' city centre'?'City centre':session.profile.address}</span>
            <ChevronDown size={15}/>
          </button>

          <div className="top-actions">
            {inConversation && (
              <button className="nav-btn" disabled={busy} onClick={resetChat}>
                <RotateCcw size={15} />New chat
              </button>
            )}
            <button className="nav-btn" onClick={() => setPanel('browse')}>
              <Compass size={15} />Browse
            </button>
            <button className="nav-btn" onClick={() => setPanel('join')}>
              <UsersRound size={15} />Group
            </button>
            <button className="nav-btn" onClick={() => setPanel('mcp')}>
              <PlugZap size={15} />MCP
            </button>
            <button className="nav-btn" onClick={() => setPanel('orders')}>
              <PackageCheck size={15} />Orders
              {activeOrders.length > 0 && <span className="badge-count">{activeOrders.length}</span>}
            </button>
            <button className="nav-btn mobile-cart-btn" onClick={() => setPanel('cart')}>
              <ShoppingBag size={15} />Cart
              {cartItems > 0 && <span className="badge-count">{cartItems}</span>}
            </button>
            <button
              className={'nav-btn ' + (!session.profile.email ? 'accent' : '')}
              onClick={() => setPanel(session.profile.email ? 'account' : 'login')}
            >
              <UserRound size={15} />
              {session.profile.email ? session.profile.name.split(' ')[0] : 'Sign in'}
            </button>
          </div>
        </div>
      </header>

      <main className="workspace">
        <section className="main-col">
          {latestActive && (
            <div className="live-banner">
              <div className="live-banner-top">
                <div className="live-banner-info">
                  <span className="pulse-dot" />
                  <div>
                    <strong>{latestActive.cart.restaurant?.name}</strong> ·{' '}
                    <span className="green">{latestActive.status.toLowerCase().replaceAll('_', ' ')}</span>
                    <small className="muted"> · {latestActive.cart.eta_minutes} min ETA</small>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  {['PLACED', 'ACCEPTED'].includes(latestActive.status) && (
                    <button className="quiet" disabled={busy} onClick={() => send('Cancel order ' + latestActive.order_id)}>Cancel</button>
                  )}
                  <button className="pill" onClick={() => setPanel('orders')}>Track live</button>
                </div>
              </div>
              <div className="live-steps">
                {(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const).map((stepName, idx) => {
                  const activeIdx = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'].indexOf(latestActive.status)
                  return (
                    <div key={stepName} className={'live-step ' + (idx <= activeIdx ? 'done' : '')}>
                      <span className="live-bar" />
                      <small>{stepName.toLowerCase().replaceAll('_', ' ')}</small>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {!inConversation ? (
            <Welcome session={session} send={send} open={setPanel} busy={busy} cuisines={cuisines}>
              <Composer
                session={session}
                send={send}
                open={setPanel}
                busy={busy}
                sound={sound}
                setSound={setSound}
                notify={notify}
              />
            </Welcome>
          ) : (
            <>
              <Messages session={session} send={send} open={setPanel} busy={busy} pending={pending} />
              <div className="composer-wrap">
                <Composer
                  session={session}
                  send={send}
                  open={setPanel}
                  busy={busy}
                  sound={sound}
                  setSound={setSound}
                  notify={notify}
                />
              </div>
            </>
          )}
        </section>

        <CartPanel
          session={session}
          send={send}
          open={setPanel}
          busy={busy}
          edit={editCart}
          clear={clearCart}
        />
      </main>

      {panel && (
        <PanelModal
          panel={panel}
          session={session}
          busy={busy}
          shareCode={shareCode}
          close={() => setPanel(null)}
          open={setPanel}
          send={send}
          reload={reloadSession}
          editCart={editCart}
          clearCart={clearCart}
          notify={notify}
        />
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
}
