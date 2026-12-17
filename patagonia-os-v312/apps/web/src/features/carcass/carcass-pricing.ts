/**
 * Etapa 3 del despiece (2026-12-06): "¿A cuánto lo vendo?" y "Rinde por proveedor". Lógica pura, sin Supabase.
 *
 * Precios: se parte de Mi despiece (kilos de una media típica y precio de Stock de cada corte) y de lo que se pagó
 * el kilo de la última media. El margen es sobre lo que cuesta ("le cargo 40 %"), igual que marginPercent y que el
 * "te dejó 41 %" de arriba de Despiece.
 * - Te cuesta el kg de cada corte: igual que en la res (allocateCarcassCost). "value": según lo que vale, todos dejan
 *   el mismo margen. "average" (costo_parejo): todos cuestan lo mismo por kilo; los baratos pueden dar pérdida.
 * - Sugerido: TODOS los precios se suben (o bajan) en la misma proporción, así la escalera de precios del local
 *   (lomo > nalga > falda) se mantiene y la media entera deja el margen pedido. Redondeado a $100.
 */

export type CostMethod = "value" | "average";

interface RowLike { id: string; cutName: string; kg: number; price: number; productId?: string }

export interface PriceSuggestionRow {
  id: string;
  cutName: string;
  productId?: string;
  price: number;
  costPerKg: number;
  /** Margen de hoy sobre lo que cuesta, en %. */
  margin: number;
  suggested: number;
  /** Lo vende por debajo de lo que le cuesta. */
  loss: boolean;
}

export interface PriceSuggestion {
  rows: PriceSuggestionRow[];
  /** Margen de hoy de la media entera, sobre lo que cuesta, en %. */
  currentMargin: number;
  /** Cuánto suben (o bajan, negativo) los precios en promedio, en %. */
  change: number;
  /** Lo que se paga por una media típica y lo que vale vendida a los precios de hoy. */
  cost: number;
  value: number;
  /** Cortes con precio de hoy por debajo del costo. */
  losses: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round100 = (n: number) => Math.round(n / 100) * 100;

export function suggestPrices(rows: RowLike[], refKg: number, costPerKgMedia: number, targetMargin: number, method: CostMethod): PriceSuggestion | null {
  const priced = rows.filter((r) => r.price > 0 && r.kg > 0);
  const value = priced.reduce((s, r) => s + r.kg * r.price, 0);
  const sellableKg = priced.reduce((s, r) => s + r.kg, 0);
  const cost = refKg * costPerKgMedia;
  if (value <= 0 || cost <= 0) return null;

  const k = (cost * (1 + targetMargin / 100)) / value;
  const out = priced.map((r) => {
    const costPerKg = method === "value" ? (r.price * cost) / value : cost / sellableKg;
    const margin = ((r.price - costPerKg) / costPerKg) * 100;
    return {
      id: r.id,
      cutName: r.cutName,
      productId: r.productId,
      price: r.price,
      costPerKg: Math.round(costPerKg),
      margin: round1(margin),
      suggested: round100(r.price * k),
      loss: margin < 0
    };
  });
  return {
    rows: out,
    currentMargin: round1(((value - cost) / cost) * 100),
    change: round1((k - 1) * 100),
    cost: Math.round(cost),
    value: Math.round(value),
    losses: out.filter((r) => r.loss).length
  };
}

interface BatchLike { id: string; supplierId?: string; batchDate: string; totalWeight: number; totalCost: number }
interface TotalsLike { cuts: number; estimated: number; sellableWeight: number }

export interface SupplierYield {
  supplierId: string;
  /** Medias pesadas que cuentan. */
  weighed: number;
  /** Lo que se le pagó el kilo, en promedio. */
  pricePerKg: number;
  /** Kilos de carne con precio ÷ kilos comprados, en %. */
  yieldPct: number;
  /** Lo que se pagó ÷ kilos de carne con precio. */
  usableCostPerKg: number;
  /** Compras (pesadas o no) de los últimos 30 días. */
  perMonth: number;
}

/** Rinde de cada proveedor con las medias PESADAS de los últimos `days` días; el que más rinde primero. */
export function supplierYields(batches: BatchLike[], totals: (b: BatchLike) => TotalsLike | undefined, today: string, days = 60): SupplierYield[] {
  const dayMs = 86400000;
  const since = new Date(today).getTime() - days * dayMs;
  const monthAgo = new Date(today).getTime() - 30 * dayMs;
  const acc = new Map<string, { n: number; kg: number; cost: number; sellable: number; month: number }>();
  for (const b of batches) {
    if (!b.supplierId || b.totalWeight <= 0) continue;
    const t = new Date(b.batchDate).getTime();
    const a = acc.get(b.supplierId) ?? { n: 0, kg: 0, cost: 0, sellable: 0, month: 0 };
    if (t >= monthAgo) a.month += 1;
    const tot = totals(b);
    if (t >= since && tot && tot.cuts > 0 && tot.estimated === 0 && tot.sellableWeight > 0) {
      a.n += 1;
      a.kg += b.totalWeight;
      a.cost += b.totalCost;
      a.sellable += Math.min(tot.sellableWeight, b.totalWeight);
    }
    acc.set(b.supplierId, a);
  }
  return [...acc]
    .filter(([, a]) => a.n > 0)
    .map(([supplierId, a]) => ({
      supplierId,
      weighed: a.n,
      pricePerKg: Math.round(a.cost / a.kg),
      yieldPct: round1((a.sellable / a.kg) * 100),
      usableCostPerKg: Math.round(a.cost / a.sellable),
      perMonth: a.month
    }))
    .sort((x, y) => y.yieldPct - x.yieldPct);
}

/** Cuánto se pierde con el que menos rinde frente al que más, en una media típica y por mes. */
export function yieldGap(best: SupplierYield, worst: SupplierYield, refKg: number) {
  const kgLess = Math.round(((best.yieldPct - worst.yieldPct) / 100) * refKg * 10) / 10;
  const perMedia = Math.round(kgLess * worst.pricePerKg);
  return { kgLess, perMedia, perMonth: perMedia * worst.perMonth };
}
