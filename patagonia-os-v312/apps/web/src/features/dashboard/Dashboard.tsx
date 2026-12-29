import { formatQuantity } from "../../lib/quantity-format";
import { useEffect, useMemo, useState } from "react";
import type { Product } from "@patagonia/domain";
import { isOverdueDebt } from "@patagonia/domain";
import { AlertTriangle, Boxes, CircleDollarSign, ReceiptText, TrendingUp, Wallet } from "lucide-react";
import { demoProducts } from "../../lib/demo-data";
import { isSupabaseConfigured } from "../../lib/supabase";
import { can, canAccessPage, canViewDashboardCustomers, type Page } from "../auth/permissions";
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
  const canCustomers = canViewDashboardCustomers(profile);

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

      {isSupabaseConfigured && (profile?.role === "owner" || profile?.role === "admin" || profile?.role === "readonly") && <OwnerToday />}

      <section className="kpi-grid dash-kpi-grid">
        <Kpi
          title="Vendido hoy"
          value={formatMoney(todaySales.soldTotal)}
          detail={<SoldBreakdownDetail breakdown={todaySales} showCustomerAccount={canCustomers} emptyText="Sin ventas registradas hoy" />}
          icon={<CircleDollarSign />}
          className="dash-kpi-card dash-kpi-wide"
        />
        <Kpi
          title="Cobrado hoy"
          value={formatMoney(todaySales.collectedTotal)}
          detail={<CollectedBreakdownDetail breakdown={todaySales} showCustomerAccount={canCustomers} emptyText="Sin cobros registrados hoy" />}
          icon={<Wallet />}
          iconTone="ok"
          className="dash-kpi-card dash-kpi-wide"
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
          className="dash-kpi-card"
        />
        {can(profile, "treasury.manage") && (
          <>
            <Kpi title="Caja actual" value={formatMoney(cashOnHand)} detail={`${balances.length} cuentas`} icon={<ReceiptText />} className="dash-kpi-card" />
            <Kpi title="Stock valorizado" value={formatMoney(stockValue)} detail={`${alerts.length} alertas`} icon={<Boxes />} className="dash-kpi-card" />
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

function Kpi({
  title,
  value,
  detail,
  icon,
  iconTone,
  className
}: {
  title: string;
  value: string;
  detail: React.ReactNode;
  icon: React.ReactNode;
  iconTone?: "ok";
  className?: string;
}) {
  return (
    <article className={`kpi-card${className ? ` ${className}` : ""}`}>
      <div className={`kpi-icon${iconTone ? ` ${iconTone}` : ""}`}>{icon}</div>
      <span>{title}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

function MethodChips({ items }: { items: PaymentBreakdownItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="dash-method-chips">
      {items.map((m) => (
        <span className="dash-chip" key={m.label}>
          {m.label} <b>{formatMoney(m.amount)}</b>
        </span>
      ))}
    </div>
  );
}

function OriginRows({ breakdown, showCustomerAccount }: { breakdown: SalesBreakdown; showCustomerAccount: boolean }) {
  const rows: { key: string; label: string; amount: number; dot: "mostrador" | "turnos" | "account" }[] = [];
  if (breakdown.mostrador !== 0) rows.push({ key: "mostrador", label: "Mostrador", amount: breakdown.mostrador, dot: "mostrador" });
  if (breakdown.turnos !== 0) rows.push({ key: "turnos", label: "Turnos", amount: breakdown.turnos, dot: "turnos" });
  if (showCustomerAccount && breakdown.onAccount !== 0) {
    rows.push({ key: "account", label: "A cuenta corriente", amount: breakdown.onAccount, dot: "account" });
  }
  if (rows.length === 0) return null;
  return (
    <div className="dash-kv-list">
      {rows.map((r) => (
        <div className="dash-kv-row" key={r.key}>
          <span className="dash-kv-label">
            <span className={`dash-dot ${r.dot}`} />
            {r.label}
          </span>
          <span className="dash-kv-val">{formatMoney(r.amount)}</span>
        </div>
      ))}
    </div>
  );
}

function SoldBreakdownDetail({ breakdown, showCustomerAccount, emptyText }: { breakdown: SalesBreakdown; showCustomerAccount: boolean; emptyText: string }) {
  const hasAny = breakdown.mostrador !== 0 || breakdown.turnos !== 0 || (showCustomerAccount && breakdown.onAccount !== 0);
  if (!hasAny) return <>{emptyText}</>;
  return (
    <div className="dash-kpi-detail">
      <OriginRows breakdown={breakdown} showCustomerAccount={showCustomerAccount} />
      <MethodChips items={breakdown.soldByMethod} />
      {showCustomerAccount && breakdown.onAccount !== 0 && (
        <div className="dash-unpaid-pill">
          <span>Sin cobrar (a cuenta corriente)</span>
          <b>{formatMoney(breakdown.onAccount)}</b>
        </div>
      )}
      {breakdown.hasBothMostradorAndTurnos && (
        <div className="dash-note-warn">Mostrador y Turnos se muestran por separado (sin cruce automático).</div>
      )}
    </div>
  );
}

function CollectedBreakdownDetail({ breakdown, showCustomerAccount, emptyText }: { breakdown: SalesBreakdown; showCustomerAccount: boolean; emptyText: string }) {
  if (breakdown.collectedTotal === 0 && breakdown.soldPaidTotal === 0 && breakdown.debtPayments === 0) {
    return <>{emptyText}</>;
  }
  return (
    <div className="dash-kpi-detail">
      <div className="dash-kv-list">
        {breakdown.soldPaidTotal !== 0 && (
          <div className="dash-kv-row">
            <span className="dash-kv-label">Ventas cobradas</span>
            <span className="dash-kv-val">{formatMoney(breakdown.soldPaidTotal)}</span>
          </div>
        )}
        {showCustomerAccount && breakdown.debtPayments !== 0 && (
          <div className="dash-kv-row">
            <span className="dash-kv-label">
              <span className="dash-dot debt" />
              Cobros de cta. cte.
            </span>
            <span className="dash-kv-val">{formatMoney(breakdown.debtPayments)}</span>
          </div>
        )}
      </div>
      <MethodChips items={breakdown.collectedByMethod} />
    </div>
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
  debtPayments: "#176329"
} as const;

type ChartMode = "origins" | "sold" | "collected";

function formatBarMoney(value: number): string {
  if (Math.abs(value) >= 1_000_000) {
    return `$ ${(value / 1_000_000).toLocaleString("es-AR", { maximumFractionDigits: 1 })} M`;
  }
  return formatMoney(Math.round(value));
}

/** Gráfico de los últimos 7 días con 3 vistas: Por origen (columnas lado a lado),
 * Total vendido (1 columna con monto arriba) y Total cobrado (1 columna verde con monto arriba). */
function SalesTrendChart({ days, period, showCustomerAccount }: { days: DaySalesSummary[]; period: SalesBreakdown; showCustomerAccount: boolean }) {
  const lastIdx = Math.max(days.length - 1, 0);
  const [chartMode, setChartMode] = useState<ChartMode>("origins");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number>(lastIdx);

  const width = 560;
  const height = 210;
  const padding = { top: chartMode === "origins" ? 18 : 28, right: 16, bottom: 28, left: 16 };
  const chartW = width - padding.left - padding.right;
  const chartH = height - padding.top - padding.bottom;
  const hasTurnos = days.some((d) => d.turnos !== 0);
  const hasOnAccount = showCustomerAccount && days.some((d) => d.onAccount !== 0);
  const hasDebtPayments = showCustomerAccount && days.some((d) => d.debtPayments > 0);

  const max =
    chartMode === "sold"
      ? Math.max(...days.map((d) => Math.max(d.soldTotal, 0)), 1)
      : chartMode === "collected"
        ? Math.max(...days.map((d) => Math.max(d.collectedTotal, 0)), 1)
        : Math.max(
            ...days.flatMap((d) => [
              Math.max(d.mostrador, 0),
              Math.max(d.turnos, 0),
              showCustomerAccount ? Math.max(d.onAccount, 0) : 0,
              showCustomerAccount ? Math.max(d.debtPayments, 0) : 0
            ]),
            1
          );
  const maxCols = 1 + (hasTurnos ? 1 : 0) + (hasOnAccount ? 1 : 0) + (hasDebtPayments ? 1 : 0);
  const barW = chartMode === "origins" ? (maxCols >= 4 ? 12 : 14) : 24;
  const barGap = 3;
  const slot = days.length > 0 ? chartW / days.length : chartW;
  const baselineY = height - padding.bottom;
  const midY = padding.top + chartH / 2;

  const bars = days.map((d, i) => {
    const cx = padding.left + slot * (i + 0.5);
    const cols: { key: string; value: number; fill: string }[] = [];
    if (chartMode === "sold") {
      if (d.soldTotal > 0) cols.push({ key: "sold", value: d.soldTotal, fill: ORIGIN_COLORS.mostrador });
    } else if (chartMode === "collected") {
      if (d.collectedTotal > 0) cols.push({ key: "collected", value: d.collectedTotal, fill: ORIGIN_COLORS.debtPayments });
    } else {
      if (d.mostrador > 0) cols.push({ key: "mostrador", value: d.mostrador, fill: ORIGIN_COLORS.mostrador });
      if (d.turnos > 0) cols.push({ key: "turnos", value: d.turnos, fill: ORIGIN_COLORS.turnos });
      if (showCustomerAccount && d.onAccount > 0) cols.push({ key: "onAccount", value: d.onAccount, fill: ORIGIN_COLORS.onAccount });
      if (showCustomerAccount && d.debtPayments > 0) cols.push({ key: "debt", value: d.debtPayments, fill: ORIGIN_COLORS.debtPayments });
    }

    const groupW = cols.length > 0 ? cols.length * barW + (cols.length - 1) * barGap : 0;
    const startX = cx - groupW / 2;
    const rects = cols.map((col, idx) => {
      const h = Math.max((col.value / max) * chartH, 3);
      return {
        key: col.key,
        x: startX + idx * (barW + barGap),
        y: baselineY - h,
        h,
        fill: col.fill
      };
    });
    const singleValue = chartMode === "sold" ? d.soldTotal : chartMode === "collected" ? d.collectedTotal : null;
    const topY = rects.length > 0 ? Math.min(...rects.map((r) => r.y)) : baselineY;
    return { ...d, cx, rects, singleValue, topY };
  });

  const safeSelectedIdx = Math.min(selectedIdx, lastIdx);
  const activeIdx = hoverIdx ?? safeSelectedIdx;
  const activeDay = days[activeIdx] ?? null;
  const hitWidth = Math.max(slot * 0.9, 44);

  return (
    <div className="dash-sales-wrap">
      <div className="dash-period-grid">
        <div className="dash-period-box">
          <div className="dash-period-head">
            <span className="dash-period-title">Vendido · 7 días</span>
            <span className="dash-period-total">{formatMoney(period.soldTotal)}</span>
          </div>
          <OriginRows breakdown={period} showCustomerAccount={showCustomerAccount} />
          <MethodChips items={period.soldByMethod} />
          {showCustomerAccount && period.onAccount !== 0 && (
            <div className="dash-unpaid-pill">
              <span>Sin cobrar (a cuenta corriente)</span>
              <b>{formatMoney(period.onAccount)}</b>
            </div>
          )}
        </div>

        <div className="dash-period-box">
          <div className="dash-period-head">
            <span className="dash-period-title">Cobrado · 7 días</span>
            <span className="dash-period-total ok">{formatMoney(period.collectedTotal)}</span>
          </div>
          <div className="dash-kv-list">
            {period.soldPaidTotal !== 0 && (
              <div className="dash-kv-row">
                <span className="dash-kv-label">Ventas cobradas</span>
                <span className="dash-kv-val">{formatMoney(period.soldPaidTotal)}</span>
              </div>
            )}
            {showCustomerAccount && period.debtPayments !== 0 && (
              <div className="dash-kv-row">
                <span className="dash-kv-label">
                  <span className="dash-dot debt" />
                  Cobros de cta. cte.
                </span>
                <span className="dash-kv-val">{formatMoney(period.debtPayments)}</span>
              </div>
            )}
          </div>
          <MethodChips items={period.collectedByMethod} />
        </div>
      </div>

      {period.hasBothMostradorAndTurnos && (
        <div className="dash-note-warn">
          Mostrador y Turnos se muestran por separado porque los datos actuales no permiten cruzar operaciones repetidas.
        </div>
      )}

      <div className="dash-chart-tabs" role="tablist" aria-label="Vista del gráfico de ventas">
        <button
          type="button"
          role="tab"
          aria-selected={chartMode === "origins"}
          className={`dash-chart-tab${chartMode === "origins" ? " active" : ""}`}
          onClick={() => setChartMode("origins")}
        >
          Por origen
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={chartMode === "sold"}
          className={`dash-chart-tab${chartMode === "sold" ? " active" : ""}`}
          onClick={() => setChartMode("sold")}
        >
          Total vendido
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={chartMode === "collected"}
          className={`dash-chart-tab${chartMode === "collected" ? " active" : ""}`}
          onClick={() => setChartMode("collected")}
        >
          Total cobrado
        </button>
      </div>

      <div className="dash-chart-box">
        <svg viewBox={`0 0 ${width} ${height}`} className="dash-chart-svg" role="img" aria-label="Ventas y cobros de los últimos 7 días">
          <line x1={padding.left} y1={padding.top} x2={width - padding.right} y2={padding.top} stroke="#edf0f4" strokeWidth={1} strokeDasharray="3 3" />
          <line x1={padding.left} y1={midY} x2={width - padding.right} y2={midY} stroke="#edf0f4" strokeWidth={1} strokeDasharray="3 3" />
          <line x1={padding.left} y1={baselineY} x2={width - padding.right} y2={baselineY} stroke="#d6dce5" strokeWidth={1} />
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
                    rx={8}
                    fill={chartMode === "collected" ? "rgba(23, 99, 41, 0.07)" : "rgba(139, 30, 30, 0.06)"}
                  />
                )}
                {bar.rects.map((r) => (
                  <rect
                    key={r.key}
                    x={r.x}
                    y={r.y}
                    width={barW}
                    height={r.h}
                    rx={3}
                    fill={r.fill}
                    opacity={isActive ? 1 : 0.6}
                  />
                ))}
                {bar.singleValue !== null && bar.singleValue > 0 && (
                  <text
                    x={bar.cx}
                    y={Math.max(bar.topY - 7, 12)}
                    textAnchor="middle"
                    fontSize={10}
                    fontWeight={isActive ? 800 : 600}
                    fill={isActive ? "#18202b" : "#697386"}
                  >
                    {formatBarMoney(bar.singleValue)}
                  </text>
                )}
                <text x={bar.cx} y={baselineY + 18} textAnchor="middle" fontSize={10.5} fontWeight={isActive ? 700 : 500} fill={isActive ? "#18202b" : "#8b95a5"}>
                  {dayLabel(bar.date)}
                </text>
                <rect
                  x={bar.cx - hitWidth / 2}
                  y={padding.top - 10}
                  width={hitWidth}
                  height={chartH + 36}
                  fill="transparent"
                  className="dash-chart-hit"
                  tabIndex={0}
                  role="button"
                  aria-label={`${fullDateLabel(bar.date)}: vendido ${formatMoney(bar.soldTotal)}, cobrado ${formatMoney(bar.collectedTotal)}`}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                  onFocus={() => setHoverIdx(i)}
                  onBlur={() => setHoverIdx(null)}
                  onClick={() => setSelectedIdx(i)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedIdx(i);
                    }
                  }}
                />
              </g>
            );
          })}
        </svg>
      </div>

      {chartMode === "origins" && (
        <div className="dash-legend">
          <LegendDot dot="mostrador" label="Mostrador" />
          {hasTurnos && <LegendDot dot="turnos" label="Turnos" />}
          {hasOnAccount && <LegendDot dot="account" label="A cuenta corriente (sin cobrar)" />}
          {hasDebtPayments && <LegendDot dot="debt" label="Cobros de cuenta corriente (aparte)" />}
        </div>
      )}

      {activeDay && (
        <div className="dash-day-detail">
          <div className="dash-day-detail-head">
            <strong>{fullDateLabel(activeDay.date)}</strong>
            {activeIdx === lastIdx ? (
              <span className="badge">Hoy</span>
            ) : (
              hoverIdx === null && (
                <button type="button" className="link-button" onClick={() => setSelectedIdx(lastIdx)}>
                  Volver a hoy
                </button>
              )
            )}
          </div>
          <div className="dash-day-columns">
            <div className="dash-day-col">
              <div className="dash-day-col-head">
                <span>Vendido</span>
                <strong>{formatMoney(activeDay.soldTotal)}</strong>
              </div>
              <OriginRows breakdown={activeDay} showCustomerAccount={showCustomerAccount} />
              <MethodChips items={activeDay.soldByMethod} />
              {showCustomerAccount && activeDay.onAccount !== 0 && (
                <div className="dash-unpaid-pill">
                  <span>Sin cobrar (a cuenta corriente)</span>
                  <b>{formatMoney(activeDay.onAccount)}</b>
                </div>
              )}
            </div>

            <div className="dash-day-col">
              <div className="dash-day-col-head">
                <span>Cobrado</span>
                <strong className="ok">{formatMoney(activeDay.collectedTotal)}</strong>
              </div>
              <div className="dash-kv-list">
                {activeDay.soldPaidTotal !== 0 && (
                  <div className="dash-kv-row">
                    <span className="dash-kv-label">Ventas cobradas</span>
                    <span className="dash-kv-val">{formatMoney(activeDay.soldPaidTotal)}</span>
                  </div>
                )}
                {showCustomerAccount && activeDay.debtPayments !== 0 && (
                  <div className="dash-kv-row">
                    <span className="dash-kv-label">
                      <span className="dash-dot debt" />
                      Cobros de cta. cte.
                    </span>
                    <span className="dash-kv-val">{formatMoney(activeDay.debtPayments)}</span>
                  </div>
                )}
              </div>
              <MethodChips items={activeDay.collectedByMethod} />
            </div>
          </div>
          {activeDay.hasBothMostradorAndTurnos && (
            <div className="dash-note-warn">Mostrador y Turnos se suman por separado (sin cruce automático).</div>
          )}
        </div>
      )}
    </div>
  );
}

function LegendDot({ dot, label }: { dot: "mostrador" | "turnos" | "account" | "debt"; label: string }) {
  return (
    <span className="dash-legend-item">
      <span className={`dash-dot ${dot}`} />
      <span>{label}</span>
    </span>
  );
}
