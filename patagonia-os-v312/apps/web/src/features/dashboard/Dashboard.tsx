import { formatQuantity } from "../../lib/quantity-format";
import { useEffect, useMemo, useState } from "react";
import type { Product } from "@patagonia/domain";
import { isOverdueDebt } from "@patagonia/domain";
import { AlertTriangle, Boxes, CircleDollarSign, ReceiptText, TrendingUp, Wallet } from "lucide-react";
import { demoProducts } from "../../lib/demo-data";
import { isSupabaseConfigured } from "../../lib/supabase";
import { can, canAccessPage, type Page } from "../auth/permissions";
import { OnboardingCard } from "../onboarding/OnboardingCard";
import { OwnerToday } from "./OwnerToday";
import { buildDashboardSales, type AccountAmountEntry, type DateAmountEntry, type DaySalesSummary, type PaymentBreakdownItem, type SalesBreakdown } from "./dashboard-sales";
import { useAuth } from "../auth/AuthProvider";
import { useActiveBranch } from "../branches/BranchProvider";
import { listCustomerChargesInRange, listCustomerPaymentsInRange, listCustomersWithBalance } from "../customers/customers-service";
import { listProductsForBranch } from "../inventory/inventory-service";
import { getReconReminders, getTransferAlerts, type ReconReminder } from "../reconciliation/reconciliation-service";
import { chequeAlerts, type ChequeAlerts } from "../cheques/cheque-logic";
import { getTaxCalendarInputs } from "../accounting/accounting-service";
import { daysLeftLabel, dueDateLabel, upcomingDues, type DueItem } from "../accounting/tax-calendar";
import { listOpenCheques } from "../cheques/cheques-service";
import { listPosSalesByDay, listSalesByProduct } from "../sale/pos-shift-service";
import { addDaysIso, formatMoney, todayIso } from "../shifts/format";
import { stockValueReport } from "../shifts/stock-value";
import { useShifts } from "../shifts/useShifts";
import { useTreasury } from "../shifts/useTreasury";

interface RawDashboardSales {
  dates: string[];
  mostradorSales: AccountAmountEntry[];
  shiftSales: AccountAmountEntry[];
  customerCharges: DateAmountEntry[];
  customerPayments: AccountAmountEntry[];
}

function lastSevenDays(today: string): string[] {
  const dates: string[] = [];
  for (let i = 6; i >= 0; i--) dates.push(addDaysIso(today, -i));
  return dates;
}

/** Saludo según la hora de Argentina (antes decía "Buenos días" a cualquier hora). */
function greeting(now = new Date()): string {
  const hour = Number(new Intl.DateTimeFormat("es-AR", { hour: "numeric", hourCycle: "h23", timeZone: "America/Argentina/Buenos_Aires" }).format(now));
  if (hour >= 5 && hour < 13) return "Buenos días";
  if (hour >= 13 && hour < 20) return "Buenas tardes";
  return "Buenas noches";
}

export function Dashboard({ onNavigate }: { onNavigate?: (page: Page) => void } = {}) {
  const { profile } = useAuth();
  const { branchId } = useActiveBranch();
  const { balances, allAccounts } = useTreasury();
  const { loadRange } = useShifts();
  const canCustomers = can(profile, "customers.manage");

  const [products, setProducts] = useState<Product[]>(isSupabaseConfigured ? [] : demoProducts);
  const [rawSales, setRawSales] = useState<RawDashboardSales>(() => ({
    dates: lastSevenDays(todayIso()),
    mostradorSales: [],
    shiftSales: [],
    customerCharges: [],
    customerPayments: []
  }));
  /** Ganancia del mes en curso: vendido en Mostrador − costo de lo vendido (antes: solo el último período cerrado en Rentabilidad, y mostraba una raya). */
  const [grossProfit, setGrossProfit] = useState<{ profit: number; sales: number } | null>(null);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [overdueCustomers, setOverdueCustomers] = useState<{ name: string; balance: number }[]>([]);
  const [transferAlerts, setTransferAlerts] = useState<{ count: number; total: number; oldest: string } | null>(null);
  const [statementReminders, setStatementReminders] = useState<ReconReminder[]>([]);
  const [chequeWarnings, setChequeWarnings] = useState<ChequeAlerts | null>(null);

  useEffect(() => {
    if (!isSupabaseConfigured || !branchId) return;

    let cancelled = false;
    setLoading(true);
    const today = todayIso();
    const weekAgo = addDaysIso(today, -6);
    const dates = lastSevenDays(today);

    Promise.all([
      listProductsForBranch(branchId),
      loadRange(weekAgo, today),
      can(profile, "treasury.manage") ? listSalesByProduct(branchId, `${today.slice(0, 7)}-01`, today).catch(() => null) : Promise.resolve(null),
      listPosSalesByDay(branchId, weekAgo, today),
      canCustomers ? listCustomerChargesInRange(branchId, weekAgo, today) : Promise.resolve([]),
      canCustomers ? listCustomerPaymentsInRange(branchId, weekAgo, today) : Promise.resolve([]),
      canCustomers ? listCustomersWithBalance() : Promise.resolve([])
    ])
      .then(([productList, shiftRows, monthRows, mostradorSales, customerCharges, customerPayments, customers]) => {
        if (cancelled) return;
        setProducts(productList);
        setOverdueCustomers(
          customers.filter((c) => isOverdueDebt(c, today)).map((c) => ({ name: c.name, balance: c.balance }))
        );

        const shiftSales: AccountAmountEntry[] = [];
        for (const row of shiftRows) {
          for (const sale of row.sales) {
            shiftSales.push({ date: row.shift.shiftDate, accountId: sale.accountId, amount: sale.amount });
          }
        }

        setRawSales({
          dates,
          mostradorSales,
          shiftSales,
          customerCharges,
          customerPayments
        });
        if (monthRows) {
          const sales = monthRows.reduce((sum, r) => sum + r.amount, 0);
          const cost = monthRows.reduce((sum, r) => sum + r.cost, 0);
          setGrossProfit({ profit: sales - cost, sales });
        } else {
          setGrossProfit(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [branchId, canCustomers, loadRange, profile]);

  const salesSummary = useMemo(
    () => buildDashboardSales({ ...rawSales, accounts: allAccounts }),
    [rawSales, allAccounts]
  );
  const todaySales = salesSummary.today;

  // Conciliación (plan Full): cobros por transferencia/QR que no llegaron al banco.
  useEffect(() => {
    if (!isSupabaseConfigured || !canAccessPage(profile, "reconciliation")) return;
    let cancelled = false;
    getTransferAlerts(null)
      .then((list) => {
        if (cancelled || list.length === 0) return;
        setTransferAlerts({ count: list.length, total: list.reduce((s, a) => s + a.amount, 0), oldest: list[0].date });
      })
      .catch(() => undefined);
    getReconReminders()
      .then((list) => {
        if (!cancelled) setStatementReminders(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [profile]);

  // Cheques (plan Full): qué depositar, qué vence y cuánto te debitan esta semana.
  useEffect(() => {
    if (!isSupabaseConfigured || !canAccessPage(profile, "cheques")) return;
    let cancelled = false;
    listOpenCheques()
      .then((list) => {
        if (!cancelled) setChequeWarnings(chequeAlerts(list, todayIso()));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [profile]);

  // Vencimientos de impuestos de los próximos 7 días (Contable, plan Full; migración 156).
  const [taxDues, setTaxDues] = useState<DueItem[]>([]);
  useEffect(() => {
    if (!isSupabaseConfigured || !canAccessPage(profile, "accounting") || profile?.role === "accountant") return;
    let cancelled = false;
    getTaxCalendarInputs()
      .then((inputs) => {
        if (cancelled) return;
        const today = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
        const { items } = upcomingDues({
          today,
          cuit: inputs.cuit,
          taxCondition: inputs.taxCondition,
          obligations: inputs.settings?.obligations ?? null,
          official: inputs.official,
          reminders: inputs.reminders,
          iibbDueDay: inputs.settings?.dueDay ?? null,
          horizonDays: 7
        });
        setTaxDues(items);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [profile]);

  const chequeRows = chequeWarnings
    ? [
        chequeWarnings.expiring.count > 0 && {
          key: "expiring",
          title: `${chequeWarnings.expiring.count} ${chequeWarnings.expiring.count === 1 ? "cheque está" : "cheques están"} por vencer`,
          detail: `Suman ${formatMoney(chequeWarnings.expiring.total)} · un cheque se deposita hasta 30 días después de su fecha · Finanzas → Bancos → Cheques`
        },
        chequeWarnings.toDeposit.count > chequeWarnings.expiring.count && {
          key: "deposit",
          title: `${chequeWarnings.toDeposit.count} ${chequeWarnings.toDeposit.count === 1 ? "cheque para depositar" : "cheques para depositar"} esta semana`,
          detail: `Suman ${formatMoney(chequeWarnings.toDeposit.total)} · Finanzas → Bancos → Cheques`
        },
        chequeWarnings.toDebit.count > 0 && {
          key: "debit",
          title: `Te debitan ${formatMoney(chequeWarnings.toDebit.total)} en cheques propios`,
          detail: `${chequeWarnings.toDebit.count} ${chequeWarnings.toDebit.count === 1 ? "cheque" : "cheques"} en los próximos 7 días · tené la plata en el banco`
        }
      ].filter((r): r is { key: string; title: string; detail: string } => Boolean(r))
    : [];

  const cashOnHand = balances.reduce((sum, balance) => sum + balance.balance, 0);
  // La MISMA cuenta que Reportes → Stock valorizado (una sola función: antes eran dos cuentas distintas y daban
  // distinto; real M2 26/10, los huevos se sumaban 4 veces por las presentaciones).
  const stockValue = stockValueReport(products, []).costValue;
  // Solo lo que de verdad hay que mirar: productos con un mínimo cargado que llegaron a él, o en negativo.
  // Sin mínimo y en 0 no avisa (un negocio nuevo veía una alerta por cada producto; real M2 Alimentos, 24/10).
  // Las presentaciones usan el stock del principal: no se repite la alerta (real M2: los huevos aparecían 4 veces).
  const ownStock = products.filter((p) => !p.stockSourceId);
  const negativeAlerts = ownStock.filter((p) => p.stock < 0);
  const minimumAlerts = ownStock.filter((p) => p.stock >= 0 && p.minStock > 0 && p.stock <= p.minStock);
  const alerts = [...negativeAlerts, ...minimumAlerts];
  const firstName = profile?.full_name?.split(" ")[0] ?? "Usuario";

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">RESUMEN DE OPERACIÓN</p>
          <h1>{greeting()}, {firstName}</h1>
          <p className="muted">
            {isSupabaseConfigured ? (loading ? "Cargando datos…" : "Datos en vivo de tu empresa.") : "Datos de demostración hasta conectar Supabase."}
          </p>
        </div>
        <span className="status-pill">V3.1 · {isSupabaseConfigured ? "En vivo" : "Desarrollo"}</span>
      </header>

      {isSupabaseConfigured && profile?.company_id && (profile.role === "owner" || profile.role === "admin") && <OnboardingCard onNavigate={onNavigate} usesPos={can(profile, "pos.sell")} companyId={profile.company_id} />}

      {isSupabaseConfigured && (profile?.role === "owner" || profile?.role === "admin") && <OwnerToday />}

      <section className="kpi-grid">
        <Kpi
          title="Vendido hoy"
          value={formatMoney(todaySales.soldTotal)}
          detail={<SoldBreakdownDetail breakdown={todaySales} showCustomerAccount={canCustomers} emptyText="Sin ventas registradas hoy" />}
          icon={<CircleDollarSign />}
        />
        <Kpi
          title="Cobrado hoy"
          value={formatMoney(todaySales.collectedTotal)}
          detail={<CollectedBreakdownDetail breakdown={todaySales} showCustomerAccount={canCustomers} emptyText="Sin cobros registrados hoy" />}
          icon={<Wallet />}
        />
        <Kpi
          title="Ganancia del mes"
          value={grossProfit !== null ? formatMoney(grossProfit.profit) : "—"}
          detail={
            grossProfit === null
              ? "Solo la ve el dueño o un administrador"
              : grossProfit.sales > 0
                ? `Vendido ${formatMoney(grossProfit.sales)} − lo que costó · ${Math.round((grossProfit.profit / grossProfit.sales) * 100)}% de lo vendido`
                : "Todavía no hay ventas este mes"
          }
          icon={<TrendingUp />}
        />
        {can(profile, "treasury.manage") && (
          <>
            <Kpi title="Caja actual" value={formatMoney(cashOnHand)} detail={`${balances.length} cuentas`} icon={<ReceiptText />} />
            <Kpi title="Stock valorizado" value={formatMoney(stockValue)} detail={`${alerts.length} alertas`} icon={<Boxes />} />
          </>
        )}
      </section>

      <section className="content-grid">
        <div className="panel">
          <div className="panel-title">
            <h2>Ventas</h2>
            <span className="muted">
              {canCustomers
                ? "Últimos 7 días · Vendido por origen y medio de pago (cobros de cuenta corriente aparte)"
                : "Últimos 7 días · Mostrador y Turnos por origen y medio de pago"}
            </span>
          </div>
          {salesSummary.days.some((d) => d.soldTotal !== 0 || d.collectedTotal !== 0 || d.mostrador !== 0 || d.turnos !== 0 || d.onAccount !== 0 || d.debtPayments !== 0) ? (
            <SalesTrendChart days={salesSummary.days} period={salesSummary.period} showCustomerAccount={canCustomers} />
          ) : (
            <div className="empty-chart">
              <TrendingUp size={42} />
              <strong>Sin ventas en los últimos 7 días</strong>
              <span>{isSupabaseConfigured ? "Cargá ventas desde Mostrador" : "Supabase pendiente de conexión"}</span>
            </div>
          )}
        </div>

        <div className="panel">
          <div className="panel-title">
            <h2>Alertas</h2>
            <AlertTriangle size={20} />
          </div>
          {alerts.length === 0 && overdueCustomers.length === 0 && !transferAlerts && statementReminders.length === 0 && chequeRows.length === 0 && taxDues.length === 0 ? (
            <p className="muted">Sin alertas.</p>
          ) : (
            <>
              {taxDues.map((d) => (
                <div className="alert-row" key={`due-${d.date}-${d.title}`}>
                  <AlertTriangle size={18} />
                  <div>
                    <strong>Vence {d.title} {daysLeftLabel(d.daysLeft)}</strong>
                    <span>
                      {dueDateLabel(d.date)}
                      {d.kind === "estimada" ? " (fecha estimada, confirmala en ARCA)" : ""} · Finanzas → Contable
                    </span>
                  </div>
                </div>
              ))}
              {chequeRows.map((r) => (
                <div className="alert-row" key={`cheque-${r.key}`}>
                  <AlertTriangle size={18} />
                  <div>
                    <strong>{r.title}</strong>
                    <span>{r.detail}</span>
                  </div>
                </div>
              ))}
              {transferAlerts && (
                <div className="alert-row">
                  <AlertTriangle size={18} />
                  <div>
                    <strong>{transferAlerts.count} {transferAlerts.count === 1 ? "cobro por transferencia no llegó" : "cobros por transferencia no llegaron"} al banco</strong>
                    <span>
                      Suman {formatMoney(transferAlerts.total)} · desde el {transferAlerts.oldest.split("-").reverse().join("/")} · revisalos en Finanzas → Bancos → Conciliación
                    </span>
                  </div>
                </div>
              )}
              {statementReminders.map((r) => (
                <div className="alert-row" key={`statement-${r.reconAccountId}`}>
                  <AlertTriangle size={18} />
                  <div>
                    <strong>Subí el resumen de {r.name}</strong>
                    <span>
                      {r.lastLineDate
                        ? `El último llega hasta el ${r.lastLineDate.split("-").reverse().join("/")} (hace ${r.daysBehind} días). Sin eso no se controla si llegaron las transferencias.`
                        : "Todavía no se subió ninguno. Sin eso no se controla si llegaron las transferencias."}
                    </span>
                  </div>
                </div>
              ))}
              {overdueCustomers.map((c) => (
                <div className="alert-row" key={`overdue-${c.name}`}>
                  <AlertTriangle size={18} />
                  <div>
                    <strong>{c.name} está atrasado</strong>
                    <span>Te debe {formatMoney(c.balance)} y ya pasó su plazo</span>
                  </div>
                </div>
              ))}
              {/* Negativos juntos en una línea: un local que vende sin cargar compras tenía una alerta por producto (Pollo y mar: 175). */}
              {negativeAlerts.length > 3 ? (
                <div className="alert-row">
                  <AlertTriangle size={18} />
                  <div>
                    <strong>{negativeAlerts.length} productos en negativo</strong>
                    <span>Se vendió más de lo cargado. Cargá las compras o corregí con Stock → "Ajustar stock" ({negativeAlerts.slice(0, 3).map((p) => p.name).join(", ")}…)</span>
                  </div>
                </div>
              ) : (
                negativeAlerts.map((product) => (
                  <div className="alert-row" key={product.id}>
                    <AlertTriangle size={18} />
                    <div>
                      <strong>{product.name}</strong>
                      <span>En negativo: {formatQuantity(product.stock, product.unit)} · se vendió más de lo cargado</span>
                    </div>
                  </div>
                ))
              )}
              {minimumAlerts.slice(0, 8).map((product) => (
                <div className="alert-row" key={product.id}>
                  <AlertTriangle size={18} />
                  <div>
                    <strong>{product.name}</strong>
                    <span>Queda {formatQuantity(product.stock, product.unit)} · mínimo {formatQuantity(product.minStock, product.unit)}</span>
                  </div>
                </div>
              ))}
              {minimumAlerts.length > 8 && <p className="muted" style={{ fontSize: 12 }}>Y {minimumAlerts.length - 8} productos más llegaron a su mínimo (Stock, marcados con ⚠).</p>}
            </>
          )}
        </div>
      </section>
    </>
  );
}

function Kpi({ title, value, detail, icon }: { title: string; value: string; detail: React.ReactNode; icon: React.ReactNode }) {
  return (
    <article className="kpi-card">
      <div className="kpi-icon">{icon}</div>
      <span>{title}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

function formatMethodList(items: PaymentBreakdownItem[]): string {
  return items.map((m) => `${m.label} ${formatMoney(m.amount)}`).join(" · ");
}

function formatOriginsList(b: SalesBreakdown, showCustomerAccount: boolean): string {
  const parts: string[] = [];
  if (b.mostrador !== 0) parts.push(`Mostrador ${formatMoney(b.mostrador)}`);
  if (b.turnos !== 0) parts.push(`Turnos ${formatMoney(b.turnos)}`);
  if (showCustomerAccount && b.onAccount !== 0) parts.push(`A cuenta corriente ${formatMoney(b.onAccount)}`);
  return parts.join(" · ");
}

function SoldBreakdownDetail({ breakdown, showCustomerAccount, emptyText }: { breakdown: SalesBreakdown; showCustomerAccount: boolean; emptyText: string }) {
  const origins = formatOriginsList(breakdown, showCustomerAccount);
  if (!origins) return <>{emptyText}</>;
  const methods = formatMethodList(breakdown.soldByMethod);
  return (
    <span style={{ display: "grid", gap: 3 }}>
      <span>{origins}</span>
      {methods && <span>{methods}</span>}
      {showCustomerAccount && breakdown.onAccount !== 0 && (
        <span>Sin cobrar (a cuenta corriente): {formatMoney(breakdown.onAccount)}</span>
      )}
      {breakdown.hasBothMostradorAndTurnos && (
        <span>Mostrador y Turnos se muestran por separado (sin cruce automático).</span>
      )}
    </span>
  );
}

function CollectedBreakdownDetail({ breakdown, showCustomerAccount, emptyText }: { breakdown: SalesBreakdown; showCustomerAccount: boolean; emptyText: string }) {
  if (breakdown.collectedTotal === 0 && breakdown.soldPaidTotal === 0 && breakdown.debtPayments === 0) {
    return <>{emptyText}</>;
  }
  const sources: string[] = [];
  if (breakdown.soldPaidTotal !== 0) sources.push(`Ventas cobradas ${formatMoney(breakdown.soldPaidTotal)}`);
  if (showCustomerAccount && breakdown.debtPayments !== 0) sources.push(`Cobros de cuenta corriente ${formatMoney(breakdown.debtPayments)}`);
  const methods = formatMethodList(breakdown.collectedByMethod);
  return (
    <span style={{ display: "grid", gap: 3 }}>
      {sources.length > 0 && <span>{sources.join(" · ")}</span>}
      {methods && <span>{methods}</span>}
    </span>
  );
}

function dayLabel(dateIso: string) {
  return new Date(`${dateIso}T00:00:00Z`).toLocaleDateString("es-AR", { weekday: "short", day: "numeric", timeZone: "UTC" });
}

function fullDateLabel(dateIso: string) {
  const label = new Date(`${dateIso}T00:00:00Z`).toLocaleDateString("es-AR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const ORIGIN_COLORS = {
  mostrador: "#8b1e1e",
  turnos: "#d97706",
  onAccount: "#2563eb",
  debtPayments: "#15803d"
} as const;

/** Barras apiladas de los últimos 7 días por origen (Mostrador, Turnos y A cuenta corriente)
 * con barra separada para cobros de deudas anteriores, para no contar dos veces las ventas a cuenta. */
function SalesTrendChart({ days, period, showCustomerAccount }: { days: DaySalesSummary[]; period: SalesBreakdown; showCustomerAccount: boolean }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  const width = 560;
  const height = 210;
  const padding = { top: 34, right: 20, bottom: 26, left: 20 };
  const chartW = width - padding.left - padding.right;
  const chartH = height - padding.top - padding.bottom;
  const hasTurnos = days.some((d) => d.turnos !== 0);
  const hasOnAccount = showCustomerAccount && days.some((d) => d.onAccount !== 0);
  const hasDebtPayments = showCustomerAccount && days.some((d) => d.debtPayments > 0);

  const max = Math.max(
    ...days.map((d) => {
      const stackTop = Math.max(d.mostrador, 0) + Math.max(d.turnos, 0) + (showCustomerAccount ? Math.max(d.onAccount, 0) : 0);
      return Math.max(stackTop, showCustomerAccount ? Math.max(d.debtPayments, 0) : 0);
    }),
    1
  );
  const soldBarW = hasDebtPayments ? 18 : 24;
  const debtBarW = 10;
  const barGap = 3;
  const slot = days.length > 1 ? chartW / (days.length - 1) : 0;
  const baselineY = height - padding.bottom;
  const maxIdx = days.reduce((best, d, i) => (d.soldTotal > days[best].soldTotal ? i : best), 0);

  const bars = days.map((d, i) => {
    const cx = days.length > 1 ? padding.left + i * slot : width / 2;
    const mostradorH = Math.max(d.mostrador, 0) > 0 ? Math.max((d.mostrador / max) * chartH, 2) : 0;
    const turnosH = Math.max(d.turnos, 0) > 0 ? Math.max((d.turnos / max) * chartH, 2) : 0;
    const onAccountH = showCustomerAccount && Math.max(d.onAccount, 0) > 0 ? Math.max((d.onAccount / max) * chartH, 2) : 0;
    const totalStackH = mostradorH + turnosH + onAccountH;
    const debtH = hasDebtPayments && d.debtPayments > 0 ? Math.max((d.debtPayments / max) * chartH, 2) : 0;
    const soldX = hasDebtPayments ? cx - (soldBarW + barGap + debtBarW) / 2 : cx - soldBarW / 2;
    const debtX = soldX + soldBarW + barGap;
    return {
      ...d,
      cx,
      soldX,
      debtX,
      mostradorY: baselineY - mostradorH,
      mostradorH,
      turnosY: baselineY - mostradorH - turnosH,
      turnosH,
      onAccountY: baselineY - totalStackH,
      onAccountH,
      topY: baselineY - totalStackH,
      debtY: baselineY - debtH,
      debtH
    };
  });

  const activeIdx = hoverIdx ?? selectedIdx;
  const activeDay = activeIdx !== null ? days[activeIdx] : null;
  const hitWidth = days.length > 1 ? Math.max(slot * 0.85, 44) : 60;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "grid", gap: 6, padding: "10px 12px", borderRadius: 10, background: "#f8f9fb", fontSize: 12, color: "#47505c" }}>
        <div>
          <strong>Vendido (7 días): {formatMoney(period.soldTotal)}</strong>
          {formatOriginsList(period, showCustomerAccount) && <span> · {formatOriginsList(period, showCustomerAccount)}</span>}
        </div>
        {period.soldByMethod.length > 0 && (
          <div>
            <span className="muted">Medios de pago (ventas): </span>
            <span>{formatMethodList(period.soldByMethod)}</span>
            {showCustomerAccount && period.onAccount !== 0 && (
              <span> · Sin cobrar (a cuenta corriente): {formatMoney(period.onAccount)}</span>
            )}
          </div>
        )}
        {period.soldByMethod.length === 0 && showCustomerAccount && period.onAccount !== 0 && (
          <div>Sin cobrar (a cuenta corriente): {formatMoney(period.onAccount)}</div>
        )}
        <div>
          <strong>Cobrado (7 días): {formatMoney(period.collectedTotal)}</strong>
          {period.soldPaidTotal !== 0 && <span> · Ventas cobradas {formatMoney(period.soldPaidTotal)}</span>}
          {showCustomerAccount && period.debtPayments !== 0 && <span> · Cobros de cuenta corriente {formatMoney(period.debtPayments)}</span>}
          {showCustomerAccount && period.debtPayments !== 0 && period.collectedByMethod.length > 0 && (
            <div className="muted" style={{ marginTop: 2 }}>Medios de pago (cobrado): {formatMethodList(period.collectedByMethod)}</div>
          )}
        </div>
        {period.hasBothMostradorAndTurnos && (
          <div className="muted">Mostrador y Turnos se muestran por separado porque los datos actuales no permiten cruzar operaciones repetidas.</div>
        )}
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} style={{ width: "100%", height: "auto", display: "block" }} role="img" aria-label="Ventas y cobros de los últimos 7 días">
        <line x1={padding.left} y1={baselineY} x2={width - padding.right} y2={baselineY} stroke="#e5e7eb" strokeWidth={1} />
        {bars.map((bar, i) => {
          const isActive = activeIdx === i;
          return (
            <g key={bar.date}>
              {isActive && (
                <rect
                  x={bar.cx - hitWidth / 2}
                  y={padding.top - 10}
                  width={hitWidth}
                  height={chartH + 10}
                  rx={6}
                  fill="rgba(139, 30, 30, 0.06)"
                />
              )}
              {bar.mostradorH > 0 && (
                <rect x={bar.soldX} y={bar.mostradorY} width={soldBarW} height={bar.mostradorH} rx={2} fill={ORIGIN_COLORS.mostrador} />
              )}
              {bar.turnosH > 0 && (
                <rect x={bar.soldX} y={bar.turnosY} width={soldBarW} height={bar.turnosH} rx={2} fill={ORIGIN_COLORS.turnos} />
              )}
              {bar.onAccountH > 0 && (
                <rect x={bar.soldX} y={bar.onAccountY} width={soldBarW} height={bar.onAccountH} rx={2} fill={ORIGIN_COLORS.onAccount} />
              )}
              {bar.debtH > 0 && (
                <rect x={bar.debtX} y={bar.debtY} width={debtBarW} height={bar.debtH} rx={2} fill={ORIGIN_COLORS.debtPayments} />
              )}
              {i === maxIdx && bar.soldTotal > 0 && (
                <text x={bar.cx} y={Math.max(bar.topY - 8, 14)} textAnchor="middle" fontSize={11} fontWeight={800} fill="#47505c">
                  {formatMoney(bar.soldTotal)}
                </text>
              )}
              <text x={bar.cx} y={baselineY + 17} textAnchor="middle" fontSize={10} fontWeight={isActive ? 700 : 400} fill={isActive ? "#18202b" : "#8b95a5"}>
                {dayLabel(bar.date)}
              </text>
              <rect
                x={bar.cx - hitWidth / 2}
                y={padding.top - 10}
                width={hitWidth}
                height={chartH + 34}
                fill="transparent"
                style={{ cursor: "pointer" }}
                tabIndex={0}
                role="button"
                aria-label={`${fullDateLabel(bar.date)}: vendido ${formatMoney(bar.soldTotal)}, cobrado ${formatMoney(bar.collectedTotal)}`}
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
                onFocus={() => setHoverIdx(i)}
                onBlur={() => setHoverIdx(null)}
                onClick={() => setSelectedIdx((cur) => (cur === i ? null : i))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedIdx((cur) => (cur === i ? null : i));
                  }
                }}
              />
            </g>
          );
        })}
      </svg>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px", fontSize: 12, color: "#47505c" }}>
        <LegendDot color={ORIGIN_COLORS.mostrador} label="Mostrador" />
        {hasTurnos && <LegendDot color={ORIGIN_COLORS.turnos} label="Turnos" />}
        {hasOnAccount && <LegendDot color={ORIGIN_COLORS.onAccount} label="A cuenta corriente (sin cobrar)" />}
        {hasDebtPayments && <LegendDot color={ORIGIN_COLORS.debtPayments} label="Cobros de cuenta corriente (aparte)" />}
      </div>

      {activeDay ? (
        <div style={{ padding: "10px 12px", borderRadius: 10, border: "1px solid #e5e7eb", background: "#fff", fontSize: 12, display: "grid", gap: 4 }}>
          <strong style={{ fontSize: 13 }}>{fullDateLabel(activeDay.date)}</strong>
          <div>
            <strong>Vendido: {formatMoney(activeDay.soldTotal)}</strong>
            {formatOriginsList(activeDay, showCustomerAccount) && <span> · {formatOriginsList(activeDay, showCustomerAccount)}</span>}
          </div>
          {activeDay.soldByMethod.length > 0 && (
            <div className="muted">
              Medios de pago (ventas): {formatMethodList(activeDay.soldByMethod)}
              {showCustomerAccount && activeDay.onAccount !== 0 ? ` · Sin cobrar (a cuenta corriente): ${formatMoney(activeDay.onAccount)}` : ""}
            </div>
          )}
          {activeDay.soldByMethod.length === 0 && showCustomerAccount && activeDay.onAccount !== 0 && (
            <div className="muted">Sin cobrar (a cuenta corriente): {formatMoney(activeDay.onAccount)}</div>
          )}
          <div>
            <strong>Cobrado: {formatMoney(activeDay.collectedTotal)}</strong>
            {activeDay.soldPaidTotal !== 0 && <span> · Ventas cobradas {formatMoney(activeDay.soldPaidTotal)}</span>}
            {showCustomerAccount && activeDay.debtPayments !== 0 && <span> · Cobros de cuenta corriente {formatMoney(activeDay.debtPayments)}</span>}
          </div>
          {activeDay.collectedByMethod.length > 0 && (
            <div className="muted">Medios de pago (cobrado): {formatMethodList(activeDay.collectedByMethod)}</div>
          )}
          {activeDay.hasBothMostradorAndTurnos && (
            <div className="muted">Mostrador y Turnos se suman por separado (sin cruce automático).</div>
          )}
        </div>
      ) : (
        <p className="muted" style={{ margin: 0, fontSize: 12 }}>
          Pasá el mouse o tocá un día del gráfico para ver su detalle por origen y medio de pago.
        </p>
      )}
    </div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <span style={{ width: 10, height: 10, borderRadius: 2, background: color, display: "inline-block", flexShrink: 0 }} />
      <span>{label}</span>
    </span>
  );
}
