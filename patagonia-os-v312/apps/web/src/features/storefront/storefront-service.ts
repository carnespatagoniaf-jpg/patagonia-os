import { supabase } from "../../lib/supabase";
import type { StoreInfo, StoreProduct } from "./storefront-logic";

// Tienda online (migración 266). La tienda pública solo usa store_public y store_place_order (habilitadas sin usuario).
// Si la página no tiene servidor (vista previa demo), muestra una tienda de ejemplo para ver cómo queda.

export interface PublicStore {
  store: StoreInfo;
  categories: Array<{ id: string; name: string }>;
  products: StoreProduct[];
}

const DEMO: PublicStore = {
  store: { slug: "demo", name: "Súper de ejemplo", pickup: true, delivery: true, deliveryFee: 1500, freeDeliveryFrom: 30000, minOrder: 3000, deliveryZones: "Haedo, Morón y Ramos Mejía", hours: "Lunes a sábado de 8 a 21", whatsapp: "1155551234", message: "Los pedidos de la mañana salen a la tarde.", branch: "Centro" },
  categories: [{ id: "alm", name: "Almacén" }, { id: "beb", name: "Bebidas" }, { id: "car", name: "Carnicería" }],
  products: [
    { id: "1", name: "Yerba mate Don Anselmo 1 kg", unit: "unit", price: 4200, categoryId: "alm", inStock: true },
    { id: "2", name: "Arroz largo fino Campo Sur 1 kg", unit: "unit", price: 1450, categoryId: "alm", inStock: true },
    { id: "3", name: "Fideos tirabuzón Del Molino 500 g", unit: "unit", price: 1100, categoryId: "alm", inStock: true },
    { id: "4", name: "Gaseosa cola Vallecito 2,25 l", unit: "unit", price: 2300, categoryId: "beb", inStock: true },
    { id: "5", name: "Agua mineral Río Claro 2 l", unit: "unit", price: 900, categoryId: "beb", inStock: false },
    { id: "6", name: "Asado", unit: "kg", price: 10900, categoryId: "car", inStock: true },
    { id: "7", name: "Carne picada común", unit: "kg", price: 7200, categoryId: "car", inStock: true }
  ]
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
      branch: (s.branch as string | null) ?? null
    },
    categories: ((r.categories ?? []) as Array<{ id: string; name: string }>).map((c) => ({ id: String(c.id), name: String(c.name) })),
    products: ((r.products ?? []) as Array<Record<string, unknown>>).map((p) => ({
      id: String(p.id),
      name: String(p.name),
      unit: p.unit as StoreProduct["unit"],
      price: Number(p.price),
      categoryId: (p.category_id as string | null) ?? null,
      inStock: p.in_stock === true
    }))
  };
}

export interface PlaceOrderInput {
  name: string;
  phone: string;
  delivery: "retiro" | "envio";
  address: string;
  day: string;
  notes: string;
  website: string;
  items: Array<{ product_id: string; quantity: number }>;
}

export async function placeOrder(slug: string, input: PlaceOrderInput): Promise<{ ok: true; code: string; total: number; day: string } | { ok: false; error: string }> {
  if (!supabase) return { ok: true, code: "DEMO01", total: 0, day: input.day };
  const { data, error } = await supabase.rpc("store_place_order", { p_slug: slug, p_order: input });
  if (error) return { ok: false, error: "No se pudo mandar el pedido. Revisá tu conexión y probá de nuevo." };
  const r = (data ?? {}) as Record<string, unknown>;
  if (r.ok !== true) return { ok: false, error: String(r.error ?? "No se pudo tomar el pedido.") };
  return { ok: true, code: String(r.code), total: Number(r.total ?? 0), day: String(r.day ?? input.day) };
}
