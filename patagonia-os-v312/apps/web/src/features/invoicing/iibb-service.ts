import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import type { PadronRow } from "./iibb-padron";

// Padrones de IIBB y configuración de agente (migración 257, Supermercado etapa 6a).

export type IibbRegime = "percepcion" | "retencion";

export interface AgentSetting {
  jurisdiction: string;
  regime: IibbRegime;
  active: boolean;
  minBase: number;
  baseKind: "neto" | "total";
  defaultRate: number | null;
  notes: string | null;
}

export interface CustomerRate {
  customerId: string;
  customerName: string;
  cuit: string;
  jurisdiction: string;
  regime: IibbRegime;
  rate: number;
  validTo: string;
}

const missing = (code?: string) => code === "42P01" || code === "PGRST205" || code === "PGRST202" || code === "42883";

export async function listAgentSettings(): Promise<AgentSetting[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("iibb_agent_settings").select("jurisdiction,regime,active,min_base,base_kind,default_rate,notes").order("jurisdiction");
  if (missing(error?.code)) return [];
  if (error) throw toError(error);
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    jurisdiction: String(r.jurisdiction),
    regime: r.regime as IibbRegime,
    active: Boolean(r.active),
    minBase: Number(r.min_base),
    baseKind: r.base_kind as "neto" | "total",
    defaultRate: r.default_rate === null ? null : Number(r.default_rate),
    notes: (r.notes as string | null) ?? null
  }));
}

export async function saveAgentSetting(s: AgentSetting) {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("save_iibb_agent_setting", {
    p_jurisdiction: s.jurisdiction, p_regime: s.regime, p_active: s.active, p_min_base: s.minBase, p_base_kind: s.baseKind,
    p_default_rate: s.defaultRate, p_notes: s.notes
  });
  if (error) throw toError(error);
}

export async function importPadron(jurisdiction: string, regime: IibbRegime, rows: PadronRow[]): Promise<number> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  let total = 0;
  for (let i = 0; i < rows.length; i += 20000) {
    const chunk = rows.slice(i, i + 20000).map((r) => ({ cuit: r.cuit, rate: r.rate, valid_from: r.validFrom, valid_to: r.validTo }));
    const { data, error } = await supabase.rpc("import_iibb_padron", { p_jurisdiction: jurisdiction, p_regime: regime, p_rows: chunk });
    if (error) throw toError(error);
    total += Number((data as { rows: number }).rows ?? 0);
  }
  return total;
}

export async function listCustomerRates(): Promise<CustomerRate[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc("customer_iibb_rates", { p_date: null });
  if (missing(error?.code)) return [];
  if (error) throw toError(error);
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    customerId: String(r.customer_id),
    customerName: String(r.customer_name),
    cuit: String(r.cuit),
    jurisdiction: String(r.jurisdiction),
    regime: r.regime as IibbRegime,
    rate: Number(r.rate),
    validTo: String(r.valid_to)
  }));
}

/** CUIT de los clientes activos (para filtrar el padrón). */
export async function listCustomerCuits(): Promise<Set<string>> {
  if (!supabase) return new Set();
  const out = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("customers").select("tax_id").eq("active", true).not("tax_id", "is", null).order("id").range(from, from + 999);
    if (error) throw toError(error);
    for (const r of (data ?? []) as Array<{ tax_id: string }>) {
      const d = r.tax_id.replace(/\D/g, "");
      if (d.length === 11) out.add(d);
    }
    if (!data || data.length < 1000) break;
  }
  return out;
}
