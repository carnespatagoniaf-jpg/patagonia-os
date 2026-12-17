/** Reportes etapa 2: precios sugeridos, alerta de costo y plazo de proveedores (migración 290). Solo dueño/admin. */
import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import type { PriceCheckRow, ProfitTarget } from "./pricing-logic";

interface PriceCheckDbRow {
  product_id: string;
  product_name: string;
  product_code: string | null;
  unit: string;
  category_id: string | null;
  category_name: string | null;
  cost: number | null;
  price: number | null;
  price_changed_at: string | null;
  cost_before: number | null;
  cost_changed_at: string | null;
  buy_now: number | null;
  buy_now_date: string | null;
  buy_before: number | null;
  buy_before_date: string | null;
  carcass_date: string | null;
}

const num = (v: number | null) => (v === null || v === undefined ? null : Number(v));

export async function loadPriceCheck(): Promise<PriceCheckRow[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc("price_check");
  if (error) throw toError(error);
  return ((data ?? []) as PriceCheckDbRow[]).map((r) => ({
    productId: r.product_id,
    name: r.product_name,
    code: r.product_code,
    unit: r.unit,
    categoryId: r.category_id,
    categoryName: r.category_name,
    cost: num(r.cost),
    price: num(r.price),
    priceChangedAt: r.price_changed_at,
    costBefore: num(r.cost_before),
    costChangedAt: r.cost_changed_at,
    buyNow: num(r.buy_now),
    buyNowDate: r.buy_now_date,
    buyBefore: num(r.buy_before),
    buyBeforeDate: r.buy_before_date,
    carcassDate: r.carcass_date
  }));
}

export async function loadTargets(): Promise<ProfitTarget[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("profit_targets").select("category_id,margin");
  if (error) throw toError(error);
  return ((data ?? []) as { category_id: string | null; margin: number }[]).map((t) => ({ categoryId: t.category_id, margin: Number(t.margin) }));
}

export async function loadCategories(): Promise<{ id: string; name: string }[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("product_categories").select("id,name,sort_order").order("sort_order").order("name");
  if (error) throw toError(error);
  return ((data ?? []) as { id: string; name: string }[]).map((c) => ({ id: c.id, name: c.name }));
}

/** categoryId null = el general; margin null = sacarlo. */
export async function saveTarget(categoryId: string | null, margin: number | null): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("set_profit_target", { p_category_id: categoryId, p_margin: margin });
  if (error) throw toError(error);
}

/** days null = sin plazo. */
export async function saveSupplierTerm(supplierId: string, days: number | null): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("set_supplier_payment_term", { p_supplier_id: supplierId, p_days: days });
  if (error) throw toError(error);
}

export interface LastCarcass {
  date: string;
  paid: number;
  weight: number;
  cutsWeight: number;
  productIds: string[];
}

/** El último desposte con cortes cargados (de la sucursal, o de cualquiera con null). */
export async function loadLastCarcass(branchId: string | null): Promise<LastCarcass | null> {
  if (!supabase) return null;
  let q = supabase
    .from("carcass_batches")
    .select("id,batch_date,total_cost,total_weight,carcass_cuts(product_id,weight)")
    .order("batch_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(5);
  if (branchId) q = q.eq("branch_id", branchId);
  const { data, error } = await q;
  if (error) throw toError(error);
  type Row = { batch_date: string; total_cost: number; total_weight: number; carcass_cuts: { product_id: string | null; weight: number }[] };
  const b = ((data ?? []) as Row[]).find((r) => r.carcass_cuts.length > 0);
  if (!b) return null;
  return {
    date: b.batch_date,
    paid: Number(b.total_cost),
    weight: Number(b.total_weight),
    cutsWeight: b.carcass_cuts.filter((c) => c.product_id).reduce((s, c) => s + Number(c.weight), 0),
    productIds: [...new Set(b.carcass_cuts.map((c) => c.product_id).filter((id): id is string => !!id))]
  };
}
