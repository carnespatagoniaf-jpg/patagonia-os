/**
 * Reportes etapa 2 (2026-12-06): precio sugerido por corte, alerta de costo y vencimientos de proveedores.
 * Lógica pura (pricing-logic.test.ts). Respuestas del dueño:
 *   - El margen es sobre el costo, como en la ficha de Stock: costo $6.000 + 35% = $8.100.
 *   - Margen objetivo por categoría; el "general" vale para las que no tienen el suyo.
 *   - Alerta cuando el costo subió 5% o más y el precio quedó igual.
 *   - Plazo de pago por proveedor, opcional.
 */

export interface PriceCheckRow {
  productId: string;
  name: string;
  code: string | null;
  unit: string;
  categoryId: string | null;
  categoryName: string | null;
  cost: number | null;
  price: number | null;
  priceChangedAt: string | null;
  costBefore: number | null;
  costChangedAt: string | null;
  buyNow: number | null;
  buyNowDate: string | null;
  buyBefore: number | null;
  buyBeforeDate: string | null;
  carcassDate: string | null;
}

/** category_id null = el margen general. */
export interface ProfitTarget {
  categoryId: string | null;
  margin: number;
}

export const COST_ALERT_PCT = 5;

/** Margen que quiere ganar para una categoría: el suyo, si no el general, si no ninguno. */
export function targetFor(categoryId: string | null, targets: ProfitTarget[]): number | null {
  const own = categoryId ? targets.find((t) => t.categoryId === categoryId) : undefined;
  return (own ?? targets.find((t) => t.categoryId === null))?.margin ?? null;
}

/** Costo × (1 + margen), redondeado para arriba a los $100 (los precios de carnicería van redondos). */
export function suggestedPrice(cost: number, margin: number): number {
  // A centavos antes de redondear: 6000 × 1,35 da 8100,000001 en JavaScript.
  const exact = Math.round(cost * (1 + margin / 100) * 100) / 100;
  return Math.ceil(exact / 100) * 100;
}

export function marginOn(cost: number, price: number): number {
  return Math.round(((price - cost) / cost) * 1000) / 10;
}

export type PriceStatus = "bajo" | "ok" | "sin_costo" | "sin_margen";

export interface PriceRow extends PriceCheckRow {
  margin: number | null;
  target: number | null;
  suggested: number | null;
  /** Cuánto habría que subirlo (negativo = ya está por encima). */
  gap: number | null;
  status: PriceStatus;
}

export function priceRows(rows: PriceCheckRow[], targets: ProfitTarget[]): PriceRow[] {
  return rows
    .map((r): PriceRow => {
      const target = targetFor(r.categoryId, targets);
      if (!r.cost || r.cost <= 0 || !r.price || r.price <= 0) {
        return { ...r, margin: null, target, suggested: null, gap: null, status: "sin_costo" };
      }
      const margin = marginOn(r.cost, r.price);
      if (target === null) return { ...r, margin, target, suggested: null, gap: null, status: "sin_margen" };
      const suggested = suggestedPrice(r.cost, target);
      // Por debajo = no llega al margen que quiere (con medio punto de tolerancia por el redondeo).
      const status: PriceStatus = margin < target - 0.5 ? "bajo" : "ok";
      return { ...r, margin, target, suggested, gap: suggested - r.price, status };
    })
    .sort((a, b) => (b.gap ?? -Infinity) - (a.gap ?? -Infinity) || a.name.localeCompare(b.name));
}

export interface CostAlert {
  productId: string;
  name: string;
  unit: string;
  /** costo = el costo cargado del producto (desposte, a mano); compra = lo que pagaste al proveedor. */
  source: "costo" | "compra";
  from: number;
  to: number;
  risePct: number;
  since: string | null;
  price: number | null;
  /** Lo que deja hoy con el costo nuevo (null sin precio). */
  marginNow: number | null;
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : null);

/**
 * Subió el costo y el precio quedó igual:
 *   - costo: el costo cargado subió desde el último cambio de precio (price_check ya da el de antes).
 *   - compra: la última compra salió más cara que la anterior y el precio no se tocó después de esa compra.
 * Si salen las dos para un producto, queda la que más subió.
 */
export function costAlerts(rows: PriceCheckRow[], minPct = COST_ALERT_PCT): CostAlert[] {
  const out: CostAlert[] = [];
  for (const r of rows) {
    const found: CostAlert[] = [];
    if (r.cost && r.costBefore && r.costBefore > 0 && r.cost > r.costBefore) {
      found.push({ productId: r.productId, name: r.name, unit: r.unit, source: "costo", from: r.costBefore, to: r.cost, risePct: pct(r.costBefore, r.cost), since: day(r.costChangedAt), price: r.price, marginNow: null });
    }
    const priceTouchedAfter = r.priceChangedAt && r.buyNowDate && day(r.priceChangedAt)! >= r.buyNowDate;
    if (r.buyNow && r.buyBefore && r.buyBefore > 0 && r.buyNow > r.buyBefore && !priceTouchedAfter) {
      found.push({ productId: r.productId, name: r.name, unit: r.unit, source: "compra", from: r.buyBefore, to: r.buyNow, risePct: pct(r.buyBefore, r.buyNow), since: r.buyNowDate, price: r.price, marginNow: null });
    }
    const best = found.filter((a) => a.risePct >= minPct).sort((a, b) => b.risePct - a.risePct)[0];
    if (!best) continue;
    // Margen de hoy: con el costo del producto si es el que subió; con lo que se pagó si fue la compra.
    const base = best.source === "costo" ? best.to : Math.max(best.to, r.cost ?? 0);
    best.marginNow = r.price && r.price > 0 && base > 0 ? marginOn(base, r.price) : null;
    out.push(best);
  }
  return out.sort((a, b) => b.risePct - a.risePct);
}

function pct(from: number, to: number): number {
  return Math.round(((to - from) / from) * 1000) / 10;
}

/** Margen escrito por el dueño: "35", "35,5", "35%". Vacío = sacarlo (null). NaN = mal escrito. */
export function parseTarget(raw: string): number | null {
  const text = raw.replace(/%/g, "").trim().replace(",", ".");
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= 0 && n <= 500 ? n : NaN;
}

// ---------------------------------------------------------------- proveedores por vencer

export interface SupplierPurchase {
  date: string;
  total: number;
}

export interface SupplierDue {
  /** Lo que ya pasó el plazo. */
  overdue: number;
  /** Días de atraso de la factura impaga más vieja (0 si nada vencido). */
  daysLate: number;
  /** Lo que vence en los próximos 7 días. */
  dueSoon: number;
  /** Próximo vencimiento (de lo que todavía no venció). */
  nextDue: string | null;
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function diffDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000);
}

/**
 * Lo que se le debe a un proveedor son las facturas más nuevas (los pagos van tapando las más viejas primero).
 * Cada factura vence a los `termDays` de su fecha.
 */
export function supplierDue(balance: number, purchases: SupplierPurchase[], termDays: number, today: string): SupplierDue {
  const out: SupplierDue = { overdue: 0, daysLate: 0, dueSoon: 0, nextDue: null };
  let left = Math.round(balance);
  const newest = [...purchases].sort((a, b) => b.date.localeCompare(a.date));
  const soon = addDays(today, 7);
  for (const p of newest) {
    if (left <= 0) break;
    const part = Math.min(left, Math.round(p.total));
    left -= part;
    const due = addDays(p.date, termDays);
    if (due < today) {
      out.overdue += part;
      out.daysLate = Math.max(out.daysLate, diffDays(due, today));
    } else {
      if (due <= soon) out.dueSoon += part;
      if (!out.nextDue || due < out.nextDue) out.nextDue = due;
    }
  }
  // Deuda más vieja que las compras que se miraron (saldo inicial cargado a mano): se toma como vencida.
  if (left > 0) out.overdue += left;
  return out;
}
