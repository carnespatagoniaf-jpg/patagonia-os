// Lectura y validación de archivos para importar productos, proveedores y clientes.
// Puro (sin React ni Supabase) a propósito: se prueba solo (import-parse.test.ts).
// La validación de acá es para mostrar la vista previa; la de verdad la vuelve a
// hacer el servidor (funciones import_* de la migración 096).

export type ImportKind = "products" | "suppliers" | "customers";
export type Cell = string | number | boolean | Date | null | undefined;
export type Table = Cell[][];

export type RowStatus = "new" | "update" | "skip" | "error";

export interface ImportRow<P> {
  /** Número de fila en el archivo (la primera fila de datos es la 2). */
  row: number;
  status: RowStatus;
  errors: string[];
  warnings: string[];
  payload?: P;
  /** Texto corto para mostrar en la vista previa. */
  label: string;
}

/* ------------------------------ lectura de texto ------------------------------ */

/** UTF-8 si es válido; si no, Windows-1252 (así guarda Excel en español los CSV). Saca el BOM. */
export function decodeFileBytes(buffer: ArrayBuffer): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    text = new TextDecoder("windows-1252").decode(buffer);
  }
  return text.replace(/^﻿/, "");
}

function detectDelimiter(firstLine: string): string {
  const counts = { ";": 0, ",": 0, "\t": 0 } as Record<string, number>;
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch]++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ";";
}

/** CSV/TSV con comillas; detecta el separador (; , o tabulación, este último al pegar desde Excel). */
export function parseDelimited(text: string): string[][] {
  const clean = text.replace(/^﻿/, "");
  const firstLine = clean.split(/\r\n|\n|\r/, 1)[0] ?? "";
  const delimiter = detectDelimiter(firstLine);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/* ------------------------------ encabezados ------------------------------ */

export function normalizeHeader(header: Cell): string {
  return String(header ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

type FieldSynonyms = Record<string, string[]>;

const PRODUCT_FIELDS: FieldSynonyms = {
  code: ["codigo", "cod", "plu", "codigodeproducto", "codigoproducto", "sku", "codigoplu"],
  name: ["nombre", "producto", "descripcion", "detalle", "articulo", "denominacion"],
  unit: ["unidad", "un", "unidaddemedida", "um", "medida"],
  cost: ["costo", "costounitario", "preciocosto", "preciodecosto", "preciocompra", "preciodecompra"],
  price: ["precio", "precioventa", "preciodeventa", "pvp", "venta", "preciopublico", "precioalpublico"],
  stock: ["stock", "existencia", "stockactual", "stockinicial", "cantidad"],
  minStock: ["stockminimo", "minimo", "stockmin", "min"],
  category: ["categoria", "rubro", "familia", "grupo", "seccion"],
  vat: ["iva", "alicuota", "alicuotaiva", "alicuotadeiva", "tasaiva", "ivaventa", "porcentajeiva"],
  // Códigos de barras (migración 252): uno o varios separados por coma, punto y coma, barra o espacio.
  barcode: ["codigodebarras", "codigosdebarras", "codbarras", "codigobarras", "barras", "ean", "ean13", "gtin", "barcode", "upc"]
};

const SUPPLIER_FIELDS: FieldSynonyms = {
  name: ["nombre", "proveedor", "razonsocial", "empresa"],
  category: ["rubro", "categoria", "tipo"],
  phone: ["telefono", "tel", "celular", "whatsapp", "cel"],
  notes: ["notas", "nota", "observaciones", "obs", "comentarios"]
};

const CUSTOMER_FIELDS: FieldSynonyms = {
  name: ["nombre", "cliente", "razonsocial"],
  phone: ["telefono", "tel", "celular", "whatsapp", "cel"],
  locality: ["localidad", "ciudad", "zona"],
  province: ["provincia"],
  notes: ["notas", "nota", "observaciones", "obs", "comentarios"]
};

export const REQUIRED_FIELDS: Record<ImportKind, string[]> = {
  products: ["code", "name"],
  suppliers: ["name"],
  customers: ["name"]
};

export const FIELD_LABELS: Record<string, string> = {
  code: "Código",
  name: "Nombre",
  unit: "Unidad",
  cost: "Costo",
  price: "Precio de venta",
  stock: "Stock",
  minStock: "Stock mínimo",
  category: "Categoría / Rubro",
  vat: "IVA",
  barcode: "Código de barras",
  phone: "Teléfono",
  notes: "Notas",
  locality: "Localidad",
  province: "Provincia"
};

const FIELDS_BY_KIND: Record<ImportKind, FieldSynonyms> = {
  products: PRODUCT_FIELDS,
  suppliers: SUPPLIER_FIELDS,
  customers: CUSTOMER_FIELDS
};

export interface ColumnMapping {
  /** campo -> índice de columna */
  columns: Record<string, number>;
  /** encabezados del archivo que no se reconocieron (se ignoran) */
  ignored: string[];
  missingRequired: string[];
}

export function mapColumns(kind: ImportKind, headerRow: Cell[]): ColumnMapping {
  const synonyms = FIELDS_BY_KIND[kind];
  const columns: Record<string, number> = {};
  const ignored: string[] = [];

  headerRow.forEach((cell, index) => {
    const normalized = normalizeHeader(cell);
    if (!normalized) return;
    const field = Object.keys(synonyms).find((f) => synonyms[f].includes(normalized));
    if (field && columns[field] === undefined) columns[field] = index;
    else ignored.push(String(cell).trim());
  });

  return { columns, ignored, missingRequired: REQUIRED_FIELDS[kind].filter((f) => columns[f] === undefined) };
}

/* ------------------------------ valores ------------------------------ */

function cellText(cell: Cell): string {
  if (cell === null || cell === undefined) return "";
  if (cell instanceof Date) return "";
  if (typeof cell === "number") return Number.isInteger(cell) ? String(cell) : String(cell);
  return String(cell).trim();
}

/** Número en formato argentino o "de máquina". `dotIsThousands`: para precios y costos, "15.000" es quince mil. */
export function parseNumberCell(cell: Cell, dotIsThousands: boolean): { value: number | null; invalid: boolean } {
  if (cell === null || cell === undefined) return { value: null, invalid: false };
  if (typeof cell === "number") return Number.isFinite(cell) ? { value: cell, invalid: false } : { value: null, invalid: true };
  if (cell instanceof Date || typeof cell === "boolean") return { value: null, invalid: true };

  let text = String(cell).replace(/ /g, " ").trim();
  if (text === "") return { value: null, invalid: false };
  text = text.replace(/\$/g, "").replace(/\s+/g, "").replace(/kgs?$/i, "");
  if (text === "") return { value: null, invalid: true };
  if (!/^-?[0-9.,]+$/.test(text)) return { value: null, invalid: true };

  const hasDot = text.includes(".");
  const hasComma = text.includes(",");
  let normalized = text;
  if (hasDot && hasComma) {
    normalized = text.lastIndexOf(",") > text.lastIndexOf(".") ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  } else if (hasComma) {
    normalized = text.replace(/\./g, "").replace(",", ".");
  } else if (hasDot) {
    const thousands = /^-?\d{1,3}(\.\d{3})+$/.test(text) && !/^-?0\./.test(text);
    normalized = dotIsThousands && thousands ? text.replace(/\./g, "") : text;
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? { value, invalid: false } : { value: null, invalid: true };
}

const UNIT_ALIASES: Record<string, "kg" | "unit" | "box"> = {
  kg: "kg", kgs: "kg", kilo: "kg", kilos: "kg", kilogramo: "kg", kilogramos: "kg",
  // "PESO" es como lo exporta el programa de las balanzas Systel (Qendra).
  peso: "kg", pesable: "kg",
  u: "unit", un: "unit", unid: "unit", unidad: "unit", unidades: "unit", unit: "unit", unitario: "unit",
  caja: "box", cajas: "box", cj: "box", box: "box"
};

export function parseUnit(cell: Cell): "kg" | "unit" | "box" | null {
  const key = normalizeHeader(cell);
  return UNIT_ALIASES[key] ?? null;
}

/* ------------------------- archivos de programas de balanza ------------------------- */

export interface ScaleExport {
  /** Nombre del programa, para avisarle a la persona qué se reconoció. */
  source: string;
  /** La misma información con una fila de encabezados que entiende mapColumns. */
  table: Table;
}

const QENDRA_TYPES = new Set(["PESO", "UNIDAD"]);
const isNumberText = (cell: Cell) => /^\d+([.,]\d+)?$/.test(cellText(cell));

/** "CARNICERIA" -> "Carniceria" (la sección pasa a ser la categoría). */
function sectionName(cell: Cell): string {
  const text = cellText(cell).replace(/\s+/g, " ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1).toLowerCase() : "";
}

/**
 * Archivo de productos del programa de las balanzas Systel (Qendra): CSV con
 * punto y coma y SIN fila de encabezados. Columnas (docs/SYSTEL_INFORME.md):
 * 1 sección, 2 código PLU (el del código de barras), 3 descripción, 4 número
 * de PLU (posición en la balanza), 5 precio, 6 precio 2, 7 tipo (PESO/UNIDAD), …
 * Si al menos 4 de cada 5 filas tienen esa forma, devuelve la tabla con
 * encabezados (Categoría, Código, Nombre, Precio, Unidad). Si no, null.
 */
export function convertScaleExport(table: Table): ScaleExport | null {
  const rows = table.filter((row) => !isEmptyRow(row));
  if (rows.length === 0) return null;
  const looksLikeQendra = (row: Cell[]) =>
    row.length >= 7 &&
    cellText(row[0]) !== "" &&
    isNumberText(row[1]) &&
    cellText(row[2]) !== "" &&
    isNumberText(row[4]) &&
    QENDRA_TYPES.has(cellText(row[6]).toUpperCase());
  const matching = rows.filter(looksLikeQendra);
  if (matching.length < Math.max(1, Math.ceil(rows.length * 0.8))) return null;
  return {
    source: "programa de las balanzas Systel (Qendra)",
    table: [
      ["Categoría", "Código", "Nombre", "Precio", "Unidad"],
      ...matching.map((row) => [sectionName(row[0]), cellText(row[1]), cellText(row[2]).replace(/\s+/g, " "), cellText(row[4]), cellText(row[6])])
    ]
  };
}

/** El código puede venir como número de Excel (105) o texto ("105", "12.0"). */
function parseCode(cell: Cell): string {
  if (typeof cell === "number") return Number.isInteger(cell) ? String(cell) : String(cell);
  return cellText(cell).replace(/\.0+$/, "");
}

function isEmptyRow(row: Cell[]): boolean {
  return row.every((c) => cellText(c) === "");
}

/* ------------------------------ productos ------------------------------ */

export interface ProductPayload {
  row: number;
  code: string;
  name: string;
  unit: "kg" | "unit" | "box";
  /** null = celda vacía o columna que no vino: al actualizar queda lo que había (174); uno nuevo arranca en 0. */
  cost: number | null;
  price_retail: number | null;
  min_stock: number | null;
  category: string;
  stock: number | null;
  /** IVA del producto (migración 154); null = el IVA general de Facturas. */
  vat_rate: number | null;
  /** Códigos de barras (migración 252): se cargan aparte, después de crear los productos. */
  barcodes?: string[];
}

/**
 * IVA de una celda: "10,5", "10.5%", "21", "0,21" (Excel con formato %) → 10.5 / 21.
 * Vacío → null. Otro valor → NaN (error de la fila).
 */
export function parseVatCell(cell: Cell): number | null {
  const text = cellText(cell).replace("%", "").replace(",", ".").trim();
  if (text === "") return null;
  const n = Number(text);
  if (!Number.isFinite(n)) return NaN;
  const rate = n > 0 && n < 1 ? Math.round(n * 1000) / 10 : n;
  return [0, 10.5, 21, 27].includes(rate) ? rate : NaN;
}

/**
 * La celda "Código de barras": uno o varios (coma, punto y coma, barra o espacio). Excel suele guardar un EAN como
 * número (7,79008E+12): ese viene como number y se escribe completo. Válidos = de 6 a 14 números.
 */
export function parseBarcodesCell(cell: Cell): { valid: string[]; invalid: string[] } {
  if (cell === null || cell === undefined || cell === "") return { valid: [], invalid: [] };
  const text = typeof cell === "number" ? (Number.isInteger(cell) ? cell.toFixed(0) : String(cell)) : String(cell);
  const parts = text.split(/[,;/|\s]+/).map((p) => p.trim()).filter(Boolean);
  const valid = [...new Set(parts.filter((p) => /^\d{6,14}$/.test(p)))];
  return { valid, invalid: parts.filter((p) => !/^\d{6,14}$/.test(p)) };
}

/**
 * Lista del proveedor con códigos de barras en la columna "Código" (Supermercado, migración 255): cada código que NO es
 * un código interno pero sí un código de barras cargado se cambia por el código interno de su producto, así la
 * importación actualiza ese producto. Devuelve la tabla nueva y cuántos se cambiaron.
 */
export function mapBarcodesToCodes(table: Table, mapping: ColumnMapping, barcodeToCode: ReadonlyMap<string, string>, existingCodes: Set<string>): { table: Table; mapped: number } {
  const col = mapping.columns.code;
  if (col === undefined || barcodeToCode.size === 0) return { table, mapped: 0 };
  let mapped = 0;
  const out = table.map((row, i) => {
    if (i === 0) return row;
    const code = parseCode(row[col]);
    if (!code || existingCodes.has(code.toLowerCase())) return row;
    const internal = barcodeToCode.get(code);
    if (!internal) return row;
    mapped += 1;
    const copy = [...row];
    copy[col] = internal;
    return copy;
  });
  return { table: out, mapped };
}

export function buildProductRows(
  table: Table,
  mapping: ColumnMapping,
  existingCodes: Set<string>,
  updateExisting: boolean
): ImportRow<ProductPayload>[] {
  const c = mapping.columns;
  const rows: ImportRow<ProductPayload>[] = [];
  const seen = new Set<string>();

  table.slice(1).forEach((raw, i) => {
    if (isEmptyRow(raw)) return;
    const row = i + 2;
    const errors: string[] = [];
    const warnings: string[] = [];
    const get = (field: string): Cell => (c[field] === undefined ? undefined : raw[c[field]]);

    const code = parseCode(get("code"));
    const name = cellText(get("name"));
    if (!code) errors.push("Falta el código");
    if (!name) errors.push("Falta el nombre");

    let unit: "kg" | "unit" | "box" = "kg";
    if (c.unit !== undefined && cellText(get("unit")) !== "") {
      const parsed = parseUnit(get("unit"));
      if (parsed) unit = parsed;
      else errors.push(`Unidad no reconocida: "${cellText(get("unit"))}" (usá kg, unidad o caja)`);
    } else {
      warnings.push("Sin unidad: se usa kg");
    }

    const cost = parseNumberCell(get("cost"), true);
    const price = parseNumberCell(get("price"), true);
    const stock = parseNumberCell(get("stock"), false);
    const min = parseNumberCell(get("minStock"), false);
    if (cost.invalid) errors.push("El costo no es un número");
    if (price.invalid) errors.push("El precio no es un número");
    if (stock.invalid) errors.push("El stock no es un número");
    if (min.invalid) errors.push("El stock mínimo no es un número");
    if ((cost.value ?? 0) < 0 || (price.value ?? 0) < 0 || (stock.value ?? 0) < 0 || (min.value ?? 0) < 0) errors.push("No puede haber números negativos");
    const vat = parseVatCell(get("vat"));
    const barcodes = parseBarcodesCell(get("barcode"));
    if (barcodes.invalid.length > 0) warnings.push(`Código de barras raro (no se carga): ${barcodes.invalid.join(", ")}`);
    if (vat !== null && Number.isNaN(vat)) errors.push(`IVA no reconocido: "${cellText(get("vat"))}" (usá 10,5 o 21)`);
    if (!price.invalid && (price.value ?? 0) === 0) warnings.push("Sin precio de venta");
    if ((cost.value ?? 0) > 0 && (price.value ?? 0) > 0 && (price.value as number) < (cost.value as number)) warnings.push("El precio es menor al costo");

    const key = code.toLowerCase();
    if (code) {
      if (seen.has(key)) errors.push(`El código ${code} está repetido en el archivo`);
      seen.add(key);
    }

    let status: RowStatus = "new";
    if (errors.length > 0) status = "error";
    else if (existingCodes.has(key)) status = updateExisting ? "update" : "skip";

    rows.push({
      row,
      status,
      errors,
      warnings,
      label: `${code || "?"} · ${name || "(sin nombre)"}`,
      payload:
        errors.length > 0
          ? undefined
          : {
              row,
              code,
              name,
              unit,
              cost: cost.value ?? null,
              price_retail: price.value ?? null,
              min_stock: min.value ?? null,
              category: cellText(get("category")),
              stock: stock.value,
              vat_rate: vat,
              ...(barcodes.valid.length > 0 ? { barcodes: barcodes.valid } : {})
            }
    });
  });
  return rows;
}

/* ------------------------------ proveedores y clientes ------------------------------ */

export interface SupplierPayload {
  row: number;
  name: string;
  category: string;
  phone: string;
  notes: string;
}

export interface CustomerPayload {
  row: number;
  name: string;
  phone: string;
  locality: string;
  province: string;
  notes: string;
}

function buildNamedRows<P extends { row: number; name: string }>(
  table: Table,
  mapping: ColumnMapping,
  existingNames: Set<string>,
  build: (row: number, get: (field: string) => string) => P
): ImportRow<P>[] {
  const c = mapping.columns;
  const rows: ImportRow<P>[] = [];
  const seen = new Set<string>();

  table.slice(1).forEach((raw, i) => {
    if (isEmptyRow(raw)) return;
    const row = i + 2;
    const errors: string[] = [];
    const get = (field: string) => (c[field] === undefined ? "" : cellText(raw[c[field]]));
    const name = get("name");
    if (!name) errors.push("Falta el nombre");
    const key = name.toLowerCase();
    if (name) {
      if (seen.has(key)) errors.push(`"${name}" está repetido en el archivo`);
      seen.add(key);
    }
    const status: RowStatus = errors.length > 0 ? "error" : existingNames.has(key) ? "skip" : "new";
    rows.push({ row, status, errors, warnings: [], label: name || "(sin nombre)", payload: errors.length > 0 ? undefined : build(row, get) });
  });
  return rows;
}

export function buildSupplierRows(table: Table, mapping: ColumnMapping, existingNames: Set<string>): ImportRow<SupplierPayload>[] {
  return buildNamedRows(table, mapping, existingNames, (row, get) => ({
    row,
    name: get("name"),
    category: get("category"),
    phone: get("phone"),
    notes: get("notes")
  }));
}

export function buildCustomerRows(table: Table, mapping: ColumnMapping, existingNames: Set<string>): ImportRow<CustomerPayload>[] {
  return buildNamedRows(table, mapping, existingNames, (row, get) => ({
    row,
    name: get("name"),
    phone: get("phone"),
    locality: get("locality"),
    province: get("province"),
    notes: get("notes")
  }));
}

export function summarize<P>(rows: ImportRow<P>[]) {
  return {
    total: rows.length,
    created: rows.filter((r) => r.status === "new").length,
    updated: rows.filter((r) => r.status === "update").length,
    skipped: rows.filter((r) => r.status === "skip").length,
    errors: rows.filter((r) => r.status === "error").length
  };
}

/* ------------------------------ plantillas ------------------------------ */

export const TEMPLATES: Record<ImportKind, { headers: string[]; rows: (string | number)[][] }> = {
  products: {
    headers: ["Código", "Nombre", "Unidad", "Costo", "Precio de venta", "Stock", "Stock mínimo", "Categoría", "IVA"],
    rows: [
      [101, "Asado", "kg", 9500, 13800, 25.5, 5, "Vacuno", "10,5"],
      [102, "Milanesa de nalga", "kg", 11000, 15900, 12, 3, "Vacuno", "10,5"],
      [201, "Pollo entero", "kg", 3200, 4800, 40, 10, "Pollo", "10,5"],
      [301, "Chorizo", "unidad", 700, 1100, 60, 20, "Cerdo", "21"]
    ]
  },
  suppliers: {
    headers: ["Nombre", "Rubro", "Teléfono", "Notas"],
    rows: [
      ["Frigorífico Sur", "carne", "11 5555-1234", "Entrega los martes"],
      ["Avícola San José", "pollo", "11 4444-9876", ""]
    ]
  },
  customers: {
    headers: ["Nombre", "Teléfono", "Localidad", "Provincia", "Notas"],
    rows: [
      ["Restaurante La Esquina", "11 5555-0000", "La Plata", "Buenos Aires", "Paga a 15 días"],
      ["Rotisería Don Pedro", "", "Berisso", "Buenos Aires", ""]
    ]
  }
};
