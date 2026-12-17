import { toError } from "../../../lib/supabase-error";
import type { LabelSample, PilotScale, SampleKind } from "./pilot-decode";
import type { ScaleCatalogItem, ScaleLink } from "./profile";
import type { ScaleSetup } from "./scale-sale-service";

export interface PilotSettings {
  weighed: string | null;
  unit: string | null;
  total: string | null;
  decimals: number;
  unitDivisor?: 1 | 1000;
  amountDecimalsByKind?: Partial<Record<SampleKind, number>>;
  totalMode: "items" | "charge";
  samples: Partial<Record<SampleKind, LabelSample[]>>;
}
export type PilotItem = ScaleCatalogItem & Pick<ScaleLink, "kind" | "productId">;
export interface PilotRow {
  key: string;
  name: string;
  brand: string;
  family: "kretz" | "systel";
  model: string | null;
  pilot: (PilotSettings & { revision: number; verifiedRevision: number }) | null;
  weighed: string | null;
  unit: string | null;
  total: string | null;
  decimals: number;
  generics: number[];
  items: PilotItem[];
}

export interface PilotSnapshot { enabled: boolean; profiles: PilotRow[] }
export type PilotRead =
  | { kind: "loading" | "unavailable" }
  | { kind: "online" | "cached"; snapshot: PilotSnapshot };

export const PILOT_CHANGED = "patagonia-scale-ticket-pilot-changed";
export const PILOT_OFF: PilotSnapshot = { enabled: false, profiles: [] };
export const pilotCacheKey = (company: string, branch: string, user: string) =>
  `patagonia-scale-ticket-pilot-v1:${company}:${branch}:${user}`;

export function readPilotCache(key: string, storage: Pick<Storage, "getItem">): PilotSnapshot | null {
  try {
    const json = storage.getItem(key);
    if (!json) return null;
    const snapshot = JSON.parse(json) as PilotSnapshot;
    return typeof snapshot?.enabled === "boolean" && Array.isArray(snapshot.profiles) ? snapshot : null;
  } catch {
    return null;
  }
}

function baseSetup(row: PilotRow, formats: Pick<PilotSettings, "weighed" | "unit" | "total" | "decimals">): ScaleSetup {
  return {
    active: true, readAt: null, repeatWindowMinutes: 3,
    profile: { scaleKey: row.key, brand: row.brand, weighedFormat: formats.weighed, unitFormat: formats.unit, totalFormat: formats.total,
      amountDecimals: formats.decimals, genericCodes: row.generics, catalog: row.items },
    links: row.items.map(({ code, kind, productId }) => ({ code, kind, productId })),
  };
}

export function pilotSetup(row: PilotRow): PilotScale | null {
  if (!row.pilot?.revision || row.pilot.revision !== row.pilot.verifiedRevision) return null;
  return { ...baseSetup(row, row.pilot), name: row.name, revision: row.pilot.revision, unitDivisor: row.pilot.unitDivisor, amountDecimalsByKind: row.pilot.amountDecimalsByKind, totalMode: row.pilot.totalMode };
}

export function legacyPilotSetup(row: PilotRow): ScaleSetup | null {
  return row.weighed || row.unit || row.total ? baseSetup(row, row) : null;
}

export async function fetchPilotSnapshot(branch: string): Promise<PilotSnapshot> {
  const { supabase } = await import("../../../lib/supabase");
  if (!supabase) return PILOT_OFF;
  const { data, error } = await supabase.rpc("get_scale_ticket_pilot", { p_branch_id: branch });
  // Compatibilidad con una base sin la migración: esta sucursal aún usa el circuito viejo.
  if (error?.code === "PGRST202") return PILOT_OFF;
  if (error) throw toError(error);
  if (!data || typeof data.enabled !== "boolean") throw new Error("No se pudo acceder a los perfiles de esta sucursal.");
  return data as PilotSnapshot;
}

export async function togglePilot(branch: string, enabled: boolean): Promise<void> {
  const { supabase } = await import("../../../lib/supabase");
  if (!supabase) throw new Error("No hay conexión con la base.");
  const { error } = await supabase.rpc("set_scale_ticket_pilot", { p_branch_id: branch, p_enabled: enabled });
  if (error) throw toError(error);
  window.dispatchEvent(new Event(PILOT_CHANGED));
}

export async function publishPilot(branch: string, scale: string, revision: number, settings: PilotSettings, items: PilotItem[]): Promise<void> {
  const { supabase } = await import("../../../lib/supabase");
  if (!supabase) throw new Error("No hay conexión con la base.");
  const { error } = await supabase.rpc("publish_scale_ticket_pilot", {
    p_branch_id: branch, p_scale_key: scale, p_revision: revision, p_settings: settings, p_items: items,
  });
  if (error) throw toError(error);
  window.dispatchEvent(new Event(PILOT_CHANGED));
}
