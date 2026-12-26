import type { z } from 'zod'
import type { Diet, Dish, Profile } from './contract.js'
import { cities, profileSchema } from './schemas.js'

export class CommerceError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message)
  }
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  const error = result.error.issues[0]
  const field = error.path.join('.') || 'Request'
  throw new CommerceError('BAD_INPUT', field + ': ' + error.message)
}

export function canonicalCity(value: string): keyof typeof cities {
  const city = value.trim().toLowerCase().replace(/^bangalore$/, 'bengaluru').replace(/^new delhi$/, 'delhi')
  const match = Object.keys(cities).find(c => c.toLowerCase() === city)
  if (match) return match as keyof typeof cities
  throw new CommerceError('INVALID_CITY', 'Choose a delivery city from ' + Object.keys(cities).join(', ') + '.')
}

// Unsupported allergens are never silently dropped. The seed only provides
// these seven labels, so no claims about unlabelled ingredients can be made.
const aliases = new Map<string, string[]>([
  ['peanut', ['peanut']], ['groundnut', ['peanut']],
  ['tree_nut', ['tree_nut']], ['treenut', ['tree_nut']],
  ['almond', ['tree_nut']], ['cashew', ['tree_nut']], ['walnut', ['tree_nut']],
  ['nut', ['peanut', 'tree_nut']],
  ['shellfish', ['shellfish']], ['shell_fish', ['shellfish']], ['prawn', ['shellfish']], ['shrimp', ['shellfish']], ['crab', ['shellfish']],
  ['gluten', ['gluten']], ['wheat', ['gluten']],
  ['dairy', ['dairy']], ['milk', ['dairy']], ['lactose', ['dairy']],
  ['soy', ['soy']], ['soya', ['soy']], ['soybean', ['soy']], ['egg', ['egg']],
])

export function canonicalAllergens(input: string[]): string[] {
  const result = new Set<string>()
  for (const label of input) {
    const normalized = label.toLowerCase().replace(/[-\s]+/g, '_').replace(/s$/, '')
    const terms = aliases.get(normalized)
    if (!terms) throw new CommerceError('UNKNOWN_ALLERGEN', 'Only peanut, tree nut, dairy, egg, gluten, soy and shellfish are labelled in this catalogue.')
    for (const term of terms) result.add(term)
  }
  return [...result]
}

export function normalizeProfile(value: unknown): Profile {
  const profile = parse(profileSchema, value)
  const city = canonicalCity(profile.city)
  if ((profile.lat === undefined) !== (profile.lng === undefined)) {
    throw new CommerceError('INCOMPLETE_LOCATION', 'Provide both delivery coordinates or neither.')
  }
  return { ...profile, city, allergens: canonicalAllergens(profile.allergens) }
}

type Food = Pick<Dish, 'veg_type' | 'jain_friendly' | 'allergens'>

export function dietFits(diet: Diet, food: Food): boolean {
  switch (diet) {
    case 'jain': return food.veg_type === 'veg' && food.jain_friendly
    case 'veg': return food.veg_type === 'veg'
    case 'eggetarian': return food.veg_type !== 'nonveg'
    case 'nonveg': return true
  }
}

export function conflicts(profile: Profile, food: Food): string[] {
  const reasons = food.allergens.filter(name => profile.allergens.includes(name))
  if (!dietFits(profile.diet, food)) reasons.push(profile.diet + ' diet')
  return reasons
}
