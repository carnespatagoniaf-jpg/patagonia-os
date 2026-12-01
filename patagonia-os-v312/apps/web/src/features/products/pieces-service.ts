import { isSupabaseConfigured, supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import type { FiambrePiece } from "./pieces-logic";

// Piezas de la fiambrería (migración 251). Se leen directo (RLS: empresa + sistema Fiambrería) y se escriben por RPC.
// Sin la migración, la lista queda vacía. En modo demostración viven en este navegador.

interface Row {
  id: string; branch_id: string; product_id: string; initial_kg: number | string; unit_cost: number | string; opened_at: string;
  status: FiambrePiece["status"]; waste_kg: number | string | null; closed_at: string | null; notes: string | null;
}
const COLUMNS = "id,branch_id,product_id,initial_kg,unit_cost,opened_at,status,waste_kg,closed_at,notes";
const missing = (error: { code?: string } | null) => !!error && (error.code === "42P01" || error.code === "PGRST205");

const map = (r: Row): FiambrePiece => ({
  id: r.id, branchId: r.branch_id, productId: r.product_id, initialKg: Number(r.initial_kg), unitCost: Number(r.unit_cost),
  openedAt: r.opened_at, status: r.status, wasteKg: r.waste_kg === null ? null : Number(r.waste_kg), closedAt: r.closed_at, notes: r.notes
});

const DEMO_KEY = "patagonia-demo-piezas";
function demoRead(): FiambrePiece[] {
  try {
    return JSON.parse(localStorage.getItem(DEMO_KEY) ?? "[]") as FiambrePiece[];
  } catch {
    return [];
  }
}
function demoWrite(list: FiambrePiece[]) {
  try {
    localStorage.setItem(DEMO_KEY, JSON.stringify(list));
  } catch {
    // sin almacenamiento
  }
}

/** Piezas del local: las abiertas y las terminadas de los últimos 180 días. */
export async function listPieces(branchId: string): Promise<FiambrePiece[]> {
  if (!isSupabaseConfigured || !supabase) return demoRead().filter((p) => p.branchId === branchId);
  const since = new Date(Date.now() - 180 * 86_400_000).toISOString();
  const { data, error } = await supabase
    .from("fiambre_pieces")
    .select(COLUMNS)
    .eq("branch_id", branchId)
    .or(`status.eq.abierta,opened_at.gte.${since}`)
    .order("opened_at", { ascending: false })
    .limit(2000);
  if (missing(error)) return [];
  if (error) throw toError(error);
  return ((data ?? []) as Row[]).map(map);
}

export async function openPiece(input: { branchId: string; productId: string; initialKg: number; unitCost: number; notes: string }) {
  if (!isSupabaseConfigured || !supabase) {
    const id = `demo-${Date.now()}`;
    demoWrite([{ id, branchId: input.branchId, productId: input.productId, initialKg: input.initialKg, unitCost: input.unitCost, openedAt: new Date().toISOString(), status: "abierta", wasteKg: null, closedAt: null, notes: input.notes || null }, ...demoRead()]);
    return id;
  }
  const { data, error } = await supabase.rpc("fiambre_piece_open", { p_branch_id: input.branchId, p_product_id: input.productId, p_initial_kg: input.initialKg, p_notes: input.notes || null });
  if (error) throw toError(error);
  return data as string;
}

export async function closePiece(id: string, wasteKg: number, notes: string) {
  if (!isSupabaseConfigured || !supabase) {
    demoWrite(demoRead().map((p) => (p.id === id ? { ...p, status: "terminada", wasteKg, closedAt: new Date().toISOString(), notes: notes || p.notes } : p)));
    return;
  }
  const { error } = await supabase.rpc("fiambre_piece_close", { p_id: id, p_waste_kg: wasteKg, p_notes: notes || null });
  if (error) throw toError(error);
}

export async function voidPiece(id: string, reason: string) {
  if (!isSupabaseConfigured || !supabase) {
    demoWrite(demoRead().map((p) => (p.id === id ? { ...p, status: "anulada", closedAt: new Date().toISOString(), notes: reason } : p)));
    return;
  }
  const { error } = await supabase.rpc("fiambre_piece_void", { p_id: id, p_reason: reason });
  if (error) throw toError(error);
}
