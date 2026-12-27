import type { AgentContext, AgentResult, Cart, Dish, Preview, Search } from './contract.js'
import { foodTerms, matches, normalize, parse, ranked, timeOfDay } from './planner.js'
import type { Limits, Wish } from './planner.js'
import { interpret, answerQuestion } from './interpret.js'
import { estimateNutrition, formatCartNutrition, formatDishNutrition } from './nutrition.js'

type Memory = {
  confirmation?: string
  cancellation?: string
  offers?: { ids: string[]; quantity: number; replace?: string }
  cheaper?: { revision: number; replace: string; quantity: number }
  quantity?: number
  refresh?: boolean
  limits?: Limits
  unverified?: string
  askingAllergens?: boolean
  pendingEdit?: { revision: number; request: string; quantity?: number }
}

const price = (amount: number) => '₹' + amount.toLocaleString('en-IN')
const clarify = (text: string): AgentResult => ({ kind: 'clarify', text })
const refuse = (text: string): AgentResult => ({ kind: 'refuse', text })
const info = (text: string): AgentResult => ({ kind: 'info', text })
const approval = /^(?:yes|yes again|yes please|yes place (?:it|the order|order)|confirm|confirm order|yes confirm|haan|han|hanji|haan ji|haan kar do|ji haan|order kar do)$/

function summary(cart: Cart) {
  const lines = cart.items.map(({ dish, quantity }) => quantity + ' × ' + dish.name)
  return lines.join(', ') + ' from ' + cart.restaurant?.name + ' · ' + price(cart.total) + ' · ' + cart.eta_minutes + ' min'
}

function review(preview: Preview, ctx: AgentContext, again = false): AgentResult {
  const { cart } = preview
  const budget = cart.over_budget ? ' That exceeds your ' + price(ctx.profile.budget) + ' budget.' : ''
  const high = cart.high_value ? ' This is above ₹2,000.' : ''
  const question = again ? 'Please say “yes” again to approve this total and place the order.'
    : preview.requires_extra_confirmation ? 'Continue? Say “yes” and I’ll ask once more before ordering.'
    : 'Shall I place this order? Say “yes” to confirm.'
  ctx.state.confirmation = preview.confirmation_id
  return {
    kind: again ? 'reconfirm' : 'preview',
    preview: {revision:cart.revision, expires_at:preview.expires_at, address:ctx.profile.address, question, warning:(high+budget).trim()},
    text: summary(cart) + '.\nDeliver to ' + ctx.profile.address + '.' + high + budget + '\n' + question,
  }
}

function withinLimits(dish: Dish, limits: Limits) {
  return !dish.allergens.some(a => limits.exclude_allergens?.includes(a))
    && (limits.diet !== 'jain' || (dish.veg_type === 'veg' && dish.jain_friendly))
    && (limits.diet !== 'veg' || dish.veg_type === 'veg')
    && (limits.diet !== 'eggetarian' || dish.veg_type !== 'nonveg')
    && (limits.max_eta_minutes === undefined || dish.eta_minutes <= limits.max_eta_minutes)
}

async function previewCart(ctx: AgentContext, cart: Cart, limits: Limits) {
  if (!cart.items.length) return info('Your cart is empty. What would you like to try?')
  if (limits.max_total !== undefined && cart.total > limits.max_total) {
    return clarify('Your cart totals ' + price(cart.total) + ', above your limit of ' + price(limits.max_total) + '. What would you like to change?')
  }
  if (!cart.items.every(line => withinLimits(line.dish, limits))) {
    return clarify('An item conflicts with your latest preferences. Which item should I replace?')
  }
  const preview = await ctx.call('preview_order', {})
  if (preview.cart.revision !== cart.revision) {
    return clarify('The cart changed while I was checking it. What would you like to review?')
  }
  return review(preview, ctx)
}

async function approve(ctx: AgentContext, confirmation?: string, cancellation?: string): Promise<AgentResult> {
  if (cancellation) {
    const order = await ctx.call('cancel_order', { order_id: cancellation })
    return { kind: 'cancelled', text: 'Order ' + order.order_id + ' is cancelled.', order }
  }
  if (!confirmation) {
    ctx.state.refresh = true
    return clarify('There’s no pending checkout. Would you like a cart preview?')
  }
  const result = await ctx.call('place_order', { confirmation_id: confirmation })
  if (!('order' in result)) return review(result, ctx, true)
  delete ctx.state.limits
  delete ctx.state.offers
  const { order } = result
  return { kind: 'placed', text: 'Order placed! ' + summary(order.cart) + '. I’ll keep you updated here.', order }
}

function locate(cart: Cart, text: string) {
  const terms = foodTerms(text)
  const id = text.match(/\bd\d{4}\b/)?.[0].toUpperCase()
  const lines = cart.items.filter(({ dish }) => id ? dish.id === id : !terms || matches(dish, terms))
  return lines.length === 1 ? lines[0] : undefined
}

function restrictions(previous: Limits | undefined, wish: Wish): Limits {
  const diets = [previous?.diet, wish.diet]
  return {
    diet: diets.includes('jain') ? 'jain' : diets.includes('veg') ? 'veg' : wish.diet ?? previous?.diet,
    exclude_allergens: [...new Set([...(previous?.exclude_allergens ?? []), ...(wish.exclude_allergens ?? [])])],
    max_total: wish.max_total ?? previous?.max_total,
    max_eta_minutes: wish.max_eta_minutes ?? previous?.max_eta_minutes,
  }
}

function explainMissing(ctx: AgentContext, wish: Wish, limits: Limits) {
  const avoid = new Set([...ctx.profile.allergens, ...limits.exclude_allergens ?? []])
  const dish = wish.dish ?? ''
  const obvious = [
    ['egg', /\begg\b/], ['shellfish', /\b(?:crab|prawn)\b/],
    ['dairy', /\b(?:paneer|butter|rasmalai|custard)\b/], ['peanut', /\b(?:peanut|chikki)\b/],
  ] as const
  for (const [allergy, re] of obvious) {
    if (avoid.has(allergy) && re.test(dish)) return 'That conflicts with your ' + allergy + ' restriction.'
  }
  if (wish.cuisine === 'Chinese' && avoid.has('soy')) return 'I couldn’t find a soy-free Chinese dish that fits your preferences.'
  const vegetarian = [limits.diet, ctx.profile.diet].some(d => d === 'veg' || d === 'jain')
  const meat = wish.meat || /\b(?:chicken|fish|mutton|crab|prawn|rogan)\b/.test(dish)
  if (vegetarian && (meat || /\begg\b/.test(dish))) return 'That conflicts with your vegetarian preferences.'
  if (meat && [limits.diet, ctx.profile.diet].includes('eggetarian')) return 'That conflicts with your eggetarian preferences.'
  const target = wish.restaurant ?? wish.restaurant_id ?? wish.dish_id ?? wish.dish ?? wish.cuisine
  if (target) return 'I couldn’t find a matching ' + (wish.restaurant || wish.restaurant_id ? 'menu for ' : 'option for ') + target + ' in ' + ctx.profile.city + '.'
  return 'I couldn’t find an available dish matching all of those preferences.'
}

function selectOption(text: string, offers: Memory['offers']) {
  if (!offers) return
  const ordinal = text.match(/^(?:(?:add|choose|pick|order|try|ill take|take|go with) )?(?:the )?(first|second|third|fourth|fifth|last)(?: one| option)?(?: please)?$/)?.[1]
  const number = text.match(/^(?:(?:add|choose|pick|option|number|add option) )?([1-5])$/)?.[1]
  const index = ordinal === 'last' ? offers.ids.length - 1
    : ordinal ? ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(ordinal)
    : number ? Number(number) - 1 : /^(?:add it|that one|this one|add that)$/.test(text) && offers.ids.length === 1 ? 0 : -1
  return offers.ids[index]
}

function usual(ctx: AgentContext, restaurant?: string, restaurantId?: string) {
  const counts = new Map<string, { dish: Dish; quantity: number; count: number; restaurantName?: string }>()
  for (const order of ctx.orders) {
    if (order.status === 'CANCELLED') continue
    if (order.cart.restaurant && order.cart.restaurant.city !== ctx.profile.city) continue
    if (restaurantId && order.cart.restaurant?.id !== restaurantId) continue
    if (restaurant && normalize(order.cart.restaurant?.name ?? '') !== restaurant) continue
    for (const line of order.cart.items) {
      if (!withinLimits(line.dish, { diet: ctx.profile.diet, exclude_allergens: ctx.profile.allergens })) continue
      const entry = counts.get(line.dish.id)
      if (entry) entry.count++
      else counts.set(line.dish.id, { ...line, count: 1, restaurantName: order.cart.restaurant?.name })
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count)[0]
}

function hasTarget(wish: Wish) {
  return Boolean(wish.dish || wish.restaurant || wish.dish_id || wish.restaurant_id || wish.cuisine || wish.meal || wish.weather ||
    wish.meat || wish.diet || wish.surprise || wish.fast || wish.light || wish.cheap || wish.min_rating ||
    wish.min_spice !== undefined || wish.max_spice !== undefined || wish.max_total !== undefined || wish.max_eta_minutes !== undefined)
}

async function findFood(ctx: AgentContext, cart: Cart, wish: Wish, limits: Limits, replace?: string): Promise<AgentResult> {
  const memory: Memory = ctx.state
  const remaining = cart.items.filter(line => line.dish.id !== replace)
  const base = remaining.reduce((sum, line) => sum + line.dish.price * line.quantity, 0)
  const count = wish.quantity ?? 1
  if (count < 1 || count > 100) return clarify('How many portions should I get, between 1 and 100?')
  if (!remaining.every(line => withinLimits(line.dish, limits))) {
    return clarify('An existing item conflicts with your new restrictions. Which item should I remove or swap?')
  }
  if (limits.max_total !== undefined && base >= limits.max_total) {
    return clarify('That would exceed your ' + price(limits.max_total) + ' limit. Which item should I change?')
  }
  const locked = remaining.length ? cart.restaurant : null
  if (locked && (wish.restaurant_id && wish.restaurant_id !== locked.id || wish.restaurant && wish.restaurant !== normalize(locked.name))) {
    return refuse('Your cart is from ' + locked.name + '. Say “clear cart” to start an order from a different restaurant.')
  }
  const filters: Search = {
    restaurant_id: locked?.id ?? wish.restaurant_id, diet: limits.diet, exclude_allergens: limits.exclude_allergens,
    max_price: limits.max_total === undefined ? undefined : Math.floor((limits.max_total - base) / count),
    max_eta_minutes: limits.max_eta_minutes, min_spice: wish.min_spice, max_spice: wish.max_spice,
    min_rating: wish.min_rating, veg: wish.meat ? false : undefined,
    limit: 500,
  }
  const result = await ctx.call('search_restaurants', {
    ...filters, cuisine: wish.cuisine, query: wish.dish_id ?? wish.restaurant ?? wish.dish,
  })
  const available = result.dishes.filter(d => d.id !== replace
    && (!wish.dish_id || d.id === wish.dish_id)
    && (!wish.dish || matches(d, wish.dish))
    && (!wish.restaurant || result.restaurants.some(r => r.id === d.restaurant_id && normalize(r.name) === wish.restaurant))
    && withinLimits(d, limits))
  const budget = (ctx.profile.budget - base) / count
  const picks = ranked(available, wish, budget)
  if (!picks.length) {
    let reason = locked ? 'I couldn’t find that at ' + locked.name + '. Say “clear cart” to search other restaurants.' : explainMissing(ctx, wish, limits)
    if (!locked && wish.restaurant_id) {
      const menu = await ctx.call('get_menu', { restaurant_id: wish.restaurant_id }).catch(() => null)
      if (menu && !menu.restaurant.is_open) reason = menu.restaurant.name + ' is currently closed.'
      else if (menu && menu.restaurant.city !== ctx.profile.city) reason = menu.restaurant.name + ' does not deliver to ' + ctx.profile.city + '.'
    }
    if (wish.dish_id || wish.restaurant_id || (!wish.dish && !wish.cuisine && !wish.restaurant)) return refuse(reason + ' Your cart is unchanged.')
    // Never add a substitute implicitly. Keep quantity, diet, allergens, price,
    // spice, ETA and rating intact and ask the user to pick a different dish.
    const alternatives = await ctx.call('search_restaurants', filters)
    const words = wish.dish?.split(' ') ?? []
    const safe = alternatives.dishes.filter(d => d.id !== replace && withinLimits(d, limits))
    const similar = safe.filter(d => words.some(word => matches(d, word)))
    const dishes = ranked(similar.length ? similar : safe, wish, budget).slice(0, 3)
    if (!dishes.length) return refuse(reason + ' I left your cart unchanged.')
    memory.offers = { ids: dishes.map(d => d.id), quantity: count, replace }
    const total = base + dishes[0].price * count
    const extra = total > 2000 ? ' Orders above ₹2,000 need two confirmations.' : ''
    const offer = base === 0
      ? count + ' × ' + dishes[0].name + ' costs ' + price(total) + '.'
      : count + ' × ' + dishes[0].name + ' would bring the total to ' + price(total) + '.'
    const hasAllergy = ctx.profile.allergens.length > 0 || (limits.exclude_allergens?.length ?? 0) > 0
    return { kind: 'alternative', text: reason + ' ' + offer + extra + (hasAllergy ? ' Which alternative fits your needs?' : ' Which alternative would you like to try?'),
      dishes, quantity:count, kitchens:Object.fromEntries(alternatives.restaurants.map(r=>[r.id,r.name])) }
  }
  if (wish.browse) {
    const dishes = picks.slice(0, 4)
    memory.offers = { ids: dishes.map(d => d.id), quantity: count, replace }
    const when = wish.weather ? wish.weather + '-weather ' + (wish.meal ?? timeOfDay())
      : wish.meal ?? (wish.surprise ? timeOfDay() : undefined)
    const title = when ? 'My ' + when + ' picks' : 'Available options'
    return { kind: 'suggest', text: title + ' in ' + ctx.profile.city + '. Which would you like to add?',
      dishes, quantity:count, kitchens:Object.fromEntries(result.restaurants.map(r=>[r.id,r.name])) }
  }
  const dish = picks[0]
  const updated = await ctx.call('add_to_cart', replace
    ? { dish_id: dish.id, quantity: count, mode: 'replace', replace_dish_id: replace }
    : { dish_id: dish.id, quantity: count })
  return previewCart(ctx, updated, limits)
}

async function turn(ctx: AgentContext): Promise<AgentResult> {
  const { call, orders } = ctx
  const text = normalize(ctx.text)
  const memory: Memory = ctx.state
  const { confirmation, cancellation, offers, cheaper, quantity, refresh, pendingEdit } = memory
  // Consent belongs only to the last uninterrupted question. This branch is
  // deliberately outside semantic parsing, suggestions and model output.
  delete memory.confirmation
  delete memory.cancellation
  delete memory.cheaper
  delete memory.quantity
  delete memory.refresh
  delete memory.pendingEdit
  if (memory.askingAllergens && !/^(?:start over|clear (?:my |the )?cart)$/.test(text)) {
    if (approval.test(text)) return clarify('Which ingredients should I avoid?')
    const answer = parse(text)
    const parsed = answer.unknownAllergy || answer.exclude_allergens?.length ? answer : parse('avoid ' + text)
    if (parsed.unknownAllergy) return unknownIngredient(parsed.unknownAllergy)
    if (!parsed.exclude_allergens?.length) return clarify('Which ingredients should I avoid?')
    delete memory.askingAllergens
    memory.limits = restrictions(memory.limits, parsed)
    return clarify('I’ll exclude ' + parsed.exclude_allergens.join(', ').replaceAll('_', ' ') + ' from this order. What would you like to eat?')
  }
  if (approval.test(text)) {
    if (memory.unverified && !cancellation) return unknownIngredient(memory.unverified)
    if (refresh) return previewCart(ctx, await call('view_cart', {}), memory.limits ?? {})
    if (cheaper) {
      const cart = await call('view_cart', {})
      if (cart.revision !== cheaper.revision) return clarify('The cart has changed. What would you like to update?')
      return findFood(ctx, cart, { cheap: true, browse: true, quantity: cheaper.quantity }, memory.limits ?? {}, cheaper.replace)
    }
    if (offers && !confirmation && !cancellation) return clarify('Which option should I add to your cart?')
    return approve(ctx, confirmation, cancellation)
  }
  if (/^(?:no|nope|no thanks|nahi|stop|never mind|cancel|dont order|dont place it)$/.test(text)
    || /\b(?:dont|do not|never) (?:cancel|want|place|order|buy|add|send)\b/.test(text)) {
    delete memory.offers
    return info(cancellation ? 'I left the order active.' : 'Okay. I haven’t placed anything.')
  }
  if (/\b(?:track|status|where is|wheres|cancel|follow)\b/.test(text) && !text.includes('cart')) {
    const cancelling = text.includes('cancel')
    const ref = ctx.text.match(/\b[a-f\d]{8}[-a-f\d]{28}\b/i)?.[0].toLowerCase()
    const active = orders.filter(o => !['CANCELLED', 'DELIVERED'].includes(o.status))
    if (cancelling && !ref && active.length > 1) return clarify('Which order ID should I cancel?')
    const order = ref ? orders.find(o => o.order_id.toLowerCase() === ref) : active[0] ?? orders[0]
    if (ref && !order) return refuse('I couldn’t find that order in your account.')
    if (!order) return info('You have no orders yet.')
    if (cancelling) {
      if (!['PLACED', 'ACCEPTED'].includes(order.status)) return refuse('This order can no longer be cancelled.')
      memory.cancellation = order.order_id
      return clarify('Cancel order ' + order.order_id + ' for ' + price(order.cart.total) + '? Say “yes” to cancel.')
    }
    const current = await call('track_order', { order_id: order.order_id })
    return { kind: 'tracking', order: current, text: 'Order ' + current.order_id + ' · ' + current.status.toLowerCase().replaceAll('_', ' ') + '.' }
  }
  if (/^(?:(?:please )?(?:clear|empty|reset|cancel) (?:my |the )?cart|start over|remove (?:everything|all))$/.test(text)) {
    await call('clear_cart', {})
    delete memory.limits
    delete memory.offers
    delete memory.unverified
    delete memory.askingAllergens
    return info('Cart cleared. What are you in the mood for?')
  }
  if (/^(?:hi|hello|hey|help|namaste|hello genie|hi genie|hey genie)$/.test(text)) {
    return clarify('I can find dishes by taste, price or delivery time. What are you craving?')
  }
  if (memory.unverified) return unknownIngredient(memory.unverified)
  const cart = await call('view_cart', {})
  if (/^(?:(?:preview|show|view|review|check|whats in) (?:me )?(?:my |the )?(?:cart|order)|cart|preview|checkout|check out|place (?:my |the )?order|order now)$/.test(text)) {
    delete memory.offers
    return previewCart(ctx, cart, memory.limits ?? {})
  }
  const replyToEdit = pendingEdit && !/\b(?:order|add|show|find|buy|remove|swap|change|replace|delete|make|double)\b/.test(text)
    && (foodTerms(text) || /\bd\d{4}\b/.test(text)) ? pendingEdit : undefined
  const edit = Boolean(replyToEdit) || /\b(?:make (?:it|that)|set (?:the )?quantity|change (?:it|quantity)|double it|add (?:one|1) more|remove|delete)\b/.test(text)
  const swap = !edit && text.match(/\b(?:swap|replace|change) (.+?) (?:for|with|to) (.+)$/)
  const wish = parse(swap ? swap[2] : text)
  const limits = restrictions(memory.limits, wish)
  memory.limits = limits
  if (wish.unknownAllergy) {
    delete memory.offers
    if (/\b(?:allerg\w*|intoleran\w*)\b/.test(text)) memory.unverified = wish.unknownAllergy
    return unknownIngredient(wish.unknownAllergy)
  }
  if (wish.unsupportedLocation) {
    return refuse('Twiggy currently delivers only in Bengaluru, Mumbai, Delhi, Hyderabad, Pune, and Chennai — we don’t cover ' + wish.unsupportedLocation + ' yet. Your delivery city is set to ' + ctx.profile.city + '. You can ask for dishes in ' + ctx.profile.city + ' or change your city from the top bar.')
  }
  if (wish.requestedCity && wish.requestedCity !== ctx.profile.city) {
    return clarify('Your delivery city is currently ' + ctx.profile.city + ', while you asked for ' + wish.requestedCity + '. Change your location at the top to order there, or would you like me to search ' + ctx.profile.city + ' instead?')
  }
  if (wish.infoTopic === 'coverage') {
    return info('Twiggy currently delivers in 6 cities: Bengaluru, Mumbai, Delhi, Hyderabad, Pune, and Chennai. Your location is currently ' + ctx.profile.city + ' (' + ctx.profile.address + '). Open the city pill in the top bar anytime to switch cities or neighbourhoods.')
  }
  if (wish.infoTopic === 'allergens') {
    const active = ctx.profile.allergens.length ? ctx.profile.allergens.join(', ').replaceAll('_', ' ') : 'none'
    return info('Twiggy enforces your diet (' + ctx.profile.diet + ') and blocks 7 certified allergens in server code: peanut, tree nut, dairy, egg, gluten, soy, and shellfish. Currently blocked for you: ' + active + '.')
  }
  if (wish.infoTopic === 'capabilities') {
    return info('I can help you search and order safe dishes (in English or Hinglish), edit or swap items (“make it two”, “swap for less spicy”), estimate protein & nutrition for dishes or your cart, track/cancel live orders, share group order links, and suggest picks by weather or time of day. I always preview your cart and wait for “yes” before ordering.')
  }
  if (wish.infoTopic === 'nutrition') {
    if (wish.dish || wish.dish_id) {
      const found = await call('search_restaurants', { query: wish.dish_id ?? wish.dish, diet: limits.diet, exclude_allergens: limits.exclude_allergens, limit: 25 })
      const hit = found.dishes[0]
      if (hit) return info(formatDishNutrition(hit, wish.quantity ?? 1))
      const est = estimateNutrition(wish.dish ?? 'Dish')
      return info('I couldn’t find an open local match for ' + (wish.dish ?? wish.dish_id) + ' in ' + ctx.profile.city + ', but a typical restaurant serving has ~' + est.protein + 'g protein, ~' + est.calories + ' kcal, ~' + est.carbs + 'g carbs, ~' + est.fat + 'g fat, and ~' + est.fiber + 'g fiber (' + est.highlights + ').')
    }
    if (cart.items.length) return info(formatCartNutrition(cart))
    const pool = await call('search_restaurants', { diet: limits.diet, exclude_allergens: limits.exclude_allergens, limit: 500 })
    const topProtein = pool.dishes.slice().sort((a, b) => estimateNutrition(b.name).protein - estimateNutrition(a.name).protein || b.rating - a.rating)
    const unique: Dish[] = []
    const seen = new Set<string>()
    for (const d of topProtein) {
      const base = d.name.split(' (')[0]
      if (!seen.has(base)) { seen.add(base); unique.push(d) }
      if (unique.length === 4) break
    }
    if (!unique.length) return info('Add a dish or name one (for example “how much protein in Masala Dosa?”) and I’ll break down its protein, calories, macros, and allergens.')
    memory.offers = { ids: unique.map(d => d.id), quantity: 1 }
    const summaryLines = unique.map(d => {
      const n = estimateNutrition(d.name)
      return `• ${d.name} (${price(d.price)}): ~${n.protein}g protein · ~${n.calories} kcal`
    }).join('\n')
    return { kind: 'suggest', text: `Top high-protein safe options in ${ctx.profile.city} (estimated per serving):\n${summaryLines}\nWhich would you like to add or inspect further?`, dishes: unique }
  }
  if (/\b(?:allerg\w*|intoleran\w*)\b/.test(text) && !wish.exclude_allergens?.length) {
    memory.askingAllergens = true
    return clarify('Which ingredients should I avoid?')
  }
  if (/\bvegan\b/.test(text)) {
    return refuse('These menus label vegetarian dishes and allergens, but don’t verify vegan ingredients. I left your cart unchanged.')
  }
  if (confirmation && /^yes\b/.test(text) && !edit && !swap) {
    return clarify('I paused checkout because your reply included more than a confirmation. What should I change?')
  }
  if (!wish.exclude_allergens?.length && text.split(' or ').filter(part => foodTerms(part) || /\bd\d{4}\b/.test(part)).length > 1) {
    return clarify('Which of those dishes should I look for first?')
  }
  if (replyToEdit && replyToEdit.revision !== cart.revision) {
    return clarify('Your cart changed since I asked. What should I update?')
  }
  if (cart.items.length && wish.max_total !== undefined && !edit && !swap && !wish.dish && !wish.dish_id && !wish.meal && !wish.cuisine && /\b(?:budget|limit)\b/.test(text)) {
    return previewCart(ctx, cart, limits)
  }
  const editText = replyToEdit?.request ?? text
  if (replyToEdit) wish.quantity ??= replyToEdit.quantity
  if (edit && !swap && (wish.quantity !== undefined || /\b(?:double it|remove|delete)\b/.test(editText))) {
    const item = locate(cart, text)
    if (!item) {
      if (!cart.items.length && !/\b(?:remove|delete)\b/.test(editText)) memory.quantity = wish.quantity
      if (cart.items.length) memory.pendingEdit = { revision: cart.revision, request: editText, quantity: wish.quantity }
      return clarify(cart.items.length ? 'Which cart item should I change?' : 'What dish would you like me to change or add?')
    }
    const next = /\b(?:remove|delete)\b/.test(editText) ? Math.max(0, item.quantity - (wish.quantity ?? item.quantity))
      : editText.includes('more') ? item.quantity + 1 : wish.quantity ?? item.quantity * 2
    if (next > 100) return clarify('How many portions should I get, up to 100?')
    if (next > item.quantity && !withinLimits(item.dish, limits)) {
      return clarify('That item conflicts with your latest preferences. What should I replace it with?')
    }
    if (next > item.quantity && limits.max_total !== undefined && cart.total + (next - item.quantity) * item.dish.price > limits.max_total) {
      memory.cheaper = { revision: cart.revision, replace: item.dish.id, quantity: next }
      return clarify('That would exceed your ' + price(limits.max_total) + ' limit. Should I find a cheaper dish?')
    }
    const updated = await call('add_to_cart', { mode: 'set', dish_id: item.dish.id, quantity: next })
    delete memory.offers
    if (!updated.items.length) delete memory.limits
    return previewCart(ctx, updated, limits)
  }
  let replace: string | undefined
  if (swap || /\b(?:less spicy|milder|kam teekha|kam spicy|kam mirchi|make it cheaper|something cheaper|aur sasta|sasta wala|swap it|replace it)\b/.test(text) && cart.items.length) {
    const old = locate(cart, swap ? swap[1] : '')
    if (!old) return clarify('Which dish would you like me to replace?')
    replace = old.dish.id
    wish.quantity ??= old.quantity
    if (/\b(?:less spicy|milder|kam teekha|kam spicy|kam mirchi)\b/.test(text)) {
      if (old.dish.spice_level === 0) return info('That dish already has the lowest spice level.')
      wish.max_spice = old.dish.spice_level - 1
    }
    if (text.includes('cheaper') || text.includes('sasta')) {
      const cap = cart.total - 1
      limits.max_total = Math.min(cap, limits.max_total ?? cap)
      wish.cheap = true
    }
  }
  if (/\b(?:my usual|reorder|repeat (?:my |the )?(?:last )?order|same as (?:before|last time))\b/.test(text)) {
    const favorite = usual(ctx, wish.restaurant, wish.restaurant_id)
    if (!favorite) return clarify('I don’t have a matching previous order in ' + ctx.profile.city + ' yet. What would you like to try?')
    wish.dish_id = favorite.dish.id
    wish.quantity ??= favorite.quantity
  }
  const selected = selectOption(text, offers)
  if (selected) {
    wish.dish = undefined
    wish.dish_id = selected
    wish.quantity = undefined
    wish.browse = false
  }
  if (wish.dish_id && offers?.ids.includes(wish.dish_id)) {
    wish.quantity ??= offers.quantity
    replace ??= offers.replace
  }
  if (!hasTarget(wish) && !wish.browse) {
    if (/\b(?:make it|something|hungry|food|whatever)\b/.test(text) || wish.quantity || wish.exclude_allergens?.length) {
      memory.quantity = wish.quantity
      return clarify('What kind of dish would you like, for example something spicy, mild or sweet?')
    }
    const hint = await interpret(ctx.text)
    if (!hint) {
      if (/\?|^(?:what|why|how|who|when|where|which|explain|tell me|can you|is |are |does )\b/.test(text)) {
        const answered = await answerQuestion(ctx.text, ctx.profile, cart)
        if (answered) return { kind: 'info', text: answered.text, model: answered.model, cost_usd: answered.cost }
        return info('I can help with food search & ordering in 6 cities (Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai), nutrition & protein estimates (try “how much protein in Masala Dosa?” or “explain my cart”), diet/allergen checks, live order tracking, and group orders. What would you like to explore?')
      }
      return clarify('What kind of food are you looking for?')
    }
    memory.limits = restrictions(limits, hint.wish)
    const result = await findFood(ctx, cart, hint.wish, memory.limits)
    return { ...result, model: hint.model, cost_usd: hint.cost }
  }
  wish.quantity ??= quantity
  delete memory.offers
  return findFood(ctx, cart, wish, limits, replace)
}

function unknownIngredient(ingredient: string) {
  return refuse('I can’t verify ' + ingredient + ' exclusions from these menus. I left your cart unchanged. Say “start over” to clear the cart and begin a new order.')
}

export async function respond(ctx: AgentContext): Promise<AgentResult> {
  try {
    return await turn(ctx)
  } catch (err) {
    const code = (err as { code?: string })?.code
    if (code === 'INVALID_CONFIRMATION' || code === 'EXPIRED_CONFIRMATION' || code === 'CART_CHANGED') {
      delete ctx.state.confirmation
      ctx.state.refresh = true
      return clarify('This preview is stale. Would you like a fresh cart preview?')
    }
    if (code && ['CART_CONFLICT', 'DIET_CONFLICT', 'ALLERGEN_CONFLICT', 'RESTAURANT_CLOSED', 'CITY_MISMATCH',
      'EMPTY_CART', 'ITEM_NOT_FOUND', 'ORDER_NOT_FOUND', 'CANCELLATION_CLOSED', 'BAD_QUANTITY'].includes(code)) {
      return refuse(err instanceof Error ? err.message : 'I couldn’t complete that request.')
    }
    throw err
  }
}
