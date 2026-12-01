import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { NO_SUPERVISOR_RULES, type SupervisorAction, type SupervisorRules } from "./supervisor";

// Migración 261: reglas de la clave del supervisor y su verificación.

export async function getSupervisorRules(): Promise<SupervisorRules> {
  if (!supabase) return NO_SUPERVISOR_RULES;
  const { data, error } = await supabase
    .from("pos_supervisor_rules")
    .select("pin_remove_line,pin_cancel_ticket,pin_discount_pct,strict_blind_close")
    .maybeSingle();
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") return NO_SUPERVISOR_RULES; // base sin la 261
    throw toError(error);
  }
  if (!data) return NO_SUPERVISOR_RULES;
  const r = data as { pin_remove_line: boolean; pin_cancel_ticket: boolean; pin_discount_pct: number | string | null; strict_blind_close: boolean };
  return {
    removeLine: r.pin_remove_line === true,
    cancelTicket: r.pin_cancel_ticket === true,
    discountPct: r.pin_discount_pct === null ? null : Number(r.pin_discount_pct),
    strictBlindClose: r.strict_blind_close === true
  };
}

/** Cambiar las reglas pide la clave del supervisor (si ya hay una cargada). */
export async function saveSupervisorRules(pin: string, rules: SupervisorRules): Promise<{ ok: boolean; error?: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("save_pos_supervisor_rules", {
    p_pin: pin,
    p_remove_line: rules.removeLine,
    p_cancel_ticket: rules.cancelTicket,
    p_discount_pct: rules.discountPct,
    p_strict_blind_close: rules.strictBlindClose
  });
  if (error) throw toError(error);
  const r = (data ?? {}) as { ok?: boolean; error?: string };
  return { ok: r.ok === true, error: r.error };
}

export async function verifySupervisorPin(pin: string, action: SupervisorAction, detail?: Record<string, unknown>): Promise<{ ok: boolean; locked?: boolean; reason?: string }> {
  if (!supabase) return { ok: true };
  const { data, error } = await supabase.rpc("verify_supervisor_pin", { p_pin: pin, p_action: action, p_detail: detail ?? null });
  if (error) throw toError(error);
  const r = (data ?? {}) as { ok?: boolean; locked?: boolean; reason?: string };
  return { ok: r.ok === true, locked: r.locked === true, reason: r.reason };
}
