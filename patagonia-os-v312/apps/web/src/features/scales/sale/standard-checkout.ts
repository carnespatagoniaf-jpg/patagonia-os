import type { Product } from "@patagonia/domain";
import { MAX_COUNTER_SCALE_KG, type ScanResolution } from "../../sale/scan-resolve";
import { decodeStandardItem, type ItemBarcodeFormat } from "./standard-item-barcode";

/** Solo para un circuito habilitado explícitamente. Fuera de él no se toca el comportamiento anterior. */
export function resolveStandardCheckout(
  raw: string, products: readonly Product[], format: ItemBarcodeFormat | null,
): ScanResolution | null {
  if (!format || !/^(?:2\d{12}|0{4}\d{9}|0{3}\d{9})$/.test(raw)) return null;
  const active = products.filter(p => p.active !== false);
  const exact = active.find(p => p.code === raw);
  // Un EAN comercial preexistente no se reinterpreta como kilos. Si ocupa el mismo prefijo, se frena.
  if (exact && !raw.startsWith(format.prefix)) return null;
  if (exact) return { type: "error", message: "No se agregó: el código coincide con un producto y con el prefijo de balanza." };
  if (!raw.startsWith(format.prefix)) {
    return { type: "error", message: "Código anterior o TOTAL de balanza. Escaneá el código nuevo de cada corte; no se agregó nada." };
  }
  const decoded = decodeStandardItem(raw, format, MAX_COUNTER_SCALE_KG * 1000);
  if (!decoded) return { type: "error", message: "Código de balanza inválido: verificá el código y el peso. No se agregó nada." };
  const candidates = active.filter(p => /^\d+$/.test(p.code) && p.code.length <= format.pluDigits && Number(p.code) === decoded.plu);
  if (candidates.length !== 1 || candidates[0].unit !== "kg" ||
      !Number.isFinite(candidates[0].priceRetail) || candidates[0].priceRetail <= 0) {
    return { type: "error", message: "No se agregó: el PLU no identifica un único corte activo por kilo con precio." };
  }
  const product = candidates[0];
  const quantity = decoded.grams / 1000;
  return { type: "label", product, quantity, plu: String(decoded.plu), detail: `${product.name} ${quantity.toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg` };
}