import { supabase } from "../../lib/supabase";
import { ALL_PAYMENTS, type OnlinePayStatus, type PaymentMethod, type StoreInfo, type StoreProduct, type StorePromotion } from "./storefront-logic";

// Tienda online (migración 266). La tienda pública solo usa store_public y store_place_order (habilitadas sin usuario).
// Si la página no tiene servidor (vista previa demo), muestra una tienda de ejemplo para ver cómo queda.

export interface PublicStore {
  store: StoreInfo;
  categories: Array<{ id: string; name: string }>;
  products: StoreProduct[];
  promotions: StorePromotion[];
}

const DEMO: PublicStore = {
  store: { slug: "demo", name: "Súper de ejemplo", pickup: true, delivery: true, deliveryFee: 1500, freeDeliveryFrom: 30000, minOrder: 3000, deliveryZones: "Haedo, Morón y Ramos Mejía", hours: "Lunes a sábado de 8 a 21", whatsapp: "1155551234", message: "Los pedidos de la mañana salen a la tarde.", branch: "Centro", bannerTitle: "Ofertas de la semana", bannerText: "Hacé tu compra desde el celular y recibila en tu casa. Envío gratis desde $30.000." },
  categories: [
    { id: "alm", name: "Almacén" }, { id: "lac", name: "Lácteos" }, { id: "beb", name: "Bebidas" }, { id: "car", name: "Carnicería" },
    { id: "ver", name: "Verdulería" }, { id: "lim", name: "Limpieza" }, { id: "per", name: "Perfumería" }, { id: "kio", name: "Kiosco" }
  ],
  products: ([
    ["alm", "Yerba mate Don Anselmo 1 kg", 4200], ["alm", "Arroz largo fino Campo Sur 1 kg", 1450], ["alm", "Fideos tirabuzón Del Molino 500 g", 1100],
    ["alm", "Aceite de girasol La Pradera 1,5 l", 3900], ["alm", "Azúcar Santa Clara 1 kg", 1250], ["alm", "Café molido Cumbre 500 g", 6900],
    ["alm", "Puré de tomate Vallecito 520 g", 890], ["alm", "Harina 0000 Del Molino 1 kg", 1050], ["alm", "Atún al natural Río Claro 170 g", 2350],
    ["alm", "Dulce de leche Buen Día 400 g", 2100],
    ["lac", "Leche entera Granja Austral 1 l", 1290], ["lac", "Yogur bebible frutilla Buen Día 900 g", 1890], ["lac", "Manteca Campo Sur 200 g", 2390],
    ["lac", "Queso crema La Pradera 290 g", 2150], ["lac", "Crema de leche Santa Clara 200 ml", 1590],
    ["beb", "Gaseosa cola Vallecito 2,25 l", 2300], ["beb", "Agua mineral Río Claro 2 l", 900, false], ["beb", "Cerveza rubia El Ombú lata 473 ml", 1350],
    ["beb", "Vino tinto malbec Las Tres Hermanas 750 ml", 3800], ["beb", "Jugo de naranja Granja Austral 1 l", 2100],
    ["car", "Asado", 10900, true, "kg"], ["car", "Vacío", 12400, true, "kg"], ["car", "Carne picada común", 7200, true, "kg"], ["car", "Pollo entero", 3600, true, "kg"],
    ["car", "Milanesa de nalga", 13900, true, "kg"],
    ["ver", "Papa", 900, true, "kg"], ["ver", "Tomate redondo", 2100, true, "kg"], ["ver", "Banana", 1900, true, "kg"], ["ver", "Lechuga criolla", 2400, true, "kg"],
    ["lim", "Detergente Doña Pepa 750 ml", 1290], ["lim", "Lavandina Patagonia Fresca 2 l", 980], ["lim", "Jabón en polvo El Ombú 3 kg", 7900],
    ["per", "Shampoo Santa Clara 930 ml", 4900], ["per", "Papel higiénico Cumbre 12 rollos", 4300], ["per", "Pasta dental Río Claro 90 g", 1700],
    ["kio", "Alfajor de chocolate Doña Pepa", 650], ["kio", "Chocolate con leche Cumbre 100 g", 1900], ["kio", "Papas fritas Vallecito 250 g", 2300]
  ] as Array<[string, string, number, boolean?, "kg"?]>).map(([categoryId, name, price, inStock = true, unit], i) => ({
    id: String(i + 1), name, price, categoryId, inStock, unit: unit ?? "unit"
  })),
  promotions: [
    { kind: "nxm", n: 2, m: 1, productIds: ["4"] },
    { kind: "pct", pct: 20, productIds: ["6", "7"] },
    { kind: "nth_pct", n: 2, pct: 50, productIds: ["11", "12"] },
    { kind: "pct", pct: 15, categoryIds: ["lim"] },
    { kind: "payment_pct", pct: 10, accountName: "Mercado Pago" }
  ].map((x, i) => toPromotion({ id: `p${i}`, name: `Oferta ${i + 1}`, min_qty: null, price: null, cap: null, account_name: null, product_ids: [], category_ids: [], ...x, ...("productIds" in x ? { product_ids: x.productIds } : {}), ...("categoryIds" in x ? { category_ids: x.categoryIds } : {}), ...("accountName" in x ? { account_name: x.accountName } : {}) }))
};

export async function loadPublicStore(slug: string): Promise<PublicStore | null> {
  if (!supabase) return slug === "demo" ? DEMO : null;
  const { data, error } = await supabase.rpc("store_public", { p_slug: slug });
  if (error) throw new Error("No se pudo cargar la tienda. Probá de nuevo en un rato.");
  const r = (data ?? {}) as Record<string, unknown>;
  if (r.ok !== true) return null;
  const s = r.store as Record<string, unknown>;
  return {
    store: {
      slug: String(s.slug),
      name: String(s.name),
      pickup: s.pickup === true,
      delivery: s.delivery === true,
      deliveryFee: Number(s.delivery_fee ?? 0),
      freeDeliveryFrom: s.free_delivery_from === null || s.free_delivery_from === undefined ? null : Number(s.free_delivery_from),
      minOrder: Number(s.min_order ?? 0),
      deliveryZones: (s.delivery_zones as string | null) ?? null,
      hours: (s.hours as string | null) ?? null,
      whatsapp: (s.whatsapp as string | null) ?? null,
      message: (s.message as string | null) ?? null,
      branch: (s.branch as string | null) ?? null,
      bannerTitle: (s.banner_title as string | null) ?? null,
      bannerText: (s.banner_text as string | null) ?? null,
      paymentMethods: Array.isArray(s.payment_methods) ? (s.payment_methods as PaymentMethod[]) : ALL_PAYMENTS
    },
    categories: ((r.categories ?? []) as Array<{ id: string; name: string }>).map((c) => ({ id: String(c.id), name: String(c.name) })),
    products: ((r.products ?? []) as Array<Record<string, unknown>>).map((p) => ({
      id: String(p.id),
      name: String(p.name),
      unit: p.unit as StoreProduct["unit"],
      price: Number(p.price),
      categoryId: (p.category_id as string | null) ?? null,
      inStock: p.in_stock === true,
      image: (p.image as string | null) ?? null
    })),
    promotions: ((r.promotions ?? []) as Array<Record<string, unknown>>).map(toPromotion)
  };
}

function toPromotion(p: Record<string, unknown>): StorePromotion {
  return {
  id: String(p.id),
  name: String(p.name),
  kind: p.kind as StorePromotion["kind"],
  n: p.n === null || p.n === undefined ? null : Number(p.n),
  m: p.m === null || p.m === undefined ? null : Number(p.m),
  pct: p.pct === null || p.pct === undefined ? null : Number(p.pct),
  minQty: p.min_qty === null || p.min_qty === undefined ? null : Number(p.min_qty),
  price: p.price === null || p.price === undefined ? null : Number(p.price),
  cap: p.cap === null || p.cap === undefined ? null : Number(p.cap),
  accountId: null,
  accountName: (p.account_name as string | null) ?? null,
  productIds: ((p.product_ids ?? []) as string[]).map(String),
  categoryIds: ((p.category_ids ?? []) as string[]).map(String),
  branchIds: [],
  weekdays: [],
  startsOn: null,
  endsOn: null,
  active: true
  };
}

export interface PlaceOrderInput {
  name: string;
  phone: string;
  delivery: "retiro" | "envio";
  address: string;
  day: string;
  slot: "" | "manana" | "tarde";
  payment: PaymentMethod;
  cash_with: number | null;
  /** Pago online: el total que vio el cliente (con las ofertas). */
  expected_total?: number;
  notes: string;
  website: string;
  items: Array<{ product_id: string; quantity: number }>;
}

export async function placeOrder(slug: string, input: PlaceOrderInput): Promise<{ ok: true; code: string; total: number; day: string; payAmount: number | null; payToken: string | null } | { ok: false; error: string }> {
  if (!supabase) return { ok: true, code: "DEMO01", total: 0, day: input.day, payAmount: null, payToken: null };
  // store_place_order_pay (275) = store_place_order + la clave del pago online, que va solo en el link del cliente.
  const { data, error } = await supabase.rpc("store_place_order_pay", { p_slug: slug, p_order: input });
  if (error) return { ok: false, error: "No se pudo mandar el pedido. Revisá tu conexión y probá de nuevo." };
  const r = (data ?? {}) as Record<string, unknown>;
  if (r.ok !== true) return { ok: false, error: String(r.error ?? "No se pudo tomar el pedido.") };
  return { ok: true, code: String(r.code), total: Number(r.total ?? 0), day: String(r.day ?? input.day), payAmount: r.pay_amount == null ? null : Number(r.pay_amount), payToken: typeof r.pay_token === "string" ? r.pay_token : null };
}

// Cobro online (migración 269, Edge Function tienda-pago). Desde la 275 pide la clave del pago además del código.
async function payCall(body: Record<string, string>): Promise<Record<string, unknown>> {
  if (!supabase) throw new Error("El pago online necesita el servidor.");
  const { data, error } = await supabase.functions.invoke("tienda-pago", { body });
  if (error) throw new Error("No se pudo conectar con el pago. Revisá tu conexión y probá de nuevo.");
  const r = (data ?? {}) as Record<string, unknown>;
  if (r.error) throw new Error(String(r.error));
  return r;
}

/** Crea el cobro en Mercado Pago. Devuelve a dónde mandar al cliente (o null si ya estaba pagado). */
export async function startOnlinePayment(slug: string, code: string, token: string): Promise<string | null> {
  const r = await payCall({ action: "create", slug, code, token });
  return r.alreadyPaid ? null : String(r.url);
}

/** Cómo quedó el pago (lo pregunta a Mercado Pago). */
export async function checkOnlinePayment(slug: string, code: string, token: string): Promise<{ status: OnlinePayStatus; amount: number }> {
  const r = await payCall({ action: "check", slug, code, token });
  return { status: String(r.payStatus) as OnlinePayStatus, amount: Number(r.amount ?? 0) };
}
