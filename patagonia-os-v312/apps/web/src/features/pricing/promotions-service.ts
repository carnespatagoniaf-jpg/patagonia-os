import { isSupabaseConfigured, supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import type { Promotion } from "./promo-engine";

// Promociones (migración 255). Se leen directo (RLS por empresa) y se guardan por RPC. La caja guarda la lista en el
// navegador para aplicarlas sin internet. Sin la migración, ninguna. En modo demostración viven en el navegador.

const CACHE_KEY = "patagonia-promotions";
const DEMO_KEY = "patagonia-demo-promotions";
const missing = (code?: string) => code === "42P01" || code === "PGRST205";

interface Row {
  id: string; name: string; kind: Promotion["kind"]; n: number | null; m: number | null; pct: number | string | null;
  min_qty: number | string | null; price: number | string | null; cap: number | string | null; account_id: string | null;
  product_ids: string[]; category_ids: string[]; branch_ids: string[]; weekdays: number[]; starts_on: string | null;
  ends_on: string | null; active: boolean;
}
const num = (v: number | string | null) => (v === null ? null : Number(v));
const map = (r: Row): Promotion => ({
  id: r.id, name: r.name, kind: r.kind, n: r.n, m: r.m, pct: num(r.pct), minQty: num(r.min_qty), price: num(r.price), cap: num(r.cap),
  accountId: r.account_id, productIds: r.product_ids ?? [], categoryIds: r.category_ids ?? [], branchIds: r.branch_ids ?? [],
  weekdays: (r.weekdays ?? []).map(Number), startsOn: r.starts_on, endsOn: r.ends_on, active: r.active
});

function read(key: string): Promotion[] {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "[]") as Promotion[];
  } catch {
    return [];
  }
}
function write(key: string, list: Promotion[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // sin almacenamiento
  }
}

export async function listPromotions(): Promise<Promotion[]> {
  if (!isSupabaseConfigured || !supabase) return read(DEMO_KEY);
  try {
    const { data, error } = await supabase
      .from("promotions")
      .select("id,name,kind,n,m,pct,min_qty,price,cap,account_id,product_ids,category_ids,branch_ids,weekdays,starts_on,ends_on,active")
      .order("created_at", { ascending: false })
      .limit(1000);
    if (missing(error?.code)) return [];
    if (error) throw toError(error);
    const list = ((data ?? []) as Row[]).map(map);
    write(CACHE_KEY, list);
    return list;
  } catch (err) {
    const cached = read(CACHE_KEY);
    if (cached.length > 0) return cached;
    throw err;
  }
}

export async function savePromotion(p: Promotion): Promise<string> {
  if (!isSupabaseConfigured || !supabase) {
    const id = p.id || `demo-${Date.now()}`;
    write(DEMO_KEY, [{ ...p, id }, ...read(DEMO_KEY).filter((x) => x.id !== id)]);
    return id;
  }
  const { data, error } = await supabase.rpc("save_promotion", {
    p_id: p.id || null,
    p: {
      name: p.name, kind: p.kind, n: p.n, m: p.m, pct: p.pct, min_qty: p.minQty, price: p.price, cap: p.cap, account_id: p.accountId,
      product_ids: p.productIds, category_ids: p.categoryIds, branch_ids: p.branchIds, weekdays: p.weekdays,
      starts_on: p.startsOn, ends_on: p.endsOn, active: p.active
    }
  });
  if (error) throw toError(error);
  return data as string;
}

export async function setPromotionActive(id: string, active: boolean) {
  if (!isSupabaseConfigured || !supabase) {
    write(DEMO_KEY, read(DEMO_KEY).map((p) => (p.id === id ? { ...p, active } : p)));
    return;
  }
  const { error } = await supabase.rpc("set_promotion_active", { p_id: id, p_active: active });
  if (error) throw toError(error);
}

/** Productos comprados a un proveedor (Compras), para el aumento por proveedor. */
export async function productsBySupplier(supplierId: string): Promise<Set<string>> {
  if (!supabase) return new Set();
  const { data, error } = await supabase.rpc("products_by_supplier", { p_supplier_id: supplierId });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") throw new Error("El filtro por proveedor todavía no está activo.");
    throw toError(error);
  }
  return new Set(((data ?? []) as Array<{ product_id: string }>).map((r) => r.product_id));
}

/** Rubro de cada producto (para saber qué promoción por rubro tiene, en los carteles de góndola). */
export async function productCategoryMap(): Promise<Map<string, string | null>> {
  if (!supabase) return new Map();
  const out = new Map<string, string | null>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("products").select("id,category_id").eq("active", true).order("id").range(from, from + 999);
    if (error) throw toError(error);
    for (const r of (data ?? []) as Array<{ id: string; category_id: string | null }>) out.set(r.id, r.category_id);
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** Después de cobrar: qué promoción se aplicó y cuánto descontó (migración 260). Una vez por venta. */
export async function recordSalePromotions(saleId: string, usage: Array<{ promotionId: string; amount: number }>) {
  if (!isSupabaseConfigured || !supabase || usage.length === 0) return;
  const { error } = await supabase.rpc("record_sale_promotions", { p_sale_id: saleId, p_rows: usage.map((u) => ({ promotion_id: u.promotionId, amount: u.amount })) });
  if (error && !missing(error.code) && error.code !== "PGRST202") throw toError(error);
}

export interface PromotionUse {
  promotionId: string;
  name: string;
  sales: number;
  discount: number;
  salesTotal: number;
}

/** Uso de cada promoción en el período (sin ventas anuladas). */
export async function promotionsReport(from: string, to: string): Promise<PromotionUse[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase.rpc("promotions_report", { p_from: from, p_to: to });
  if (error && (missing(error.code) || error.code === "PGRST202")) return [];
  if (error) throw toError(error);
  return ((data ?? []) as Array<{ promotion_id: string; name: string; sales: number; discount: number | string; sales_total: number | string }>).map((r) => ({
    promotionId: r.promotion_id, name: r.name, sales: Number(r.sales), discount: Number(r.discount), salesTotal: Number(r.sales_total)
  }));
}
