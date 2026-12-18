// Contrato del código por artículo pesado. El formato se elige después de validar el parque de balanzas.
// No se usa en Mostrador hasta verificar que el prefijo no colisiona con etiquetas vigentes.
export type ItemBarcodeFormat = Readonly<{
  prefix: string;
  pluDigits: number;
  gramsDigits: number;
}>;

/**
 * Formato único de las etiquetas de productos pesados (proyecto/formato-unico, 18/12/2026): "25" + producto en 5 cifras +
 * gramos en 5 cifras + verificador. El "25" no lo usa hoy ningún cliente (en producción hay etiquetas y códigos con 20,
 * 21, 22 y un producto con 27): así una etiqueta nueva nunca se confunde con una vieja y las dos conviven.
 * Solo para empresas con companies.features 'balanza_formato_unico'.
 */
export const UNIQUE_ITEM_FORMAT: ItemBarcodeFormat = Object.freeze({ prefix: "25", pluDigits: 5, gramsDigits: 5 });

export function isItemBarcodeFormat(format: ItemBarcodeFormat): boolean {
  return /^2\d$/.test(format.prefix) &&
    Number.isInteger(format.pluDigits) && format.pluDigits > 0 &&
    Number.isInteger(format.gramsDigits) && format.gramsDigits > 0 &&
    format.prefix.length + format.pluDigits + format.gramsDigits === 12;
}

function checkDigit(body: string): number {
  const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - sum % 10) % 10;
}

/** Evalúa todos los códigos que se cargarán en la balanza, sin truncar ni renumerar. */
export function checkStandardCatalog(format: ItemBarcodeFormat, codes: readonly string[]) {
  const byPlu = new Map<number, string>();
  const invalid: string[] = [];
  const collisions: string[] = [];
  for (const code of codes) {
    const plu = Number(code);
    if (!isItemBarcodeFormat(format) || !/^\d+$/.test(code) || code.length > format.pluDigits || plu === 0) {
      invalid.push(code);
    } else if (byPlu.has(plu)) {
      collisions.push(code);
    } else {
      byPlu.set(plu, code);
    }
  }
  return { byPlu, invalid, collisions };
}

export function decodeStandardItem(
  raw: string,
  format: ItemBarcodeFormat,
  maxGrams: number,
): { plu: number; grams: number } | null {
  const code = raw.trim();
  if (!isItemBarcodeFormat(format) || !/^\d{13}$/.test(code) || !code.startsWith(format.prefix) ||
      !Number.isSafeInteger(maxGrams) || maxGrams <= 0 || checkDigit(code.slice(0, 12)) !== Number(code[12])) return null;
  const boundary = format.prefix.length + format.pluDigits;
  const plu = Number(code.slice(format.prefix.length, boundary));
  const grams = Number(code.slice(boundary, 12));
  return plu > 0 && grams > 0 && grams <= maxGrams ? { plu, grams } : null;
}

/** La verificación física necesita valores impresos independientes del código que se escanea. */
export function matchesStandardLabel(
  raw: string,
  format: ItemBarcodeFormat,
  maxGrams: number,
  printed: { plu: number; grams: number },
): boolean {
  const decoded = decodeStandardItem(raw, format, maxGrams);
  return decoded !== null && decoded.plu === printed.plu && decoded.grams === printed.grams;
}