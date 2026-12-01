import { supabase } from "../../lib/supabase";
import type { CustomerPayload, ProductPayload, SupplierPayload } from "./import-parse";
import { toError } from "../../lib/supabase-error";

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

export async function importProducts(branchId: string, rows: ProductPayload[], updateExisting: boolean): Promise<ImportCounts> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  // Los códigos de barras no van en import_products: se cargan después, por el código del producto.
  const { data, error } = await supabase.rpc("import_products", {
    p_branch_id: branchId,
    p_rows: rows.map((r) => {
      const copy = { ...r };
      delete copy.barcodes;
      return copy;
    }),
    p_update_existing: updateExisting
  });
  if (error) throw toError(error);
  const result = counts(data);
  const barcodeRows = rows.flatMap((r) => (r.barcodes ?? []).map((barcode) => ({ code: r.code, barcode })));
  if (barcodeRows.length > 0) {
    const { data: b, error: bError } = await supabase.rpc("import_product_barcodes", { p_rows: barcodeRows });
    if (bError) throw toError(bError);
    const d = (b ?? {}) as Record<string, number>;
    result.barcodes = { added: d.added ?? 0, taken: d.taken ?? 0, invalid: d.invalid ?? 0 };
  }
  return result;
}

export async function importSuppliers(rows: SupplierPayload[]): Promise<ImportCounts> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("import_suppliers", { p_rows: rows });
  if (error) throw toError(error);
  return counts(data);
}

export async function importCustomers(branchId: string, rows: CustomerPayload[]): Promise<ImportCounts> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("import_customers", { p_branch_id: branchId, p_rows: rows });
  if (error) throw toError(error);
  return counts(data);
}
