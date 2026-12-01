// "Cargar desde una foto de la lista de precios" (Importar → Productos).
// Puro (sin React ni Supabase) a propósito: se prueba solo (price-list-photo.test.ts).
//
// La Edge Function price-list-reader devuelve lo que dice el papel (nombre,
// precio, kg/unidad, rubro y, a veces, un código). Acá se convierte en la misma
// tabla que sale de un Excel, así la vista previa, los avisos y el guardado
// (import_products) son exactamente los de siempre.

import type { Table } from "./import-parse";

export interface ReadPriceItem {
  code: string;
  name: string;
  price: number;
  unit: "kg" | "unit";
  category: string;
}

export interface ReadPriceList {
  items: ReadPriceItem[];
  warnings: string[];
}

export interface ExistingProduct {
  code: string;
  name: string;
}

const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/** Valida la respuesta de la función: descarta renglones sin nombre o sin precio válido. */
export function parseReadPriceList(raw: unknown): ReadPriceList {
  const obj = (raw && typeof raw === "object" ? raw : {}) as { items?: unknown; warnings?: unknown };
  const warnings = Array.isArray(obj.warnings) ? obj.warnings.map(text).filter(Boolean) : [];
  const items: ReadPriceItem[] = [];
  for (const entry of Array.isArray(obj.items) ? obj.items : []) {
    const e = (entry ?? {}) as Record<string, unknown>;
    const name = text(e.name);
    const price = typeof e.price === "number" && Number.isFinite(e.price) ? Math.round(e.price * 100) / 100 : NaN;
    if (!name || !(price > 0)) continue;
    items.push({
      code: text(e.code).replace(/\s/g, ""),
      name,
      price,
      unit: e.unit === "unit" ? "unit" : "kg",
      category: text(e.category)
    });
  }
  return { items, warnings };
}

/** Para comparar nombres: sin acentos, mayúsculas ni signos ("Matambre  de cerdo." = "matambre de cerdo"). */
export function nameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface PriceListTable {
  table: Table;
  /** Productos que ya estaban cargados con el mismo nombre (se actualizan si se tilda "Actualizar"). */
  matchedExisting: number;
  /** Renglones repetidos entre fotos (mismo nombre): queda el primero. */
  duplicates: number;
}

/**
 * Arma la tabla para la vista previa de Importar.
 * Código de cada producto, en este orden:
 *  1. el de un producto ya cargado con el mismo nombre (así se actualiza su precio en vez de duplicarlo);
 *  2. el que muestra la lista, si no lo usa ningún otro producto;
 *  3. el próximo número libre, después del código numérico más alto que haya.
 */
export function buildPriceListTable(items: ReadPriceItem[], existing: ExistingProduct[]): PriceListTable {
  const existingByName = new Map<string, string>();
  for (const p of existing) {
    const key = nameKey(p.name);
    if (key && !existingByName.has(key)) existingByName.set(key, p.code);
  }
  const usedCodes = new Set(existing.map((p) => p.code.toLowerCase()));
  let maxNumeric = 0;
  const noteNumeric = (code: string) => {
    if (/^\d{1,9}$/.test(code)) maxNumeric = Math.max(maxNumeric, Number(code));
  };
  existing.forEach((p) => noteNumeric(p.code));
  items.forEach((i) => noteNumeric(i.code));

  const rows: Table = [["Código", "Nombre", "Unidad", "Precio de venta", "Categoría"]];
  const seenNames = new Set<string>();
  const takenInList = new Set<string>();
  let matchedExisting = 0;
  let duplicates = 0;

  for (const item of items) {
    const key = nameKey(item.name);
    if (seenNames.has(key)) {
      duplicates++;
      continue;
    }
    seenNames.add(key);

    let code = "";
    const existingCode = existingByName.get(key);
    if (existingCode && !takenInList.has(existingCode.toLowerCase())) {
      code = existingCode;
      matchedExisting++;
    } else if (item.code && !takenInList.has(item.code.toLowerCase()) && !usedCodes.has(item.code.toLowerCase())) {
      code = item.code;
    } else {
      do {
        maxNumeric++;
        code = String(maxNumeric);
      } while (usedCodes.has(code) || takenInList.has(code));
    }
    takenInList.add(code.toLowerCase());
    rows.push([code, item.name, item.unit === "unit" ? "unidad" : "kg", item.price, item.category]);
  }

  return { table: rows, matchedExisting, duplicates };
}
