import { isSupabaseConfigured, supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { mapChainReport, type ChainReport } from "./chain-report";

type Raw = Record<string, unknown>;

const DEMO: ChainReport = {
  days: 30,
  branches: [
    { branchId: "b1", name: "Centro", sales: 18_400_000, tickets: 2300, avgTicket: 8000, returns: 120_000, cost: 13_800_000, margin: 4_600_000 },
    { branchId: "b2", name: "Norte", sales: 11_200_000, tickets: 1600, avgTicket: 7000, returns: 60_000, cost: 8_700_000, margin: 2_500_000 }
  ],
  products: [
    { productId: "p1", code: "1001", name: "Leche entera 1 L", unit: "unit", sold: 2400, amount: 3_600_000, stock: 300, daysOfStock: 3.8, lastSale: new Date().toISOString() },
    { productId: "p2", code: "1002", name: "Yerba 1 kg", unit: "unit", sold: 600, amount: 3_000_000, stock: 400, daysOfStock: 20, lastSale: new Date().toISOString() }
  ],
  stale: [{ productId: "p3", code: "2001", name: "Aceite de oliva 500 ml", unit: "unit", stock: 48, value: 240_000, lastSale: null }]
};

export async function fetchChainReport(from: string, to: string): Promise<ChainReport> {
  if (!isSupabaseConfigured || !supabase) return DEMO;
  const { data, error } = await supabase.rpc("chain_report", { p_from: from, p_to: to });
  if (error) throw toError(error);
  return mapChainReport((data ?? {}) as Raw);
}
