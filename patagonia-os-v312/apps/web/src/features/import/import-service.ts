import { supabase } from "../../lib/supabase";
import type { CustomerPayload, ProductPayload, SupplierPayload } from "./import-parse";
import { toError } from "../../lib/supabase-error";
import { addCounts, BARCODE_CHUNK, chunks, IMPORT_CHUNK } from "./import-chunks";

export interface ImportCounts {
  created: number;
  updated: number;
  skipped: number;
  stockAdjusted: number;
  /** Códigos de barras (migración 252): nuevos, ya eran de otro producto, inválidos. */
  barcodes?: { added: number; taken: number; invalid: number };
}

function counts(data: unknown): ImportCounts {
  const d = (data ?? {}) as Record<string, number>;
  return { created: d.created ?? 0, updated: d.updated ?? 0, skipped: d.skipped ?? 0, stockAdjusted: d.stock_adjusted ?? 0 };
}

/** Avance de una importación grande: filas mandadas de cuántas. */
export type ImportProgress = (done: number, total: number) => void;

/** Manda las filas en tandas (la base acepta hasta 3.000 por llamada) y suma los resultados. */
async function inBatches<R>(rows: R[], send: (batch: R[]) => Promise<ImportCounts>, onProgress?: ImportProgress): Promise<ImportCounts> {
  let total: ImportCounts = { created: 0, updated: 0, skipped: 0, stockAdjusted: 0 };
  let done = 0;
  for (const batch of chunks(rows, IMPORT_CHUNK)) {
    total = addCounts(total, await send(batch));
    done += batch.length;
    onProgress?.(done, rows.length);
  }
  return total;
}

export async function importProducts(branchId: string, rows: ProductPayload[], updateExisting: boolean, onProgress?: ImportProgress): Promise<ImportCounts> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const client = supabase;
  // Los códigos de barras no van en import_products: se cargan después, por el código del producto.
  const result = await inBatches(rows, async (batch) => {
    const { data, error } = await client.rpc("import_products", {
      p_branch_id: branchId,
      p_rows: batch.map((r) => {
        const copy = { ...r };
        delete copy.barcodes;
        return copy;
      }),
      p_update_existing: updateExisting
    });
    if (error) throw toError(error);
    return counts(data);
  }, onProgress);
  const barcodeRows = rows.flatMap((r) => (r.barcodes ?? []).map((barcode) => ({ code: r.code, barcode })));
  if (barcodeRows.length > 0) {
    const sum = { added: 0, taken: 0, invalid: 0 };
    for (const batch of chunks(barcodeRows, BARCODE_CHUNK)) {
      const { data: b, error: bError } = await client.rpc("import_product_barcodes", { p_rows: batch });
      if (bError) throw toError(bError);
      const d = (b ?? {}) as Record<string, number>;
      sum.added += d.added ?? 0;
      sum.taken += d.taken ?? 0;
      sum.invalid += d.invalid ?? 0;
    }
    result.barcodes = sum;
  }
  return result;
}

export async function importSuppliers(rows: SupplierPayload[], onProgress?: ImportProgress): Promise<ImportCounts> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const client = supabase;
  return inBatches(rows, async (batch) => {
    const { data, error } = await client.rpc("import_suppliers", { p_rows: batch });
    if (error) throw toError(error);
    return counts(data);
  }, onProgress);
}

export async function importCustomers(branchId: string, rows: CustomerPayload[], onProgress?: ImportProgress): Promise<ImportCounts> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const client = supabase;
  return inBatches(rows, async (batch) => {
    const { data, error } = await client.rpc("import_customers", { p_branch_id: branchId, p_rows: batch });
    if (error) throw toError(error);
    return counts(data);
  }, onProgress);
}
