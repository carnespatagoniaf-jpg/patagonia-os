/** Modo demo (sin Supabase): "¿Cómo voy?" con los números de ejemplo que se le mostraron al dueño. */
import { parsePeriodResult } from "../shifts/period-result";
import { addDaysIso } from "../shifts/format";
import { daysBetween, ownerSummary, type DateRange } from "./owner-summary";
import type { ManagerData, OwnerData } from "./owner-summary-service";

const WEEK = [1450000, 1380000, 1520000, 1610000, 2100000, 2600000, 1240000];

function demoDays(range: DateRange, factor: number): { date: string; amount: number }[] {
  const out: { date: string; amount: number }[] = [];
  for (let d = range.from; d <= range.to; d = addDaysIso(d, 1)) {
    const weekday = (new Date(`${d}T12:00:00`).getDay() + 6) % 7;
    out.push({ date: d, amount: Math.round(WEEK[weekday] * factor) });
  }
  return out;
}

function demoResult(sales: number, fixedMonthly: number, days: number) {
  const data = parsePeriodResult({
    sales: {
      mostrador_total: sales * 0.92,
      mostrador_sales: Math.round((sales * 0.92) / 9800),
      lines: { identified_amount: sales * 0.92, identified_cost: sales * 0.92 * 0.714, unidentified_amount: 0, missing_cost_amount: 0 },
      account_total: sales * 0.08,
      account_items_cost: sales * 0.08 * 0.714,
      account_without_items: 0,
      turnos_total: 0
    },
    expenses: [
      { kind: "sueldos", category: "sueldo", amount: (5200000 / 30) * days, count: 3 },
      { kind: "gasto", category: "servicios", amount: (820000 / 30) * days, count: 2 },
      { kind: "gasto", category: "impuestos", amount: (940000 / 30) * days, count: 1 }
    ],
    stock_adjustments: [],
    wastes: [{ product_id: "x", product_name: "Varios", reason: "vencido", quantity: 1, value: (730000 / 30) * days, count: 1 }],
    carcass: []
  });
  return ownerSummary(data, fixedMonthly, days);
}

export function demoOwnerData(range: DateRange): OwnerData {
  const days = demoDays(range, 1);
  const sales = days.reduce((s, d) => s + d.amount, 0);
  const n = daysBetween(range.from, range.to);
  return {
    summary: demoResult(sales, 2400000, n),
    previous: demoResult(sales * 0.91, 2400000, n),
    days,
    cash: 9450000,
    cheques: 0,
    supplierDebt: 6200000,
    owed: 2870000,
    overdue: { count: 3, total: 412000 },
    productsWithoutCost: 0,
    carcassLossPct: 20.8,
    carcassLossPctBefore: 24,
    costRises: 0,
    supplierOverdue: { count: 0, total: 0 }
  };
}

export function demoManagerData(range: DateRange): ManagerData {
  const days = demoDays(range, 1);
  const sales = days.reduce((s, d) => s + d.amount, 0);
  return { sales, salesBefore: Math.round(sales * 0.91), tickets: Math.round(sales / 9800), days };
}
