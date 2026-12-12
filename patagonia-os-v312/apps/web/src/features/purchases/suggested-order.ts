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

/** Compras finas (migración 263): lo que trae purchase_suggestion por producto del proveedor. */
export interface SuggestionRow {
  productId: string;
  stock: number;
  soldQty: number;
  soldLast7: number;
  pendingQty: number;
  lastCost: number | null;
  packUnits: number;
}

export interface FineSuggestion extends Suggestion {
  pending: number;
  /** Días que alcanza lo que hay (stock + lo pedido) con la venta de ahora. null = no se vende. */
  daysLeft: number | null;
}

/**
 * Venta por día: mitad el promedio del período y mitad el de los últimos 7 días (sigue más rápido una suba o una baja).
 * Con un período de 7 días o menos, solo el promedio.
 */
export function blendedDaily(soldQty: number, soldLast7: number, salesDays: number): number {
  const avg = Math.max(0, soldQty) / Math.max(1, salesDays);
  if (salesDays <= 7) return avg;
  return 0.5 * avg + 0.5 * (Math.max(0, soldLast7) / 7);
}

/** Días a cubrir: lo que tarda en entregar + cada cuántos días se le pide; si no se sabe, el valor por defecto. */
export function coverDaysFor(supplier: { orderEveryDays: number | null; leadDays: number | null }, fallback = 15): number {
  if (supplier.orderEveryDays === null && supplier.leadDays === null) return fallback;
  return Math.max(1, (supplier.orderEveryDays ?? 7) + (supplier.leadDays ?? 0));
}

/**
 * Pedido sugerido fino: objetivo = máx(mínimo, venta por día × días a cubrir); se pide objetivo − stock − lo ya pedido
 * sin recibir, redondeado al bulto del proveedor (o a la caja del código de barras). Precio: el último que se le pagó a
 * ESE proveedor; si nunca se le compró, el costo del producto.
 */
export function suggestFine(
  rows: SuggestionRow[],
  products: ReadonlyMap<string, { name: string; unit: "kg" | "unit" | "box"; minStock: number; cost: number; active?: boolean }>,
  opts: { salesDays: number; coverDays: number; barcodePacks?: ReadonlyMap<string, number> }
): FineSuggestion[] {
  const out: FineSuggestion[] = [];
  for (const r of rows) {
    const p = products.get(r.productId);
    if (!p || p.active === false) continue;
    const avgDaily = blendedDaily(r.soldQty, r.soldLast7, opts.salesDays);
    const target = Math.max(p.minStock, avgDaily * opts.coverDays);
    const have = Math.max(0, r.stock) + Math.max(0, r.pendingQty);
    const missing = target - have;
    if (missing <= 1e-9) continue;
    const pack = r.packUnits > 1 ? r.packUnits : opts.barcodePacks?.get(r.productId) ?? 1;
    const quantity = p.unit === "kg" ? Math.ceil(missing * 2) / 2 : Math.ceil(Math.ceil(missing - 1e-9) / pack) * pack;
    if (quantity <= 0) continue;
    out.push({
      productId: r.productId,
      name: p.name,
      stock: r.stock,
      avgDaily: Math.round(avgDaily * 100) / 100,
      target: Math.round(target * 100) / 100,
      quantity,
      unitPrice: r.lastCost ?? p.cost,
      pending: r.pendingQty,
      daysLeft: avgDaily > 0 ? Math.round((have / avgDaily) * 10) / 10 : null
    });
  }
  return out.sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.name.localeCompare(b.name));
}

/** El porqué de un renglón sugerido, corto. */
export function suggestionReason(s: { avgDaily: number; pending: number; daysLeft: number | null }): string {
  const parts = [s.avgDaily > 0 ? `vende ${s.avgDaily.toLocaleString("es-AR", { maximumFractionDigits: 2 })}/día` : "sin ventas (va por el mínimo)"];
  if (s.pending > 0) parts.push(`ya pedido ${s.pending.toLocaleString("es-AR", { maximumFractionDigits: 3 })}`);
  if (s.daysLeft !== null) parts.push(s.daysLeft < 1 ? "se termina hoy" : `alcanza ${s.daysLeft.toLocaleString("es-AR", { maximumFractionDigits: 1 })} días`);
  return parts.join(" · ");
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
