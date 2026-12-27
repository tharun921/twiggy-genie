export type Diet = 'veg'|'jain'|'eggetarian'|'nonveg'
export type Profile = {
  name:string; email?:string|null; city:string; address:string; diet:Diet; allergens:string[]; budget:number;
  lat?:number; lng?:number
}
export type Restaurant = {
  id:string; name:string; city:string; cuisine:string; rating:number; is_open:boolean;
  lat:number; lng:number; open_hours:string; price_band:number; distance_km:number; travel_minutes:number;
  eta_minutes?:number; min_price?:number
}
export type Dish = {
  id:string; restaurant_id:string; name:string; veg_type:'veg'|'egg'|'nonveg'; jain_friendly:boolean;
  spice_level:number; allergens:string[]; price:number; prep_minutes:number; rating:number;
  eta_minutes:number; compatible?:boolean; conflicts?:string[]
}
export type Cart = {
  items: {dish:Dish;quantity:number}[]; total:number; restaurant:Restaurant|null; eta_minutes:number;
  over_budget:boolean; high_value:boolean; revision:number
}
export type Preview = {cart:Cart;confirmation_id:string;expires_at:string;requires_extra_confirmation:boolean}
export type Order = {
  order_id:string; status:'PLACED'|'ACCEPTED'|'PREPARING'|'OUT_FOR_DELIVERY'|'DELIVERED'|'CANCELLED';
  cart:Cart; created_at:string; address:string
}
export type Placement = {order:Order}|{requires_extra_confirmation:true;confirmation_id:string;expires_at:string;cart:Cart}
export type Search = {
  query?:string; city?:string; cuisine?:string; veg?:boolean; diet?:Diet; exclude_allergens?:string[];
  min_rating?:number; max_price?:number; max_eta_minutes?:number; min_spice?:number; max_spice?:number;
  restaurant_id?:string; limit?:number
}
export type ToolInputs = {
  search_restaurants:Search
  get_menu:{restaurant_id:string;safe_only?:boolean}
  add_to_cart:{dish_id:string;quantity?:number;mode?:'add'|'set'|'replace';replace_dish_id?:string}
  view_cart:Record<string, never>
  clear_cart:Record<string, never>
  preview_order:Record<string, never>
  place_order:{confirmation_id:string}
  track_order:{order_id:string}
  cancel_order:{order_id:string}
}
export type ToolOutputs = {
  search_restaurants:{restaurants:Restaurant[];dishes:Dish[]}
  get_menu:{restaurant:Restaurant;dishes:Dish[]}
  add_to_cart:Cart
  view_cart:Cart
  clear_cart:Cart
  preview_order:Preview
  place_order:Placement
  track_order:Order
  cancel_order:Order
}
export type ToolName = keyof ToolInputs
export type Call = <K extends ToolName>(name:K,args:ToolInputs[K])=>Promise<ToolOutputs[K]>
export type AgentContext = {
  text:string; profile:Profile; orders:Order[]; call:Call; state:Record<string,unknown>
}
export type AgentResult = {
  text:string; kind:'clarify'|'alternative'|'refuse'|'suggest'|'preview'|'reconfirm'|'placed'|'tracking'|'cancelled'|'info';
  dishes?:Dish[]; order?:Order; cost_usd?:number; model?:string
  kitchens?:Record<string,string>; quantity?:number
  preview?:{revision:number;expires_at:string;address:string;question:string;warning:string}
}
export type ToolEvent = {
  type:'tool'; name:ToolName; args:Record<string,unknown>; ms:number; summary:string; ok:boolean
}
export type Turn = {
  text:string; result:AgentResult; tools:ToolEvent[]; cart:Cart; time:number
}
export type ChatEvent = ToolEvent | {type:'delta';text:string} | {type:'done';result:AgentResult;cart:Cart} | {type:'error';message:string}
