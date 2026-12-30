import type { Product } from "@patagonia/domain";
import { withOfflineCache } from "../../lib/offline-caja";
import { supabase } from "../../lib/supabase";
import { listProductListPrices } from "../pricing/price-lists-service";
import { toError } from "../../lib/supabase-error";

export async function listProductsForBranch(branchId: string, includeInactive = false): Promise<Product[]> {
  return withOfflineCache(`products:${branchId}:${includeInactive ? "all" : "active"}`, async () => {
    if (!supabase) return [];

    // Supabase devuelve como máximo 1000 filas por consulta: se pide por páginas
    // (orden estable por nombre + id) para no cortar el catálogo en silencio.
    const PAGE_SIZE = 1000;
    // Precios por lista (Mayorista, migración 167) en paralelo: si la empresa no tiene listas viene vacío.
    const listPricesPromise = listProductListPrices().catch(() => new Map<string, Record<string, { price: number; manual: boolean }>>());
    const rows: {
      id: string; code: string; name: string; unit: Product["unit"]; cost: number | string; price_retail: number | string;
      min_stock: number | string; stock: number | string; active: boolean; category_id: string | null;
      stock_source_id: string | null; stock_factor: number | string | null;
    }[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      let query = supabase
        .from("products_with_stock")
        .select("id,code,name,unit,cost,price_retail,min_stock,stock,active,category_id,stock_source_id,stock_factor")
        .eq("branch_id", branchId)
        .order("name")
        .order("id")
        .range(from, from + PAGE_SIZE - 1);
      if (!includeInactive) query = query.eq("active", true);

      const { data, error } = await query;
      if (error) throw toError(error);
      rows.push(...(data ?? []));
      if (!data || data.length < PAGE_SIZE) break;
    }

    const listPrices = await listPricesPromise;
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      unit: row.unit,
      cost: Number(row.cost),
      priceRetail: Number(row.price_retail),
      stock: Number(row.stock),
      minStock: Number(row.min_stock),
      active: row.active,
      categoryId: row.category_id ?? undefined,
      stockSourceId: row.stock_source_id ?? undefined,
      stockFactor: row.stock_source_id ? Number(row.stock_factor ?? 1) : undefined,
      listPrices: listPrices.get(row.id)
    }));
  });
}

/**
 * Vincula una presentación a su producto principal (descuenta stock de él) o
 * la desvincula (sourceId null). Al vincular, el stock propio que tenía queda
 * en cero y, con moveStock, se suma al principal (x factor).
 */
export async function setProductStockSource(input: {
  productId: string;
  sourceId: string | null;
  factor: number;
  moveStock: boolean;
}): Promise<{ cleared: number; moved: number }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("set_product_stock_source", {
    p_product_id: input.productId,
    p_source_id: input.sourceId,
    p_factor: input.factor,
    p_move_stock: input.moveStock
  });
  if (error) throw toError(error);
  return { cleared: Number(data?.cleared ?? 0), moved: Number(data?.moved ?? 0) };
}

export interface CreateProductInput {
  branchId: string;
  code: string;
  name: string;
  unit: Product["unit"];
  cost: number;
  priceRetail: number;
  minStock: number;
  categoryId?: string;
}

export async function createProduct(input: CreateProductInput): Promise<{ id: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("create_product", {
    p_branch_id: input.branchId,
    p_code: input.code,
    p_name: input.name,
    p_unit: input.unit,
    p_cost: input.cost,
    p_price_retail: input.priceRetail,
    p_min_stock: input.minStock,
    p_category_id: input.categoryId ?? null
  });

  if (error) throw toError(error);
  return { id: data.id };
}

export interface UpdateProductInput {
  branchId: string;
  id: string;
  code: string;
  name: string;
  unit: Product["unit"];
  cost: number;
  priceRetail: number;
  minStock: number;
  active: boolean;
  categoryId?: string;
}

export async function updateProduct(input: UpdateProductInput): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("update_product", {
    p_branch_id: input.branchId,
    p_product_id: input.id,
    p_code: input.code,
    p_name: input.name,
    p_unit: input.unit,
    p_cost: input.cost,
    p_price_retail: input.priceRetail,
    p_min_stock: input.minStock,
    p_active: input.active,
    p_category_id: input.categoryId ?? null
  });

  if (error) throw toError(error);
}

/** Cambia solo el minorista general; conserva costo, listas, zonas y presentaciones. */
export async function updateRetailPrice(branchId: string, productId: string, price: number): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("update_butcher_retail_price", {
    p_branch_id: branchId, p_product_id: productId, p_price: price
  });
  if (error) throw toError(error);
}

/** Cambia únicamente el costo; conserva el precio de venta y los demás datos del producto. */
export async function updateProductCost(branchId: string, productId: string, cost: number): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("update_product_cost", {
    p_branch_id: branchId, p_product_id: productId, p_cost: cost
  });
  if (error) throw toError(error);
}

export interface AdjustProductStockInput {
  branchId: string;
  productId: string;
  countedQuantity: number;
  reason: string;
}

export interface AdjustProductStockResult {
  previous: number;
  counted: number;
  delta: number;
}

export async function adjustProductStock(input: AdjustProductStockInput): Promise<AdjustProductStockResult> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("adjust_product_stock", {
    p_branch_id: input.branchId,
    p_product_id: input.productId,
    p_counted_quantity: input.countedQuantity,
    p_reason: input.reason
  });

  if (error) throw toError(error);
  return { previous: Number(data.previous), counted: Number(data.counted), delta: Number(data.delta) };
}

export interface BulkPriceChange {
  id: string;
  priceRetail: number;
  cost: number;
}

export async function bulkUpdateProductPrices(changes: BulkPriceChange[]): Promise<{ updated: number }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("bulk_update_product_prices", {
    p_items: changes.map((c) => ({ product_id: c.id, price_retail: c.priceRetail, cost: c.cost }))
  });
  if (error) throw toError(error);
  return { updated: Number((data as { updated?: number } | null)?.updated ?? 0) };
}

/** Elimina un producto SIN historia (migración 139). Si ya tiene ventas, compras o stock, la base lo rechaza y pide darlo de baja. */
export async function deleteProduct(productId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("delete_product", { p_product_id: productId });
  if (error) throw toError(error);
}

/** Dar de baja (no aparece para vender) o reactivar un producto, sin pasar por Editar. */
export async function setProductActive(productId: string, active: boolean): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("set_product_active", { p_product_id: productId, p_active: active });
  if (error) throw toError(error);
}

/** IVA de cada producto (migración 154): id → alícuota, o null = el IVA general de Facturas. */
export async function listProductVatRates(): Promise<Record<string, number | null>> {
  if (!supabase) return {};
  const out: Record<string, number | null> = {};
  const PAGE_SIZE = 1000;
  for (let from = 0; ; from += PAGE_SIZE) {
    // Por la vista: la tabla products no se lee directo desde la 051 (por eso Stock mostraba "General" siempre).
    const { data, error } = await supabase.from("products_price_list").select("id,vat_rate").order("id").range(from, from + PAGE_SIZE - 1);
    if (error) {
      // Base sin la migración 154 todavía: sin IVA por producto, nada se rompe.
      if ((error as { code?: string }).code === "42703") return {};
      throw toError(error);
    }
    for (const row of data ?? []) out[row.id] = row.vat_rate === null ? null : Number(row.vat_rate);
    if (!data || data.length < PAGE_SIZE) break;
  }
  return out;
}

/** Cambia el IVA de varios productos, por id o por código. rate null = vuelve al IVA general.
 * Con códigos, pasá branchId: con productos propios de cada local (migración 244) el mismo código puede estar
 * en dos locales, y así cambia solo el que ve ese local. */
export async function setProductsVatRate(input: { productIds?: string[]; codes?: string[]; rate: number | null; branchId?: string | null }): Promise<number> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("set_products_vat_rate", {
    p_product_ids: input.productIds ?? null,
    p_codes: input.codes ?? null,
    p_rate: input.rate,
    ...(input.branchId ? { p_branch_id: input.branchId } : {})
  });
  if (error) throw toError(error);
  return Number(data ?? 0);
}

/** Paquetes por producto de la sucursal (migración 157, a pedido: companies.features 'paquetes'). Solo los que cuentan paquetes. */
export async function listProductPackages(branchId: string): Promise<Record<string, number>> {
  if (!supabase) return {};
  const { data, error } = await supabase.rpc("list_product_packages", { p_branch_id: branchId });
  if (error) throw toError(error);
  return Object.fromEntries(((data ?? []) as { product_id: string; packages: number }[]).map((r) => [r.product_id, Number(r.packages)]));
}

/** "Envasé N" (suma) o "Contar" (deja el número contado). Devuelve cuántos paquetes quedaron. */
export async function registerProductPackages(input: { branchId: string; productId: string; kind: "envasado" | "conteo"; count: number }): Promise<number> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("register_product_packages", {
    p_branch_id: input.branchId,
    p_product_id: input.productId,
    p_kind: input.kind,
    p_count: input.count
  });
  if (error) throw toError(error);
  return Number(data);
}

/** Borra los paquetes anotados de un producto en la sucursal (migración 160); los kilos no se tocan. */
export async function clearProductPackages(branchId: string, productId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("clear_product_packages", { p_branch_id: branchId, p_product_id: productId });
  if (error) throw toError(error);
}

// ---------------------------------------------------------------------------------------------------------------
// Ingreso de stock por escaneo (migración 204).

export interface StockEntryItemInput {
  productId: string;
  quantity: number;
  code: string;
  box: boolean;
}

export async function registerStockEntry(branchId: string, items: StockEntryItemInput[], note: string): Promise<{ id: string; lines: number; kg: number; boxes: number }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("register_stock_entry", {
    p_branch_id: branchId,
    p_items: items.map((i) => ({ product_id: i.productId, quantity: i.quantity, code: i.code || null, box: i.box })),
    p_note: note.trim() || null
  });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") throw new Error("Falta actualizar el sistema para el Ingreso de stock. Avisá a soporte.");
    throw toError(error);
  }
  const d = data as { id: string; lines: number; kg: number; boxes: number };
  return { id: d.id, lines: Number(d.lines), kg: Number(d.kg), boxes: Number(d.boxes) };
}

export async function undoStockEntry(entryId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("undo_stock_entry", { p_entry_id: entryId });
  if (error) throw toError(error);
}

export interface StockEntrySummary {
  id: string;
  createdAt: string;
  note: string | null;
  lines: number;
  kg: number;
  boxes: number;
  undone: boolean;
}

/** Los últimos ingresos del local. Sin la migración, ninguno. */
export async function listStockEntries(branchId: string, limit = 8): Promise<StockEntrySummary[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("stock_entries")
    .select("id,created_at,note,lines,total_kg,boxes,undone_at")
    .eq("branch_id", branchId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data ?? []).map((r) => ({
    id: r.id as string,
    createdAt: r.created_at as string,
    note: (r.note as string | null) ?? null,
    lines: Number(r.lines),
    kg: Number(r.total_kg),
    boxes: Number(r.boxes),
    undone: r.undone_at != null
  }));
}

/** De estos códigos, los que ya entraron en un ingreso que no se deshizo (código → fecha). */
export async function findEnteredCodes(codes: string[]): Promise<Record<string, string>> {
  const list = [...new Set(codes.filter(Boolean))];
  if (!supabase || list.length === 0) return {};
  const { data, error } = await supabase
    .from("stock_entry_items")
    .select("code,stock_entries!inner(created_at,undone_at)")
    .in("code", list)
    .is("stock_entries.undone_at", null);
  if (error) return {};
  const out: Record<string, string> = {};
  for (const r of (data ?? []) as unknown as { code: string; stock_entries: { created_at: string } | { created_at: string }[] }[]) {
    const e = Array.isArray(r.stock_entries) ? r.stock_entries[0] : r.stock_entries;
    if (e) out[r.code] = e.created_at;
  }
  return out;
}
