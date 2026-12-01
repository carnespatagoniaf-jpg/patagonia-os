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
