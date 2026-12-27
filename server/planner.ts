import type { Diet, Dish, Search } from './contract.js'
import { canonicalAllergens } from './policy.js'
import { estimateNutrition } from './nutrition.js'

/** Only these restrictions carry over to additional items in the same order. */
export type Limits = Pick<Search, 'diet' | 'exclude_allergens' | 'max_eta_minutes'> & {
  max_total?: number
}

export type Weather = 'rainy' | 'cold' | 'hot'
export type InfoTopic = 'nutrition' | 'coverage' | 'allergens' | 'capabilities'

export type Wish = Limits & Pick<Search, 'cuisine' | 'min_spice' | 'max_spice' | 'min_rating' | 'restaurant_id'> & {
  restaurant?: string
  dish?: string
  dish_id?: string
  quantity?: number
  meat?: boolean
  meal?: string
  weather?: Weather
  protein?: boolean
  requestedCity?: string
  unsupportedLocation?: string
  infoTopic?: InfoTopic
  light?: boolean
  fast?: boolean
  cheap?: boolean
  browse?: boolean
  surprise?: boolean
  unknownAllergy?: string
}

const numbers: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, do: 2, teen: 3, chaar: 4, paanch: 5,
}

export function normalize(text: string) {
  return text.toLowerCase().replace(/[’']/g, '').replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/[?!,;:()_-]+/g, ' ').replace(/\.(?!\d)/g, ' ')
    .replace(/\b(?:spicey|spiccy|spici)\b/g, 'spicy')
    .replace(/\b(?:vegeterian|vegiterian|vegitarian)\b/g, 'vegetarian')
    .replace(/\b(?:chiken|chickn)\b/g, 'chicken')
    .replace(/\b(?:panner|panir)\b/g, 'paneer')
    .replace(/\b(?:protien|proten|protean)\b/g, 'protein')
    .replace(/\b(?:peenut|penut)\b/g, 'peanut')
    .replace(/\balergy\b/g, 'allergy').replace(/\balergies\b/g, 'allergies')
    .replace(/\b(?:alergic|allergik)\b/g, 'allergic')
    .replace(/\bandhraprads?hesh\b/g, 'andhra pradesh')
    .replace(/\bpraksaam\b/g, 'prakasam')
    .replace(/\b(?:didstricj|distrct)\b/g, 'district')
    .replace(/\b(?:prodcut|prodict)\b/g, 'product')
    .replace(/\s+/g, ' ').trim()
}

const aliases: Record<string, string> = {
  kaju: 'cashew', badam: 'almond', akhrot: 'walnut', moongphali: 'peanut', mungfali: 'peanut',
  doodh: 'dairy', gehun: 'wheat', maida: 'wheat', anda: 'egg',
}
const ingredient = /^(?:treenuts?|peanuts?|groundnuts?|nuts?|cashews?|walnuts?|almonds?|kaju|badam|akhrot|moongphali|mungfali|dairy|milk|lactose|doodh|wheat|gluten|gehun|maida|soy(?:a|beans?)?|shellfish|prawns?|shrimps?|crabs?|eggs?|anda)$/
const unlabelled = /^(?:sesame|mustard|celery|lupin|sulphites?|sulfites?|garlic|onions?|fish|coconut|corn|oats?|barley|rye|mushrooms?|tomatoes?|til|seeds?)$/
const prefix = /\b(?:no|without|allergic(?: to)?|allergies(?: to| are)?|allergy to|avoid|exclude|bina|skip|free of|cant eat|cannot eat|dont eat|intolerant to)(?: any)? $/
const suffix = /^ (?:free|allerg(?:y|ies)|intolerance|nahi|mat|se allergy|ke bina|intolerant)\b/
const exempt = /^(?:meat|non|spice|spicy|more|extra|need|contact|limit|problem|worries|thanks|for|is|are|my|a|an|to|of|have|please|no|avoid|order|show|add|get|i|im|give|send|make|under|with|without|less|not|me|want|something|but|can|could|would|food|some|severe)$/

// Remove just the words used as restrictions. In "egg allergy, order egg
// biryani" the second egg describes the requested dish and must stay there.
function exclusions(sentence: string) {
  const text = sentence.replace(/\btree nuts?\b/g, 'treenut').replace(/\bshell fish\b/g, 'shellfish')
    .replace(/[&/]/g, ' and ').replace(/\s+/g, ' ')
  const avoid = new Set<string>()
  const terms = [...text.matchAll(/\b[a-z]+\b/g)]
  const excluded = new Set<number>()
  let unknown: string | undefined
  for (const [index,term] of terms.entries()) {
    const before = text.slice(0, term.index)
    const after = text.slice(term.index! + term[0].length)
    if (!prefix.test(before) && !suffix.test(after)) continue
    const direction = prefix.test(before) ? 1 : -1
    for (let i = index; terms[i]; i += direction) {
      const word = terms[i][0]
      if (exempt.test(word)) break
      if (!ingredient.test(word)) {
        unknown ??= word
        break
      }
      for (const label of canonicalAllergens([aliases[word] ?? word])) avoid.add(label)
      excluded.add(terms[i].index!)
      const next = terms[i + direction]?.[0]
      if (next === 'and' || next === 'or' || next === 'aur') i += direction
      else if (!next || !(ingredient.test(next) || unlabelled.test(next)) || word === next) break
    }
  }
  if (/\beggless\b/.test(text)) avoid.add('egg')
  const target = text.replace(/\b[a-z]+\b/g, (word, offset) => excluded.has(offset) ? '' : word)
  return { avoid: [...avoid], target, unknown }
}

const cuisines: [RegExp, string][] = [
  [/\b(chinese|indo chinese)\b/, 'Chinese'],
  [/\bsouth indian\b/, 'South Indian'], [/\bnorth indian\b/, 'North Indian'],
  [/\b(street food|street snacks?)\b/, 'Street Food'],
  [/\b(desserts?|sweets?|meetha|mithai)\b/, 'Desserts'],
  [/\bseafood\b/, 'Seafood'],
  [/\bhealthy (?:dishes|cuisine|menu|restaurants)\b/, 'Healthy'],
  [/\bbiryani (?:dishes|cuisine|menu|restaurants)\b/, 'Biryani'],
]

// Ignore filler words, preserve distinctive terms. Matching uses the live tool
// results, so no catalogue text is ever interpreted as a user instruction.
const foodWords = /\b(mysore|masala|dosa|chettinad|chicken|rava|upma|idli|sambar|medu|vada|lemon|rice|manchurian|kung|pao|chilli|paneer|schezwan|fried|egg|hakka|noodles|biryani|dum|mutton|hyderabadi|pav|bhaji|pani|puri|dabeli|bhel|kathi|roll|sprouts|chaat|tikka|salad|millet|khichdi|grilled|bowl|quinoa|rasmalai|fruit|custard|peanut|chikki|gulab|jamun|chocolate|brownie|jeera|chole|bhature|dal|makhani|aloo|paratha|rogan|josh|butter|kadai|thali|coastal|fish|fry|crab|prawn|curry|pizza|burger|sushi|pasta|sandwich|momo|ice cream|cake|coffee|tea|soup|large|combo|regular|special)\b/g

export function foodTerms(sentence: string) {
  const cleaned = sentence
    .replace(/\b(?:biriyani|biryani|biriani)s?\b/g, 'biryani')
    .replace(/\b(dosa|idli|vada|roll|salad|thali|paratha|prawn|burger|pizza|egg|bowl|brownie|momo)s\b/g, '$1')
    .replace(/\bchili\b/g, 'chilli').replace(/\bshrimp\b/g, 'prawn').replace(/\banda\b/g, 'egg')
  return [...new Set(cleaned.match(foodWords))].join(' ') || undefined
}

const knownCities = new Map<string, string>([
  ['bengaluru', 'Bengaluru'], ['bangalore', 'Bengaluru'],
  ['mumbai', 'Mumbai'],
  ['delhi', 'Delhi'], ['new delhi', 'Delhi'],
  ['hyderabad', 'Hyderabad'],
  ['pune', 'Pune'],
  ['chennai', 'Chennai'],
])

const nonLocation = /^(?:this|that|it|the|my|our|your|cart|my cart|the cart|mind|detail|details|total|stock|english|hinglish|hindi|general|all|advance|city|this city|my city|town|village|district|state|rain|rainy|monsoon|cold|hot|summer|winter|lunch|dinner|breakfast|snack|snacks|brunch|supper|nashta|khana|veg|jain|eggetarian|nonveg|non veg|south|north|indian|chinese|street|desserts?|biryani|healthy|seafood|budget|price|spice|spicy|minutes?|mins?|hours?|home|office|work|morning|evening|night|afternoon)$/

function extractLocation(text: string): { requestedCity?: string; unsupportedLocation?: string } {
  const cleaned = text.replace(/\b(?:south|north) indian\b/g, '').replace(foodWords, '')
  const explicitRaw = cleaned.match(/\b([a-z]+(?: [a-z]+)?) (?:district|dist|state|village|mandal|taluk|tehsil|town)\b/)?.[1]
  const explicitUnit = explicitRaw?.replace(/^(?:and|or|in|at|near|from|to|the)\s+/i, '').trim()
  if (explicitUnit && !nonLocation.test(explicitUnit)) {
    const known = knownCities.get(explicitUnit)
    if (known) return { requestedCity: known }
    return { unsupportedLocation: explicitUnit.replace(/\b\w/g, c => c.toUpperCase()) }
  }
  for (const match of cleaned.matchAll(/\b(?:in|at|near|around|deliver(?:ing|y)? (?:in|to)) ([a-z]+(?: [a-z]+){0,2})/g)) {
    const raw = match[1].replace(/\b(?:and|or|district|dist|state|city|village|town|mandal|taluk|area|please)\b.*$/, '').trim()
    if (!raw || nonLocation.test(raw)) continue
    const two = raw.split(' ').slice(0, 2).join(' ')
    const one = raw.split(' ')[0]
    const known = knownCities.get(two) ?? knownCities.get(one)
    if (known) return { requestedCity: known }
    if (!nonLocation.test(one) && !/\b(?:minute|min|rupee|rs|star|spice|cart|budget|least|most)\b/.test(raw)) {
      const label = raw.replace(/\b\w/g, c => c.toUpperCase())
      return { unsupportedLocation: label }
    }
  }
  return {}
}

function detectInfoTopic(text: string, hasOrderVerb: boolean, hasBrowseVerb: boolean): InfoTopic | undefined {
  if (/\b(?:how much protein|protein in|calories? in|macros? in|nutrition(?:al)?(?: info| facts| breakdown)?|explain nutrition|explain (?:the |my )?(?:cart|food|dish)|what (?:is|are) .+ made of|ingredients? in|tell me about)\b/.test(text)
    || (/\b(?:protein|calories?|kcal|macros?|carbs|fiber|fibre|nutrition|ingredients?)\b/.test(text) && !hasOrderVerb && !hasBrowseVerb)) {
    return 'nutrition'
  }
  if (/\b(?:which cities|what cities|where do you deliver|delivery cities|cities available|do you deliver)\b/.test(text)) {
    return 'coverage'
  }
  if (/\b(?:which allergens|what allergens|allergy list|what allergies do you)\b/.test(text)) {
    return 'allergens'
  }
  if (/\b(?:what can you do|how does (?:this|genie|group order|confirmation|mcp) work|how do you work|how to use|explain everything)\b/.test(text)) {
    return 'capabilities'
  }
  return undefined
}

export function parse(sentence: string): Wish {
  const { avoid, target, unknown } = exclusions(sentence)
  const restaurant = sentence.match(/\b[a-z]+ (?:hub|express|point|junction|corner|co|kitchen|house|darbar|cafe) \d{1,3}\b/)?.[0]
  const restaurant_id = sentence.match(/\br\d{3}\b/)?.[0].toUpperCase()
  const dish_id = sentence.match(/\bd\d{4}\b/)?.[0].toUpperCase()
  const text = restaurant ? target.replace(restaurant, '') : target
  const amount = text.match(/(?:under|less than|below|up ?to|at most|within|max(?:imum)?|budget(?: of| is| to)?|no more than|tak) *(?:₹|rs\.?|inr)? *(\d+)(?![\d.])(?! *(?:min|hour|star|log|people))\b/)?.[1]
    ?? text.match(/(?:₹|rs\.?|inr) *(\d+)\b|\b(\d+) *(?:rupees?|rs\b|bucks|ke andar|tak)/)?.slice(1).find(Boolean)
  const eta = text.match(/\b(\d+) *(?:min(?:ute)?s?|mins?|minute|minute mein)\b/)?.[1]
  const count = text.match(/\b(?:for|quantity|make (?:it|that)|change (?:it )?to|do it for) (\d+|one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|chaar|paanch)\b(?! *(?:rupee|rs|mins?|minute|hour))/)?.[1]
    ?? text.match(/(?:^|\b(?:get|add|order|chahiye|send|want|me|need|give|make|just|only|remove|to|please|mujhe) )(\d+|one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|chaar|paanch)\b(?! *(?:rupee|rs|min|hour|star|you|it|this|that|i |we |not|nahi|ke |tak|\.|\+))/)?.[1]
    ?? text.match(/\b(\d+) *(?:x\b|portions?|servings?|people|log)/)?.[1]
  const diet: Diet | undefined = /\bjain\b/.test(text) ? 'jain'
    : /\beggetarian\b/.test(text) ? 'eggetarian'
    : /\b(?:veg(?:etarian)?|vegan|shakahari|no meat|no non ?veg)\b/.test(text.replace(/\bnon veg\b/g, 'nonveg')) ? 'veg' : undefined
  const hotWeather = /\b(?:hot weather|hot outside|hot day|hot today|summer|sunny|humid|garmi|heatwave|scorching)\b/.test(text)
  const mild = /\b(?:mild|less spicy|not (?:too )?spicy|non spicy|no spicy|low spice|kam (?:teekha|tikha|spicy|mirchi)|milder|less heat)\b/.test(text)
  const hot = !mild && /\b(?:spicy|hot(?! weather| outside| day| today)|teekha|tikha|mirchi|fiery|extra spice|chatpata)\b/.test(text)
  const spice = text.match(/\bspice(?: level)? ([0-5])\b/)?.[1]
  const rating = text.match(/\b([1-5](?:\.\d)?)\s*\+? *(?:stars?|rated|rating)\b|(?:rating|rated)(?: above| of| at least)? ([1-5](?:\.\d)?)/)?.slice(1).find(Boolean)
  const weather: Weather | undefined = /\b(?:rain|raining|rainy|monsoon|drizzle|barish|baaris|barsaat)\b/.test(text) ? 'rainy'
    : /\b(?:cold weather|chilly|winter|thand|freezing|breezy)\b/.test(text) ? 'cold'
    : hotWeather ? 'hot' : undefined
  const hasOrderVerb = /\b(?:order|add|buy|send|get me|give me|want|need|chahiye|lao|mangao|mangwao|bhejo)\b/.test(text)
  const hasBrowseVerb = /\b(?:show|find|options?|suggest|suggestions?|recommend|list|browse|menu|dikhao|batao|bataiye|available|can i see)\b/.test(text)
  const protein = /\b(?:high protein|protein rich|more protein|protein)\b/.test(text)
  const location = extractLocation(text)
  const infoTopic = detectInfoTopic(text, hasOrderVerb, hasBrowseVerb)
  const knownName = foodTerms(text)
  return {
    dish: knownName, dish_id, restaurant, restaurant_id,
    quantity: count ? numbers[count] ?? Number(count) : undefined,
    diet, exclude_allergens: avoid,
    meat: !diet && /\bnon ?veg(?:etarian)?\b/.test(text),
    max_total: amount ? Math.max(0, Number(amount) - Number(/\b(?:under|below|less than) *(?:₹|rs\.?|inr)? *\d+\b(?! *min)/.test(text))) : undefined,
    max_eta_minutes: eta ? Number(eta) : /half (?:an )?hour/.test(text) ? 30 : undefined,
    min_spice: spice ? Number(spice) : hot ? /\b(?:extra|very|super|really|zyada|jyada)\b/.test(text) ? 5 : 4 : undefined,
    max_spice: spice ? Number(spice) : /\b(?:no spice|zero spice)\b/.test(text) ? 0 : mild ? 2 : undefined,
    cuisine: cuisines.find(([re]) => re.test(text))?.[1],
    min_rating: rating ? Number(rating) : undefined,
    meal: text.match(/\b(?:lunch|dinner|breakfast|snacks?|brunch|supper|nashta|khana)\b/)?.[0],
    weather,
    protein,
    ...location,
    infoTopic,
    light: /\b(?:light|healthy|lighter|low calorie|protein)\b/.test(text),
    fast: /\b(?:fast|fastest|quick|quickest|asap|jaldi|soonest)\b/.test(text),
    cheap: /\b(?:cheap|cheapest|budget friendly|affordable|sasta)\b/.test(text),
    browse: /\b(?:show|find|options?|suggest|suggestions?|recommend|list|browse|menu|what|any|dikhao|batao|bataiye|do you|available|can i see|which)\b/.test(text) && !/\b(?:order|add|buy|send|lao|mangao|mangwao|bhejo)\b/.test(text),
    surprise: /\b(?:surprise|choose|pick|recommend|popular|best|trending|top rated|anything|whatever)\b/.test(text),
    unknownAllergy: unknown,
  }
}

export function matches(dish: Dish, query: string) {
  const words = normalize(dish.name).split(' ')
  return query.split(' ').every(term => words.includes(term))
}

export function timeOfDay() {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit' }).format())
  return hour < 6 ? 'late-night' : hour < 11 ? 'breakfast' : hour < 16 ? 'lunch' : hour < 19 ? 'snack' : 'dinner'
}

/** Rank only after safety and explicit constraints have been checked. */
export function ranked(dishes: Dish[], wish: Wish, budget: number) {
  const meal = wish.meal ?? timeOfDay()
  const snack = /snack|late-night/.test(meal)
  const breakfast = /breakfast|brunch|nashta/.test(meal)
  const score = (d: Dish) => {
    const name = d.name.toLowerCase()
    const suitable = snack ? /vada|chaat|roll|puri|pav|dabeli/.test(name)
      : breakfast ? /idli|dosa|upma|vada|paratha/.test(name)
      : /thali|biryani|rice|dal|paneer|dosa|noodles|salad|chicken|khichdi|curry/.test(name)
    const light = wish.light && /idli|salad|sprouts|upma|bowl|khichdi/.test(name)
    const proteinBoost = wish.protein && estimateNutrition(d.name).protein >= 16
    const weatherFit = wish.weather === 'rainy' ? /vada|bhaji|chaat|sambar|manchurian|chilli|noodles|biryani|paratha|masala|khichdi|roll|puri|dabeli|gulab/.test(name)
      : wish.weather === 'cold' ? /biryani|masala|rogan|kadai|butter|dal|khichdi|manchurian|noodles|paratha|gulab|curry/.test(name)
      : wish.weather === 'hot' ? /salad|sprouts|idli|lemon rice|custard|rasmalai|quinoa|bowl|dosa|upma/.test(name) : false
    return d.rating + (suitable ? 0.5 : 0) + (light ? 3 : 0) + (proteinBoost ? 3.5 : 0) + (weatherFit ? 0.8 : 0)
      - (d.price > budget ? 5 : 0) - d.eta_minutes * (wish.fast ? 2 : 0.01)
      - d.price * (wish.cheap ? 2 : 0.0006)
  }
  const names = new Set<string>()
  return dishes.slice().sort((a, b) => score(b) - score(a)).filter(d => {
    const base = d.name.split(' (')[0]
    if (names.has(base)) return false
    names.add(base)
    return true
  })
}
