import { isItemBarcodeFormat, type ItemBarcodeFormat } from "../sale/standard-item-barcode";
import type { ItemBarcodeSettings } from "./provision-item-barcode";

const KRETZ_LAYOUT = { "1": [5, 5], "2": [4, 6], "5": [3, 7] } as const;

/** Comando de formato Kretz 1070. No se usa como relectura de la balanza. */
export function readKretzFormat(data: string, printsItemBarcode: boolean): ItemBarcodeSettings | null {
  if (!/^2\d[01]\d{2}[01][125]$/.test(data)) return null;
  const [pluDigits, gramsDigits] = KRETZ_LAYOUT[data[6] as keyof typeof KRETZ_LAYOUT];
  return { format: { prefix: data.slice(0, 2), pluDigits, gramsDigits }, payload: data[2] === "1" ? "grams" : "other", printsItemBarcode };
}

/** Conserva los flags de venta por unidad y no cambia el tamaño de su PLU sin validación. */
export function buildKretzWeight255(current: string, desired: ItemBarcodeFormat): string | null {
  // Kretz comparte la distribución de dígitos entre pesables y unitarios.
  if (!readKretzFormat(current, true) || current[6] !== "1" || !isItemBarcodeFormat(desired) ||
      desired.pluDigits !== 5 || desired.gramsDigits !== 5 || desired.prefix === current.slice(3, 5)) return null;
  return `${desired.prefix}1${current.slice(3, 6)}1`;
}

/** Interpreta una plantilla E_P efectiva de Systel, no una plantilla por defecto que puede estar sobreescrita por PLU. */
export function readSystelWeighedFormat(template: string, printsItemBarcode: boolean): ItemBarcodeSettings | null {
  const m = /^(2\d)(P+)(C+|I+)$/.exec(template);
  if (!m || template.length !== 12) return null;
  return {
    format: { prefix: m[1], pluDigits: m[2].length, gramsDigits: m[3].length },
    payload: m[3].startsWith("C") ? "grams" : "other",
    printsItemBarcode,
  };
}

/** Solo arma el valor para pesables. No es un comando remoto para cambiar E_P. */
export function buildSystelWeighedFormat(desired: ItemBarcodeFormat): string | null {
  return isItemBarcodeFormat(desired) ? desired.prefix + "P".repeat(desired.pluDigits) + "C".repeat(desired.gramsDigits) : null;
}