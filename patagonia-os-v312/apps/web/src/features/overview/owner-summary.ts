/**
 * "¿Cómo voy?" (Reportes, 2026-11-28): la cuenta del dueño en un solo lugar. Pura, testeada (owner-summary.test.ts).
 *
 * Es LA cuenta de ganancia del sistema: la misma que Rentabilidad ("Te quedó") y Reportes → Resultado,
 * más los costos fijos. Antes había cuatro cuentas distintas (Inicio, Reportes, Rentabilidad y el cierre con
 * conteos) y daban números distintos.
 *   ventas − costo de lo vendido = me deja la mercadería
 *   − gastos − sueldos − mermas − costos fijos del período = me quedó
 */
import { computePeriodResult, type PeriodResultData } from "../shifts/period-result";
import { addDaysIso, endOfMonthIso, startOfMonthIso, startOfWeekIso } from "../shifts/format";
import { profitView } from "../profitability/profitability-view";

export type PeriodKey = "hoy" | "semana" | "mes" | "anterior";

export const PERIOD_LABELS: Record<PeriodKey, string> = {
  hoy: "Hoy",
  semana: "Esta semana",
  mes: "Este mes",
  anterior: "Mes anterior"
};

export interface DateRange {
  from: string;
  to: string;
}

export function periodRange(key: PeriodKey, today: string): DateRange {
  if (key === "hoy") return { from: today, to: today };
  if (key === "semana") return { from: startOfWeekIso(today), to: today };
  if (key === "mes") return { from: startOfMonthIso(today), to: today };
  const lastMonthDay = addDaysIso(startOfMonthIso(today), -1);
  return { from: startOfMonthIso(lastMonthDay), to: endOfMonthIso(lastMonthDay) };
}

/** Días entre dos fechas, contando las dos. */
export function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00`).getTime() - new Date(`${from}T00:00:00`).getTime()) / 86400000) + 1;
}

/** Mismo mes, n meses antes, con el día recortado al largo de ese mes (31/3 → 28/2). */
function shiftMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const target = new Date(y, m - 1 + months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  const day = Math.min(d, last);
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Con qué se compara, como lo piensa un carnicero:
 *   hoy → el mismo día de la semana pasada (sábado contra sábado);
 *   esta semana → los mismos días de la semana pasada;
 *   este mes → los mismos días del mes pasado (1 al 28 contra 1 al 28);
 *   mes anterior → el mes de antes, completo;
 *   rango → el mismo largo, justo antes.
 */
export function compareRange(key: PeriodKey | "rango", range: DateRange): DateRange {
  if (key === "hoy" || key === "semana") return { from: addDaysIso(range.from, -7), to: addDaysIso(range.to, -7) };
  if (key === "mes") return { from: shiftMonths(range.from, -1), to: shiftMonths(range.to, -1) };
  if (key === "anterior") {
    const prevLast = addDaysIso(range.from, -1);
    return { from: startOfMonthIso(prevLast), to: endOfMonthIso(prevLast) };
  }
  const days = daysBetween(range.from, range.to);
  return { from: addDaysIso(range.from, -days), to: addDaysIso(range.from, -1) };
}

/** Suma el resultado de varias sucursales ("Todas las sucursales"). */
export function mergePeriodData(list: PeriodResultData[]): PeriodResultData {
  const sales = {
    mostradorTotal: 0,
    mostradorSales: 0,
    returnsTotal: 0,
    returnsCount: 0,
    identifiedAmount: 0,
    identifiedCost: 0,
    missingCostAmount: 0,
    unidentifiedAmount: 0,
    accountTotal: 0,
    accountItemsCost: 0,
    accountWithoutItems: 0,
    turnosTotal: 0
  };
  for (const d of list) for (const k of Object.keys(sales) as (keyof typeof sales)[]) sales[k] += d.sales[k];
  return {
    sales,
    expenses: list.flatMap((d) => d.expenses),
    stockAdjustments: list.flatMap((d) => d.stockAdjustments),
    wastes: list.flatMap((d) => d.wastes),
    carcass: list.flatMap((d) => d.carcass)
  };
}

export interface OwnerSummary {
  sales: number;
  /** Cantidad de ventas de Mostrador (para el ticket promedio). */
  tickets: number;
  ticketAverage: number | null;
  cost: number;
  /** Ventas cuyo costo se estimó con el % del resto (sin costo cargado, sin producto, a cuenta sin artículos). */
  estimatedSales: number;
  gross: number;
  grossPct: number | null;
  expenses: number;
  salaries: number;
  losses: number;
  fixedPeriod: number;
  net: number;
  netPct: number | null;
  breakEvenMonthly: number | null;
  breakEvenDaily: number | null;
}

export function ownerSummary(data: PeriodResultData, fixedMonthly: number, days: number): OwnerSummary {
  const r = computePeriodResult(data);
  const fixedPeriod = Math.round((fixedMonthly / 30) * days);
  const losses = r.stockLoss + r.wasteLoss;
  const view = profitView({
    sales: r.sales,
    grossProfit: r.grossProfit,
    losses,
    expenses: r.expenses,
    salaries: r.salaries,
    fixedPeriod,
    fixedMonthly,
    days
  });
  const tickets = data.sales.mostradorSales;
  return {
    sales: r.sales,
    tickets,
    ticketAverage: tickets > 0 ? Math.round(data.sales.mostradorTotal / tickets) : null,
    cost: r.cost,
    estimatedSales: r.estimatedSales,
    gross: r.grossProfit,
    grossPct: view.grossPct,
    expenses: r.expenses,
    salaries: r.salaries,
    losses: Math.round(losses * 100) / 100,
    fixedPeriod,
    net: view.net,
    netPct: view.netPct,
    breakEvenMonthly: view.breakEvenMonthly,
    breakEvenDaily: view.breakEvenDaily
  };
}

/** Variación en %, redondeada a un decimal; null si antes no había nada con qué comparar. */
export function changePct(now: number, before: number | null | undefined): number | null {
  if (before === null || before === undefined || before === 0) return null;
  return Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
}

/** Verde si mejoró, rojo si empeoró, amarillo si casi no cambió (menos de 2 %). */
export function changeTone(pct: number | null, goodWhenUp = true): "good" | "bad" | "flat" | null {
  if (pct === null) return null;
  if (Math.abs(pct) < 2) return "flat";
  return pct > 0 === goodWhenUp ? "good" : "bad";
}

/** Un total por día, con los días sin ventas en 0, de from a to. */
export function dailySeries(range: DateRange, entries: { date: string; amount: number }[]): { date: string; total: number }[] {
  const byDate = new Map<string, number>();
  for (const e of entries) byDate.set(e.date, (byDate.get(e.date) ?? 0) + e.amount);
  const out: { date: string; total: number }[] = [];
  for (let d = range.from; d <= range.to; d = addDaysIso(d, 1)) out.push({ date: d, total: Math.round((byDate.get(d) ?? 0) * 100) / 100 });
  return out;
}

export interface OwnerAlert {
  key: string;
  tone: "bad" | "warn" | "good";
  text: string;
  /** Pantalla a la que lleva el botón, si tiene. */
  action?: { label: string; page: "customers" | "inventory" | "carcass" | "profitability" | "reports"; /** Pestaña de Reportes. */ tab?: string };
}

export interface AlertInputs {
  summary: OwnerSummary;
  previous: OwnerSummary | null;
  overdueCustomers: { count: number; total: number };
  /** Productos vendidos en el período sin costo cargado (su ganancia sale de más). */
  productsWithoutCost: number;
  /** Merma del desposte del período y del anterior, en % (null sin despostes cargados). */
  carcassLossPct: number | null;
  carcassLossPctBefore: number | null;
  /** Días del período con ventas por debajo del mínimo diario. */
  daysBelowMinimum: number;
  daysWithSales: number;
  /** Productos a los que les subió el costo 5% o más y no se les cambió el precio (290). */
  costRises?: number;
  /** Proveedores con facturas que pasaron su plazo de pago (290). */
  supplierOverdue?: { count: number; total: number };
}

/** Las 3 cosas más importantes para mirar, de la más grave a la menos. */
export function ownerAlerts(a: AlertInputs, money: (n: number) => string): OwnerAlert[] {
  const out: OwnerAlert[] = [];
  if (a.summary.sales > 0 && a.summary.net < 0) {
    out.push({ key: "net", tone: "bad", text: `En este período perdiste ${money(-a.summary.net)}: los gastos fueron más que lo que te dejó la mercadería.`, action: { label: "Ver la cuenta completa", page: "profitability" } });
  }
  if (a.overdueCustomers.count > 0) {
    const who = a.overdueCustomers.count === 1 ? "1 cliente pasó su plazo y te debe" : `${a.overdueCustomers.count} clientes pasaron su plazo y te deben`;
    out.push({ key: "overdue", tone: "warn", text: `${who} ${money(a.overdueCustomers.total)}.`, action: { label: "Ver quiénes", page: "customers" } });
  }
  if (a.supplierOverdue && a.supplierOverdue.count > 0) {
    const who = a.supplierOverdue.count === 1 ? "1 proveedor tiene" : `${a.supplierOverdue.count} proveedores tienen`;
    out.push({ key: "suppliers", tone: "warn", text: `${who} ${money(a.supplierOverdue.total)} vencidos de pagar.`, action: { label: "Ver proveedores", page: "reports", tab: "control" } });
  }
  if (a.costRises && a.costRises > 0) {
    const what = a.costRises === 1 ? "A 1 producto le subió" : `A ${a.costRises} productos les subió`;
    out.push({ key: "costrise", tone: "warn", text: `${what} el costo y el precio quedó igual: te dejan menos.`, action: { label: "Ver precios", page: "reports", tab: "precios" } });
  }
  if (a.productsWithoutCost > 0) {
    const what = a.productsWithoutCost === 1 ? "1 producto que vendiste no tiene" : `${a.productsWithoutCost} productos que vendiste no tienen`;
    out.push({ key: "nocost", tone: "warn", text: `${what} costo cargado: la ganancia de esos sale de más.`, action: { label: "Cargar costos", page: "inventory" } });
  }
  if (a.daysWithSales >= 3 && a.daysBelowMinimum > 0 && a.daysBelowMinimum >= a.daysWithSales / 2) {
    out.push({ key: "below", tone: "warn", text: `${a.daysBelowMinimum} de ${a.daysWithSales} días no llegaste a lo mínimo para cubrir los gastos.` });
  }
  if (a.carcassLossPct !== null && a.carcassLossPctBefore !== null && Math.abs(a.carcassLossPct - a.carcassLossPctBefore) >= 1) {
    const better = a.carcassLossPct < a.carcassLossPctBefore;
    const pct = (n: number) => `${n.toLocaleString("es-AR", { maximumFractionDigits: 1 })}%`;
    out.push({
      key: "carcass",
      tone: better ? "good" : "warn",
      text: `La merma del desposte ${better ? "bajó" : "subió"} a ${pct(a.carcassLossPct)} (venía en ${pct(a.carcassLossPctBefore)}).`,
      action: better ? undefined : { label: "Ver despostes", page: "carcass" }
    });
  }
  if (out.length === 0 && a.previous && a.summary.net > a.previous.net && a.summary.sales > 0) {
    out.push({ key: "ok", tone: "good", text: "Nada urgente: te quedó más plata que en el período anterior." });
  }
  return out.slice(0, 3);
}
