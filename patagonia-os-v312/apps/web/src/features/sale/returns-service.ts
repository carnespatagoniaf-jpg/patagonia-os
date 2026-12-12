import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { fetchProductNames } from "../products/product-names";
import type { ReturnableSale } from "./returns-logic";

// Devoluciones parciales (migración 253): ventas de un día con lo ya devuelto de cada renglón, y devolver.

interface SaleRow {
  id: string;
  created_at: string;
  total: number | string;
  voided_at: string | null;
  pos_sale_items: Array<{ id: string; product_id: string | null; description: string | null; quantity: number | string; line_total: number | string }>;
  pos_sale_returns?: Array<{ pos_sale_return_items: Array<{ sale_item_id: string; quantity: number | string }> }>;
}

const missing = (code?: string) => code === "42P01" || code === "PGRST200" || code === "PGRST205";

/** Ventas de Mostrador de un día (hora local) en la sucursal, las más nuevas primero. */
export async function listReturnableSales(branchId: string, date: string): Promise<ReturnableSale[]> {
  if (!supabase) return [];
  const from = new Date(`${date}T00:00:00`).toISOString();
  const to = new Date(new Date(`${date}T00:00:00`).getTime() + 86_400_000).toISOString();
  const base = "id,created_at,total,voided_at,pos_sale_items(id,product_id,description,quantity,line_total)";
  let result: { data: unknown; error: { code?: string; message: string } | null } = await supabase
    .from("pos_sales")
    .select(`${base},pos_sale_returns(pos_sale_return_items(sale_item_id,quantity))`)
    .eq("branch_id", branchId)
    .gte("created_at", from)
    .lt("created_at", to)
    .order("created_at", { ascending: false })
    .limit(500);
  // Base sin la migración 253: sin devoluciones anteriores.
  if (result.error && missing(result.error.code)) {
    result = await supabase.from("pos_sales").select(base).eq("branch_id", branchId).gte("created_at", from).lt("created_at", to).order("created_at", { ascending: false }).limit(500);
  }
  if (result.error) throw toError(result.error);
  const rows = (result.data ?? []) as unknown as SaleRow[];
  const names = await fetchProductNames(rows.flatMap((r) => r.pos_sale_items.map((i) => i.product_id)));
  return rows.map((r) => {
    const returned = new Map<string, number>();
    for (const ret of r.pos_sale_returns ?? []) for (const ri of ret.pos_sale_return_items) returned.set(ri.sale_item_id, (returned.get(ri.sale_item_id) ?? 0) + Number(ri.quantity));
    return {
      id: r.id,
      createdAt: r.created_at,
      total: Number(r.total),
      voided: r.voided_at !== null,
      items: r.pos_sale_items.map((i) => ({
        id: i.id,
        productId: i.product_id,
        name: i.description ?? (i.product_id ? names.get(i.product_id)?.name : null) ?? "Producto",
        quantity: Number(i.quantity),
        lineTotal: Number(i.line_total),
        returned: returned.get(i.id) ?? 0
      }))
    };
  });
}

export async function createReturn(input: {
  saleId: string;
  items: Array<{ itemId: string; quantity: number }>;
  reason: string;
  shiftId: string;
  refundAccountId: string | null;
  authPin: string | null;
  idempotencyKey: string;
}): Promise<{ ok: boolean; error?: string; number?: number; total?: number; creditNoteId?: string | null }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("pos_sale_return", {
    p_sale_id: input.saleId,
    p_items: input.items.map((i) => ({ item_id: i.itemId, quantity: i.quantity })),
    p_reason: input.reason,
    p_pos_shift_id: input.shiftId,
    p_refund_account_id: input.refundAccountId,
    p_auth_pin: input.authPin,
    p_idempotency_key: input.idempotencyKey
  });
  if (error) throw toError(error);
  const d = data as { ok: boolean; error?: string; number?: number; total?: number; credit_note_id?: string | null };
  return { ok: d.ok, error: d.error, number: d.number, total: d.total, creditNoteId: d.credit_note_id ?? null };
}
