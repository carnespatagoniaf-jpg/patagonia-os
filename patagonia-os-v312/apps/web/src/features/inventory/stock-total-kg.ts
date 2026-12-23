import type { Product } from "@patagonia/domain";

export type StockTotalKgProduct = Pick<Product, "active" | "unit" | "stock" | "stockSourceId">;

export interface StockTotalKgSummary {
  totalKg: number;
  kgProducts: number;
}

/**
 * Suma el stock en kilos de los productos activos con stock propio y unidad de inventario `kg`.
 * - Incluye productos envasados si su unidad de inventario es `kg`.
 * - Excluye presentaciones vinculadas (`stockSourceId`) para no contar dos veces la misma mercadería.
 * - Excluye productos registrados por unidad (`unit`) o caja (`box`) y productos dados de baja.
 * - Ignora saldos negativos o no finitos (mismo criterio que Mercadería a costo).
 */
export function calculateStockTotalKg(products: readonly StockTotalKgProduct[]): StockTotalKgSummary {
  let rawTotal = 0;
  let kgProducts = 0;

  for (const product of products) {
    if (!(product.active ?? true)) continue;
    if (product.unit !== "kg") continue;
    if (product.stockSourceId) continue;

    kgProducts += 1;
    if (Number.isFinite(product.stock) && product.stock > 0) {
      rawTotal += product.stock;
    }
  }

  return {
    totalKg: Math.round(rawTotal * 1000) / 1000,
    kgProducts
  };
}

export function stockTotalKg(products: readonly StockTotalKgProduct[]): number {
  return calculateStockTotalKg(products).totalKg;
}
