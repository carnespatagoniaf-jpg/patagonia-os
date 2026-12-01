// Centro de distribución (migración 264). Lógica pura: cuánto mandarle a cada local y la lista para juntar en el
// depósito.
import { blendedDaily } from "../purchases/suggested-order";
import { splitByWeights } from "./transfer-logic";

export interface ReplenishmentRow {
  branchId: string;
  productId: string;
  stock: number;
  minStock: number;
  soldQty: number;
  soldLast7: number;
  incoming: number;
}

export interface ReplenishmentLine {
  branchId: string;
  productId: string;
  /** Lo que le falta al local para cubrir los días (o el mínimo). */
  need: number;
  /** Lo que se le manda (puede ser menos si el centro no tiene). */
  quantity: number;
}

export interface Shortage {
  productId: string;
  need: number;
  available: number;
}

const roundNeed = (n: number, unit: "kg" | "unit" | "box") => (unit === "kg" ? Math.ceil(n * 2 - 1e-9) / 2 : Math.ceil(n - 1e-9));

/**
 * Para cada local y producto: objetivo = máx(mínimo, venta por día × días a cubrir); le falta objetivo − stock − lo que
 * ya va en camino. Si el centro no tiene para todos, se reparte en proporción a lo que le falta a cada uno (enteros; los
 * de kilo, en proporción y redondeado a medio kilo para abajo).
 */
export function planReplenishment(
  rows: ReplenishmentRow[],
  centerId: string,
  units: ReadonlyMap<string, "kg" | "unit" | "box">,
  opts: { salesDays: number; coverDays: number }
): { lines: ReplenishmentLine[]; shortages: Shortage[] } {
  const centerStock = new Map<string, number>();
  const needs = new Map<string, Array<{ branchId: string; need: number }>>();
  for (const r of rows) {
    if (r.branchId === centerId) {
      centerStock.set(r.productId, Math.max(0, r.stock));
      continue;
    }
    const unit = units.get(r.productId) ?? "unit";
    const target = Math.max(r.minStock, blendedDaily(r.soldQty, r.soldLast7, opts.salesDays) * opts.coverDays);
    const missing = target - Math.max(0, r.stock) - Math.max(0, r.incoming);
    if (missing <= 1e-9) continue;
    const need = roundNeed(missing, unit);
    if (need <= 0) continue;
    const list = needs.get(r.productId) ?? [];
    list.push({ branchId: r.branchId, need });
    needs.set(r.productId, list);
  }
  const lines: ReplenishmentLine[] = [];
  const shortages: Shortage[] = [];
  for (const [productId, list] of needs) {
    const available = centerStock.get(productId) ?? 0;
    const total = list.reduce((t, x) => t + x.need, 0);
    if (available <= 0) {
      shortages.push({ productId, need: total, available: 0 });
      continue;
    }
    let quantities: number[];
    if (total <= available + 1e-9) {
      quantities = list.map((x) => x.need);
    } else {
      shortages.push({ productId, need: total, available });
      const unit = units.get(productId) ?? "unit";
      quantities = unit === "kg"
        ? list.map((x) => Math.floor(((available * x.need) / total) * 2) / 2)
        : splitByWeights(available, list.map((x) => x.need)).map((q, i) => Math.min(q, list[i].need));
    }
    list.forEach((x, i) => {
      if (quantities[i] > 0) lines.push({ branchId: x.branchId, productId, need: x.need, quantity: quantities[i] });
    });
  }
  return { lines, shortages };
}

/** Lo que se le manda a cada local, agrupado (para create_replenishment). */
export function replenishmentPlan(lines: ReplenishmentLine[]): Array<{ branch_id: string; items: Array<{ product_id: string; quantity: number }> }> {
  const by = new Map<string, Array<{ product_id: string; quantity: number }>>();
  for (const l of lines) {
    if (!(l.quantity > 0)) continue;
    const items = by.get(l.branchId) ?? [];
    items.push({ product_id: l.productId, quantity: l.quantity });
    by.set(l.branchId, items);
  }
  return [...by.entries()].map(([branch_id, items]) => ({ branch_id, items }));
}

/** Lista para juntar en el depósito: el total de cada producto en los envíos que se están preparando, y a quién va. */
export function pickingList(
  transfers: Array<{ toBranchId: string; items: Array<{ productId: string; sent: number | null; requested: number | null }> }>
): Array<{ productId: string; total: number; byBranch: Array<{ branchId: string; quantity: number }> }> {
  const by = new Map<string, Map<string, number>>();
  for (const t of transfers) {
    for (const it of t.items) {
      const q = it.sent ?? it.requested ?? 0;
      if (!(q > 0)) continue;
      const m = by.get(it.productId) ?? new Map<string, number>();
      m.set(t.toBranchId, (m.get(t.toBranchId) ?? 0) + q);
      by.set(it.productId, m);
    }
  }
  return [...by.entries()].map(([productId, m]) => ({
    productId,
    total: Math.round([...m.values()].reduce((a, b) => a + b, 0) * 1000) / 1000,
    byBranch: [...m.entries()].map(([branchId, quantity]) => ({ branchId, quantity }))
  }));
}
