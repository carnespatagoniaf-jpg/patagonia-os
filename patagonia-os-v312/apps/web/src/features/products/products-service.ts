import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";

export interface ProductPriceRow {
  id: string;
  code: string;
  name: string;
  unit: "kg" | "unit" | "box";
  priceRetail: number;
  /** null = sin categoría (o una base sin la migración 292). */
  categoryId?: string | null;
}

/** Orden numérico por código cuando los dos son puramente numéricos (ej.
 * "2" antes que "10" -- un orden de texto normal pondría "10" primero);
 * si alguno no lo es (ej. "VAC-001"), cae a orden alfabético normal. */
export function compareByCode(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return a.localeCompare(b);
}

/** Solo nombre/precio de venta -- nunca cost/margen, esta pantalla la ve el cajero.
 * Con branchId: los de todos los locales y los propios de ese local (productos por local, migración 244). */
export async function listProductPrices(branchId?: string | null): Promise<ProductPriceRow[]> {
  if (!supabase) return [];

  // category_id llegó con la migración 292: si la base todavía no la tiene (42703), se pide sin ella y la
  // lista sale igual, toda en "Sin categoría", en vez de quedar vacía.
  const load = (columns: string) => {
    let query = supabase!.from("products_price_list").select(columns).eq("active", true);
    if (branchId) query = query.or(`branch_id.is.null,branch_id.eq.${branchId}`);
    return query;
  };
  let { data, error } = await load("id,code,name,unit,price_retail,category_id");
  if (error && error.code === "42703") ({ data, error } = await load("id,code,name,unit,price_retail"));

  if (error) throw toError(error);
  return ((data ?? []) as unknown as Array<{ id: string; code: string; name: string; unit: ProductPriceRow["unit"]; price_retail: number; category_id?: string | null }>)
    .map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      unit: row.unit,
      priceRetail: Number(row.price_retail),
      categoryId: row.category_id ?? null
    }))
    .sort((a, b) => compareByCode(a.code, b.code));
}

/** Categorías de la empresa en su orden (las lee cualquier usuario, 045). Si falla, sin categorías: la lista sale igual. */
export async function listCategoriesForLookup(): Promise<Array<{ id: string; name: string }>> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("product_categories").select("id,name,sort_order").order("sort_order");
  if (error) return [];
  return (data ?? []).map((row) => ({ id: String(row.id), name: String(row.name) }));
}

/** Nombre del negocio, para el pie de los carteles. Vacío si no se puede leer. */
export async function getCompanyName(companyId: string | undefined): Promise<string> {
  if (!supabase || !companyId) return "";
  const { data, error } = await supabase.from("companies").select("name").eq("id", companyId).maybeSingle();
  if (error || !data) return "";
  return String(data.name ?? "");
}
