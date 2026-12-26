import { z } from 'zod'
import type { ToolName } from './contract.js'

export const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg'])
export const allergyList = z.array(z.string().trim().min(1).max(40)).max(30)
export const cities = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Pune: [18.5204, 73.8567],
  Chennai: [13.0827, 80.2707],
} as const

const location = {
  city: z.string().trim().min(1).max(60),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
}

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(80),
  address: z.string().trim().min(1).max(250),
  ...location,
  budget: z.number().int().min(0).max(1_000_000),
  diet,
  allergens: allergyList,
})
export const credentials = z.object({
  email: z.string().trim().max(254).email().toLowerCase(),
  password: z.string().min(8).max(128),
})

const restaurantId = z.string().regex(/^R\d{3}$/i)
const dishId = z.string().regex(/^D\d{4}$/i)
const rating = z.number().min(0).max(5)
const spice = z.number().int().min(0).max(5)
const amount = z.number().int().nonnegative()
const restaurant = z.object({
  id: restaurantId,
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating,
  is_open: z.boolean(),
  lat: z.number(),
  lng: z.number(),
  open_hours: z.string(),
  price_band: z.number().int(),
  distance_km: z.number().nonnegative(),
  travel_minutes: amount,
  eta_minutes: amount.optional(),
  min_price: amount.optional(),
})
const dish = z.object({
  id: dishId,
  restaurant_id: restaurantId,
  name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: spice,
  allergens: z.array(z.string()),
  price: amount,
  prep_minutes: amount,
  rating,
  eta_minutes: amount,
})
export const datasetRestaurant = restaurant.omit({
  distance_km: true,
  travel_minutes: true,
  eta_minutes: true,
  min_price: true,
})
export const datasetDish = dish.omit({ eta_minutes: true })
const menuDish = dish.extend({ compatible: z.boolean(), conflicts: z.array(z.string()) })

const cart = z.object({
  items: z.array(z.object({ dish, quantity: z.number().int().positive() })),
  total: amount,
  restaurant: restaurant.nullable(),
  eta_minutes: amount,
  over_budget: z.boolean(),
  high_value: z.boolean(),
  revision: amount,
})
const order = z.object({
  order_id: z.string(),
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
  cart,
  created_at: z.string(),
  address: z.string(),
})
const preview = z.object({
  cart,
  confirmation_id: z.string(),
  expires_at: z.string(),
  requires_extra_confirmation: z.boolean(),
})

const orderRef = z.strictObject({ order_id: z.string().min(1).max(100) })
const maxEta = amount.optional()
const searchInput = z.strictObject({
  query: z.string().max(200).optional().describe('Keywords in dish, restaurant, cuisine or ID. All words must match.'),
  restaurant_id: restaurantId.optional(),
  city: location.city.optional().describe('Defaults to the saved delivery city.'),
  cuisine: z.string().trim().min(1).max(80).optional(),
  veg: z.boolean().optional().describe('True for vegetarian dishes only, false for meat/seafood only.'),
  diet: diet.optional().describe('Additional diet restriction. Cannot relax the profile.'),
  exclude_allergens: allergyList.optional().describe('Additional exclusions: peanut, tree_nut, shellfish, gluten, dairy, egg, soy.'),
  min_rating: rating.optional().describe('Minimum restaurant rating.'),
  min_dish_rating: rating.optional(),
  min_price: amount.optional(),
  max_price: amount.optional().describe('Maximum per-dish price in INR.'),
  max_eta_minutes: maxEta.describe('Maximum preparation plus travel in minutes.'),
  min_spice: spice.optional(),
  max_spice: spice.optional(),
  limit: z.number().int().min(1).max(500).optional().describe('Maximum dishes to return. Defaults to 25.'),
})
const editInput = z.strictObject({
  dish_id: dishId,
  quantity: z.number().int().min(0).max(100).optional().describe('Default 1. Zero only with set to remove.'),
  mode: z.enum(['add', 'set', 'replace']).optional().describe('Increment (default), set exact quantity, or swap an existing dish.'),
  replace_dish_id: dishId.optional().describe('For replace: existing item ID to remove atomically.'),
})

export type SearchInput = z.infer<typeof searchInput>
export type EditInput = z.infer<typeof editInput>

const empty = z.strictObject({})
export const tools = {
  search_restaurants: {
    description: 'Find open restaurants and matching dishes near the signed-in user. Profile diet and allergy filters always apply. Prices in INR. Use a dish id to add to cart.',
    inputSchema: searchInput,
    outputSchema: z.object({ restaurants: z.array(restaurant), dishes: z.array(dish) }),
  },
  get_menu: {
    description: 'Read a full menu. Each dish has compatible and conflicts for the saved diet and allergies. Set safe_only for compatible dishes only. Check is_open and city before ordering.',
    inputSchema: z.strictObject({ restaurant_id: restaurantId, safe_only: z.boolean().optional() }),
    outputSchema: z.object({ restaurant, dishes: z.array(menuDish) }),
  },
  add_to_cart: {
    description: 'Add or edit a dish in a single-restaurant cart. Diet, allergen, city and open status are checked. A change invalidates any previous preview.',
    inputSchema: editInput,
    outputSchema: cart,
  },
  view_cart: {
    description: 'Show the current cart, total in INR, estimated arrival and budget flags.',
    inputSchema: empty,
    outputSchema: cart,
  },
  clear_cart: {
    description: 'Remove all items from the signed-in user’s cart and invalidate its preview.',
    inputSchema: empty,
    outputSchema: cart,
  },
  preview_order: {
    description: 'Review the exact cart and issue a single-use confirmation ID. Show items, total, ETA and budget warnings, then wait for an explicit yes before calling place_order.',
    inputSchema: empty,
    outputSchema: preview,
  },
  place_order: {
    description: 'Use a fresh preview ID only after explicit user approval. If over budget or above ₹2,000, no order is placed on the first call. Ask again and use the newly returned ID only after a second yes.',
    inputSchema: z.strictObject({ confirmation_id: z.string().min(1).max(128) }),
    // The MCP root must be an object. Success contains order. A second
    // challenge contains the full preview with requires_extra_confirmation.
    outputSchema: preview.partial().extend({ order: order.optional() }),
  },
  track_order: {
    description: 'Look up one of the signed-in user’s orders by ID.',
    inputSchema: orderRef,
    outputSchema: order,
  },
  cancel_order: {
    description: 'Cancel an order belonging to the signed-in user before preparation begins.',
    inputSchema: orderRef,
    outputSchema: order,
  },
} satisfies Record<ToolName, {
  description: string
  inputSchema: z.ZodObject
  outputSchema: z.ZodObject
}>
