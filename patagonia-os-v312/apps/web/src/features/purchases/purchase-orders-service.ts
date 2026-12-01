import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";

// Órdenes de compra e inventario con lector (migración 256, Sistema Supermercado).

export type OrderStatus = "abierta" | "parcial" | "recibida" | "anulada";

export interface PurchaseOrderItem {
  productId: string;
  quantity: number;
  unitPrice: number;
  received: number;
}

export interface PurchaseOrder {
  id: string;
  number: number;
  branchId: string;
  supplierId: string;
  status: OrderStatus;
  expectedOn: string | null;
  notes: string | null;
  createdAt: string;
  items: PurchaseOrderItem[];
}

export const STATUS_LABELS: Record<OrderStatus, string> = { abierta: "Abierta", parcial: "Llegó una parte", recibida: "Recibida", anulada: "Anulada" };

const missing = (code?: string) => code === "42P01" || code === "PGRST205" || code === "PGRST200";

export async function listPurchaseOrders(): Promise<PurchaseOrder[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("purchase_orders")
    .select("id,number,branch_id,supplier_id,status,expected_on,notes,created_at,purchase_order_items(product_id,quantity,unit_price,received_qty)")
    .order("number", { ascending: false })
    .limit(300);
  if (missing(error?.code)) return [];
  if (error) throw toError(error);
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    number: Number(r.number),
    branchId: String(r.branch_id),
    supplierId: String(r.supplier_id),
    status: r.status as OrderStatus,
    expectedOn: (r.expected_on as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
    createdAt: String(r.created_at),
    items: ((r.purchase_order_items ?? []) as Array<Record<string, unknown>>).map((i) => ({
      productId: String(i.product_id),
      quantity: Number(i.quantity),
      unitPrice: Number(i.unit_price),
      received: Number(i.received_qty)
    }))
  }));
}

export async function savePurchaseOrder(input: {
  id: string | null; branchId: string; supplierId: string; expectedOn: string | null; notes: string;
  items: Array<{ productId: string; quantity: number; unitPrice: number }>;
}): Promise<{ id: string; number: number }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("save_purchase_order", {
    p_id: input.id, p_branch_id: input.branchId, p_supplier_id: input.supplierId, p_expected_on: input.expectedOn, p_notes: input.notes || null,
    p_items: input.items.map((i) => ({ product_id: i.productId, quantity: i.quantity, unit_price: i.unitPrice }))
  });
  if (error) throw toError(error);
  return data as { id: string; number: number };
}

export async function voidPurchaseOrder(id: string, reason: string) {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("void_purchase_order", { p_id: id, p_reason: reason });
  if (error) throw toError(error);
}

export async function receivePurchaseOrder(input: {
  id: string; items: Array<{ productId: string; quantity: number }>; date: string; invoiceNumber: string; close: boolean;
}): Promise<{ purchaseId: string; total: number; status: OrderStatus }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("receive_purchase_order", {
    p_id: input.id, p_items: input.items.map((i) => ({ product_id: i.productId, quantity: i.quantity })),
    p_purchase_date: input.date, p_invoice_number: input.invoiceNumber || null, p_close: input.close
  });
  if (error) throw toError(error);
  const d = data as { purchase_id: string; total: number; status: OrderStatus };
  return { purchaseId: d.purchase_id, total: Number(d.total), status: d.status };
}

export async function adjustStockCounts(branchId: string, items: Array<{ productId: string; counted: number }>, reason: string): Promise<{ counted: number; changed: number }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("adjust_stock_counts", {
    p_branch_id: branchId, p_items: items.map((i) => ({ product_id: i.productId, counted: i.counted })), p_reason: reason
  });
  if (error) throw toError(error);
  return data as { counted: number; changed: number };
}
