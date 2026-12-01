import { isSupabaseConfigured, supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import type { ProductBarcode } from "./barcode-scan";

// Códigos de barras (migración 252). Se leen directo (RLS por empresa) y se cargan por RPC. La caja guarda la lista en
// este navegador para seguir leyendo los códigos sin internet. Sin la migración, ninguno.

const CACHE_KEY = "patagonia-product-barcodes";
const DEMO_KEY = "patagonia-demo-barcodes";
const PAGE = 1000;
const missing = (error: { code?: string } | null) => !!error && (error.code === "42P01" || error.code === "PGRST205");

function read(key: string): ProductBarcode[] {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "[]") as ProductBarcode[];
  } catch {
    return [];
  }
}
function write(key: string, list: ProductBarcode[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // sin almacenamiento: la caja vuelve a pedirlos
  }
}

/** Todos los códigos de la empresa (en páginas de 1000). Sin conexión, la última lista guardada. */
export async function listBarcodes(): Promise<ProductBarcode[]> {
  if (!isSupabaseConfigured || !supabase) return read(DEMO_KEY);
  const all: ProductBarcode[] = [];
  try {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase.from("product_barcodes").select("barcode,product_id,units").order("barcode").range(from, from + PAGE - 1);
      if (missing(error)) return [];
      if (error) throw toError(error);
      const rows = (data ?? []) as Array<{ barcode: string; product_id: string; units: number | string }>;
      all.push(...rows.map((r) => ({ barcode: r.barcode, productId: r.product_id, units: Number(r.units) })));
      if (rows.length < PAGE) break;
    }
  } catch (err) {
    const cached = read(CACHE_KEY);
    if (cached.length > 0) return cached;
    throw err;
  }
  write(CACHE_KEY, all);
  return all;
}

export async function setBarcode(input: { productId: string; barcode: string; units: number; move: boolean }) {
  if (!isSupabaseConfigured || !supabase) {
    const others = read(DEMO_KEY).filter((b) => b.barcode !== input.barcode);
    const taken = read(DEMO_KEY).find((b) => b.barcode === input.barcode && b.productId !== input.productId);
    if (taken && !input.move) throw Object.assign(new Error(`El código ${input.barcode} ya es de otro producto`), { hint: "barcode_taken" });
    write(DEMO_KEY, [...others, { barcode: input.barcode, productId: input.productId, units: input.units }]);
    return;
  }
  const { error } = await supabase.rpc("set_product_barcode", { p_product_id: input.productId, p_barcode: input.barcode, p_units: input.units, p_move: input.move });
  if (error) throw toError(error);
}

export async function removeBarcode(barcode: string) {
  if (!isSupabaseConfigured || !supabase) {
    write(DEMO_KEY, read(DEMO_KEY).filter((b) => b.barcode !== barcode));
    return;
  }
  const { error } = await supabase.rpc("remove_product_barcode", { p_barcode: barcode });
  if (error) throw toError(error);
}
