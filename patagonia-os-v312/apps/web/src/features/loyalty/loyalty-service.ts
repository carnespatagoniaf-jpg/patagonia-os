import { isSupabaseConfigured, supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { customerMatches, DEFAULT_LOYALTY, type LoyaltyCustomer, type LoyaltySettings } from "./loyalty";

// Programa de puntos (migración 258). La configuración queda guardada en el navegador (para la caja sin internet). En
// modo demostración todo vive en el navegador.

const CACHE_KEY = "patagonia-loyalty-settings";
const DEMO_MOVES = "patagonia-demo-loyalty";
const missing = (code?: string) => code === "42P01" || code === "PGRST205" || code === "PGRST202" || code === "42883";

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // sin almacenamiento
  }
}

export async function getLoyaltySettings(): Promise<LoyaltySettings> {
  if (!isSupabaseConfigured || !supabase) return readJson(CACHE_KEY, DEFAULT_LOYALTY);
  try {
    const { data, error } = await supabase.from("loyalty_settings").select("active,pesos_per_point,point_value,min_redeem").maybeSingle();
    if (missing(error?.code)) return DEFAULT_LOYALTY;
    if (error) throw toError(error);
    const s: LoyaltySettings = data
      ? { active: Boolean(data.active), pesosPerPoint: Number(data.pesos_per_point), pointValue: Number(data.point_value), minRedeem: Number(data.min_redeem) }
      : DEFAULT_LOYALTY;
    writeJson(CACHE_KEY, s);
    return s;
  } catch (err) {
    const cached = readJson<LoyaltySettings | null>(CACHE_KEY, null);
    if (cached) return cached;
    throw err;
  }
}

export async function saveLoyaltySettings(s: LoyaltySettings) {
  if (!isSupabaseConfigured || !supabase) {
    writeJson(CACHE_KEY, s);
    return;
  }
  const { error } = await supabase.rpc("save_loyalty_settings", { p_active: s.active, p_pesos_per_point: s.pesosPerPoint, p_point_value: s.pointValue, p_min_redeem: s.minRedeem });
  if (error) throw toError(error);
  writeJson(CACHE_KEY, s);
}

const DEMO_CUSTOMERS: LoyaltyCustomer[] = [
  { id: "demo-c1", name: "Marta Gómez", number: 1, taxId: "27234567894", phone: "1145678901" },
  { id: "demo-c2", name: "Jorge Pérez", number: 2, taxId: null, phone: "1133334444" }
];

/** Clientes que coinciden con lo escrito en la caja (número, DNI/CUIT o teléfono). */
export async function findLoyaltyCustomers(query: string): Promise<LoyaltyCustomer[]> {
  const digits = query.replace(/\D/g, "");
  if (!digits) return [];
  if (!isSupabaseConfigured || !supabase) return DEMO_CUSTOMERS.filter((c) => customerMatches(c, query));
  let q = supabase.from("customers").select("id,name,number,tax_id,phone").eq("active", true);
  // Para buscar en la base alcanza con un pedazo (el CUIT y el teléfono se guardan con guiones o espacios); el filtro
  // fino lo hace customerMatches.
  if (digits.length <= 6) q = q.eq("number", Number(digits));
  else q = q.or(`tax_id.ilike.*${digits.slice(-4)}*,phone.ilike.*${digits.slice(-4)}*`);
  const { data, error } = await q.limit(200);
  if (error) throw toError(error);
  return ((data ?? []) as Array<{ id: string; name: string; number: number | null; tax_id: string | null; phone: string | null }>)
    .map((r) => ({ id: r.id, name: r.name, number: r.number, taxId: r.tax_id, phone: r.phone }))
    .filter((c) => customerMatches(c, query));
}

type DemoMove = { customerId: string; points: number };
const demoMoves = () => readJson<DemoMove[]>(DEMO_MOVES, [{ customerId: "demo-c1", points: 240 }]);

export async function loyaltyBalance(customerId: string): Promise<number> {
  if (!isSupabaseConfigured || !supabase) return demoMoves().filter((m) => m.customerId === customerId).reduce((t, m) => t + m.points, 0);
  const { data, error } = await supabase.rpc("loyalty_balance", { p_customer_id: customerId });
  if (error) throw toError(error);
  return Number(data ?? 0);
}

/** Después de cobrar: descuenta lo canjeado y suma lo de la venta (una sola vez por venta). */
export async function loyaltyApply(saleId: string | null, customerId: string, redeem: number, demoEarned = 0): Promise<{ earned: number; redeemed: number; balance: number }> {
  if (!isSupabaseConfigured || !supabase || !saleId) {
    const moves = demoMoves();
    if (redeem > 0) moves.push({ customerId, points: -redeem });
    if (demoEarned > 0) moves.push({ customerId, points: demoEarned });
    writeJson(DEMO_MOVES, moves);
    return { earned: demoEarned, redeemed: redeem, balance: moves.filter((m) => m.customerId === customerId).reduce((t, m) => t + m.points, 0) };
  }
  const { data, error } = await supabase.rpc("loyalty_apply", { p_sale_id: saleId, p_customer_id: customerId, p_redeem_points: redeem });
  if (error) throw toError(error);
  const r = data as { earned?: number; redeemed?: number; balance: number };
  return { earned: Number(r.earned ?? 0), redeemed: Number(r.redeemed ?? 0), balance: Number(r.balance) };
}

export interface LoyaltyMove {
  createdAt: string;
  customerName: string;
  kind: "earn" | "redeem" | "adjust" | "return" | "void";
  points: number;
  amount: number;
}

export async function listLoyaltyMoves(): Promise<LoyaltyMove[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase.from("loyalty_moves").select("created_at,kind,points,amount,customers(name)").order("created_at", { ascending: false }).limit(100);
  if (missing(error?.code)) return [];
  if (error) throw toError(error);
  return ((data ?? []) as unknown as Array<{ created_at: string; kind: LoyaltyMove["kind"]; points: number; amount: number; customers: { name: string } | null }>).map((r) => ({
    createdAt: r.created_at, kind: r.kind, points: Number(r.points), amount: Number(r.amount), customerName: r.customers?.name ?? "—"
  }));
}

/** Ajuste a mano (dueño o administrador), con motivo. Devuelve el saldo nuevo. */
export async function loyaltyAdjust(customerId: string, points: number, note: string): Promise<number> {
  if (!isSupabaseConfigured || !supabase) {
    const moves = demoMoves();
    moves.push({ customerId, points });
    writeJson(DEMO_MOVES, moves);
    return moves.filter((m) => m.customerId === customerId).reduce((t, m) => t + m.points, 0);
  }
  const { data, error } = await supabase.rpc("loyalty_adjust", { p_customer_id: customerId, p_points: points, p_note: note });
  if (error) throw toError(error);
  return Number((data as { balance: number }).balance);
}
