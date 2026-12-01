// Inventario con lector (migración 256): lógica pura.

/** Diferencias del conteo: contado − sistema, valorizado al costo. Solo lo contado. */
export function stockTakeDiff(counts: Record<string, number>, products: Array<{ id: string; stock: number; cost: number }>) {
  const byId = new Map(products.map((p) => [p.id, p]));
  return Object.entries(counts).map(([productId, counted]) => {
    const p = byId.get(productId);
    const system = p?.stock ?? 0;
    const diff = Math.round((counted - system) * 1000) / 1000;
    return { productId, counted, system, diff, value: Math.round(diff * (p?.cost ?? 0)) };
  });
}
