import type { Diet, Dish, Search } from './contract.js'

/** Only these restrictions carry over to additional items in the same order. */
export type Limits = Pick<Search, 'diet' | 'exclude_allergens' | 'max_eta_minutes'> & {
  max_total?: number
}

export type Weather = 'rainy' | 'cold' | 'hot'

export type Wish = Limits & Pick<Search, 'cuisine' | 'min_spice' | 'max_spice' | 'min_rating' | 'restaurant_id'> & {
  restaurant?: string
  dish?: string
  dish_id?: string
  quantity?: number
  meat?: boolean
  meal?: string
  weather?: Weather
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
    .replace(/[?!,;:()_-]+/g, ' ').replace(/\.(?!\d)/g, ' ').replace(/\s+/g, ' ').trim()
}

const allergen = /\b(tree nuts?|peanuts?|groundnuts?|nuts?|cashews?|walnuts?|almonds?|kaju|badam|akhrot|moongphali|mungfali|dairy|milk|lactose|doodh|wheat|gluten|gehun|maida|soy(?:a|beans?)?|shellfish|eggs?|anda)\b/g

function exclusions(text: string) {
  const avoid = new Set<string>()
  for (const match of text.matchAll(allergen)) {
    const word = match[0]
    const before = text.slice(0, match.index)
    const after = text.slice(match.index! + word.length)
    if (!/\b(?:no|without|allergic|allergies|allergy|avoid|exclude|bina|skip|free of|cant eat|cannot eat|dont eat)(?: [a-z]+){0,6} $/.test(before)
      && !/^ (?:free|allerg(?:y|ies|ic)|nahi|mat|se allergy|ke bina|intolerant)\b/.test(after)) continue
    if (/^(peanut|groundnut|moongphali|mungfali|nut)/.test(word)) avoid.add('peanut')
    if (/^(tree|cashew|almond|walnut|kaju|badam|akhrot|nut)/.test(word)) avoid.add('tree_nut')
    if (/^(dairy|milk|lactose|doodh)/.test(word)) avoid.add('dairy')
    if (/^(wheat|gluten|gehun|maida)/.test(word)) avoid.add('gluten')
    if (word.startsWith('soy')) avoid.add('soy')
    if (word === 'shellfish') avoid.add(word)
    if (/^(egg|anda)/.test(word)) avoid.add('egg')
  }
  if (/\beggless\b/.test(text)) avoid.add('egg')
  if (/\bvegan\b/.test(text)) { avoid.add('dairy'); avoid.add('egg') }
  return [...avoid]
}

const cuisines: [RegExp, string][] = [
  [/\b(chinese|indo chinese)\b/, 'Chinese'],
  [/\bsouth indian\b/, 'South Indian'], [/\bnorth indian\b/, 'North Indian'],
  [/\b(street food|street snacks?)\b/, 'Street Food'],
  [/\b(desserts?|sweets?|meetha|mithai)\b/, 'Desserts'],
  [/\bseafood\b/, 'Seafood'],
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

export function parse(sentence: string): Wish {
  const avoid = exclusions(sentence)
  const restaurant = sentence.match(/\b[a-z]+ (?:hub|express|point|junction|corner|co|kitchen|house|darbar|cafe) \d{1,3}\b/)?.[0]
  const restaurant_id = sentence.match(/\br\d{3}\b/)?.[0].toUpperCase()
  const dish_id = sentence.match(/\bd\d{4}\b/)?.[0].toUpperCase()
  let text = restaurant ? sentence.replace(restaurant, '') : sentence
  const allergyWord = text.match(/\b(?:allergic to|allergy to|avoid|without|no|bina) (?:any )?([a-z]+)\b/)?.[1]
    ?? text.match(/\b([a-z]+) (?:free|allergy|intolerance)\b/)?.[1]
  const unsupported = allergyWord && !allergyWord.match(allergen)
    && !/^(?:meat|non|spice|spicy|tree|more|extra|need|contact|limit|problem|worries|thanks|for|is|are|my|a|of|have)$/.test(allergyWord)
  if (avoid.includes('peanut')) text = text.replace(/\bpeanuts?\b/g, '')
  if (avoid.includes('egg')) text = text.replace(/\b(?:eggs?|anda)\b/g, '')
  const amount = text.match(/(?:under|less than|below|up ?to|at most|within|max(?:imum)?|budget(?: of| is| to)?|no more than|tak) *(?:₹|rs\.?|inr)? *(\d+)(?![\d.])(?! *(?:min|hour|star|log|people))\b/)?.[1]
    ?? text.match(/(?:₹|rs\.?|inr) *(\d+)\b|\b(\d+) *(?:rupees?|rs\b|bucks|ke andar|tak)/)?.slice(1).find(Boolean)
  const eta = text.match(/\b(\d+) *(?:min(?:ute)?s?|mins?|minute|minute mein)\b/)?.[1]
  const count = text.match(/\b(?:for|quantity|make (?:it|that)|change (?:it )?to|do it for) (\d+|one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|chaar|paanch)\b(?! *(?:rupee|rs|mins?|minute|hour))/)?.[1]
    ?? text.match(/(?:^|\b(?:get|add|order|chahiye|send|want|me|need|give|make|just|only|remove|to|please|mujhe) )(\d+|one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|chaar|paanch)\b(?! *(?:rupee|rs|min|hour|star|you|it|this|that|i |we |not|nahi|ke |tak|\.|\+))/)?.[1]
    ?? text.match(/\b(\d+) *(?:x\b|portions?|servings?|people|log)/)?.[1]
  const diet: Diet | undefined = /\bjain\b/.test(text) ? 'jain'
    : /\beggetarian\b/.test(text) ? 'eggetarian'
    : /\b(?:veg(?:etarian)?|vegan|shakahari|no meat|no non ?veg)\b/.test(text.replace(/\bnon veg\b/g, 'nonveg')) ? 'veg' : undefined
  const mild = /\b(?:mild|less spicy|not (?:too )?spicy|non spicy|no spicy|low spice|kam (?:teekha|tikha|spicy|mirchi)|milder|less heat)\b/.test(text)
  const hot = !mild && /\b(?:spicy|hot|teekha|tikha|mirchi|fiery|extra spice|chatpata)\b/.test(text)
  const spice = text.match(/\bspice(?: level)? ([0-5])\b/)?.[1]
  const rating = text.match(/\b([1-5](?:\.\d)?)\s*\+? *(?:stars?|rated|rating)\b|(?:rating|rated)(?: above| of| at least)? ([1-5](?:\.\d)?)/)?.slice(1).find(Boolean)
  const weather: Weather | undefined = /\b(?:rain|raining|rainy|monsoon|drizzle|barish|baaris|barsaat)\b/.test(text) ? 'rainy'
    : /\b(?:cold weather|chilly|winter|thand|freezing|breezy)\b/.test(text) ? 'cold'
    : /\b(?:hot weather|hot outside|hot day|summer|sunny|humid|garmi|heatwave|scorching)\b/.test(text) ? 'hot' : undefined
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
    light: /\b(?:light|healthy|lighter|low calorie|protein)\b/.test(text),
    fast: /\b(?:fast|fastest|quick|quickest|asap|jaldi|soonest)\b/.test(text),
    cheap: /\b(?:cheap|cheapest|budget friendly|affordable|sasta)\b/.test(text),
    browse: /\b(?:show|find|options?|suggest|suggestions?|recommend|list|browse|menu|what|any|dikhao|batao|bataiye|do you|available|can i see|which)\b/.test(text) && !/\b(?:order|add|buy|send|lao|mangao|mangwao|bhejo)\b/.test(text),
    surprise: /\b(?:surprise|choose|pick|recommend|popular|best|trending|top rated|anything|whatever)\b/.test(text),
    unknownAllergy: unsupported ? allergyWord : undefined,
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
    const weatherFit = wish.weather === 'rainy' ? /vada|bhaji|chaat|sambar|manchurian|chilli|noodles|biryani|paratha|masala|khichdi|roll|puri|dabeli|gulab/.test(name)
      : wish.weather === 'cold' ? /biryani|masala|rogan|kadai|butter|dal|khichdi|manchurian|noodles|paratha|gulab|curry/.test(name)
      : wish.weather === 'hot' ? /salad|sprouts|idli|lemon rice|custard|rasmalai|quinoa|bowl|dosa|upma/.test(name) : false
    return d.rating + (suitable ? 0.5 : 0) + (light ? 3 : 0) + (weatherFit ? 0.8 : 0)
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
