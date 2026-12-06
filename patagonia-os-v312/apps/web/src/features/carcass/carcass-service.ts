import type { CarcassBatch, CarcassCut, CarcassFillSource } from "@patagonia/domain";
import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import type { CutFlowRow } from "./carcass-control";

interface CarcassBatchRow {
  id: string;
  branch_id: string;
  batch_date: string;
  animal_type: string;
  supplier_id: string | null;
  total_weight: number;
  total_cost: number;
  notes: string | null;
  created_at: string;
  purchase_item_id?: string | null;
  fill_source?: { kind: string; batches?: number; min?: number; max?: number; any?: boolean } | null;
}

function mapFillSource(raw: CarcassBatchRow["fill_source"]): CarcassFillSource | undefined {
  if (raw?.kind === "learned") return { kind: "learned", batches: Number(raw.batches ?? 0), min: Number(raw.min ?? 0), max: Number(raw.max ?? 0), any: raw.any === true };
  if (raw?.kind === "template") return { kind: "template" };
  return undefined;
}

function mapBatch(row: CarcassBatchRow): CarcassBatch {
  return {
    id: row.id,
    branchId: row.branch_id,
    batchDate: row.batch_date,
    animalType: row.animal_type,
    supplierId: row.supplier_id ?? undefined,
    totalWeight: Number(row.total_weight),
    totalCost: Number(row.total_cost),
    notes: row.notes ?? undefined,
    createdAt: row.created_at,
    purchaseItemId: row.purchase_item_id ?? undefined,
    fillSource: mapFillSource(row.fill_source)
  };
}

export async function listCarcassBatches(branchId: string): Promise<CarcassBatch[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("carcass_batches")
    .select("id,branch_id,batch_date,animal_type,supplier_id,total_weight,total_cost,notes,created_at,purchase_item_id,fill_source")
    .eq("branch_id", branchId)
    .order("batch_date", { ascending: false });

  if (error) throw toError(error);
  return (data ?? []).map(mapBatch);
}

export interface SaveCarcassBatchInput {
  id?: string;
  branchId: string;
  batchDate: string;
  animalType: string;
  supplierId?: string;
  totalWeight: number;
  totalCost: number;
  notes?: string;
}

export async function saveCarcassBatch(input: SaveCarcassBatchInput): Promise<{ id: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("save_carcass_batch", {
    p_batch_id: input.id ?? null,
    p_branch_id: input.branchId,
    p_batch_date: input.batchDate,
    p_animal_type: input.animalType,
    p_supplier_id: input.supplierId ?? null,
    p_total_weight: input.totalWeight,
    p_total_cost: input.totalCost,
    p_notes: input.notes ?? null
  });

  if (error) throw toError(error);
  return { id: data.id };
}

export async function deleteCarcassBatch(batchId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("delete_carcass_batch", { p_batch_id: batchId });
  if (error) throw toError(error);
}

interface CarcassCutRow {
  id: string;
  batch_id: string;
  cut_name: string;
  product_id: string | null;
  weight: number;
  unit_price: number;
  line_total: number;
  from_template?: boolean;
}

function mapCut(row: CarcassCutRow): CarcassCut {
  return {
    id: row.id,
    batchId: row.batch_id,
    cutName: row.cut_name,
    productId: row.product_id ?? undefined,
    weight: Number(row.weight),
    unitPrice: Number(row.unit_price),
    lineTotal: Number(row.line_total),
    fromTemplate: row.from_template ?? false
  };
}

export async function listCarcassCuts(batchId: string): Promise<CarcassCut[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("carcass_cuts")
    .select("id,batch_id,cut_name,product_id,weight,unit_price,line_total,from_template")
    .eq("batch_id", batchId)
    .order("line_total", { ascending: false });

  if (error) throw toError(error);
  return (data ?? []).map(mapCut);
}

export interface SaveCarcassCutInput {
  id?: string;
  batchId: string;
  cutName: string;
  productId?: string;
  weight: number;
  unitPrice: number;
}

export async function saveCarcassCut(input: SaveCarcassCutInput): Promise<{ id: string; lineTotal: number }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("save_carcass_cut", {
    p_cut_id: input.id ?? null,
    p_batch_id: input.batchId,
    p_cut_name: input.cutName,
    p_product_id: input.productId ?? null,
    p_weight: input.weight,
    p_unit_price: input.unitPrice
  });

  if (error) throw toError(error);
  return { id: data.id, lineTotal: Number(data.line_total) };
}

export async function deleteCarcassCut(cutId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("delete_carcass_cut", { p_cut_id: cutId });
  if (error) throw toError(error);
}


export interface CarcassBatchTotals {
  /** Lo que vale vendido (Σ kilos × precio). */
  value: number;
  weight: number;
  cuts: number;
  /** Cortes con kilos pero sin precio (no unidos a un producto de Stock). */
  unpriced: number;
  /** Cortes que repartió el sistema y nadie corrigió (0 con cortes = pesada de verdad). */
  estimated: number;
  /** Kilos de cortes con precio: la carne que se vende (sin hueso ni grasa). */
  sellableWeight: number;
}

/** Totales de los cortes de varias reses a la vez, para la lista (ganás $… sin abrir cada una). */
export async function listCarcassBatchTotals(batchIds: string[]): Promise<Map<string, CarcassBatchTotals>> {
  const totals = new Map<string, CarcassBatchTotals>();
  if (!supabase || batchIds.length === 0) return totals;

  const { data, error } = await supabase
    .from("carcass_cuts")
    .select("batch_id,weight,unit_price,line_total,from_template")
    .in("batch_id", batchIds);

  if (error) throw toError(error);
  for (const row of (data ?? []) as Array<{ batch_id: string; weight: number; unit_price: number; line_total: number; from_template: boolean }>) {
    const prev = totals.get(row.batch_id) ?? { value: 0, weight: 0, cuts: 0, unpriced: 0, estimated: 0, sellableWeight: 0 };
    const weight = Number(row.weight);
    totals.set(row.batch_id, {
      value: prev.value + Number(row.line_total),
      weight: prev.weight + weight,
      cuts: prev.cuts + 1,
      unpriced: prev.unpriced + (Number(row.unit_price) <= 0 && weight > 0 ? 1 : 0),
      estimated: prev.estimated + (row.from_template ? 1 : 0),
      sellableWeight: prev.sellableWeight + (Number(row.unit_price) > 0 ? weight : 0)
    });
  }
  return totals;
}

/** Reparte una res sin cortes: con el promedio de las pesadas de verdad parecidas o con los cortes de siempre (mig 163). */
export async function fillCarcassBatch(batchId: string, useDefaults: boolean): Promise<CarcassFillResult> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("fill_carcass_batch", { p_batch_id: batchId, p_use_defaults: useDefaults });
  if (error) throw toError(error);
  const problem = data?.problem?.kind === "over"
    ? { kind: "over" as const, pct: Number(data.problem.pct ?? 0), repeated: Array.isArray(data.problem.repeated) ? data.problem.repeated.map(String) : [] }
    : undefined;
  return { cuts: Number(data?.cuts ?? 0), source: mapFillSource(data?.source ?? null), problem };
}

/** Por qué no se repartió (287): los cortes de siempre pasan del 100 %. */
export type CarcassFillProblem = { kind: "over"; pct: number; repeated: string[] };
export interface CarcassFillResult { cuts: number; source?: CarcassFillSource; problem?: CarcassFillProblem }

/** "Usar esta res como mis cortes de siempre" (287): reemplaza los de ese animal. Devuelve cuántos quedaron. */
export async function saveCarcassBatchAsTemplates(batchId: string): Promise<number> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("save_carcass_batch_as_templates", { p_batch_id: batchId });
  if (error) throw toError(error);
  return Number(data ?? 0);
}

/** "Listo, la pesé": todos los cortes de la res pasan a ser pesados de verdad. */
export async function markCarcassBatchWeighed(batchId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("mark_carcass_batch_weighed", { p_batch_id: batchId });
  if (error) throw toError(error);
}

/** "Actualizar costos en Stock": escribe el costo por kilo de esta res en sus productos (migración 170). */
export async function applyCarcassCosts(batchId: string): Promise<{ updated: number; blocked: string | null }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("apply_carcass_costs", { p_batch_id: batchId });
  if (error) throw toError(error);
  // 176: si la res vale vendida mucho menos de lo que se pagó (faltan precios), no se escribe ningún costo.
  return { updated: Array.isArray(data?.updated) ? data.updated.length : 0, blocked: typeof data?.blocked === "string" ? data.blocked : null };
}

/** "Pasar los sugeridos a Stock" (Etapa 3): cambia solo el precio de venta, con la actualización masiva de precios
 * (095: dueño, administrador o encargado; deja un registro de auditoría con antes y después). */
export async function applySuggestedPrices(items: { productId: string; price: number }[]): Promise<number> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("bulk_update_product_prices", {
    p_items: items.map((i) => ({ product_id: i.productId, price_retail: i.price }))
  });
  if (error) throw toError(error);
  return Number((data as { updated?: number } | null)?.updated ?? 0);
}

/** "¿Dónde está la carne?" (Etapa 4, migración 290): entradas, ventas, decomisos y faltantes de cada corte en el local. */
export async function listCutControl(branchId: string, typeKey: string, days: number): Promise<CutFlowRow[]> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("carcass_cut_control", { p_branch_id: branchId, p_type_key: typeKey, p_days: days });
  if (error) throw toError(error);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    productId: String(r.product_id),
    name: String(r.name ?? ""),
    unit: String(r.unit ?? "kg"),
    price: Number(r.price ?? 0),
    cost: r.cost === null || r.cost === undefined ? null : Number(r.cost),
    stock: Number(r.stock ?? 0),
    carcass: Number(r.carcass ?? 0),
    otherIn: Number(r.other_in ?? 0),
    sold: Number(r.sold ?? 0),
    wasted: Number(r.wasted ?? 0),
    otherOut: Number(r.other_out ?? 0),
    missing: Number(r.missing ?? 0),
    extra: Number(r.extra ?? 0),
    lastCount: r.last_count ? String(r.last_count) : null
  }));
}

/** Guarda lo que se contó en la heladera: el stock queda en lo contado y la diferencia queda como ajuste (256). */
export async function saveCutCount(branchId: string, items: { productId: string; counted: number }[]): Promise<number> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("adjust_stock_counts", {
    p_branch_id: branchId,
    p_items: items.map((i) => ({ product_id: i.productId, counted: i.counted })),
    p_reason: "Control del despiece"
  });
  if (error) throw toError(error);
  return Number((data as { changed?: number } | null)?.changed ?? 0);
}
