import { useEffect, useRef, useState } from 'react'
import {
  Check, ChevronLeft, Clock3, Copy, KeyRound, LogOut, MapPin, PlugZap, Search, Share2, ShieldCheck, Star, Trash2, UsersRound, X,
} from 'lucide-react'
import type { Dish, Restaurant } from '../server/contract'
import {
  allergens, amount, api, cities, dietLabels, photos, tool, type Panel, type Session,
} from './api'
import { CartPanel, MenuItem, Tracker } from './Chat'

const landmarks: Record<string, { label: string; address: string; lat: number; lng: number }[]> = {
  Bengaluru: [
    { label: 'City Centre', address: 'Bengaluru city centre', lat: 12.9716, lng: 77.5946 },
    { label: 'Indiranagar', address: '100 Feet Road, Indiranagar', lat: 12.9784, lng: 77.6408 },
    { label: 'Koramangala', address: '80 Feet Road, Koramangala', lat: 12.9352, lng: 77.6245 },
  ],
  Mumbai: [
    { label: 'City Centre', address: 'Mumbai city centre', lat: 19.076, lng: 72.8777 },
    { label: 'Bandra West', address: 'Hill Road, Bandra West', lat: 19.0596, lng: 72.8295 },
    { label: 'Andheri East', address: 'Chakala, Andheri East', lat: 19.1136, lng: 72.8697 },
  ],
  Delhi: [
    { label: 'City Centre', address: 'Delhi city centre', lat: 28.6139, lng: 77.209 },
    { label: 'Connaught Place', address: 'Inner Circle, Connaught Place', lat: 28.6315, lng: 77.2167 },
    { label: 'Hauz Khas', address: 'Aurobindo Marg, Hauz Khas', lat: 28.5494, lng: 77.2001 },
  ],
  Hyderabad: [
    { label: 'City Centre', address: 'Hyderabad city centre', lat: 17.385, lng: 78.4867 },
    { label: 'Jubilee Hills', address: 'Road No. 36, Jubilee Hills', lat: 17.4326, lng: 78.4071 },
    { label: 'Madhapur', address: 'HITEC City Main Road, Madhapur', lat: 17.4483, lng: 78.3915 },
  ],
  Pune: [
    { label: 'City Centre', address: 'Pune city centre', lat: 18.5204, lng: 73.8567 },
    { label: 'Koregaon Park', address: 'Lane 7, Koregaon Park', lat: 18.5362, lng: 73.894 },
    { label: 'Kothrud', address: 'Paud Road, Kothrud', lat: 18.5074, lng: 73.8077 },
  ],
  Chennai: [
    { label: 'City Centre', address: 'Chennai city centre', lat: 13.0827, lng: 80.2707 },
    { label: 'Adyar', address: 'LB Road, Adyar', lat: 13.0012, lng: 80.2565 },
    { label: 'T. Nagar', address: 'Usman Road, T. Nagar', lat: 13.0418, lng: 80.2341 },
  ],
}

const allergenLabel = (key: string) => key.replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase())
const diets = ['veg', 'jain', 'eggetarian', 'nonveg'] as const

type PanelProps = {
  panel: Panel
  session: Session
  busy: boolean
  shareCode: string
  close: () => void
  open: (p: Panel) => void
  send: (text: string) => void
  reload: () => Promise<void>
  editCart: (id: string, qty: number) => Promise<void>
  clearCart: () => Promise<void>
  notify: (msg: string) => void
}

export function PanelModal(props: PanelProps) {
  const { panel, close } = props
  const card=useRef<HTMLDivElement>(null)
  const body=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const element=card.current
    if(!element) return
    const previous=document.activeElement as HTMLElement|null
    if(body.current) body.current.scrollTop=0
    element.focus({preventScroll:true})
    const trap=(e:KeyboardEvent)=>{
      if(e.key!=='Tab') return
      const controls=Array.from(element.querySelectorAll<HTMLElement>('button:enabled,input:enabled,select:enabled,a[href],summary'))
      const first=controls[0],last=controls.at(-1)
      if(e.shiftKey&&(document.activeElement===first||document.activeElement===element)){e.preventDefault();last?.focus()}
      if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus()}
    }
    element.addEventListener('keydown',trap)
    return ()=>{element.removeEventListener('keydown',trap);previous?.focus({preventScroll:true})}
  },[panel])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  const titles: Record<Panel, string> = {
    login: 'Sign in to Twiggy',
    signup: 'Create your Twiggy account',
    account: 'Your account',
    settings: 'Food preferences & budget',
    location: 'Delivery location',
    orders: 'Your orders',
    browse: 'Explore restaurants',
    share: 'Group order link',
    join: 'Join a group order',
    cart: 'Your cart',
    mcp: 'Connect any AI via MCP',
  }

  return (
    <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) close() }}>
      <div ref={card} tabIndex={-1} className="modal-card" role="dialog" aria-modal="true" aria-label={titles[panel]}>
        <div className="modal-head">
          <h2>{titles[panel]}</h2>
          <button className="round" aria-label="Close panel" onClick={close}><X size={18} /></button>
        </div>
        <div ref={body} className="modal-body">
          {panel === 'login' && <LoginPanel {...props} />}
          {panel === 'signup' && <SignupPanel {...props} />}
          {panel === 'account' && <AccountPanel {...props} />}
          {panel === 'settings' && <SettingsPanel {...props} />}
          {panel === 'location' && <LocationPanel {...props} />}
          {panel === 'orders' && <OrdersPanel {...props} />}
          {panel === 'browse' && <BrowsePanel {...props} />}
          {panel === 'share' && <SharePanel {...props} />}
          {panel === 'join' && <JoinPanel {...props} />}
          {panel === 'mcp' && <McpPanel {...props} />}
          {panel === 'cart' && (
            <CartPanel
              session={props.session}
              send={text => { close(); props.send(text) }}
              busy={props.busy}
              open={props.open}
              edit={props.editCart}
              clear={props.clearCart}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function LoginPanel({ open, close, reload, notify }: PanelProps) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(''); setSaving(true)
    try {
      await api('login', { email, password })
      await reload()
      notify('Signed in.')
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="form-grid" onSubmit={submit}>
      {error && <div className="error-box">{error}</div>}
      <div className="field">
        <label htmlFor="login-email">Email</label>
        <input id="login-email" type="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="aarav@example.com" />
      </div>
      <div className="field">
        <label htmlFor="login-pass">Password</label>
        <input id="login-pass" type="password" required minLength={8} value={password} onChange={e => setPassword(e.target.value)} placeholder="At least 8 characters" />
      </div>
      <button className="primary wide" disabled={saving} type="submit">{saving ? 'Signing in…' : 'Sign in'}</button>
      <div className="between">
        <span className="muted">New to Twiggy?</span>
        <button type="button" className="pill" onClick={() => open('signup')}>Create account</button>
      </div>
    </form>
  )
}

function SignupPanel({ session, open, close, reload, notify }: PanelProps) {
  const { profile } = session
  const [name, setName] = useState(profile.name === 'Guest' ? '' : profile.name)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [city, setCity] = useState(profile.city)
  const [address, setAddress] = useState(profile.address)
  const [diet, setDiet] = useState(profile.diet)
  const [selectedAllergens, setSelectedAllergens] = useState<string[]>(profile.allergens)
  const [budget, setBudget] = useState(String(profile.budget))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const toggleAllergen = (item: string) =>
    setSelectedAllergens(prev => prev.includes(item) ? prev.filter(a => a !== item) : [...prev, item])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(''); setSaving(true)
    try {
      await api('signup', {
        name: name.trim() || 'Guest',
        email,
        password,
        city,
        address: address.trim() || city + ' city centre',
        diet,
        allergens: selectedAllergens,
        budget: budget.trim() ? Math.max(0, Math.round(Number(budget))) : 500,
        ...(city===profile.city&&address===profile.address?{lat:profile.lat,lng:profile.lng}:{}),
      })
      await reload()
      notify('Account created and signed in.')
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign up.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="form-grid" onSubmit={submit}>
      {error && <div className="error-box">{error}</div>}
      <div className="field-row">
        <div className="field">
          <label htmlFor="su-name">Name</label>
          <input id="su-name" required value={name} onChange={e => setName(e.target.value)} placeholder="Aarav" />
        </div>
        <div className="field">
          <label htmlFor="su-city">City</label>
          <select id="su-city" value={city} onChange={e => { setCity(e.target.value); setAddress(e.target.value + ' city centre') }}>
            {cities.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor="su-addr">Delivery address</label>
        <input id="su-addr" required value={address} onChange={e => setAddress(e.target.value)} />
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor="su-email">Email</label>
          <input id="su-email" type="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="aarav@example.com" />
        </div>
        <div className="field">
          <label htmlFor="su-pass">Password</label>
          <input id="su-pass" type="password" required minLength={8} value={password} onChange={e => setPassword(e.target.value)} placeholder="Min 8 chars" />
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label>Diet</label>
          <div className="chip-group">
            {diets.map(d => (
              <button type="button" key={d} className={'chip ' + (diet === d ? 'selected' : '')} onClick={() => setDiet(d)}>
                <span className={'diet-dot ' + d} />{dietLabels[d]}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label htmlFor="su-budget">Default budget (₹)</label>
          <input id="su-budget" type="number" min={0} max={1000000} value={budget} onChange={e => setBudget(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label>Allergens to block</label>
        <div className="chip-group">
          {allergens.map(a => (
            <button type="button" key={a} className={'chip ' + (selectedAllergens.includes(a) ? 'selected' : '')} onClick={() => toggleAllergen(a)}>
              {selectedAllergens.includes(a) && <Check size={14} />}
              {allergenLabel(a)}
            </button>
          ))}
        </div>
      </div>
      <button className="primary wide" disabled={saving} type="submit">{saving ? 'Creating account…' : 'Create account'}</button>
      <div className="between">
        <span className="muted">Already have an account?</span>
        <button type="button" className="pill" onClick={() => open('login')}>Sign in</button>
      </div>
    </form>
  )
}

function AccountPanel({ session, open, close, reload, notify }: PanelProps) {
  const { profile } = session
  const [saving, setSaving] = useState(false)

  async function signOut() {
    setSaving(true)
    try {
      await api('logout', {})
      await reload()
      notify('Signed out. Started a fresh guest session.')
      close()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="list-stack">
      <div className="info-box">
        <strong>{profile.name}</strong>
        <div className="muted">{profile.email ? profile.email : 'Guest session (sign in to persist across devices)'}</div>
        <div className="muted" style={{ marginTop: 6 }}>
          {dietLabels[profile.diet]} · Budget {amount(profile.budget)} · {profile.city}
          {profile.allergens.length > 0 ? ' · Avoids ' + profile.allergens.map(allergenLabel).join(', ') : ''}
        </div>
      </div>
      <div className="field-row">
        <button className="pill" onClick={() => open('settings')}>Edit preferences</button>
        <button className="pill" onClick={() => open('location')}>Change location</button>
      </div>
      <div className="field-row">
        <button className="pill" onClick={() => open('orders')}>Order history</button>
        <button className="pill" onClick={() => open('join')}>Join group link</button>
      </div>
      {profile.email ? (
        <button className="pill" disabled={saving} onClick={signOut}>
          <LogOut size={16} />{saving ? 'Signing out…' : 'Sign out'}
        </button>
      ) : (
        <div className="field-row">
          <button className="primary" onClick={() => open('login')}>Sign in</button>
          <button className="pill" onClick={() => open('signup')}>Create account</button>
        </div>
      )}
    </div>
  )
}

function SettingsPanel({ session, close, reload, notify }: PanelProps) {
  const { profile } = session
  const [name, setName] = useState(profile.name)
  const [diet, setDiet] = useState(profile.diet)
  const [selected, setSelected] = useState<string[]>(profile.allergens)
  const [budget, setBudget] = useState(String(profile.budget))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const toggle = (item: string) =>
    setSelected(prev => prev.includes(item) ? prev.filter(a => a !== item) : [...prev, item])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setError(''); setSaving(true)
    try {
      await api('profile', {
        name: name.trim() || 'Guest',
        diet,
        allergens: selected,
        budget: Math.max(0, Math.round(Number(budget) || 0)),
      }, 'PATCH')
      await reload()
      notify('Food preferences saved. Cart re-checked for safety.')
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save preferences.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="form-grid" onSubmit={save}>
      {error && <div className="error-box">{error}</div>}
      <div className="field-row">
        <div className="field">
          <label htmlFor="pref-name">Your name</label>
          <input id="pref-name" required value={name} onChange={e => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="pref-budget">Default budget (₹)</label>
          <input id="pref-budget" type="number" min={0} max={1000000} required value={budget} onChange={e => setBudget(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label>Dietary preference</label>
        <div className="chip-group">
          {diets.map(d => (
            <button type="button" key={d} className={'chip ' + (diet === d ? 'selected' : '')} onClick={() => setDiet(d)}>
              <span className={'diet-dot ' + d} />{dietLabels[d]}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label>Allergens to block</label>
        <div className="chip-group">
          {allergens.map(a => (
            <button type="button" key={a} className={'chip ' + (selected.includes(a) ? 'selected' : '')} onClick={() => toggle(a)}>
              {selected.includes(a) && <Check size={14} />}
              {allergenLabel(a)}
            </button>
          ))}
        </div>
      </div>
      <small className="muted">Genie checks the allergens listed on the menu. The catalogue doesn’t cover other ingredients or cross-contact.</small>
      <button className="primary wide" disabled={saving} type="submit">{saving ? 'Saving…' : 'Save preferences'}</button>
    </form>
  )
}

function LocationPanel({ session, close, reload, notify }: PanelProps) {
  const { profile } = session
  const [city, setCity] = useState(profile.city)
  const [address, setAddress] = useState(profile.address)
  const [coords, setCoords] = useState<{ lat?: number; lng?: number }>({ lat: profile.lat, lng: profile.lng })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  function switchCity(nextCity: string) {
    setCity(nextCity)
    const first = landmarks[nextCity]?.[0]
    setAddress(first?.address ?? nextCity + ' city centre')
    setCoords(first ? { lat: first.lat, lng: first.lng } : {})
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setError(''); setSaving(true)
    try {
      await api('profile', {
        city,
        address: address.trim() || city + ' city centre',
        ...(coords.lat !== undefined && coords.lng !== undefined ? coords : {}),
      }, 'PATCH')
      await reload()
      notify('Delivery location updated to ' + city + '.')
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update location.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="form-grid" onSubmit={save}>
      {error && <div className="error-box">{error}</div>}
      <div className="field">
        <label>City (6 supported cities)</label>
        <div className="chip-group">
          {cities.map(c => (
            <button type="button" key={c} className={'chip ' + (city === c ? 'selected' : '')} onClick={() => switchCity(c)}>
              <MapPin size={14} />{c}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label>Choose the nearest neighbourhood for delivery estimates</label>
        <div className="chip-group">
          {(landmarks[city] ?? []).map(spot => (
            <button
              type="button"
              key={spot.label}
              className={'chip ' + (coords.lat===spot.lat&&coords.lng===spot.lng||coords.lat===undefined&&spot.label==='City Centre' ? 'selected' : '')}
              onClick={() => { setAddress(spot.address); setCoords({ lat: spot.lat, lng: spot.lng }) }}
            >
              {spot.label}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label htmlFor="loc-addr">Delivery address</label>
        <input id="loc-addr" required value={address} onChange={e => setAddress(e.target.value)} />
      </div>
      {city!==profile.city&&session.cart.items.length>0&&<div className="warning">Changing the city will clear items that can’t be delivered there.</div>}
      <button className="primary wide" disabled={saving} type="submit">{saving ? 'Updating…' : 'Update delivery location'}</button>
    </form>
  )
}

function OrdersPanel({ session, send, busy, close }: PanelProps) {
  return (
    <div className="list-stack">
      {session.orders.length === 0 ? (
        <div className="info-box">You have not placed any orders yet. Ask Genie for a recommendation or explore restaurants to start one!</div>
      ) : (
        session.orders.map(order => (
          <Tracker
            key={order.order_id}
            order={order}
            busy={busy}
            send={text => { close(); send(text) }}
          />
        ))
      )}
    </div>
  )
}

type BrowseAvailability = {
  localCuisines: { cuisine: string; count: number }[]
  otherCuisines: { cuisine: string; cities: { city: string; count: number }[]; closedHere: number }[]
  closedHere: string[]
  matchingCities: { city: string; count: number; cuisines: string[] }[]
}

function BrowsePanel({ session, reload, notify, busy }: PanelProps) {
  const [query, setQuery] = useState('')
  const [cuisine, setCuisine] = useState('')
  const [maxPrice, setMaxPrice] = useState('')
  const [maxEta, setMaxEta] = useState('')
  const [rating, setRating] = useState('')
  const [vegOnly, setVegOnly] = useState(false)
  const [filtered, setFiltered] = useState<Set<string>|null>(null)
  const [showAll, setShowAll] = useState(false)
  const [adding, setAdding] = useState(false)
  const [availability, setAvailability] = useState<BrowseAvailability>({
    localCuisines: [], otherCuisines: [], closedHere: [], matchingCities: [],
  })
  const requestNumber=useRef(0)
  const pendingSwitch=useRef<{ query?: string; cuisine?: string; maxPrice?: string; maxEta?: string; rating?: string; vegOnly?: boolean } | null>(null)
  const content=useRef<HTMLDivElement>(null)
  const goToTop=()=>content.current?.closest('.modal-body')?.scrollTo({top:0})
  const [restaurants, setRestaurants] = useState<Restaurant[]>([])
  const [selected, setSelected] = useState<{ restaurant: Restaurant; dishes: Dish[] } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [conflictDish, setConflictDish] = useState<{id:string;revision:number} | null>(null)

  async function loadRestaurants(
    overrides?: { query?: string; cuisine?: string; maxPrice?: string; maxEta?: string; rating?:string; vegOnly?:boolean },
  ) {
    const request=++requestNumber.current
    const q = (overrides?.query ?? query).trim()
    const c = overrides?.cuisine ?? cuisine
    const p = overrides?.maxPrice ?? maxPrice
    const eta = overrides?.maxEta ?? maxEta
    const minRating=overrides?.rating??rating
    const vegetarian=overrides?.vegOnly??vegOnly
    const parsedPrice = p.trim() && Number.isFinite(Number(p)) && Number(p) >= 0 ? Math.floor(Number(p)) : undefined
    const parsedEta = eta.trim() && Number.isFinite(Number(eta)) && Number(eta) >= 0 ? Math.floor(Number(eta)) : undefined
    setLoading(true); setError(''); setSelected(null)
    try {
      const filterMeta = {
        ...(q ? { query: q } : {}),
        ...(c ? { cuisine: c } : {}),
        ...(parsedPrice !== undefined ? { max_price: parsedPrice } : {}),
        ...(minRating ? { min_rating: Number(minRating) } : {}),
        ...(vegetarian ? { veg: true } : {}),
      }
      const [res, avail] = await Promise.all([
        tool('search_restaurants', {
          ...filterMeta,
          ...(parsedEta !== undefined ? { max_eta_minutes: parsedEta } : {}),
          limit: 500,
        }),
        api<BrowseAvailability>('browse/availability', filterMeta),
      ])
      if(request!==requestNumber.current) return
      setFiltered(q||p||eta||vegetarian?new Set(res.dishes.map(d=>d.id)):null)
      setRestaurants(res.restaurants)
      setAvailability(avail)
    } catch (err) {
      if(request===requestNumber.current) {
        setRestaurants([])
        setError(err instanceof Error ? err.message : 'Unable to load restaurants.')
      }
    } finally {
      if(request===requestNumber.current) setLoading(false)
    }
  }

  useEffect(() => {
    const preserved = pendingSwitch.current
    if (preserved) {
      pendingSwitch.current = null
      void loadRestaurants(preserved)
      return
    }
    setQuery(''); setCuisine(''); setMaxPrice(''); setMaxEta(''); setRating(''); setVegOnly(false)
    void loadRestaurants({ query: '', cuisine: '', maxPrice: '', maxEta: '', rating: '', vegOnly: false })
  }, [session.profile.city, session.profile.diet, session.profile.allergens.join(',')])

  async function switchCity(nextCity: string) {
    const spot = landmarks[nextCity]?.[0]
    pendingSwitch.current = { query, cuisine, maxPrice, maxEta, rating, vegOnly }
    setLoading(true)
    setError('')
    try {
      await api('profile', {
        city: nextCity,
        address: spot?.address ?? nextCity + ' city centre',
        ...(spot ? { lat: spot.lat, lng: spot.lng } : {}),
      }, 'PATCH')
      await reload()
      notify('Delivery city switched to ' + nextCity + '.')
    } catch (err) {
      pendingSwitch.current = null
      setError(err instanceof Error ? err.message : 'Unable to switch city.')
      setLoading(false)
    }
  }

  async function openMenu(restaurantId: string) {
    setLoading(true); setError(''); setConflictDish(null)
    try {
      const menu = await tool('get_menu', { restaurant_id: restaurantId, safe_only: false })
      setShowAll(false)
      setSelected(menu)
      goToTop()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load menu.')
    } finally {
      setLoading(false)
    }
  }

  async function addDish(dishId: string, clearFirst = false) {
    if(adding||busy) return
    setAdding(true)
    setError(''); setConflictDish(null)
    try {
      if (clearFirst) await api('cart/switch',{dish_id:dishId,revision:conflictDish?.revision})
      else await tool('add_to_cart', { dish_id: dishId, quantity: 1 })
      await reload()
      notify('Added item to cart.')
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not add dish.'
      setError(msg)
      goToTop()
      if (/another restaurant/i.test(msg)) setConflictDish({id:dishId,revision:session.cart.revision})
    } finally {setAdding(false)}
  }

  if (selected) {
    const matches=filtered?selected.dishes.filter(d=>filtered.has(d.id)):selected.dishes
    return (
      <div className="list-stack" ref={content}>
        <div className="between">
          <button className="pill" onClick={() => { goToTop();setSelected(null); setError(''); setConflictDish(null) }}>
            <ChevronLeft size={16} />All restaurants
          </button>
          <span className="muted">{selected.restaurant.distance_km} km · {selected.restaurant.open_hours}</span>
        </div>
        <div className="info-box">
          <strong>{selected.restaurant.name}</strong> · {selected.restaurant.cuisine} · ★ {selected.restaurant.rating}
          {!selected.restaurant.is_open && <span className="red"> · Currently closed</span>}
        </div>
        {error && (
          <div className="error-box">
            {error}
            {conflictDish && (
              <div style={{ marginTop: 8 }}>
                <button className="primary" onClick={() => addDish(conflictDish.id, true)}>Clear cart &amp; add this dish</button>
              </div>
            )}
          </div>
        )}
        {matches.length<selected.dishes.length&&<div className="between">
          <small>{showAll?'Full menu':matches.length+' matching dishes'}</small>
          <button className="pill" onClick={()=>setShowAll(!showAll)}>{showAll?'Show matches':'Full menu'}</button>
        </div>}
        {(showAll?selected.dishes:matches).map(dish => (
          <div key={dish.id} className={!dish.compatible ? 'menu-conflict' : ''}>
            <MenuItem
              dish={dish}
              disabled={adding || busy || !selected.restaurant.is_open || !dish.compatible}
              label={dish.compatible ? 'Add' : 'Blocked'}
              onAdd={() => addDish(dish.id)}
            />
            {!dish.compatible && dish.conflicts?.length ? (
              <span className="conflict-tag">Doesn’t match your profile · {dish.conflicts.join(', ').replaceAll('_',' ')}</span>
            ) : null}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="list-stack" ref={content}>
      <form className="form-grid" onSubmit={e => { e.preventDefault(); void loadRestaurants() }}>
        <div className="copy-row">
          <input
            value={query}
            aria-label="Search restaurants and dishes"
            onChange={e => setQuery(e.target.value)}
            placeholder={'Search dish, restaurant, or cuisine in ' + session.profile.city + '…'}
          />
          <button className="primary" type="submit"><Search size={16} />Filter</button>
        </div>
        <div className="browse-fields">
          <div className="field">
            <label htmlFor="br-price">Max price (₹)</label>
            <input id="br-price" type="number" min={1} value={maxPrice} onChange={e => setMaxPrice(e.target.value)} placeholder="e.g. 300" />
          </div>
          <div className="field">
            <label htmlFor="br-eta">Max ETA (min)</label>
            <input id="br-eta" type="number" min={1} value={maxEta} onChange={e => setMaxEta(e.target.value)} placeholder="e.g. 30" />
          </div>
          <div className="field">
            <label htmlFor="br-rating">Rating</label>
            <select id="br-rating" value={rating} onChange={e=>{setRating(e.target.value);void loadRestaurants({rating:e.target.value})}}>
              <option value="">Any</option>
              {['3.5','4','4.5'].map(n=><option key={n} value={n}>{n} ★ +</option>)}
            </select>
          </div>
        </div>
        <div className="chip-group">
          {['nonveg','eggetarian'].includes(session.profile.diet)&&<button type="button"
            className={'chip '+(vegOnly?'selected':'')} aria-pressed={vegOnly}
            onClick={()=>{setVegOnly(!vegOnly);void loadRestaurants({vegOnly:!vegOnly})}}><span className="diet-dot veg"/>Veg only</button>}
          <button type="button" className={'chip ' + (!cuisine ? 'selected' : '')} onClick={() => { setCuisine(''); void loadRestaurants({ cuisine: '' }) }}>
            All cuisines{availability.localCuisines.length ? ' · ' + availability.localCuisines.reduce((sum, x) => sum + x.count, 0) : ''}
          </button>
          {availability.localCuisines.map(item => (
            <button type="button" key={item.cuisine} className={'chip ' + (cuisine === item.cuisine ? 'selected' : '')} onClick={() => { setCuisine(item.cuisine); void loadRestaurants({ cuisine: item.cuisine }) }}>
              {item.cuisine} · {item.count}
            </button>
          ))}
        </div>
        {availability.otherCuisines.length > 0 && (
          <div className="other-cuisines">
            <small className="muted">In other Twiggy cities:</small>
            <div className="chip-group">
              {availability.otherCuisines.map(item => (
                <button
                  type="button"
                  key={item.cuisine}
                  className={'chip other-city ' + (cuisine === item.cuisine ? 'selected' : '')}
                  title={item.cities.length ? item.cuisine + ' is available in ' + item.cities.map(x => x.city).join(', ') : item.cuisine + ' is currently closed in ' + session.profile.city}
                  onClick={() => { setCuisine(item.cuisine); void loadRestaurants({ cuisine: item.cuisine }) }}
                >
                  {item.cuisine}{item.cities.length ? ' · ' + item.cities.map(x => x.city).join('/') : ' · closed'}
                </button>
              ))}
            </div>
          </div>
        )}
      </form>
      {error && <div className="error-box">{error}</div>}
      {loading ? (
        <div className="info-box">Searching safe open kitchens in {session.profile.city}…</div>
      ) : restaurants.length === 0 ? (
        <div className="info-box">
          <div>
            {availability.closedHere.length > 0
              ? `Currently closed in ${session.profile.city}: ${availability.closedHere.join(', ')}.`
              : cuisine && !availability.localCuisines.some(x => x.cuisine === cuisine)
                ? `${cuisine} has no open ${session.profile.diet} kitchens in ${session.profile.city} right now.`
                : `No open restaurants matched those filters and your safety profile in ${session.profile.city}.`}
          </div>
          {availability.matchingCities.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <small className="muted" style={{ display: 'block', marginBottom: 6 }}>
                Open matches in other cities — click to switch city and view menus:
              </small>
              <div className="chip-group">
                {availability.matchingCities.map(hit => (
                  <button type="button" key={hit.city} className="pill" onClick={() => switchCity(hit.city)}>
                    Switch to {hit.city} · {hit.count}
                  </button>
                ))}
              </div>
            </div>
          )}
          {(query || cuisine || maxPrice || maxEta || rating || vegOnly) && (
            <div style={{ marginTop: 10 }}>
              <button
                type="button"
                className="pill"
                onClick={() => {
                  setQuery(''); setCuisine(''); setMaxPrice(''); setMaxEta('')
                  setRating(''); setVegOnly(false)
                  void loadRestaurants({ query: '', cuisine: '', maxPrice: '', maxEta: '', rating:'',vegOnly:false })
                }}
              >
                Reset filters
              </button>
            </div>
          )}
        </div>
      ) : (
        restaurants.map(r => (
          <button key={r.id} className="restaurant-row" onClick={() => openMenu(r.id)}>
            <span className={'photo restaurant-photo '+photos[r.cuisine]} aria-hidden/>
            <div>
              <strong>{r.name}</strong>
              <small>{r.cuisine} · {r.distance_km} km · {r.open_hours}</small>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div><Star size={13} fill="currentColor" style={{ verticalAlign: 'middle' }} /> <strong>{r.rating}</strong></div>
              <small><Clock3 size={12} style={{ verticalAlign: 'middle' }} /> {r.eta_minutes ?? r.travel_minutes} min · from {amount(r.min_price ?? 0)}</small>
            </div>
          </button>
        ))
      )}
    </div>
  )
}

function SharePanel({ session, open, close, notify }: PanelProps) {
  const [share, setShare] = useState<{ share_id: string; expires_at: string } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function createLink() {
    setLoading(true); setError('')
    try {
      const data = await api<{ share_id: string; expires_at: string }>('groups', {})
      setShare(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create share link.')
    } finally {
      setLoading(false)
    }
  }

  async function revokeLink() {
    setLoading(true); setError('')
    try {
      await api('groups', {}, 'DELETE')
      setShare(null)
      notify('Group share link revoked.')
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke link.')
    } finally {
      setLoading(false)
    }
  }

  const shareUrl = share ? window.location.origin + '/?share=' + share.share_id : ''

  async function copyUrl() {
    if (!shareUrl) return
    try {
      await navigator.clipboard.writeText(shareUrl)
      notify('Group link copied to clipboard.')
    } catch {notify('Select the link and copy it manually.')}
  }

  return (
    <div className="list-stack">
      <div className="info-box">
        Friends using your link can view <strong>{session.cart.restaurant?.name}</strong> dishes safe for <em>both</em> your profile and theirs, and append items directly to your cart. Your address and budget stay private.
      </div>
      {error && <div className="error-box">{error}</div>}
      {!share ? (<>
        <button className="primary wide" disabled={loading || !session.cart.items.length} onClick={createLink}>
          <Share2 size={16} />{loading ? 'Creating link…' : 'Generate group order link'}
        </button>
        <small className="muted">A new link replaces any existing invitation and expires in two hours.</small>
        <button className="quiet" disabled={loading} onClick={revokeLink}>Revoke existing invitation</button>
      </>) : (
        <>
          <div className="copy-row">
            <input readOnly value={shareUrl} aria-label="Group share URL" onFocus={e => e.currentTarget.select()} />
            <button className="primary" onClick={copyUrl}><Copy size={15} />Copy</button>
          </div>
          <small className="muted">Expires {new Date(share.expires_at).toLocaleTimeString('en-IN', { timeStyle: 'short' })}</small>
          <div className="field-row">
            <button className="pill" onClick={() => { window.history.replaceState(null, '', '/?share=' + share.share_id); open('join') }}>
              <UsersRound size={15} />Preview friend view
            </button>
            <button className="pill" disabled={loading} onClick={revokeLink}>
              <Trash2 size={15} />Revoke link
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function JoinPanel({ shareCode, close, reload, notify, session, open }: PanelProps) {
  const initialCode = new URLSearchParams(window.location.search).get('share') || shareCode
  const [inputCode, setInputCode] = useState(initialCode)
  const [menu, setMenu] = useState<{ restaurant: Restaurant; dishes: Dish[]; expires_at: string; is_host: boolean } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  function extractId(raw: string) {
    const trimmed = raw.trim()
    const match = trimmed.match(/[?&]share=([^&]+)/) || trimmed.match(/\/join\/([^/?#]+)/)
    return match ? match[1] : trimmed
  }

  async function loadShare(rawId = inputCode) {
    const id = extractId(rawId)
    if (!/^[a-zA-Z0-9_-]{43}$/.test(id)) {
      setMenu(null);setError('Paste the whole invite link or the 43-character code.')
      return
    }
    setLoading(true); setError('')
    try {
      const data = await api<{ restaurant: Restaurant; dishes: Dish[]; expires_at: string; is_host: boolean }>('groups/' + encodeURIComponent(id))
      setMenu(data)
      setInputCode(id)
    } catch (err) {
      setMenu(null)
      setError(err instanceof Error ? err.message : 'Unable to load group order.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (initialCode) void loadShare(initialCode)
  }, [initialCode])

  async function addGroupDish(dishId: string) {
    const id = extractId(inputCode)
    if(loading) return
    setLoading(true)
    setError('')
    try {
      await api('groups/' + encodeURIComponent(id), { dish_id: dishId, quantity: 1 })
      await reload()
      notify('Added dish to the host’s group cart!')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add dish.')
    } finally {setLoading(false)}
  }

  return (
    <div className="list-stack">
      <form className="copy-row" onSubmit={e => { e.preventDefault(); void loadShare() }}>
        <input aria-label="Group invite link or code" value={inputCode} onChange={e => {setInputCode(e.target.value);setMenu(null)}} placeholder="Paste group invite link or share code…" />
        <button className="primary" disabled={loading || !inputCode.trim()} type="submit">{loading ? 'Loading…' : 'Open'}</button>
      </form>
      {error && <div className="error-box">{error}</div>}
      {menu && (
        <>
          <div className="info-box">
            <strong>{menu.restaurant.name}</strong> · {menu.restaurant.city} · {menu.restaurant.cuisine}
            <div className="muted">
              Showing {menu.dishes.length} dishes safe for both the host and your profile.
              {menu.is_host ? ' (Viewing your own share link)' : ''}
            </div>
          </div>
          {menu.dishes.length === 0 ? (
            <div className="info-box">No dishes on this menu satisfy both profiles’ diet and allergen rules.</div>
          ) : (
            menu.dishes.map(dish => (
              <MenuItem key={dish.id} dish={dish} disabled={loading} onAdd={() => addGroupDish(dish.id)} label="Add to group" />
            ))
          )}
          <button className="pill" onClick={close}>Done</button>
        </>
      )}
    </div>
  )
}

function McpPanel({ session, notify }: PanelProps) {
  const { profile } = session
  const [token, setToken] = useState('')
  const [clientTab, setClientTab] = useState<'cursor' | 'claude' | 'inspector' | 'curl'>('cursor')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const endpoint = window.location.origin + '/mcp'
  const tokenApi = window.location.origin + '/api/eval/token'

  async function generateToken() {
    setLoading(true); setError('')
    try {
      const res = await api<{ token: string }>('mcp/token', {})
      setToken(res.token)
      notify('Your new token connects to this cart for 24 hours.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate token.')
    } finally {
      setLoading(false)
    }
  }

  const displayToken = token || '<YOUR_BEARER_TOKEN>'
  async function revokeToken() {
    setLoading(true)
    setError('')
    try {
      await api('mcp/token', undefined, 'DELETE')
      setToken('')
      notify('MCP access revoked.')
    } catch {
      setError('Could not revoke the token. Please retry.')
    } finally {
      setLoading(false)
    }
  }
  const snippets: Record<typeof clientTab, string> = {
    cursor: JSON.stringify({
      mcpServers: {
        'twiggy-genie': {
          url: endpoint,
          headers: { Authorization: 'Bearer ' + displayToken },
        },
      },
    }, null, 2),
    claude: JSON.stringify({
      mcpServers: {
        'twiggy-genie': {
          command: 'npx',
          args: ['-y', 'mcp-remote', endpoint, '--header', 'Authorization: Bearer ' + displayToken],
        },
      },
    }, null, 2),
    inspector: [
      'Transport Type: Streamable HTTP',
      'URL:            ' + endpoint,
      'Header Name:    Authorization',
      'Header Value:   Bearer ' + displayToken,
    ].join('\n'),
    curl: [
      'curl -s -X POST ' + tokenApi + ' \\',
      '  -H "Content-Type: application/json" \\',
      '  -d \'' + JSON.stringify({ diet: profile.diet, allergens: profile.allergens, city: profile.city, budget: profile.budget }) + '\'',
    ].join('\n'),
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      notify(label + ' copied.')
    } catch {
      notify('Clipboard unavailable. Select the text and copy it manually.')
    }
  }

  return (
    <div className="list-stack">
      <div className="info-box">
        <div className="between">
          <strong><PlugZap size={15} style={{ verticalAlign: 'text-bottom' }} /> Remote Streamable HTTP MCP</strong>
          <span className="muted">{profile.city} · {dietLabels[profile.diet]}</span>
        </div>
        <div className="muted" style={{ marginTop: 4 }}>
          Connect a trusted assistant to your live cart. It can view your delivery details, edit the cart and place or cancel orders.
        </div>
      </div>

      <div className="field">
        <label>MCP Endpoint</label>
        <div className="copy-row">
          <input readOnly value={endpoint} aria-label="MCP endpoint URL" onFocus={e => e.currentTarget.select()} />
          <button className="pill" onClick={() => copyText(endpoint, 'Endpoint URL')}><Copy size={15} />Copy</button>
        </div>
      </div>

      <div className="field">
        <label>MCP access for this account · {amount(profile.budget)} budget</label>
        <small className="muted">Keep this token private. It expires after 24 hours, when you sign out or when you generate a new one.</small>
        {error && <div className="error-box">{error}</div>}
        {!token ? (
          <button className="primary wide" disabled={loading} onClick={generateToken}>
            <KeyRound size={16} />{loading ? 'Creating token…' : 'Generate fresh MCP bearer token'}
          </button>
        ) : (
          <div className="copy-row">
            <input readOnly value={token} aria-label="Generated MCP bearer token" onFocus={e => e.currentTarget.select()} />
            <button className="primary" onClick={() => copyText(token, 'Bearer token')}><Copy size={15} />Copy</button>
            <button className="pill" disabled={loading} onClick={generateToken}>New</button>
          </div>
        )}
          <button className="quiet" disabled={loading} onClick={revokeToken}>Revoke current MCP token</button>
      </div>

      <div className="field">
        <label>Client configuration</label>
        <div className="chip-group">
          {([
            ['cursor', 'Cursor'],
            ['claude', 'Claude Desktop'],
            ['inspector', 'MCP Inspector'],
            ['curl', 'Separate test user (curl)'],
          ] as const).map(([key, label]) => (
            <button key={key} type="button" className={'chip ' + (clientTab === key ? 'selected' : '')} onClick={() => setClientTab(key)}>
              {label}
            </button>
          ))}
        </div>
        <pre className="code-block">{snippets[clientTab]}</pre>
        <div className="between">
          <small className="muted"><ShieldCheck size={14} style={{ verticalAlign: 'text-bottom' }} /> Allergen, diet, closure, injection &amp; ₹2,000 confirmation checks run in server code.</small>
          <button className="pill" onClick={() => copyText(snippets[clientTab], 'Config snippet')}><Copy size={14} />Copy config</button>
        </div>
      </div>

      <div className="info-box">
        <strong>9 MCP Tools Exposed</strong>
        <div className="trace-pills" style={{ marginTop: 8 }}>
          {['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'clear_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'].map(t => (
            <code key={t} className="ok">{t}</code>
          ))}
        </div>
      </div>
    </div>
  )
}
