// Escanear en Compras e Inventario (Supermercado): un código interno, un código de barras cargado (con sus unidades,
// la caja del proveedor suma 12) o "12*código". Lógica pura.
import { findByBarcode, splitQuantityPrefix, type ProductBarcode } from "../products/barcode-scan";

export function resolveProductScan(
  raw: string,
  products: Array<{ id: string; code: string; active?: boolean }>,
  barcodes: ReadonlyMap<string, ProductBarcode>
): { productId: string; quantity: number } | null {
  const { times, code } = splitQuantityPrefix(raw);
  const own = products.find((p) => (p.active ?? true) && p.code === code);
  if (own) return { productId: own.id, quantity: times };
  return findByBarcode(code, barcodes, times);
}
