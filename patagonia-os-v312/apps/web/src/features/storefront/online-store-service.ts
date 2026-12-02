import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";

// Configuración de la tienda online (migración 266), del lado del súper.

export interface OnlineStoreSettings {
  slug: string;
  name: string;
  active: boolean;
  branchId: string;
  pickup: boolean;
  delivery: boolean;
  deliveryFee: number;
  freeDeliveryFrom: number | null;
  minOrder: number;
  deliveryZones: string;
  hours: string;
  whatsapp: string;
  message: string;
  hideOutOfStock: boolean;
  /** Banner de la tienda (migración 267). */
  bannerTitle: string;
  bannerText: string;
  /** Medios de pago que acepta (migración 268). */
  paymentMethods: string[];
}

export async function getOnlineStore(): Promise<OnlineStoreSettings | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.from("online_stores").select("*").maybeSingle();
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") return null; // base sin la 266
    throw toError(error);
  }
  if (!data) return null;
  const r = data as Record<string, unknown>;
  return {
    slug: String(r.slug),
    name: String(r.name),
    active: r.active === true,
    branchId: String(r.branch_id),
    pickup: r.pickup === true,
    delivery: r.delivery === true,
    deliveryFee: Number(r.delivery_fee ?? 0),
    freeDeliveryFrom: r.free_delivery_from === null ? null : Number(r.free_delivery_from),
    minOrder: Number(r.min_order ?? 0),
    deliveryZones: (r.delivery_zones as string | null) ?? "",
    hours: (r.hours as string | null) ?? "",
    whatsapp: (r.whatsapp as string | null) ?? "",
    message: (r.message as string | null) ?? "",
    hideOutOfStock: r.hide_out_of_stock !== false,
    bannerTitle: (r.banner_title as string | null) ?? "",
    bannerText: (r.banner_text as string | null) ?? "",
    paymentMethods: Array.isArray(r.payment_methods) ? (r.payment_methods as string[]) : ["efectivo", "transferencia", "tarjeta", "mercadopago"]
  };
}

export async function saveOnlineStore(s: OnlineStoreSettings): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("save_online_store", {
    p_slug: s.slug,
    p_name: s.name,
    p_active: s.active,
    p_branch_id: s.branchId,
    p_pickup: s.pickup,
    p_delivery: s.delivery,
    p_delivery_fee: s.deliveryFee,
    p_free_delivery_from: s.freeDeliveryFrom,
    p_min_order: s.minOrder,
    p_delivery_zones: s.deliveryZones,
    p_hours: s.hours,
    p_whatsapp: s.whatsapp,
    p_message: s.message,
    p_hide_out_of_stock: s.hideOutOfStock
  });
  if (error) throw toError(error);
  // El banner va aparte (migración 267); en una base sin la 267 no se guarda, sin frenar el resto.
  const banner = await supabase.rpc("save_online_store_banner", { p_title: s.bannerTitle, p_text: s.bannerText });
  if (banner.error && banner.error.code !== "PGRST202" && banner.error.code !== "42883") throw toError(banner.error);
  const pays = await supabase.rpc("save_online_store_payments", { p_methods: s.paymentMethods });
  if (pays.error && pays.error.code !== "PGRST202" && pays.error.code !== "42883") throw toError(pays.error);
}

/** Productos de la tienda: por lista, por rubro o todos. Devuelve cuántos cambiaron. */
export async function setProductsOnline(input: { productIds?: string[]; categoryId?: string; all?: boolean; on: boolean }): Promise<number> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("set_products_online", {
    p_product_ids: input.productIds ?? null,
    p_category_id: input.categoryId ?? null,
    p_all: input.all ?? false,
    p_on: input.on
  });
  if (error) throw toError(error);
  return Number(data ?? 0);
}

/** Ids de los productos marcados para la tienda (de a páginas: puede haber miles). */
export async function listOnlineProductIds(): Promise<Set<string>> {
  if (!supabase) return new Set();
  const out = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.rpc("online_product_ids").range(from, from + 999);
    if (error) {
      if (error.code === "PGRST202" || error.code === "42883") return out; // base sin la 266
      throw toError(error);
    }
    for (const id of (data ?? []) as string[]) out.add(String(id));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** "Súper Centro" → "super-centro". */
export function slugFrom(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** Si la empresa tiene la cuenta de Mercado Pago conectada (para cobrar online, migración 269). */
export async function storeHasMercadoPago(): Promise<boolean> {
  if (!supabase) return false;
  const { data, error } = await supabase.rpc("online_store_has_mp");
  if (error) return false;
  return data === true;
}
