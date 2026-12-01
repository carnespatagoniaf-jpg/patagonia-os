import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import type { WasteRow } from "./expiry-lots";

// Vencimientos y mermas (migración 261): lotes con fecha por sucursal y el reporte de mermas por rubro y motivo.

export interface ProductLot {
  id: string;
  productId: string;
  lot: string | null;
  expiresOn: string;
  quantity: number;
  createdAt: string;
}

export async function listOpenLots(branchId: string): Promise<ProductLot[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("product_lots")
    .select("id,product_id,lot,expires_on,quantity,created_at")
    .eq("branch_id", branchId)
    .eq("status", "abierto")
    .order("expires_on")
    .limit(2000);
  if (error) throw toError(error);
  return ((data ?? []) as Array<{ id: string; product_id: string; lot: string | null; expires_on: string; quantity: number | string; created_at: string }>).map((r) => ({
    id: r.id,
    productId: r.product_id,
    lot: r.lot,
    expiresOn: r.expires_on,
    quantity: Number(r.quantity),
    createdAt: r.created_at
  }));
}

export async function addProductLots(branchId: string, rows: Array<{ productId: string; expiresOn: string; quantity: number; lot?: string }>): Promise<number> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("add_product_lots", {
    p_branch_id: branchId,
    p_rows: rows.map((r) => ({ product_id: r.productId, expires_on: r.expiresOn, quantity: r.quantity, lot: r.lot?.trim() || null }))
  });
  if (error) throw toError(error);
  return Number(data ?? 0);
}

/** 'vendido' (se vendió o se retiró, no toca stock) o 'decomisado' (se tira: descuenta stock y queda como merma). */
export async function closeProductLot(lotId: string, status: "vendido" | "decomisado", quantity?: number): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("close_product_lot", { p_lot_id: lotId, p_status: status, p_quantity: quantity ?? null });
  if (error) throw toError(error);
}

export async function getWasteReport(from: string, to: string, branchId: string | null): Promise<WasteRow[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc("waste_report", { p_from: from, p_to: to, p_branch_id: branchId });
  if (error) throw toError(error);
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    category: String(r.category ?? "Sin rubro"),
    reason: String(r.reason ?? "otro"),
    items: Number(r.items ?? 0),
    quantity: Number(r.quantity ?? 0),
    cost: Number(r.cost ?? 0)
  }));
}
