import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { fetchProductNames } from "../products/product-names";

// Precios programados (migración 262, Supermercado): el cambio de precios se guarda ya calculado y la base lo aplica
// sola el día elegido (pg_cron cada 15 minutos). Se puede cancelar o aplicar ya.

export type PriceBatchStatus = "pendiente" | "aplicado" | "cancelado";

export interface PriceBatch {
  id: string;
  name: string;
  applyOn: string;
  status: PriceBatchStatus;
  itemsCount: number;
  appliedCount: number | null;
  createdAt: string;
  appliedAt: string | null;
}

export interface PriceBatchItem {
  productId: string;
  name: string;
  priceRetail: number;
  cost: number | null;
}

const missingTable = (code?: string) => code === "42P01" || code === "PGRST205";

export async function listPriceBatches(limit = 30): Promise<PriceBatch[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("scheduled_price_batches")
    .select("id,name,apply_on,status,items_count,applied_count,created_at,applied_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    if (missingTable(error.code)) return []; // base sin la 262
    throw toError(error);
  }
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    applyOn: String(r.apply_on),
    status: r.status as PriceBatchStatus,
    itemsCount: Number(r.items_count ?? 0),
    appliedCount: r.applied_count === null || r.applied_count === undefined ? null : Number(r.applied_count),
    createdAt: String(r.created_at),
    appliedAt: (r.applied_at as string | null) ?? null
  }));
}

export async function listPriceBatchItems(batchId: string): Promise<PriceBatchItem[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("scheduled_price_items").select("product_id,price_retail,cost").eq("batch_id", batchId).limit(5000);
  if (error) throw toError(error);
  const rows = (data ?? []) as Array<{ product_id: string; price_retail: number | string; cost: number | string | null }>;
  const names = await fetchProductNames(rows.map((r) => r.product_id));
  return rows
    .map((r) => ({
      productId: r.product_id,
      name: names.get(r.product_id)?.name ?? "Producto",
      priceRetail: Number(r.price_retail),
      cost: r.cost === null ? null : Number(r.cost)
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
}

export async function schedulePriceBatch(name: string, applyOn: string, items: Array<{ id: string; priceRetail: number; cost?: number | null }>): Promise<string> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("schedule_price_batch", {
    p_name: name,
    p_apply_on: applyOn,
    p_items: items.map((i) => ({ product_id: i.id, price_retail: i.priceRetail, ...(i.cost === undefined || i.cost === null ? {} : { cost: i.cost }) }))
  });
  if (error) throw toError(error);
  return String(data);
}

export async function closePriceBatch(batchId: string, action: "aplicar" | "cancelar"): Promise<{ applied?: number }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("close_price_batch", { p_batch_id: batchId, p_action: action });
  if (error) throw toError(error);
  return (data ?? {}) as { applied?: number };
}

/** Aplica los cambios de MI empresa que ya tocaban (por si la tarea programada todavía no corrió). Devuelve cuántos
 * productos cambiaron; 0 si no había nada o la base no tiene la 262. */
export async function applyMyDuePriceBatches(): Promise<number> {
  if (!supabase) return 0;
  const { data, error } = await supabase.rpc("apply_my_due_price_batches");
  if (error) return 0;
  return Number(data ?? 0);
}
