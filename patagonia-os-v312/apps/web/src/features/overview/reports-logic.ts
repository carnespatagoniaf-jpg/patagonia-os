/**
 * Reportes y Rentabilidad nuevos (2026-12): las cuentas, puras y testeadas (reports-logic.test.ts).
 * Los datos salen de funciones que ya existían: sales_by_product, sales_activity_report,
 * pos_sales_by_day_account, period_result_report, stock_counts y compras.
 */
import type { PaymentMethod } from "@patagonia/domain";
import { marginOnCost, type ProductSalesRow } from "../shifts/sales-by-category";
import type { HourActivity } from "../shifts/sales-activity";
import type { PeriodResult } from "../shifts/period-result";

const round2 = (n: number) => Math.round(n * 100) / 100;

// ── Qué me deja plata ────────────────────────────────────────────────────────

export interface ProductProfit {
  productId: string;
  name: string;
  code: string | null;
  unit: string | null;
  quantity: number;
  sold: number;
  profit: number;
  /** Ganancia sobre el costo, como en Stock; null sin costo. */
  margin: number | null;
  missingCost: boolean;
}

/** Suma por producto (varias sucursales) y deja afuera "Sin producto". */
export function productProfits(rows: ProductSalesRow[]): ProductProfit[] {
  const by = new Map<string, ProductProfit & { cost: number }>();
  for (const r of rows) {
    if (!r.productId) continue;
    const cur = by.get(r.productId) ?? { productId: r.productId, name: r.productName, code: r.productCode, unit: r.unit, quantity: 0, sold: 0, profit: 0, margin: null, missingCost: false, cost: 0 };
    cur.quantity += r.quantity;
    cur.sold += r.amount;
    cur.cost += r.cost;
    cur.missingCost = cur.missingCost || r.missingCostLines > 0;
    by.set(r.productId, cur);
  }
  return [...by.values()]
    .map(({ cost, ...p }) => ({ ...p, quantity: Math.round(p.quantity * 1000) / 1000, sold: round2(p.sold), profit: round2(p.sold - cost), margin: p.missingCost ? null : marginOnCost(p.sold, cost) }))
    .sort((a, b) => b.profit - a.profit || b.sold - a.sold);
}

export type Quadrant = "estrella" | "poco_margen" | "escondido" | "flojo";

export const QUADRANT_TEXT: Record<Quadrant, { title: string; hint: string }> = {
  estrella: { title: "Venden mucho y dejan mucho", hint: "Tus estrellas: que nunca falten." },
  poco_margen: { title: "Venden mucho pero dejan poco", hint: "Revisá el precio: trabajás mucho por poca plata." },
  escondido: { title: "Dejan mucho pero venden poco", hint: "Ofrecelos más: cada venta te deja buena plata." },
  flojo: { title: "Venden poco y dejan poco", hint: "Pensá si vale la pena tenerlos." }
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Cada producto con costo, en uno de 4 grupos: "vende mucho" = vendió en plata más que la mitad de los productos;
 * "deja mucho" = su margen está arriba de la mitad. Con menos de 4 productos con costo no se arma.
 */
export function quadrants(products: ProductProfit[]): Record<Quadrant, ProductProfit[]> | null {
  const withCost = products.filter((p) => p.margin !== null && p.sold > 0);
  if (withCost.length < 4) return null;
  const soldMid = median(withCost.map((p) => p.sold));
  const marginMid = median(withCost.map((p) => p.margin as number));
  const out: Record<Quadrant, ProductProfit[]> = { estrella: [], poco_margen: [], escondido: [], flojo: [] };
  for (const p of withCost) {
    const sells = p.sold >= soldMid;
    const leaves = (p.margin as number) >= marginMid;
    out[sells ? (leaves ? "estrella" : "poco_margen") : leaves ? "escondido" : "flojo"].push(p);
  }
  for (const k of Object.keys(out) as Quadrant[]) out[k].sort((a, b) => b.sold - a.sold);
  return out;
}

// ── Cuándo y cómo vendo ─────────────────────────────────────────────────────

export const PAYMENT_GROUPS: Record<string, string> = {
  cash: "Efectivo",
  qr: "Mercado Pago / QR",
  digital: "Mercado Pago / QR",
  transfer: "Transferencia",
  bank_province: "Transferencia",
  debit: "Débito",
  credit: "Crédito",
  other: "Otros"
};

/** Cuánto entró por cada forma de pago. Lo vendido a cuenta va aparte. */
export function paymentMix(
  entries: { accountId: string; amount: number }[],
  accounts: { id: string; paymentMethod?: PaymentMethod }[],
  onAccount: number
): { label: string; amount: number; pct: number }[] {
  const method = new Map(accounts.map((a) => [a.id, a.paymentMethod ?? "other"]));
  const by = new Map<string, number>();
  for (const e of entries) {
    const label = PAYMENT_GROUPS[method.get(e.accountId) ?? "other"] ?? "Otros";
    by.set(label, (by.get(label) ?? 0) + e.amount);
  }
  if (onAccount > 0) by.set("A cuenta corriente", onAccount);
  const total = [...by.values()].reduce((s, v) => s + v, 0);
  return [...by.entries()]
    .map(([label, amount]) => ({ label, amount: round2(amount), pct: total > 0 ? Math.round((amount / total) * 1000) / 10 : 0 }))
    .filter((r) => r.amount > 0)
    .sort((a, b) => b.amount - a.amount);
}

export const DOW_SHORT = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
export const DOW_LONG = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];

export interface WhenSummary {
  /** Hora más fuerte (día y hora con más plata). */
  peak: { dow: number; hour: number; total: number } | null;
  /** Día de la semana que menos vende (entre los que abrieron) y cuánto menos que el mejor, en %. */
  weakest: { dow: number; lessPct: number } | null;
}

export function whenSummary(hours: HourActivity[]): WhenSummary {
  let peak: WhenSummary["peak"] = null;
  const byDay = new Map<number, number>();
  for (const h of hours) {
    if (!peak || h.total > peak.total) peak = { dow: h.dow, hour: h.hour, total: h.total };
    byDay.set(h.dow, (byDay.get(h.dow) ?? 0) + h.total);
  }
  const days = [...byDay.entries()].filter(([, t]) => t > 0);
  if (days.length < 2) return { peak, weakest: null };
  const best = Math.max(...days.map(([, t]) => t));
  const [dow, total] = days.reduce((a, b) => (b[1] < a[1] ? b : a));
  return { peak, weakest: { dow, lessPct: Math.round((1 - total / best) * 100) } };
}

/**
 * Las horas a mostrar en el cuadro: de la primera a la última en que se vende de verdad (al menos el 3 % de la
 * hora más fuerte), así unas ventas sueltas de madrugada no estiran el cuadro de 0 a 23.
 */
export function openHours(hours: HourActivity[]): number[] {
  const byHour = new Map<number, number>();
  for (const h of hours) byHour.set(h.hour, (byHour.get(h.hour) ?? 0) + h.total);
  const max = Math.max(0, ...byHour.values());
  const real = [...byHour.entries()].filter(([, t]) => t > 0 && t >= max * 0.03).map(([h]) => h);
  if (real.length === 0) return [];
  const from = Math.min(...real);
  const to = Math.max(...real);
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** Suma la grilla de varias sucursales. */
export function mergeHours(list: HourActivity[][]): HourActivity[] {
  const by = new Map<string, HourActivity>();
  for (const h of list.flat()) {
    const k = `${h.dow}-${h.hour}`;
    const cur = by.get(k) ?? { dow: h.dow, hour: h.hour, sales: 0, total: 0 };
    cur.sales += h.sales;
    cur.total += h.total;
    by.set(k, cur);
  }
  return [...by.values()];
}

// ── Sucursales ──────────────────────────────────────────────────────────────

export interface BranchRow {
  id: string;
  name: string;
  sales: number;
  salesBefore: number;
  grossPct: number | null;
  ticket: number | null;
  /** Mermas (faltantes + decomisos) sobre lo vendido, en %. */
  lossPct: number | null;
}

/** El local con más merma, si tiene el doble (o más) que el que menos tiene. */
export function branchWarning(rows: BranchRow[]): { worst: BranchRow; best: BranchRow } | null {
  const withLoss = rows.filter((r) => r.lossPct !== null && r.sales > 0);
  if (withLoss.length < 2) return null;
  const worst = withLoss.reduce((a, b) => ((b.lossPct as number) > (a.lossPct as number) ? b : a));
  const best = withLoss.reduce((a, b) => ((b.lossPct as number) < (a.lossPct as number) ? b : a));
  if ((worst.lossPct as number) < 1 || (worst.lossPct as number) < 2 * Math.max(best.lossPct as number, 0.1)) return null;
  return { worst, best };
}

// ── Rentabilidad: la cuenta, el mínimo y el simulador ──────────────────────

export interface WaterfallLine {
  label: string;
  amount: number;
  kind: "start" | "minus" | "sub" | "end";
}

export function waterfall(r: PeriodResult, fixed: { name: string; amount: number }[]): WaterfallLine[] {
  const lines: WaterfallLine[] = [
    { label: "Lo que vendí", amount: r.sales, kind: "start" },
    { label: "Lo que me costó la mercadería", amount: r.cost, kind: "minus" },
    { label: "Me deja la mercadería", amount: r.grossProfit, kind: "sub" }
  ];
  if (r.salaries > 0) lines.push({ label: "Sueldos y vales", amount: r.salaries, kind: "minus" });
  for (const e of r.expenseLines) if (e.amount > 0) lines.push({ label: e.label, amount: e.amount, kind: "minus" });
  for (const f of fixed) if (f.amount > 0) lines.push({ label: `${f.name} (costo fijo)`, amount: f.amount, kind: "minus" });
  const losses = r.stockLoss + r.wasteLoss;
  if (losses > 0) lines.push({ label: "Mermas y lo que se tiró", amount: round2(losses), kind: "minus" });
  const fixedTotal = fixed.reduce((s, f) => s + f.amount, 0);
  lines.push({ label: "Me quedó", amount: round2(r.result - fixedTotal), kind: "end" });
  return lines;
}

/**
 * "¿Y si…?": subir los precios no cambia lo que cuesta la mercadería; vender más kilos sube venta y costo
 * en la misma proporción; bajar la merma son puntos del costo de la mercadería que dejás de perder.
 * Los gastos no cambian. Devuelve lo que te quedaría y cuánto más que hoy.
 */
export function simulate(base: { sales: number; cost: number; net: number }, s: { priceUpPct: number; moreKilosPct: number; wasteDownPts: number }): { net: number; extra: number } {
  const volume = 1 + s.moreKilosPct / 100;
  const sales = base.sales * (1 + s.priceUpPct / 100) * volume;
  const cost = base.cost * volume * (1 - s.wasteDownPts / 100);
  const others = base.sales - base.cost - base.net;
  const net = Math.round(sales - cost - others);
  return { net, extra: net - Math.round(base.net) };
}

// ── Cierre semanal (lunes a domingo) ────────────────────────────────────────

export interface WeeklyClose {
  sales: number;
  stockStart: number;
  purchases: number;
  stockEnd: number;
  /** Stock del lunes + compras − stock del domingo. */
  goodsCost: number;
  goodsPct: number | null;
  gross: number;
  expenses: number;
  net: number;
  netPct: number | null;
  /** Lo que tendría que haber costado según el costo de cada producto vendido. */
  systemCost: number;
  /** Conteo − sistema: mercadería que se fue sin anotar (negativo = el conteo dio menos). */
  unrecorded: number;
}

export function weeklyClose(i: { sales: number; stockStart: number; purchases: number; stockEnd: number; expenses: number; systemCost: number }): WeeklyClose {
  const goodsCost = i.stockStart + i.purchases - i.stockEnd;
  const gross = i.sales - goodsCost;
  const net = gross - i.expenses;
  const pct = (n: number) => (i.sales > 0 ? Math.round((n / i.sales) * 1000) / 10 : null);
  return {
    sales: round2(i.sales),
    stockStart: round2(i.stockStart),
    purchases: round2(i.purchases),
    stockEnd: round2(i.stockEnd),
    goodsCost: round2(goodsCost),
    goodsPct: pct(goodsCost),
    gross: round2(gross),
    expenses: round2(i.expenses),
    net: round2(net),
    netPct: pct(net),
    systemCost: round2(i.systemCost),
    unrecorded: round2(goodsCost - i.systemCost)
  };
}

/** Lunes de la semana de esa fecha (ISO, en hora local). */
export function mondayOf(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  const back = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - back);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
