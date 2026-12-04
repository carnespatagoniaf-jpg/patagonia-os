import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";

// Posnet integrado (migración 261 + Edge Function mp-point).

export interface PaymentTerminal {
  id: string;
  branchId: string;
  registerNo: number;
  terminalId: string;
  name: string | null;
  accountId: string;
  active: boolean;
  /** mp_point = posnet Point (Supermercado); mp_qr = QR de Mercado Pago en la pantalla (286). */
  provider: "mp_point" | "mp_qr";
}

export interface MpStore {
  id: string;
  name: string;
  address: string | null;
  externalId: string | null;
}

export interface PointOrder {
  reference: string;
  accountId?: string | null;
  orderId: string;
  status: string;
  statusDetail: string | null;
  paymentId: string | null;
  paymentStatus?: string | null;
  cardBrand?: string | null;
  cardLast4?: string | null;
  authorizationCode?: string | null;
  /** El texto del QR a mostrar (solo en el cobro por QR). */
  qrData?: string | null;
}

export interface MpTerminal {
  id: string;
  posId: number | null;
  storeId: string | null;
  externalPosId: string | null;
  operatingMode: string | null;
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.functions.invoke("mp-point", { body });
  if (error) throw toError(error);
  if (data && typeof data === "object" && "error" in data && (data as { error?: string }).error) throw new Error((data as { error: string }).error);
  return data as T;
}

const toTerminal = (r: Record<string, unknown>): PaymentTerminal => ({
  id: String(r.id),
  branchId: String(r.branch_id),
  registerNo: Number(r.register_no ?? 1),
  terminalId: String(r.terminal_id),
  name: (r.name as string | null) ?? null,
  accountId: String(r.account_id),
  active: r.active === true,
  provider: r.provider === "mp_qr" ? "mp_qr" : "mp_point"
});

/** Las terminales asignadas de la empresa (la caja busca la suya por sucursal y número de caja). */
export async function listPaymentTerminals(): Promise<PaymentTerminal[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("payment_terminals").select("id,branch_id,register_no,terminal_id,name,account_id,active,provider").order("register_no");
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") return []; // base sin la 261
    throw toError(error);
  }
  return ((data ?? []) as Record<string, unknown>[]).map(toTerminal);
}

export async function savePaymentTerminal(input: { branchId: string; registerNo: number; terminalId: string; name: string; accountId: string; active: boolean }): Promise<string> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("save_payment_terminal", {
    p_branch_id: input.branchId,
    p_register_no: input.registerNo,
    p_terminal_id: input.terminalId,
    p_name: input.name,
    p_account_id: input.accountId,
    p_active: input.active
  });
  if (error) throw toError(error);
  return String(data);
}

export async function linkTerminalOrderSale(reference: string, saleId: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.rpc("link_terminal_order_sale", { p_external_reference: reference, p_sale_id: saleId });
  if (error) throw toError(error);
}

export const pointStatus = () => call<{ hasToken: boolean; tokenLast4: string | null; updatedAt: string | null }>({ action: "status" });
export const savePointToken = (token: string) => call<{ ok: boolean; tokenLast4: string }>({ action: "save_token", token });
export const deletePointToken = () => call<{ ok: boolean }>({ action: "delete_token" });
export const listMpTerminals = () => call<{ terminals: MpTerminal[] }>({ action: "list_terminals" }).then((r) => r.terminals ?? []);
export const setupMpTerminal = (terminalId: string) => call<{ ok: boolean }>({ action: "setup_terminal", terminalId });
export const chargePoint = (input: { terminalId: string; amount: number; reference: string; description?: string }) => call<PointOrder>({ action: "charge", ...input });
export const pointOrderStatus = (reference: string) => call<PointOrder>({ action: "order_status", reference });
export const listMpStores = () => call<{ stores: MpStore[] }>({ action: "qr_stores" }).then((r) => r.stores ?? []);
export const setupQr = (input: { branchId: string; registerNo: number; accountId: string; storeId?: string; address?: { street: string; number: string; city: string; state: string } }) =>
  call<{ ok: boolean; id: string; externalPosId: string }>({ action: "qr_setup", ...input });
export const removeQr = (terminalId: string) => call<{ ok: boolean }>({ action: "qr_remove", terminalId });
export const chargeQr = (input: { terminalId: string; amount: number; reference: string; description?: string }) => call<PointOrder>({ action: "qr_charge", ...input });
export const cancelPointOrder = (reference: string) => call<PointOrder>({ action: "cancel", reference });
