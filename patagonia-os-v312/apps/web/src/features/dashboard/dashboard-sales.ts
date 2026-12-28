/**
 * Diferenciación de ventas en Inicio (carnicerías):
 * - Vendido = Mostrador + Turnos + ventas a cuenta corriente (sin cobros de deudas anteriores).
 * - Cobrado = Mostrador + Turnos + cobros de cuenta corriente.
 * - Medios de pago: usa la misma clasificación PAYMENT_GROUPS de Reportes (reports-logic.ts);
 *   "A cuenta corriente" va aparte porque todavía no ingresó dinero.
 * - Si un día tiene movimientos tanto en Mostrador como en Turnos, ambos orígenes se mantienen
 *   visibles sin deduplicación automática (shift_sales no tiene vínculo con pos_sales).
 *
 * Lógica pura, sin imports de Supabase, testeada en dashboard-sales.test.ts.
 */
import type { PaymentMethod } from "@patagonia/domain";
import { PAYMENT_GROUPS } from "../overview/reports-logic";

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface AccountAmountEntry {
  date: string;
  accountId: string;
  amount: number;
}

export interface DateAmountEntry {
  date: string;
  amount: number;
}

export interface DashboardAccountRef {
  id: string;
  paymentMethod?: PaymentMethod;
}

export interface PaymentBreakdownItem {
  label: string;
  amount: number;
}

export interface SalesBreakdown {
  /** Ventas de Mostrador (netas de devoluciones del día). */
  mostrador: number;
  /** Ventas cargadas manualmente en Turnos. */
  turnos: number;
  /** Ventas cargadas a cuenta corriente (sin cobrar aún). */
  onAccount: number;
  /** Vendido total = mostrador + turnos + onAccount. */
  soldTotal: number;
  /** Ventas cobradas en el día = mostrador + turnos. */
  soldPaidTotal: number;
  /** Desglose por medio de pago de las ventas cobradas en el día (cierra con soldPaidTotal). */
  soldByMethod: PaymentBreakdownItem[];
  /** Cobros de clientes por deudas de cuenta corriente (no se suman a Vendido). */
  debtPayments: number;
  /** Cobrado total = mostrador + turnos + debtPayments. */
  collectedTotal: number;
  /** Desglose por medio de pago de todo lo cobrado en el día (cierra con collectedTotal). */
  collectedByMethod: PaymentBreakdownItem[];
  /** Verdadero si hubo operaciones tanto en Mostrador como en Turnos (sin cruce automático). */
  hasBothMostradorAndTurnos: boolean;
}

export interface DaySalesSummary extends SalesBreakdown {
  date: string;
}

export interface DashboardSalesInput {
  dates: string[];
  mostradorSales: AccountAmountEntry[];
  shiftSales: AccountAmountEntry[];
  customerCharges: DateAmountEntry[];
  customerPayments: AccountAmountEntry[];
  accounts: DashboardAccountRef[];
}

export interface DashboardSalesSummary {
  days: DaySalesSummary[];
  today: DaySalesSummary;
  period: SalesBreakdown;
}

/** Clasifica una cuenta usando exactamente la misma tabla que Reportes (PAYMENT_GROUPS). */
export function classifyAccountPaymentMethod(
  accountId: string,
  methodByAccount: Map<string, PaymentMethod | "other">
): string {
  return PAYMENT_GROUPS[methodByAccount.get(accountId) ?? "other"] ?? "Otros";
}

function groupByPaymentMethod(
  entries: { accountId: string; amount: number }[],
  methodByAccount: Map<string, PaymentMethod | "other">
): PaymentBreakdownItem[] {
  const byLabel = new Map<string, number>();
  for (const entry of entries) {
    if (!entry.amount) continue;
    const label = classifyAccountPaymentMethod(entry.accountId, methodByAccount);
    byLabel.set(label, (byLabel.get(label) ?? 0) + entry.amount);
  }
  return [...byLabel.entries()]
    .map(([label, amount]) => ({ label, amount: round2(amount) }))
    .filter((item) => item.amount !== 0)
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount) || a.label.localeCompare(b.label, "es"));
}

function buildBreakdown(
  mostradorEntries: { accountId: string; amount: number }[],
  shiftEntries: { accountId: string; amount: number }[],
  chargeEntries: { amount: number }[],
  paymentEntries: { accountId: string; amount: number }[],
  methodByAccount: Map<string, PaymentMethod | "other">
): SalesBreakdown {
  const mostrador = round2(mostradorEntries.reduce((sum, e) => sum + e.amount, 0));
  const turnos = round2(shiftEntries.reduce((sum, e) => sum + e.amount, 0));
  const onAccount = round2(chargeEntries.reduce((sum, e) => sum + e.amount, 0));
  const debtPayments = round2(paymentEntries.reduce((sum, e) => sum + e.amount, 0));

  const soldPaidEntries = [...mostradorEntries, ...shiftEntries];
  const soldPaidTotal = round2(mostrador + turnos);
  const soldTotal = round2(soldPaidTotal + onAccount);
  const collectedTotal = round2(soldPaidTotal + debtPayments);

  return {
    mostrador,
    turnos,
    onAccount,
    soldTotal,
    soldPaidTotal,
    soldByMethod: groupByPaymentMethod(soldPaidEntries, methodByAccount),
    debtPayments,
    collectedTotal,
    collectedByMethod: groupByPaymentMethod([...soldPaidEntries, ...paymentEntries], methodByAccount),
    hasBothMostradorAndTurnos: mostradorEntries.some((e) => e.amount !== 0) && shiftEntries.some((e) => e.amount !== 0)
  };
}

export function buildDashboardSales(input: DashboardSalesInput): DashboardSalesSummary {
  const methodByAccount = new Map<string, PaymentMethod | "other">(
    input.accounts.map((a) => [a.id, a.paymentMethod ?? "other"])
  );

  const mostradorByDate = new Map<string, AccountAmountEntry[]>();
  for (const entry of input.mostradorSales) {
    const list = mostradorByDate.get(entry.date);
    if (list) list.push(entry);
    else mostradorByDate.set(entry.date, [entry]);
  }

  const shiftsByDate = new Map<string, AccountAmountEntry[]>();
  for (const entry of input.shiftSales) {
    const list = shiftsByDate.get(entry.date);
    if (list) list.push(entry);
    else shiftsByDate.set(entry.date, [entry]);
  }

  const chargesByDate = new Map<string, DateAmountEntry[]>();
  for (const entry of input.customerCharges) {
    const list = chargesByDate.get(entry.date);
    if (list) list.push(entry);
    else chargesByDate.set(entry.date, [entry]);
  }

  const paymentsByDate = new Map<string, AccountAmountEntry[]>();
  for (const entry of input.customerPayments) {
    const list = paymentsByDate.get(entry.date);
    if (list) list.push(entry);
    else paymentsByDate.set(entry.date, [entry]);
  }

  const dateSet = new Set(input.dates);
  const days: DaySalesSummary[] = input.dates.map((date) => ({
    date,
    ...buildBreakdown(
      mostradorByDate.get(date) ?? [],
      shiftsByDate.get(date) ?? [],
      chargesByDate.get(date) ?? [],
      paymentsByDate.get(date) ?? [],
      methodByAccount
    )
  }));

  const period = buildBreakdown(
    input.mostradorSales.filter((e) => dateSet.has(e.date)),
    input.shiftSales.filter((e) => dateSet.has(e.date)),
    input.customerCharges.filter((e) => dateSet.has(e.date)),
    input.customerPayments.filter((e) => dateSet.has(e.date)),
    methodByAccount
  );

  const emptyDay: DaySalesSummary = {
    date: "",
    mostrador: 0,
    turnos: 0,
    onAccount: 0,
    soldTotal: 0,
    soldPaidTotal: 0,
    soldByMethod: [],
    debtPayments: 0,
    collectedTotal: 0,
    collectedByMethod: [],
    hasBothMostradorAndTurnos: false
  };

  return {
    days,
    today: days[days.length - 1] ?? emptyDay,
    period
  };
}
