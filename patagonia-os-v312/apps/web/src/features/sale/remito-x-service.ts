import type { SavedRemito } from "./remito-x";
import { isSupabaseConfigured, supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";

// Número del remito X (migración 259): correlativo por sucursal, uno por venta. En modo demostración, un contador del
// navegador.

const DEMO_KEY = "patagonia-demo-remito-x";

export async function issueRemitoX(saleId: string | null, customerName: string, customerDoc: string): Promise<number> {
  if (!isSupabaseConfigured || !supabase || !saleId) {
    const next = (Number(localStorage.getItem(DEMO_KEY)) || 0) + 1;
    localStorage.setItem(DEMO_KEY, String(next));
    return next;
  }
  const { data, error } = await supabase.rpc("issue_remito_x", {
    p_sale_id: saleId,
    p_customer_name: customerName.trim() || null,
    p_customer_doc: customerDoc.replace(/\D/g, "") || null
  });
  if (error) throw toError(error);
  return Number((data as { number: number }).number);
}

/** Remitos del período (por fecha del remito, hora de Argentina), con su venta y renglones. Hasta 500. */
export async function listRemitosX(fromDate: string, toDate: string, branchId: string | null): Promise<SavedRemito[]> {
  if (!isSupabaseConfigured || !supabase) return demoRemitos();
  let q = supabase
    .from("pos_remitos")
    .select("id,number,branch_id,sale_id,created_at,customer_name,customer_doc,branches(name),pos_sales(total,discount_amount,surcharge_amount,voided_at,pos_sale_items(quantity,unit_price,discount_amount,description,products(name,unit)))")
    .gte("created_at", `${fromDate}T00:00:00-03:00`)
    .lte("created_at", `${toDate}T23:59:59.999-03:00`)
    .order("created_at", { ascending: false })
    .limit(500);
  if (branchId) q = q.eq("branch_id", branchId);
  const { data, error } = await q;
  if (error?.code === "42P01" || error?.code === "PGRST205") return [];
  if (error) throw toError(error);
  type Item = { quantity: number | string; unit_price: number | string; discount_amount: number | string | null; description: string | null; products: { name: string; unit: "kg" | "unit" } | null };
  type Row = {
    id: string; number: number; branch_id: string; sale_id: string; created_at: string; customer_name: string | null; customer_doc: string | null;
    branches: { name: string } | null;
    pos_sales: { total: number | string; discount_amount: number | string | null; surcharge_amount: number | string | null; voided_at: string | null; pos_sale_items: Item[] } | null;
  };
  return ((data ?? []) as unknown as Row[]).map((r) => ({
    id: r.id,
    number: r.number,
    branchId: r.branch_id,
    branchName: r.branches?.name ?? "",
    saleId: r.sale_id,
    createdAt: r.created_at,
    customerName: r.customer_name ?? "",
    customerDoc: r.customer_doc ?? "",
    total: Number(r.pos_sales?.total ?? 0),
    discount: Number(r.pos_sales?.discount_amount ?? 0),
    surcharge: Number(r.pos_sales?.surcharge_amount ?? 0),
    voided: Boolean(r.pos_sales?.voided_at),
    items: (r.pos_sales?.pos_sale_items ?? []).map((i) => ({
      name: i.products?.name ?? i.description ?? "Artículo",
      unit: i.products?.unit ?? "unit",
      quantity: Number(i.quantity),
      unitPrice: Number(i.unit_price),
      discount: Number(i.discount_amount ?? 0)
    }))
  }));
}

function demoRemitos(): SavedRemito[] {
  const n = Number(localStorage.getItem(DEMO_KEY)) || 0;
  return Array.from({ length: n }, (_, k) => ({
    id: `demo-${n - k}`, number: n - k, branchId: "demo", branchName: "Sucursal demo", saleId: `demo-sale-${n - k}`,
    createdAt: new Date().toISOString(), customerName: k % 2 ? "" : "Kiosco Ana", customerDoc: k % 2 ? "" : "27234567894",
    total: 8910, discount: 0, surcharge: 0, voided: false,
    items: [{ name: "Suprema", unit: "kg" as const, quantity: 1, unitPrice: 9900, discount: 990 }]
  }));
}
