// Pedido sugerido (Supermercado, etapa 4): qué pedirle a un proveedor según lo que se vende, el stock y el mínimo.
// Lógica pura, para probarla.

export interface SuggestProduct {
  id: string;
  name: string;
  unit: "kg" | "unit" | "box";
  stock: number;
  minStock: number;
  cost: number;
}

export interface Suggestion {
  productId: string;
  name: string;
  stock: number;
  /** Venta promedio por día en el período mirado. */
  avgDaily: number;
  /** Lo que tendría que haber para cubrir los días pedidos (o el mínimo, si es más). */
  target: number;
  quantity: number;
  unitPrice: number;
}

/**
 * Para cada producto: objetivo = máx(stock mínimo, venta por día × días a cubrir); se pide objetivo − stock, redondeado
 * hacia arriba a la caja del proveedor (packUnits, por ejemplo 12) o a la unidad (los de kilo, a 0,5 kg). Los que no
 * hace falta pedir no aparecen. Ordenados por lo que falta, de más a menos días de cobertura perdidos.
 */
export function suggestOrder(
  products: SuggestProduct[],
  soldQty: ReadonlyMap<string, number>,
  opts: { salesDays: number; coverDays: number; packUnits?: ReadonlyMap<string, number> }
): Suggestion[] {
  const out: Suggestion[] = [];
  for (const p of products) {
    const avgDaily = Math.max(0, (soldQty.get(p.id) ?? 0) / Math.max(1, opts.salesDays));
    const target = Math.max(p.minStock, avgDaily * opts.coverDays);
    const missing = target - Math.max(0, p.stock);
    if (missing <= 1e-9) continue;
    const pack = opts.packUnits?.get(p.id) ?? 1;
    let quantity: number;
    if (p.unit === "kg") quantity = Math.ceil(missing * 2) / 2;
    else quantity = Math.ceil(Math.ceil(missing - 1e-9) / pack) * pack;
    if (quantity <= 0) continue;
    out.push({ productId: p.id, name: p.name, stock: p.stock, avgDaily: Math.round(avgDaily * 100) / 100, target: Math.round(target * 100) / 100, quantity, unitPrice: p.cost });
  }
  // Primero lo que se queda sin stock antes.
  const daysLeft = (s: Suggestion) => (s.avgDaily > 0 ? Math.max(0, s.stock) / s.avgDaily : Infinity);
  return out.sort((a, b) => daysLeft(a) - daysLeft(b) || a.name.localeCompare(b.name));
}

/** Total de la orden (cantidad × precio pactado). */
export function orderTotal(items: Array<{ quantity: number; unitPrice: number }>): number {
  return Math.round(items.reduce((t, i) => t + i.quantity * i.unitPrice, 0) * 100) / 100;
}

/** Diferencias de una recepción: pedido, recibido antes, llega ahora y lo que falta. */
export function receiptDiff(
  ordered: Array<{ productId: string; quantity: number; received: number }>,
  arriving: ReadonlyMap<string, number>
): Array<{ productId: string; ordered: number; received: number; arriving: number; missing: number; extra: boolean }> {
  const rows = ordered.map((o) => {
    const now = arriving.get(o.productId) ?? 0;
    return { productId: o.productId, ordered: o.quantity, received: o.received, arriving: now, missing: Math.max(0, Math.round((o.quantity - o.received - now) * 1000) / 1000), extra: false };
  });
  for (const [productId, qty] of arriving) {
    if (!ordered.some((o) => o.productId === productId)) rows.push({ productId, ordered: 0, received: 0, arriving: qty, missing: 0, extra: true });
  }
  return rows;
}

/** El texto de la orden para mandarle al proveedor (WhatsApp o mail). */
export function orderText(order: { number: number; supplierName: string; branchName: string; expectedOn: string | null; notes: string | null },
  items: Array<{ name: string; code: string; quantity: number }>): string {
  const lines = [
    `Orden de compra N.º ${order.number} — ${order.supplierName}`,
    `Entregar en: ${order.branchName}${order.expectedOn ? ` · para el ${order.expectedOn.split("-").reverse().join("/")}` : ""}`,
    "",
    ...items.map((i) => `${i.quantity.toLocaleString("es-AR", { maximumFractionDigits: 3 })} × ${i.name}${i.code ? ` (${i.code})` : ""}`)
  ];
  if (order.notes) lines.push("", order.notes);
  return lines.join("\n");
}
