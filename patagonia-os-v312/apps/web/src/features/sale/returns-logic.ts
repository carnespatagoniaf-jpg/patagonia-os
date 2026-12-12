// Devoluciones parciales (migración 253). Lógica pura, igual que la base, para mostrar el importe antes de confirmar.

export interface ReturnableItem {
  id: string;
  productId: string | null;
  name: string;
  quantity: number;
  lineTotal: number;
  /** Lo que ya se devolvió de este renglón en devoluciones anteriores. */
  returned: number;
}

export interface ReturnableSale {
  id: string;
  createdAt: string;
  total: number;
  voided: boolean;
  items: ReturnableItem[];
}

/** Cuánto queda por devolver de un renglón. */
export function remaining(item: ReturnableItem): number {
  return Math.max(0, Math.round((item.quantity - item.returned) * 1000) / 1000);
}

/**
 * Lo que se devuelve: la parte proporcional de cada renglón, con el descuento o recargo del ticket repartido (total de
 * la venta / suma de renglones), redondeado a pesos enteros como la caja. Igual que pos_sale_return.
 */
export function returnAmount(sale: ReturnableSale, quantities: Record<string, number>): number {
  const itemsSum = sale.items.reduce((t, i) => t + i.lineTotal, 0);
  const factor = itemsSum > 0 ? sale.total / itemsSum : 1;
  let total = 0;
  for (const item of sale.items) {
    const q = quantities[item.id] ?? 0;
    if (q <= 0 || item.quantity <= 0) continue;
    total += Math.round(((item.lineTotal * q) / item.quantity) * factor * 100) / 100;
  }
  return Math.round(total);
}

/** Problema con lo que se quiere devolver (null = se puede). */
export function returnProblem(sale: ReturnableSale, quantities: Record<string, number>): string | null {
  if (sale.voided) return "Esa venta está anulada.";
  const chosen = sale.items.filter((i) => (quantities[i.id] ?? 0) > 0);
  if (chosen.length === 0) return "Elegí qué se devuelve.";
  for (const i of chosen) {
    if ((quantities[i.id] ?? 0) > remaining(i) + 0.0005) return `De ${i.name} quedan ${remaining(i)} para devolver.`;
  }
  return null;
}

/** Detalle para el papel de la devolución: "2 x Leche" por renglón y el motivo. */
export function returnReceiptDetail(sale: ReturnableSale, quantities: Record<string, number>, reason: string, creditNote: boolean): string {
  const lines = sale.items
    .filter((i) => (quantities[i.id] ?? 0) > 0)
    .map((i) => `${(quantities[i.id] ?? 0).toLocaleString("es-AR", { maximumFractionDigits: 3 })} x ${i.name}`);
  return [...lines, `Motivo: ${reason}`, creditNote ? "Con nota de crédito (ARCA)" : null].filter(Boolean).join("\n");
}

export const RETURN_REASONS = ["Vencido o en mal estado", "Se arrepintió", "Error al cobrar", "Producto fallado", "Otro"];
