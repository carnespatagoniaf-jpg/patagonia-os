// Códigos de barras del súper (migración 252). Lógica pura, sin Supabase, para probarla.

export interface ProductBarcode {
  barcode: string;
  productId: string;
  /** Unidades que trae el código: 1 la unidad, 12 la caja del proveedor (DUN-14). */
  units: number;
}

/** Lo que manda la pistola, sin espacios. */
export function normalizeBarcode(raw: string): string {
  return raw.replace(/\s/g, "");
}

/** El dígito verificador de un EAN-8, EAN-13, UPC-A o DUN-14 (los de 8, 12, 13 o 14 números). */
export function validGtin(code: string): boolean {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  const digits = code.split("").map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((t, d, i) => t + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** Lo que se puede guardar como código (la base acepta de 6 a 14 números). */
export function barcodeProblem(raw: string): string | null {
  const code = normalizeBarcode(raw);
  if (!/^\d{6,14}$/.test(code)) return "El código de barras son de 6 a 14 números.";
  if ([8, 12, 13, 14].includes(code.length) && !validGtin(code)) return "El último número no cierra: puede estar mal tipeado (se puede guardar igual si así viene en el paquete).";
  return null;
}

/**
 * La cantidad adelante para no escanear 12 veces lo mismo: "12*7790080000011", "12x…" o "12 x …".
 * Devuelve las veces y el código; sin multiplicador, 1 y el texto como vino.
 */
export function splitQuantityPrefix(raw: string): { times: number; code: string } {
  const m = /^(\d{1,3})\s*[*xX]\s*(\S+)$/.exec(raw.trim());
  if (!m) return { times: 1, code: raw.trim() };
  const times = Number(m[1]);
  return times > 0 ? { times, code: m[2] } : { times: 1, code: raw.trim() };
}

/**
 * Un código escaneado que NO es el código interno de un producto: ¿es un código de barras cargado? Devuelve el
 * producto y cuántas unidades suma (las del código × el multiplicador), o null para que siga el camino de siempre
 * (balanza, paquetes, etc.).
 */
export function findByBarcode(
  code: string,
  barcodes: ReadonlyMap<string, ProductBarcode>,
  times = 1
): { productId: string; quantity: number } | null {
  const hit = barcodes.get(normalizeBarcode(code));
  if (!hit) return null;
  return { productId: hit.productId, quantity: Math.round(hit.units * times * 1000) / 1000 };
}

export function barcodeMap(list: ProductBarcode[]): Map<string, ProductBarcode> {
  return new Map(list.map((b) => [b.barcode, b]));
}
