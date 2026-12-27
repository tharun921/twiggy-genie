import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { z } from 'zod'
import type { Dish, Profile, Restaurant } from './contract.js'
import { cities, datasetDish, datasetRestaurant, type SearchInput } from './schemas.js'
import { canonicalAllergens, canonicalCity, CommerceError, conflicts, dietFits } from './policy.js'

// Zod's explicit projections discard descriptions (including injections) at
// startup, before any restaurant record can reach an assistant or tool.
const dir = dirname(fileURLToPath(import.meta.url))
const findData = (candidates: string[]) => candidates.find(p => existsSync(p)) ?? candidates[0]
const restaurantsRaw = readFileSync(findData([
  resolve(process.cwd(), 'restaurants.json'),
  resolve(dir, '..', '..', 'restaurants.json'),
  resolve(dir, '..', 'restaurants.json'),
]), 'utf8')
const dishesRaw = readFileSync(findData([
  resolve(process.cwd(), 'dishes.json'),
  resolve(dir, '..', '..', 'dishes.json'),
  resolve(dir, '..', 'dishes.json'),
]), 'utf8')
const restaurants = new Map(datasetRestaurant.array().parse(JSON.parse(restaurantsRaw)).map(r => [r.id, r]))
const dishes = new Map(datasetDish.array().parse(JSON.parse(dishesRaw)).map(d => [d.id, d]))
const menus = new Map<string, z.infer<typeof datasetDish>[]>()
for (const dish of dishes.values()) {
  if (!menus.has(dish.restaurant_id)) menus.set(dish.restaurant_id, [])
  menus.get(dish.restaurant_id)!.push(dish)
}
if (restaurants.size !== 120 || dishes.size !== 3000 ||
  [...restaurants.keys()].some(id => menus.get(id)?.length !== 25)) {
  throw new Error('Invalid Twiggy dataset. Expected 120 unique restaurants with 25 dishes each.')
}

function located(profile: Profile, r: z.infer<typeof datasetRestaurant>): Restaurant {
  const [cityLat, cityLng] = cities[canonicalCity(profile.city)]
  const lat = profile.lat ?? cityLat
  const lng = profile.lng ?? cityLng
  const radians = Math.PI / 180
  const hav = (angle: number) => Math.sin(angle * radians / 2) ** 2
  const chord = hav(r.lat - lat) + Math.cos(lat * radians) * Math.cos(r.lat * radians) * hav(r.lng - lng)
  const km = 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, chord)))
  const distance_km = Math.round(km * 100) / 100
  return { ...r, distance_km, travel_minutes: Math.ceil(distance_km * 60 / 25) }
}

function summarize(r: Restaurant, items: Dish[]): Restaurant {
  if (!items.length) return r
  return {
    ...r,
    min_price: Math.min(...items.map(d => d.price)),
    eta_minutes: Math.min(...items.map(d => d.eta_minutes)),
  }
}

export function lookup(profile: Profile, dishId: string) {
  const item = dishes.get(dishId.toUpperCase())
  if (!item) throw new CommerceError('DISH_NOT_FOUND', 'This dish is not on the menu.', 404)
  const restaurant = located(profile, restaurants.get(item.restaurant_id)!)
  const dish = { ...item, eta_minutes: item.prep_minutes + restaurant.travel_minutes }
  return { dish, restaurant }
}

export function assertAvailable(profile: Profile, dish: Dish, restaurant: Restaurant) {
  if (!restaurant.is_open) throw new CommerceError('RESTAURANT_CLOSED', restaurant.name + ' is closed.', 409)
  if (restaurant.city !== profile.city) throw new CommerceError('CITY_MISMATCH', 'This restaurant does not deliver to ' + profile.city + '.')
  const reasons = conflicts(profile, dish)
  if (reasons.length) {
    const code = dietFits(profile.diet, dish) ? 'ALLERGEN_CONFLICT' : 'DIET_CONFLICT'
    throw new CommerceError(code, dish.name + ' conflicts with your profile (' + reasons.join(', ') + ').')
  }
}

export function getMenu(profile: Profile, id: string, safeOnly = false) {
  const source = restaurants.get(id.toUpperCase())
  if (!source) throw new CommerceError('RESTAURANT_NOT_FOUND', 'Restaurant not found.', 404)
  const restaurant = located(profile, source)
  const items = menus.get(source.id)!.map(item => {
    const reasons = conflicts(profile, item)
    const eta_minutes = item.prep_minutes + restaurant.travel_minutes
    return { ...item, eta_minutes, compatible: !reasons.length, conflicts: reasons }
  }).filter(item => !safeOnly || item.compatible)
  return { restaurant: summarize(restaurant, items), dishes: items }
}

export function search(profile: Profile, filters: SearchInput) {
  if (filters.city && canonicalCity(filters.city) !== profile.city) {
    throw new CommerceError('CITY_MISMATCH', 'Update your delivery city before searching there.')
  }
  const tokens = filters.query?.toLowerCase().trim().split(/\s+/) ?? []
  const exclusions = canonicalAllergens(filters.exclude_allergens ?? [])
  const results: Restaurant[] = []
  const matches: Dish[] = []
  for (const r of restaurants.values()) {
    if (!r.is_open || r.city !== profile.city ||
        (filters.restaurant_id && r.id !== filters.restaurant_id.toUpperCase()) ||
        (filters.cuisine && !r.cuisine.toLowerCase().includes(filters.cuisine.toLowerCase())) ||
        r.rating < (filters.min_rating ?? 0)) continue
    const { restaurant, dishes } = getMenu(profile, r.id, true)
    const found = dishes.filter(d => {
      if (filters.veg === true && d.veg_type !== 'veg') return false
      if (filters.veg === false && d.veg_type !== 'nonveg') return false
      if (filters.diet && !dietFits(filters.diet, d)) return false
      if (exclusions.some(label => d.allergens.includes(label))) return false
      if (d.price < (filters.min_price ?? 0) || d.price > (filters.max_price ?? Infinity) ||
          d.rating < (filters.min_dish_rating ?? 0) || d.eta_minutes > (filters.max_eta_minutes ?? Infinity) ||
          d.spice_level < (filters.min_spice ?? 0) || d.spice_level > (filters.max_spice ?? 5)) return false
      const text = [r.id, r.name, r.city, r.cuisine, d.id, d.name].join(' ').toLowerCase()
      return tokens.every(word => text.includes(word))
    })
    if (found.length) {
      results.push(summarize(restaurant, found))
      matches.push(...found)
    }
  }
  results.sort((a, b) => b.rating - a.rating || a.travel_minutes - b.travel_minutes)
  matches.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.price - b.price)
  return { restaurants: results, dishes: matches.slice(0, filters.limit ?? 25) }
}

const allCuisines = [...new Set([...restaurants.values()].map(r => r.cuisine))]

export function browseAvailability(
  profile: Profile,
  filters: { query?: string; cuisine?: string; max_price?: number; min_rating?: number; veg?: boolean } = {},
) {
  const tokens = filters.query?.toLowerCase().trim().split(/\s+/).filter(Boolean) ?? []
  const localCounts = new Map<string, number>()
  const otherMap = new Map<string, { cities: Map<string, number>; closedHere: number }>()
  for (const c of allCuisines) otherMap.set(c, { cities: new Map(), closedHere: 0 })
  const closedHere: string[] = []
  const matchingCities = new Map<string, { count: number; cuisines: Set<string> }>()

  for (const r of restaurants.values()) {
    const cityProfile = r.city === profile.city ? profile : { ...profile, city: r.city }
    const { dishes: safeDishes } = getMenu(cityProfile, r.id, true)
    if (r.is_open && safeDishes.length > 0) {
      if (r.city === profile.city) {
        localCounts.set(r.cuisine, (localCounts.get(r.cuisine) ?? 0) + 1)
      } else {
        const entry = otherMap.get(r.cuisine)!
        entry.cities.set(r.city, (entry.cities.get(r.city) ?? 0) + 1)
      }
    } else if (!r.is_open && r.city === profile.city) {
      otherMap.get(r.cuisine)!.closedHere++
    }

    const cuisineMatch = !filters.cuisine || r.cuisine.toLowerCase().includes(filters.cuisine.toLowerCase())
    if (!cuisineMatch || r.rating < (filters.min_rating ?? 0)) continue
    const matchingDishes = safeDishes.filter(d => {
      if (filters.veg === true && d.veg_type !== 'veg') return false
      if (d.price > (filters.max_price ?? Infinity)) return false
      const text = [r.id, r.name, r.city, r.cuisine, d.id, d.name].join(' ').toLowerCase()
      return tokens.every(word => text.includes(word))
    })
    if (!matchingDishes.length) continue
    if (!r.is_open && r.city === profile.city) {
      closedHere.push(`${r.name} (${r.cuisine})`)
      continue
    }
    if (r.is_open && r.city !== profile.city) {
      const hit = matchingCities.get(r.city) ?? { count: 0, cuisines: new Set<string>() }
      hit.count++
      hit.cuisines.add(r.cuisine)
      matchingCities.set(r.city, hit)
    }
  }

  const localCuisines = [...localCounts.entries()]
    .map(([cuisine, count]) => ({ cuisine, count }))
    .sort((a, b) => b.count - a.count || a.cuisine.localeCompare(b.cuisine))

  const otherCuisines = allCuisines
    .filter(c => !localCounts.has(c))
    .map(c => {
      const info = otherMap.get(c)!
      return {
        cuisine: c,
        cities: [...info.cities.entries()].map(([city, count]) => ({ city, count })).sort((a, b) => b.count - a.count),
        closedHere: info.closedHere,
      }
    })
    .filter(item => item.cities.length > 0 || item.closedHere > 0)

  const suggestedCities = [...matchingCities.entries()]
    .map(([city, info]) => ({ city, count: info.count, cuisines: [...info.cuisines] }))
    .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city))

  return { localCuisines, otherCuisines, closedHere, matchingCities: suggestedCities }
}
