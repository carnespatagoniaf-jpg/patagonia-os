import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Banknote, CheckCircle2, Landmark, PiggyBank, Tag, Users } from "lucide-react";
import { isSupabaseConfigured } from "../../lib/supabase";
import { useAuth } from "../auth/AuthProvider";
import { can, type Page } from "../auth/permissions";
import { useActiveBranch } from "../branches/BranchProvider";
import { todayIso } from "../shifts/format";
import {
  PERIOD_LABELS,
  changePct,
  changeTone,
  compareRange,
  dailySeries,
  ownerAlerts,
  periodRange,
  type DateRange,
  type OwnerAlert,
  type PeriodKey
} from "./owner-summary";
import { loadManagerData, loadOwnerData, type ManagerData, type OwnerData } from "./owner-summary-service";
import { demoManagerData, demoOwnerData } from "./owner-summary-demo";
import { REPORTS_TAB_KEY } from "./ui-bits";
import "./overview.css";

// "¿Cómo voy?" (Reportes, 2026-11-28): lo importante en un vistazo. Dueño/administrador ven la plata;
// el encargado solo lo vendido, el ticket promedio y el gráfico.

const money = (n: number) => `$ ${Math.round(n).toLocaleString("es-AR")}`;
const pctText = (n: number) => `${n.toLocaleString("es-AR", { maximumFractionDigits: 1 })}%`;
const WEEKDAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

function Change({ now, before, goodWhenUp = true }: { now: number; before: number; goodWhenUp?: boolean }) {
  const p = changePct(now, before);
  const tone = changeTone(p, goodWhenUp);
  if (p === null || tone === null) return <span className="muted">sin datos del período anterior</span>;
  // Si antes era negativo (o al revés) un % no dice nada; si cambió muchísimo, "× 7" se entiende mejor que "616%".
  if ((now < 0) !== (before < 0)) return <span className={`ov-change ${tone}`} title="Comparado con el período anterior">antes {money(before)}</span>;
  if (Math.abs(p) >= 200) {
    return (
      <span className={`ov-change ${tone}`} title="Comparado con el período anterior">
        {p >= 0 ? `↑ × ${Math.round(now / before).toLocaleString("es-AR")}` : `↓ ${Math.abs(p).toLocaleString("es-AR")}%`}
      </span>
    );
  }
  return (
    <span className={`ov-change ${tone}`} title="Comparado con el período anterior">
      {p >= 0 ? "↑" : "↓"} {Math.abs(p).toLocaleString("es-AR")}%
    </span>
  );
}

function Card(props: { icon: ReactNode; color: string; label: string; help: string; value: string; negative?: boolean; sub: ReactNode; more?: string; onMore?: () => void; loading?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <article className="ov-card">
      <div className="ov-card-top">
        <span className={`ov-icon ${props.color}`}>{props.icon}</span>
        <span className="ov-label">{props.label}</span>
        <button className="ov-q" aria-label={`Qué es "${props.label}"`} onClick={() => setOpen((v) => !v)}>?</button>
      </div>
      <div className={props.negative ? "ov-value neg" : "ov-value"}>{props.loading ? "…" : props.value}</div>
      {!props.loading && <div className="ov-sub">{props.sub}</div>}
      {open && <p className="ov-help">{props.help}</p>}
      {props.more && props.onMore && <button className="ov-more" onClick={props.onMore}>{props.more} →</button>}
    </article>
  );
}

function DaysChart({ days, minimum }: { days: { date: string; total: number }[]; minimum: number | null }) {
  const width = 600;
  const height = 210;
  const pad = { top: 16, right: 10, bottom: 24, left: 10 };
  const max = Math.max(...days.map((d) => d.total), minimum ?? 0, 1) * 1.08;
  const slot = (width - pad.left - pad.right) / Math.max(days.length, 1);
  const barW = Math.min(34, slot * 0.68);
  const y = (v: number) => height - pad.bottom - (v / max) * (height - pad.top - pad.bottom);
  const every = days.length > 14 ? 5 : 1;
  const label = (iso: string) => (days.length <= 7 ? WEEKDAYS[new Date(`${iso}T12:00:00`).getDay()] : String(Number(iso.slice(8))));
  return (
    <svg viewBox={`0 0 ${width} ${height}`} style={{ width: "100%", height: "auto", display: "block" }} role="img" aria-label="Ventas por día">
      {days.map((d, i) => {
        const x = pad.left + slot * i + (slot - barW) / 2;
        const ok = minimum === null || d.total >= minimum;
        const h = Math.max(height - pad.bottom - y(d.total), d.total > 0 ? 2 : 0);
        return (
          <g key={d.date}>
            <rect x={x} y={height - pad.bottom - h} width={barW} height={h} rx={5} fill={ok ? "#8b1e1e" : "#e8a23a"}>
              <title>{`${d.date.split("-").reverse().join("/")}: ${money(d.total)}`}</title>
            </rect>
            {(i % every === 0 || days.length <= 14) && (
              <text x={x + barW / 2} y={height - 6} textAnchor="middle" fontSize="12" fill="#697386">{label(d.date)}</text>
            )}
          </g>
        );
      })}
      {minimum !== null && <line x1={pad.left} x2={width - pad.right} y1={y(minimum)} y2={y(minimum)} stroke="#47505c" strokeDasharray="6 5" strokeWidth={1.5} />}
    </svg>
  );
}

const ALERT_ICON: Record<OwnerAlert["tone"], ReactNode> = {
  bad: <AlertTriangle size={17} />,
  warn: <AlertTriangle size={17} />,
  good: <CheckCircle2 size={17} />
};

export function HowAmIDoing({ onNavigate }: { onNavigate?: (page: Page) => void } = {}) {
  const { profile } = useAuth();
  const { branchId, branches } = useActiveBranch();
  const seesMoney = can(profile, "treasury.manage");
  const today = todayIso();

  const [period, setPeriod] = useState<PeriodKey | "rango">("mes");
  const [custom, setCustom] = useState<DateRange>({ from: today, to: today });
  const [where, setWhere] = useState<string>("todas");
  const [owner, setOwner] = useState<OwnerData | null>(null);
  const [manager, setManager] = useState<ManagerData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const range = period === "rango" ? custom : periodRange(period, today);
  const previous = compareRange(period, range);
  const branchIds = useMemo(
    () => (!seesMoney ? (branchId ? [branchId] : []) : where === "todas" ? branches.map((b) => b.id) : [where]),
    [seesMoney, branchId, branches, where]
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    if (!isSupabaseConfigured) {
      if (seesMoney) setOwner(demoOwnerData(range));
      else setManager(demoManagerData(range));
      setLoading(false);
      return;
    }
    if (branchIds.length === 0 || range.to < range.from) {
      setLoading(false);
      return;
    }
    const job = seesMoney
      ? loadOwnerData(branchIds, range, previous, today).then((d) => !cancelled && setOwner(d))
      : loadManagerData(branchIds[0], range, previous).then((d) => !cancelled && setManager(d));
    job
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "No se pudieron cargar los datos."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seesMoney, branchIds.join(","), range.from, range.to, previous.from, previous.to]);

  const go = (page: Page) => (onNavigate ? () => onNavigate(page) : undefined);
  const series = dailySeries(range, (seesMoney ? owner?.days : manager?.days) ?? []);
  const s = owner?.summary;
  const minimum = seesMoney && s?.breakEvenDaily ? s.breakEvenDaily : null;
  const daysWithSales = series.filter((d) => d.total > 0);
  const alerts =
    owner && s
      ? ownerAlerts(
          {
            summary: s,
            previous: owner.previous,
            overdueCustomers: owner.overdue,
            productsWithoutCost: owner.productsWithoutCost,
            carcassLossPct: owner.carcassLossPct,
            carcassLossPctBefore: owner.carcassLossPctBefore,
            daysBelowMinimum: minimum === null ? 0 : daysWithSales.filter((d) => d.total < minimum).length,
            daysWithSales: daysWithSales.length,
            costRises: owner.costRises,
            supplierOverdue: owner.supplierOverdue
          },
          money
        )
      : [];
  const noSales = !loading && (seesMoney ? (s?.sales ?? 0) === 0 : (manager?.sales ?? 0) === 0);

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">REPORTES</p>
          <h1>¿Cómo voy?</h1>
          <p className="muted">Lo importante de tu negocio en un vistazo. Tocá "ver más" en cada tarjeta para el detalle.</p>
        </div>
      </header>

      <div className="ov-filters">
        <div className="ws-chips">
          {(Object.keys(PERIOD_LABELS) as PeriodKey[]).map((k) => (
            <button key={k} className={period === k ? "ws-chip active" : "ws-chip"} onClick={() => setPeriod(k)}>{PERIOD_LABELS[k]}</button>
          ))}
          <button className={period === "rango" ? "ws-chip active" : "ws-chip"} onClick={() => setPeriod("rango")}>Elegir fechas…</button>
        </div>
        {seesMoney && branches.length > 1 && (
          <select value={where} onChange={(e) => setWhere(e.target.value)} aria-label="Sucursal">
            <option value="todas">Todas las sucursales</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
      </div>
      {period === "rango" && (
        <div className="ws-form-row" style={{ marginBottom: 14, gap: 8 }}>
          <label className="ws-field">Desde<input type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></label>
          <label className="ws-field">Hasta<input type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} /></label>
        </div>
      )}

      {error && <div className="message warning">{error}</div>}

      <section className="ov-cards">
        {seesMoney ? (
          <>
            <Card
              loading={loading}
              icon={<Banknote size={20} />}
              color="blue"
              label="Lo que vendí"
              value={money(s?.sales ?? 0)}
              sub={<><Change now={s?.sales ?? 0} before={owner?.previous.sales ?? 0} /> vs. período anterior</>}
              help="Todo lo que cobraste en Mostrador más lo que vendiste a cuenta corriente."
              more="Ver por día y por producto"
              onMore={go("reports")}
            />
            <Card
              loading={loading}
              icon={<Tag size={20} />}
              color="purple"
              label="Lo que me deja la mercadería"
              value={money(s?.gross ?? 0)}
              sub={
                <>
                  {s?.grossPct !== null && s?.grossPct !== undefined && <span className="ov-change good">{pctText(s.grossPct)} de lo vendido</span>}
                  <Change now={s?.gross ?? 0} before={owner?.previous.gross ?? 0} />
                </>
              }
              help={`Lo que vendiste menos lo que te costó esa mercadería (ganancia bruta).${s && s.estimatedSales > 0 ? ` ${money(s.estimatedSales)} de ventas sin costo conocido se calcularon con el mismo % que el resto.` : ""}`}
              more="Qué productos me dejan más"
              onMore={go("reports")}
            />
            <Card
              loading={loading}
              icon={<PiggyBank size={20} />}
              color={(s?.net ?? 0) >= 0 ? "green" : "red"}
              label="Lo que me quedó (estimado)"
              value={money(s?.net ?? 0)}
              negative={(s?.net ?? 0) < 0}
              sub={<><Change now={s?.net ?? 0} before={owner?.previous.net ?? 0} /> después de sueldos, gastos, costos fijos y mermas</>}
              help="Lo que te deja la mercadería menos los gastos cargados en Tesorería, los sueldos y vales, las mermas y los costos fijos de Rentabilidad repartidos por día."
              more="Ver la cuenta completa"
              onMore={go("profitability")}
            />
            <Card
              loading={loading}
              icon={<Landmark size={20} />}
              color="teal"
              label="Plata disponible"
              value={money(owner?.cash ?? 0)}
              sub={
                <>
                  <span className={`ov-change ${(owner?.cash ?? 0) >= (owner?.supplierDebt ?? 0) ? "good" : "bad"}`}>Debo a proveedores {money(owner?.supplierDebt ?? 0)}</span>
                  {(owner?.cheques ?? 0) > 0 && <span>+ {money(owner?.cheques ?? 0)} en cheques</span>}
                </>
              }
              help="Lo que tenés hoy en todas tus cuentas de Tesorería (caja, bancos, Mercado Pago), al lado de lo que le debés a los proveedores. Los cheques en cartera van aparte."
              more="Ver cuentas"
              onMore={go("treasury")}
            />
            <Card
              loading={loading}
              icon={<Users size={20} />}
              color="amber"
              label="Lo que me deben los clientes"
              value={money(owner?.owed ?? 0)}
              sub={owner && owner.overdue.count > 0 ? <span className="ov-change bad">{owner.overdue.count} {owner.overdue.count === 1 ? "atrasado" : "atrasados"}</span> : <span>nadie atrasado</span>}
              help="Lo que te deben hoy los clientes en cuenta corriente. Atrasado = pasó el plazo que le cargaste en Clientes."
              more="Ver quién me debe"
              onMore={go("customers")}
            />
          </>
        ) : (
          <>
            <Card
              loading={loading}
              icon={<Banknote size={20} />}
              color="blue"
              label="Lo que vendí"
              value={money(manager?.sales ?? 0)}
              sub={<><Change now={manager?.sales ?? 0} before={manager?.salesBefore ?? 0} /> vs. período anterior</>}
              help="Todo lo que se cobró en Mostrador más lo vendido a cuenta corriente en tu local."
            />
            <Card
              loading={loading}
              icon={<Tag size={20} />}
              color="purple"
              label="Ticket promedio"
              value={manager && manager.tickets > 0 ? money(manager.sales / manager.tickets) : "—"}
              sub={<>{(manager?.tickets ?? 0).toLocaleString("es-AR")} ventas</>}
              help="Lo que gasta en promedio cada cliente que compra."
            />
          </>
        )}
      </section>

      <div className="ov-grid">
        <section className="panel">
          <div className="panel-title">
            <h2>Ventas por día</h2>
            <span className="muted" style={{ fontSize: 13 }}>{period === "rango" ? "Fechas elegidas" : PERIOD_LABELS[period]}</span>
          </div>
          {loading ? (
            <p className="muted">Cargando…</p>
          ) : noSales ? (
            <div className="empty-chart"><strong>Todavía no hay ventas en este período</strong><span>Las ventas de Mostrador y a cuenta aparecen acá solas.</span></div>
          ) : (
            <>
              <DaysChart days={series} minimum={minimum} />
              {minimum !== null && (
                <div className="ov-legend">
                  <span><i style={{ background: "#8b1e1e" }} />Cubrió los gastos del día</span>
                  <span><i style={{ background: "#e8a23a" }} />No llegó al mínimo</span>
                  <span><i style={{ background: "none", borderTop: "2px dashed #47505c", borderRadius: 0, height: 0, width: 14 }} />Mínimo por día para cubrir gastos: {money(minimum)}</span>
                </div>
              )}
            </>
          )}
        </section>

        {seesMoney && (
          <section className="panel">
            <div className="panel-title"><h2>Para mirar hoy</h2></div>
            {loading ? (
              <p className="muted">Cargando…</p>
            ) : alerts.length === 0 ? (
              <p className="muted">Nada para avisarte en este período.</p>
            ) : (
              alerts.map((a) => (
                <div key={a.key} className="ov-alert">
                  <span className={`ov-dot ${a.tone}`}>{ALERT_ICON[a.tone]}</span>
                  <div>
                    {a.text}
                    {a.action && onNavigate && (
                      <>
                        <br />
                        <button className="ov-more" onClick={() => {
                            if (a.action!.tab) sessionStorage.setItem(REPORTS_TAB_KEY, a.action!.tab);
                            onNavigate(a.action!.page);
                          }}>{a.action.label} →</button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </section>
        )}
      </div>
    </>
  );
}
