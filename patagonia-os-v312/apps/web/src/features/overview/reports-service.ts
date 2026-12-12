/**
 * Reportes y Rentabilidad nuevos (2026-12): juntan datos con funciones que ya existían, sin funciones nuevas
 * en la base. Con varias sucursales se pide cada una y se suma acá.
 */
import { isOverdueDebt, type FixedCost } from "@patagonia/domain";
import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { listCustomerChargesInRange, listCustomersWithBalance } from "../customers/customers-service";
import { getStockTotalNearDate, listFixedCosts } from "../profitability/profitability-service";
import { listSupplierBalances, listSuppliers } from "../purchases/suppliers-service";
import { getPeriodResult, getSalesActivity, listPosSalesByDay } from "../sale/pos-shift-service";
import { carcassLosses, computePeriodResult, type PeriodResult } from "../shifts/period-result";
import type { ProductSalesRow } from "../shifts/sales-by-category";
import type { HourActivity } from "../shifts/sales-activity";
import { listAllTreasuryAccounts } from "../shifts/treasury-service";
import { addDaysIso } from "../shifts/format";
import { mergePeriodData, type DateRange } from "./owner-summary";
import { supplierDue, type SupplierDue, type SupplierPurchase } from "./pricing-logic";
import { mergeHours, paymentMix, type BranchRow } from "./reports-logic";

/** Ventas por producto de una sucursal o de todas (null). El costo llega solo para dueño/admin (288). */
export async function salesByProduct(branchId: string | null, range: DateRange): Promise<ProductSalesRow[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc("sales_by_product", {
    p_branch_id: branchId,
    p_from: new Date(`${range.from}T00:00:00`).toISOString(),
    p_to: new Date(`${range.to}T23:59:59.999`).toISOString()
  });
  if (error) throw toError(error);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    productId: (r.product_id as string | null) ?? null,
    productName: String(r.product_name ?? ""),
    productCode: (r.product_code as string | null) ?? null,
    unit: (r.unit as string | null) ?? null,
    categoryId: (r.category_id as string | null) ?? null,
    categoryName: (r.category_name as string | null) ?? null,
    quantity: Number(r.quantity ?? 0),
    amount: Number(r.amount ?? 0),
    lines: Number(r.lines ?? 0),
    cost: Number(r.cost ?? 0),
    estimatedCostLines: Number(r.estimated_cost_lines ?? 0),
    missingCostLines: Number(r.missing_cost_lines ?? 0)
  })) as ProductSalesRow[];
}

export interface WhenData {
  hours: HourActivity[];
  tickets: number;
  posTotal: number;
  payments: { label: string; amount: number; pct: number }[];
}

export async function loadWhen(branchIds: string[], range: DateRange): Promise<WhenData> {
  const [activity, byDay, charges, accounts] = await Promise.all([
    Promise.all(branchIds.map((id) => getSalesActivity(id, range.from, range.to).catch(() => ({ cashiers: [], hours: [] })))),
    Promise.all(branchIds.map((id) => listPosSalesByDay(id, range.from, range.to))),
    Promise.all(branchIds.map((id) => listCustomerChargesInRange(id, range.from, range.to).catch(() => []))),
    listAllTreasuryAccounts()
  ]);
  const entries = byDay.flat();
  return {
    hours: mergeHours(activity.map((a) => a.hours)),
    tickets: activity.flatMap((a) => a.cashiers).reduce((s, c) => s + c.sales, 0),
    posTotal: entries.reduce((s, e) => s + e.amount, 0),
    payments: paymentMix(entries, accounts, charges.flat().reduce((s, c) => s + c.amount, 0))
  };
}

export interface ControlData {
  now: PeriodResult;
  before: PeriodResult;
  carcassPct: number | null;
  carcassPctBefore: number | null;
  carcassValue: number;
  adjustments: ReturnType<typeof mergePeriodData>["stockAdjustments"];
  wastes: ReturnType<typeof mergePeriodData>["wastes"];
  /** termDays null = sin plazo cargado (due null). */
  suppliers: { id: string; name: string; amount: number; lastPurchase: string | null; termDays: number | null; due: SupplierDue | null; purchases: SupplierPurchase[] }[];
  overdue: { name: string; amount: number; daysLate: number }[];
}

const daysSince = (iso: string, today: string) => Math.floor((new Date(`${today}T00:00:00`).getTime() - new Date(`${iso}T00:00:00`).getTime()) / 86400000);

export async function loadControl(branchIds: string[], range: DateRange, previous: DateRange, today: string): Promise<ControlData> {
  const [cur, prev, balances, suppliers, purchases, terms, customers] = await Promise.all([
    Promise.all(branchIds.map((id) => getPeriodResult(id, range.from, range.to))),
    Promise.all(branchIds.map((id) => getPeriodResult(id, previous.from, previous.to))),
    listSupplierBalances().catch(() => ({} as Record<string, number>)),
    listSuppliers(true).catch(() => []),
    purchasesBySupplier(),
    supplierTerms(),
    listCustomersWithBalance().catch(() => [])
  ]);
  const now = mergePeriodData(cur);
  const before = mergePeriodData(prev);
  const carcass = carcassLosses(now.carcass);
  const names = new Map(suppliers.map((s) => [s.id, s.name]));
  const branchSet = new Set(branchIds);
  return {
    now: computePeriodResult(now),
    before: computePeriodResult(before),
    carcassPct: carcass.lossPct,
    carcassPctBefore: carcassLosses(before.carcass).lossPct,
    carcassValue: carcass.lossValue,
    adjustments: now.stockAdjustments.filter((a) => a.lostValue > 0 || a.foundValue > 0).sort((a, b) => b.lostValue - a.lostValue),
    wastes: now.wastes,
    suppliers: Object.entries(balances)
      .filter(([, v]) => v > 0.5)
      .map(([id, amount]) => {
        const list = purchases.get(id) ?? [];
        const termDays = terms.get(id) ?? null;
        return {
          id,
          name: names.get(id) ?? "Proveedor",
          amount: Math.round(amount),
          lastPurchase: list[0]?.date ?? null,
          termDays,
          due: termDays === null ? null : supplierDue(amount, list, termDays, today),
          purchases: list
        };
      })
      // Primero lo vencido, después lo que vence pronto, después el resto por monto.
      .sort((a, b) => (b.due?.overdue ?? 0) - (a.due?.overdue ?? 0) || (b.due?.dueSoon ?? 0) - (a.due?.dueSoon ?? 0) || b.amount - a.amount),
    overdue: customers
      .filter((c) => branchSet.has(c.branchId) && isOverdueDebt(c, today))
      .map((c) => ({ name: c.name, amount: Math.round(c.balance), daysLate: daysSince(c.lastActivityDate as string, today) - (c.paymentTermDays ?? 0) }))
      .sort((a, b) => b.daysLate - a.daysLate || b.amount - a.amount)
  };
}

/** Para "¿Cómo voy?": cuántos proveedores tienen algo vencido según su plazo, y cuánto. */
export async function supplierOverdueSummary(today: string): Promise<{ count: number; total: number }> {
  const [balances, purchases, terms] = await Promise.all([listSupplierBalances(), purchasesBySupplier(), supplierTerms()]);
  let count = 0;
  let total = 0;
  for (const [id, days] of terms) {
    const balance = balances[id] ?? 0;
    if (balance <= 0.5) continue;
    const due = supplierDue(balance, purchases.get(id) ?? [], days, today);
    if (due.overdue > 0) {
      count += 1;
      total += due.overdue;
    }
  }
  return { count, total: Math.round(total) };
}

/** Compras activas del último año por proveedor, de la más nueva a la más vieja. */
async function purchasesBySupplier(): Promise<Map<string, SupplierPurchase[]>> {
  const out = new Map<string, SupplierPurchase[]>();
  if (!supabase) return out;
  const since = addDaysIso(new Date().toISOString().slice(0, 10), -365);
  const { data, error } = await supabase
    .from("purchases")
    .select("supplier_id,purchase_date,total")
    .eq("status", "active")
    .gte("purchase_date", since)
    .order("purchase_date", { ascending: false })
    .limit(5000);
  if (error) return out;
  for (const r of (data ?? []) as { supplier_id: string; purchase_date: string; total: number }[]) {
    const list = out.get(r.supplier_id) ?? [];
    list.push({ date: r.purchase_date, total: Number(r.total) });
    out.set(r.supplier_id, list);
  }
  return out;
}

/** Plazo de pago de cada proveedor que lo tiene cargado (290). */
async function supplierTerms(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!supabase) return out;
  const { data, error } = await supabase.from("suppliers").select("id,payment_term_days").not("payment_term_days", "is", null);
  if (error) return out;
  for (const r of (data ?? []) as { id: string; payment_term_days: number }[]) out.set(r.id, r.payment_term_days);
  return out;
}

export async function loadBranches(branches: { id: string; name: string }[], range: DateRange, previous: DateRange): Promise<BranchRow[]> {
  return Promise.all(
    branches.map(async (b) => {
      const [cur, prev] = await Promise.all([getPeriodResult(b.id, range.from, range.to), getPeriodResult(b.id, previous.from, previous.to)]);
      const r = computePeriodResult(cur);
      const p = computePeriodResult(prev);
      const losses = r.stockLoss + r.wasteLoss;
      return {
        id: b.id,
        name: b.name,
        sales: r.sales,
        salesBefore: p.sales,
        grossPct: r.grossPct,
        ticket: cur.sales.mostradorSales > 0 ? Math.round(cur.sales.mostradorTotal / cur.sales.mostradorSales) : null,
        lossPct: r.sales > 0 ? Math.round((losses / r.sales) * 1000) / 10 : null
      };
    })
  );
}

export interface ProfitData {
  result: PeriodResult;
  fixed: FixedCost[];
}

export async function loadProfit(branchIds: string[], range: DateRange): Promise<ProfitData> {
  const [results, fixed] = await Promise.all([Promise.all(branchIds.map((id) => getPeriodResult(id, range.from, range.to))), listFixedCosts().catch(() => [])]);
  const set = new Set(branchIds);
  return { result: computePeriodResult(mergePeriodData(results)), fixed: fixed.filter((f) => set.has(f.branchId)) };
}

export interface WeekPurchase {
  date: string;
  supplier: string;
  invoice: string | null;
  total: number;
}

export interface WeekData {
  days: { date: string; amount: number }[];
  purchases: WeekPurchase[];
  result: PeriodResult;
  fixedMonthly: number;
  stockStart: { date: string; total: number } | null;
  stockEnd: { date: string; total: number } | null;
}

/** Cierre de una semana (lunes a domingo) de UNA sucursal: los conteos de stock son por sucursal. */
export async function loadWeek(branchId: string, monday: string): Promise<WeekData> {
  const sunday = addDaysIso(monday, 6);
  const [pos, charges, purchases, period, fixed, start, end] = await Promise.all([
    listPosSalesByDay(branchId, monday, sunday),
    listCustomerChargesInRange(branchId, monday, sunday).catch(() => []),
    weekPurchases(branchId, monday, sunday),
    getPeriodResult(branchId, monday, sunday),
    listFixedCosts().catch(() => []),
    getStockTotalNearDate(branchId, monday).catch(() => null),
    getStockTotalNearDate(branchId, sunday).catch(() => null)
  ]);
  return {
    days: [...pos.map((p) => ({ date: p.date, amount: p.amount })), ...charges],
    purchases,
    result: computePeriodResult(period),
    fixedMonthly: fixed.filter((f) => f.branchId === branchId).reduce((s, f) => s + f.monthlyAmount, 0),
    // El del lunes es el último conteo hasta el lunes; el del domingo solo si se contó después del lunes.
    stockStart: start,
    stockEnd: end && start && end.date > start.date ? end : end && !start ? end : null
  };
}

async function weekPurchases(branchId: string, from: string, to: string): Promise<WeekPurchase[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("purchases")
    .select("purchase_date,total,invoice_number,suppliers(name)")
    .eq("branch_id", branchId)
    .eq("status", "active")
    .gte("purchase_date", from)
    .lte("purchase_date", to)
    .order("purchase_date");
  if (error) throw toError(error);
  return ((data ?? []) as unknown as { purchase_date: string; total: number; invoice_number: string | null; suppliers: { name: string } | null }[]).map((r) => ({
    date: r.purchase_date,
    supplier: r.suppliers?.name ?? "Proveedor",
    invoice: r.invoice_number,
    total: Number(r.total)
  }));
}
