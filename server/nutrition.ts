import type { Cart, Dish } from './contract.js'

export type Nutrition = {
  calories: number
  protein: number
  carbs: number
  fat: number
  fiber: number
  highlights: string
}

const baseNutrition: Record<string, Nutrition> = {
  'Aloo Paratha': { calories: 330, protein: 7, carbs: 46, fat: 13, fiber: 4, highlights: 'Whole-wheat flatbread stuffed with spiced potato' },
  'Bhel Puri': { calories: 220, protein: 5, carbs: 36, fat: 6, fiber: 4, highlights: 'Puffed rice, sev, chutneys, onion & tomato' },
  'Butter Chicken': { calories: 490, protein: 30, carbs: 14, fat: 35, fiber: 2, highlights: 'Tandoori chicken simmered in tomato-butter gravy' },
  'Chettinad Chicken': { calories: 420, protein: 32, carbs: 10, fat: 28, fiber: 2, highlights: 'Peppery roasted spice chicken curry' },
  'Chicken Kathi Roll': { calories: 380, protein: 24, carbs: 38, fat: 14, fiber: 3, highlights: 'Grilled chicken & spiced veggies wrapped in paratha' },
  'Chilli Paneer': { calories: 360, protein: 18, carbs: 22, fat: 22, fiber: 2, highlights: 'Cottage cheese tossed with capsicum, soy & chilli' },
  'Chocolate Brownie': { calories: 340, protein: 5, carbs: 42, fat: 17, fiber: 3, highlights: 'Baked cocoa fudge square' },
  'Chole Bhature': { calories: 520, protein: 14, carbs: 64, fat: 23, fiber: 8, highlights: 'Spiced chickpeas (good plant protein) with fried bhature' },
  'Crab Masala': { calories: 330, protein: 28, carbs: 9, fat: 20, fiber: 2, highlights: 'Coastal crab cooked in aromatic masala' },
  'Dabeli': { calories: 270, protein: 6, carbs: 40, fat: 9, fiber: 3, highlights: 'Spiced potato bun with pomegranate & roasted peanuts' },
  'Dal Makhani': { calories: 380, protein: 14, carbs: 36, fat: 20, fiber: 7, highlights: 'Slow-simmered black lentils & kidney beans in cream' },
  'Egg Biryani': { calories: 470, protein: 19, carbs: 58, fat: 17, fiber: 3, highlights: 'Spiced basmati rice layered with boiled eggs' },
  'Egg Fried Rice': { calories: 410, protein: 15, carbs: 54, fat: 15, fiber: 2, highlights: 'Wok-tossed rice with scrambled egg & aromatics' },
  'Fish Fry': { calories: 320, protein: 27, carbs: 8, fat: 20, fiber: 1, highlights: 'Marinated pan-seared fish fillet' },
  'Fruit Custard': { calories: 230, protein: 5, carbs: 38, fat: 7, fiber: 2, highlights: 'Chilled vanilla milk custard with seasonal fruit' },
  'Grilled Chicken Bowl': { calories: 430, protein: 38, carbs: 34, fat: 14, fiber: 5, highlights: 'High-protein grilled chicken breast with grains & greens' },
  'Gulab Jamun': { calories: 310, protein: 4, carbs: 48, fat: 12, fiber: 1, highlights: 'Milk-solid dumplings soaked in saffron syrup' },
  'Hyderabadi Chicken Biryani': { calories: 560, protein: 29, carbs: 60, fat: 22, fiber: 3, highlights: 'Dum-cooked basmati rice with marinated chicken' },
  'Idli Sambar': { calories: 260, protein: 9, carbs: 48, fat: 3, fiber: 5, highlights: 'Steamed fermented rice-lentil cakes with lentil sambar' },
  'Jeera Rice': { calories: 300, protein: 6, carbs: 56, fat: 6, fiber: 1, highlights: 'Cumin-tempered basmati rice' },
  'Kadai Paneer': { calories: 390, protein: 18, carbs: 16, fat: 28, fiber: 3, highlights: 'Cottage cheese & bell peppers in roasted coriander-tomato gravy' },
  'Kung Pao Chicken': { calories: 410, protein: 28, carbs: 24, fat: 22, fiber: 3, highlights: 'Stir-fried chicken with peppers, soy sauce & peanuts' },
  'Lemon Rice': { calories: 310, protein: 6, carbs: 52, fat: 9, fiber: 2, highlights: 'Tempered tangy rice with curry leaves & lentils' },
  'Masala Dosa': { calories: 350, protein: 8, carbs: 52, fat: 12, fiber: 4, highlights: 'Crispy fermented rice-lentil crepe with spiced potato masala' },
  'Medu Vada': { calories: 290, protein: 9, carbs: 32, fat: 14, fiber: 4, highlights: 'Crisp fried urad-dal lentil fritters with chutney & sambar' },
  'Millet Khichdi': { calories: 310, protein: 11, carbs: 48, fat: 8, fiber: 6, highlights: 'Light millet & moong-dal comfort bowl' },
  'Mutton Biryani': { calories: 620, protein: 28, carbs: 58, fat: 30, fiber: 3, highlights: 'Slow-cooked basmati rice with tender spiced mutton' },
  'Mysore Masala Dosa': { calories: 390, protein: 9, carbs: 54, fat: 15, fiber: 4, highlights: 'Spicy red-garlic chutney dosa stuffed with potato masala' },
  'Paneer Biryani': { calories: 510, protein: 19, carbs: 58, fat: 22, fiber: 4, highlights: 'Fragrant dum biryani layered with marinated paneer cubes' },
  'Paneer Butter Masala': { calories: 440, protein: 17, carbs: 18, fat: 33, fiber: 2, highlights: 'Paneer cubes in rich creamy tomato-cashew gravy' },
  'Paneer Tikka Salad': { calories: 340, protein: 22, carbs: 14, fat: 22, fiber: 4, highlights: 'Char-grilled paneer cubes over crisp greens & dressing' },
  'Pani Puri': { calories: 210, protein: 5, carbs: 36, fat: 5, fiber: 4, highlights: 'Crisp puris filled with spiced chickpeas, potato & tangy water' },
  'Pav Bhaji': { calories: 430, protein: 10, carbs: 56, fat: 18, fiber: 6, highlights: 'Buttered vegetable mash served with toasted pav buns' },
  'Peanut Chikki': { calories: 280, protein: 9, carbs: 29, fat: 14, fiber: 3, highlights: 'Roasted peanut & jaggery brittle' },
  'Prawn Curry': { calories: 350, protein: 26, carbs: 10, fat: 22, fiber: 2, highlights: 'Succulent prawns in spiced coconut-tomato gravy' },
  'Quinoa Salad': { calories: 310, protein: 13, carbs: 38, fat: 12, fiber: 6, highlights: 'Complete-protein quinoa tossed with roasted veggies & herbs' },
  'Rasmalai': { calories: 270, protein: 8, carbs: 34, fat: 11, fiber: 0, highlights: 'Cottage cheese patties poached in saffron cardamom milk' },
  'Rava Upma': { calories: 280, protein: 7, carbs: 44, fat: 8, fiber: 3, highlights: 'Roasted semolina cooked with mustard seeds & vegetables' },
  'Rogan Josh': { calories: 460, protein: 27, carbs: 10, fat: 34, fiber: 2, highlights: 'Slow-braised Kashmiri mutton curry' },
  'Schezwan Fried Rice': { calories: 390, protein: 9, carbs: 56, fat: 14, fiber: 3, highlights: 'Spicy Schezwan pepper tossed vegetable fried rice' },
  'Sprouts Chaat': { calories: 240, protein: 14, carbs: 34, fat: 5, fiber: 8, highlights: 'High-protein sprouted moong & chickpeas with lemon & spices' },
  'Vada Pav': { calories: 310, protein: 7, carbs: 44, fat: 12, fiber: 3, highlights: 'Spiced potato fritter in a soft bun with garlic chutney' },
  'Veg Dum Biryani': { calories: 420, protein: 10, carbs: 62, fat: 14, fiber: 5, highlights: 'Aromatic vegetable & paneer/nut-garnished basmati biryani' },
  'Veg Hakka Noodles': { calories: 380, protein: 9, carbs: 56, fat: 13, fiber: 4, highlights: 'Stir-fried wheat noodles with cabbage, carrot & peppers' },
  'Veg Manchurian': { calories: 350, protein: 8, carbs: 40, fat: 17, fiber: 3, highlights: 'Crispy veggie balls in tangy soy-garlic glaze' },
  'Veg Thali': { calories: 640, protein: 21, carbs: 86, fat: 22, fiber: 10, highlights: 'Balanced platter with dal, paneer/veg sabzi, roti, rice & curd' },
  'Veg Thali (Coastal)': { calories: 610, protein: 20, carbs: 84, fat: 21, fiber: 9, highlights: 'Coastal platter with coconut-spiced curry, dal, steamed rice, chapati & pickle' },
}

export function estimateNutrition(dishName: string): Nutrition {
  const baseName = dishName.replace(/\s*\((?:Regular|Large|Combo|Special)\)/g, '').trim()
  const base = baseNutrition[baseName] ?? { calories: 350, protein: 12, carbs: 44, fat: 14, fiber: 3, highlights: 'Freshly prepared dish' }
  const mult = /\(Large\)/i.test(dishName) ? 1.35 : /\(Combo\)/i.test(dishName) ? 1.25 : /\(Special\)/i.test(dishName) ? 1.15 : 1
  return {
    calories: Math.round(base.calories * mult),
    protein: Math.round(base.protein * mult),
    carbs: Math.round(base.carbs * mult),
    fat: Math.round(base.fat * mult),
    fiber: Math.round(base.fiber * mult),
    highlights: base.highlights,
  }
}

export function formatDishNutrition(dish: Dish, quantity = 1): string {
  const n = estimateNutrition(dish.name)
  const p = n.protein * quantity
  const cal = n.calories * quantity
  const carbs = n.carbs * quantity
  const fat = n.fat * quantity
  const fiber = n.fiber * quantity
  const dietTag = dish.jain_friendly ? 'Jain-friendly veg' : dish.veg_type === 'veg' ? 'Veg' : dish.veg_type === 'egg' ? 'Eggetarian' : 'Non-veg'
  const allergyText = dish.allergens.length ? dish.allergens.join(', ').replaceAll('_', ' ') : 'none labelled'
  return `${quantity} × ${dish.name} (${dietTag}, Spice ${dish.spice_level}/5, ₹${dish.price * quantity}):\n`
    + `• Estimated nutrition: ~${p}g protein · ~${cal} kcal · ~${carbs}g carbs · ~${fat}g fat · ~${fiber}g fiber\n`
    + `• Ingredients highlight: ${n.highlights}\n`
    + `• Labelled allergens: ${allergyText}`
}

export function formatCartNutrition(cart: Cart): string {
  let protein = 0, calories = 0, carbs = 0, fat = 0, fiber = 0
  const lines = cart.items.map(({ dish, quantity }) => {
    const n = estimateNutrition(dish.name)
    protein += n.protein * quantity
    calories += n.calories * quantity
    carbs += n.carbs * quantity
    fat += n.fat * quantity
    fiber += n.fiber * quantity
    return `• ${quantity} × ${dish.name}: ~${n.protein * quantity}g protein, ~${n.calories * quantity} kcal (${n.highlights})`
  })
  return `Nutrition breakdown for your cart (${cart.restaurant?.name}, ₹${cart.total}, ${cart.eta_minutes} min ETA):\n`
    + lines.join('\n')
    + `\nTotal estimated macros: ~${protein}g protein · ~${calories} kcal · ~${carbs}g carbs · ~${fat}g fat · ~${fiber}g fiber.\n`
    + `(Estimated from typical Indian serving portions; menu records only certify allergens, diet & spice.)`
}
