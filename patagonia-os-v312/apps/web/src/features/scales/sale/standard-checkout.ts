import type { Product } from "@patagonia/domain";
import { MAX_COUNTER_SCALE_KG, type ScanResolution } from "../../sale/scan-resolve";
import { decodeStandardItem, type ItemBarcodeFormat } from "./standard-item-barcode";

/**
 * Etiqueta con el formato único (prefijo propio + producto + gramos). Solo se ocupa de los códigos de 13 cifras que
 * empiezan con el prefijo del formato: cualquier otro (etiquetas viejas, TOTAL, códigos comerciales) devuelve null y
 * sigue el camino de siempre, así las etiquetas viejas y las nuevas conviven mientras los locales se pasan.
 * Con el prefijo propio no se prueba ningún otro formato: si no se puede leer seguro, no se carga nada.
 */
export function resolveStandardCheckout(
  raw: string, products: readonly Product[], format: ItemBarcodeFormat | null,
): ScanResolution | null {
  if (!format || !/^\d{13}$/.test(raw) || !raw.startsWith(format.prefix)) return null;
  const active = products.filter(p => p.active !== false);
  // Un código comercial con el mismo prefijo no se reinterpreta como kilos: se frena.
  if (active.some(p => p.code === raw)) return { type: "error", message: "No se agregó: el código coincide con un producto y con el prefijo de balanza." };
  const decoded = decodeStandardItem(raw, format, MAX_COUNTER_SCALE_KG * 1000);
  if (!decoded) return { type: "error", message: "Código de balanza inválido: verificá el código y el peso. No se agregó nada." };
  const candidates = active.filter(p => /^\d+$/.test(p.code) && p.code.length <= format.pluDigits && Number(p.code) === decoded.plu);
  if (candidates.length !== 1 || candidates[0].unit !== "kg" ||
      !Number.isFinite(candidates[0].priceRetail) || candidates[0].priceRetail <= 0) {
    return { type: "error", message: `No se agregó: la etiqueta es del producto N.º ${decoded.plu} y en Patagonia no hay un único producto por kilo, activo y con precio, con ese código.` };
  }
  const product = candidates[0];
  const quantity = decoded.grams / 1000;
  return { type: "label", product, quantity, plu: String(decoded.plu), detail: `${product.name} ${quantity.toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg` };
}