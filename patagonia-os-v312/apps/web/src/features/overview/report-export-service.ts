/** Reportes → Descargar: junta los datos de todas las pestañas con las mismas funciones que usan en pantalla. */
import { getCompanyName } from "../products/products-service";
import { daysBetween, type DateRange } from "./owner-summary";
import { costAlerts, priceRows } from "./pricing-logic";
import { loadPriceCheck, loadTargets } from "./pricing-service";
import { productProfits, waterfall } from "./reports-logic";
import { loadBranches, loadControl, loadProfit, loadWhen, salesByProduct } from "./reports-service";
import type { ReportExportInput } from "./report-export";

export interface ReportExportArgs {
  companyId: string | undefined;
  branchIds: string[];
  branches: { id: string; name: string }[];
  range: DateRange;
  previous: DateRange;
  today: string;
  periodLabel: string;
}

export async function loadReportExport(a: ReportExportArgs): Promise<ReportExportInput> {
  const all = a.branchIds.length > 1;
  const [business, sales, when, control, profit, branches, check, targets] = await Promise.all([
    getCompanyName(a.companyId).catch(() => ""),
    salesByProduct(all ? null : a.branchIds[0] ?? null, a.range),
    loadWhen(a.branchIds, a.range),
    loadControl(a.branchIds, a.range, a.previous, a.today),
    loadProfit(a.branchIds, a.range),
    all && a.branches.length > 1 ? loadBranches(a.branches, a.range, a.previous) : Promise.resolve(null),
    loadPriceCheck().catch(() => []),
    loadTargets().catch(() => [])
  ]);
  // Costos fijos: la parte de los días del período, igual que en Rentabilidad.
  const days = daysBetween(a.range.from, a.range.to);
  const fixed = profit.fixed.map((x) => ({ name: x.name, amount: Math.round((x.monthlyAmount / 30) * days) }));
  return {
    business,
    periodLabel: a.periodLabel,
    from: a.range.from,
    to: a.range.to,
    where: all ? "Todas las sucursales" : a.branches.find((b) => b.id === a.branchIds[0])?.name ?? "Sucursal",
    generatedAt: a.today,
    account: waterfall(profit.result, fixed),
    products: productProfits(sales),
    when,
    control,
    branches,
    prices: targets.length > 0 ? priceRows(check, targets) : [],
    costAlerts: costAlerts(check)
  };
}
