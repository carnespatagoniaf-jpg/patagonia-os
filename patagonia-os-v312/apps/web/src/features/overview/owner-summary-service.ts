/**
 * "¿Cómo voy?": junta los datos que ya existen (sin funciones nuevas en la base).
 *   - La cuenta: period_result_report por sucursal (dueño/admin) + costos fijos, sumado si son todas.
 *   - Ventas por día: pos_sales_by_day_account + entregas a cuenta corriente.
 *   - Plata disponible: treasury_balance de las cuentas activas, sin las de cheques (que van aparte).
 *   - Lo que debo a proveedores: supplier_balance. Lo que me deben: customer_balance.
 * El encargado no llega a period_result_report (la base se lo niega): para él solo ventas y ticket.
 */
import { isOverdueDebt } from "@patagonia/domain";
import { listCustomerChargesInRange, listCustomersWithBalance } from "../customers/customers-service";
import { listFixedCosts } from "../profitability/profitability-service";
import { listSupplierBalances } from "../purchases/suppliers-service";
import { getPeriodResult, getSalesActivity, listPosSalesByDay, listSalesByProduct } from "../sale/pos-shift-service";
import { carcassLosses } from "../shifts/period-result";
import { listAllTreasuryAccounts, listTreasuryBalances } from "../shifts/treasury-service";
import { daysBetween, mergePeriodData, ownerSummary, type DateRange, type OwnerSummary } from "./owner-summary";
import { costAlerts } from "./pricing-logic";
import { loadPriceCheck } from "./pricing-service";
import { supplierOverdueSummary } from "./reports-service";

export interface OwnerData {
  summary: OwnerSummary;
  previous: OwnerSummary;
  days: { date: string; amount: number }[];
  cash: number;
  cheques: number;
  supplierDebt: number;
  owed: number;
  overdue: { count: number; total: number };
  productsWithoutCost: number;
  carcassLossPct: number | null;
  carcassLossPctBefore: number | null;
  costRises: number;
  supplierOverdue: { count: number; total: number };
}

async function salesByDay(branchIds: string[], range: DateRange): Promise<{ date: string; amount: number }[]> {
  const parts = await Promise.all(
    branchIds.map((id) =>
      Promise.all([listPosSalesByDay(id, range.from, range.to), listCustomerChargesInRange(id, range.from, range.to).catch(() => [])])
    )
  );
  return parts.flatMap(([pos, charges]) => [...pos.map((p) => ({ date: p.date, amount: p.amount })), ...charges]);
}

export async function loadOwnerData(branchIds: string[], range: DateRange, previous: DateRange, today: string): Promise<OwnerData> {
  const [current, before, fixedCosts, days, balances, accounts, suppliers, customers, productRows, priceRows, supplierOverdue] = await Promise.all([
    Promise.all(branchIds.map((id) => getPeriodResult(id, range.from, range.to))),
    Promise.all(branchIds.map((id) => getPeriodResult(id, previous.from, previous.to))),
    listFixedCosts().catch(() => []),
    salesByDay(branchIds, range),
    listTreasuryBalances(),
    listAllTreasuryAccounts(),
    listSupplierBalances().catch(() => ({} as Record<string, number>)),
    listCustomersWithBalance().catch(() => []),
    Promise.all(branchIds.map((id) => listSalesByProduct(id, range.from, range.to).catch(() => []))),
    // Etapa 2 (290): si la base todavía no la tiene, no se avisa y listo.
    loadPriceCheck().catch(() => []),
    supplierOverdueSummary(today).catch(() => ({ count: 0, total: 0 }))
  ]);

  const branchSet = new Set(branchIds);
  const fixedMonthly = fixedCosts.filter((f) => branchSet.has(f.branchId)).reduce((sum, f) => sum + f.monthlyAmount, 0);
  const cur = mergePeriodData(current);
  const prev = mergePeriodData(before);

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  let cash = 0;
  let cheques = 0;
  for (const b of balances) {
    const a = accountById.get(b.accountId);
    if (!a || !a.active) continue;
    if (a.chequeRole === "portfolio") cheques += b.balance;
    else if (!a.chequeRole) cash += b.balance;
  }

  const myCustomers = customers.filter((c) => branchSet.has(c.branchId) && c.balance > 0);
  const overdueList = myCustomers.filter((c) => isOverdueDebt(c, today));
  const withoutCost = new Set(productRows.flat().filter((p) => p.productId && p.missingCostLines > 0).map((p) => p.productId));

  return {
    summary: ownerSummary(cur, fixedMonthly, daysBetween(range.from, range.to)),
    previous: ownerSummary(prev, fixedMonthly, daysBetween(previous.from, previous.to)),
    days,
    cash: Math.round(cash),
    cheques: Math.round(cheques),
    supplierDebt: Math.round(Object.values(suppliers).filter((v) => v > 0).reduce((s, v) => s + v, 0)),
    owed: Math.round(myCustomers.reduce((s, c) => s + c.balance, 0)),
    overdue: { count: overdueList.length, total: Math.round(overdueList.reduce((s, c) => s + c.balance, 0)) },
    productsWithoutCost: withoutCost.size,
    carcassLossPct: carcassLosses(cur.carcass).lossPct,
    carcassLossPctBefore: carcassLosses(prev.carcass).lossPct,
    costRises: costAlerts(priceRows).length,
    supplierOverdue
  };
}

export interface ManagerData {
  sales: number;
  salesBefore: number;
  tickets: number;
  days: { date: string; amount: number }[];
}

/** Encargado: solo lo vendido en su local y la cantidad de ventas, nada de costos. */
export async function loadManagerData(branchId: string, range: DateRange, previous: DateRange): Promise<ManagerData> {
  const [days, before, activity] = await Promise.all([
    salesByDay([branchId], range),
    salesByDay([branchId], previous),
    getSalesActivity(branchId, range.from, range.to).catch(() => ({ cashiers: [], hours: [] }))
  ]);
  const sum = (list: { amount: number }[]) => Math.round(list.reduce((s, d) => s + d.amount, 0));
  return {
    sales: sum(days),
    salesBefore: sum(before),
    tickets: activity.cashiers.reduce((s, c) => s + c.sales, 0),
    days
  };
}
