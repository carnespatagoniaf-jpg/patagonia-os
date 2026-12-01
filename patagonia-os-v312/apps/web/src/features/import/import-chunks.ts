// Importaciones grandes (prueba piloto del Supermercado: 30.000+ productos). La base acepta hasta 3.000 filas por
// llamada (import_products / import_suppliers / import_customers) y 20.000 códigos de barras: se manda en tandas y se
// suman los resultados.

export const IMPORT_CHUNK = 2000;
export const BARCODE_CHUNK = 10000;

export function chunks<T>(rows: readonly T[], size: number): T[][] {
  if (size <= 0) throw new Error("Tamaño de tanda inválido");
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

export interface Counted {
  created: number;
  updated: number;
  skipped: number;
  stockAdjusted: number;
}

export const addCounts = <C extends Counted>(a: C, b: Counted): C => ({
  ...a,
  created: a.created + b.created,
  updated: a.updated + b.updated,
  skipped: a.skipped + b.skipped,
  stockAdjusted: a.stockAdjusted + b.stockAdjusted
});
