import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Clock, CreditCard, FileSpreadsheet, FileText, Gem, Receipt, Scale, Store, Trash2, TrendingDown, Truck, Users } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { Reports } from "../shifts/Reports";
import { loadReportExport } from "./report-export-service";
import { PricesTab } from "./PricesTab";
import { DOW_LONG, DOW_SHORT, QUADRANT_TEXT, branchWarning, openHours, productProfits, quadrants, whenSummary, type BranchRow, type ProductProfit, type Quadrant } from "./reports-logic";
import { supplierDue, type SupplierDue } from "./pricing-logic";
import { saveSupplierTerm } from "./pricing-service";
import { loadBranches, loadControl, loadWhen, salesByProduct, type ControlData, type WhenData } from "./reports-service";
import { Change, Help, Loading, MiniBar, REPORTS_TAB_KEY, dmy, kgText, money, pctText, usePeriodFilter } from "./ui-bits";

// Reportes (rediseño aprobado por el dueño, 2026-12): "Mis ventas en detalle". Lo de antes queda en "Todo el detalle".

type Tab = "plata" | "precios" | "cuando" | "control" | "sucursales" | "detalle";

/** Pide los datos cada vez que cambia el filtro; descarta respuestas viejas. */
function useLoad<T>(key: string, enabled: boolean, load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    load()
      .then((d) => !cancelled && setData(d))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "No se pudieron cargar los datos."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  return { data, error, loading };
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="muted" style={{ margin: 0 }}>{children}</p>;
}

const QUAD_STYLE: Record<Quadrant, { tone: string; icon: ReactNode }> = {
  estrella: { tone: "ok", icon: <Gem size={18} /> },
  poco_margen: { tone: "bad", icon: <TrendingDown size={18} /> },
  escondido: { tone: "purple", icon: <ArrowUpRight size={18} /> },
  flojo: { tone: "warn", icon: <ArrowDownRight size={18} /> }
};

function MoneyTab({ f }: { f: ReturnType<typeof usePeriodFilter> }) {
  const [showAll, setShowAll] = useState(false);
  // Una sucursal, o null = todas las de la empresa.
  const branchArg = f.branchIds.length === 1 ? f.branchIds[0] : null;
  const { data, error, loading } = useLoad(f.key, f.branchIds.length > 0, async () => productProfits(await salesByProduct(branchArg ?? null, f.range)));
  if (error) return <div className="message warning">{error}</div>;
  if (loading || !data) return <Loading />;
  if (data.length === 0) return <section className="panel"><Empty>No hay ventas de productos en este período.</Empty></section>;

  const ranked: ProductProfit[] = f.seesMoney ? data : [...data].sort((a, b) => b.sold - a.sold);
  const top = Math.max(...ranked.map((p) => (f.seesMoney ? p.profit : p.sold)), 1);
  const shown = showAll ? ranked : ranked.slice(0, 10);
  const q = f.seesMoney ? quadrants(data) : null;
  const noCost = data.filter((p) => p.missingCost);

  return (
    <>
      <section className="panel">
        <div className="panel-title">
          <h2>{f.seesMoney ? "Los que más plata te dejan" : "Los más vendidos"}</h2>
          <Help text={f.seesMoney ? "Ordenados por la plata que te dejaron (lo vendido menos lo que te costó), no por el porcentaje: un corte con poco % que vendés mucho puede dejarte más que uno con mucho %." : "Ordenados por lo vendido en plata."} />
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Producto</th>
                <th className="num hide-sm">Cantidad</th>
                <th className={f.seesMoney ? "num hide-sm" : undefined}>Vendí</th>
                {f.seesMoney && <th>Me dejó</th>}
                {f.seesMoney && <th className="num">Margen</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((p, i) => (
                <tr key={p.productId}>
                  <td className="muted">{i + 1}</td>
                  <td><b>{p.name}</b>{p.code && <div className="cell-sub">{p.code}</div>}</td>
                  <td className="num hide-sm">{kgText(p.quantity, p.unit)}</td>
                  {f.seesMoney ? (
                    <>
                      <td className="num hide-sm">{money(p.sold)}</td>
                      <td style={{ minWidth: 170 }}><div className="ov-barcell"><b>{money(p.profit)}</b><MiniBar value={Math.max(p.profit, 0)} max={top} /></div></td>
                      <td className="num">
                        {p.margin === null ? <span className="ov-change flat">sin costo</span> : <span className={`ov-change ${p.margin >= 30 ? "good" : p.margin >= 15 ? "flat" : "bad"}`}>{pctText(p.margin)}</span>}
                      </td>
                    </>
                  ) : (
                    <td style={{ minWidth: 170 }}><div className="ov-barcell"><b>{money(p.sold)}</b><MiniBar value={p.sold} max={top} /></div></td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {ranked.length > 10 && <button className="ov-more" onClick={() => setShowAll((v) => !v)}>{showAll ? "Ver solo los 10 primeros" : `Ver los ${ranked.length} productos`} →</button>}
        {f.seesMoney && noCost.length > 0 && (
          <div className="ov-note warn"><AlertTriangle size={16} /> {noCost.length === 1 ? "1 producto vendido no tiene" : `${noCost.length} productos vendidos no tienen`} costo cargado: su ganancia sale de más. Se carga en Stock.</div>
        )}
      </section>

      {f.seesMoney && (
        <section className="panel">
          <div className="panel-title">
            <h2>Cómo se reparten tus productos</h2>
            <Help text="Comparamos cuánto vendió cada producto con cuánto te deja (su margen), y los ponemos en 4 grupos. La línea entre mucho y poco es la mitad de tus productos." />
          </div>
          {q === null ? (
            <Empty>Hacen falta al menos 4 productos vendidos con costo cargado para armar los grupos.</Empty>
          ) : (
            <div className="ov-quad">
              {(Object.keys(QUADRANT_TEXT) as Quadrant[]).map((k) => (
                <div key={k} className={`ov-quad-box ${QUAD_STYLE[k].tone}`}>
                  <div className="ov-quad-title">{QUAD_STYLE[k].icon}<b>{QUADRANT_TEXT[k].title}</b></div>
                  <p>{QUADRANT_TEXT[k].hint}</p>
                  <div className="ov-pills">
                    {q[k].length === 0 ? <span className="muted" style={{ fontSize: 13 }}>Ninguno</span> : q[k].slice(0, 8).map((p) => <span key={p.productId} className="ov-pill">{p.name}</span>)}
                    {q[k].length > 8 && <span className="ov-pill">y {q[k].length - 8} más</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}

function WhenTab({ f }: { f: ReturnType<typeof usePeriodFilter> }) {
  const { data, error, loading } = useLoad<WhenData>(f.key, f.branchIds.length > 0, () => loadWhen(f.branchIds, f.range));
  if (error) return <div className="message warning">{error}</div>;
  if (loading || !data) return <Loading />;
  if (data.posTotal === 0 && data.payments.length === 0) return <section className="panel"><Empty>No hay ventas en este período.</Empty></section>;

  const w = whenSummary(data.hours);
  const span = openHours(data.hours);
  const cell = new Map(data.hours.map((h) => [`${h.dow}-${h.hour}`, h.total]));
  const max = Math.max(...data.hours.map((h) => h.total), 1);
  const payMax = Math.max(...data.payments.map((p) => p.amount), 1);

  return (
    <>
      <section className="ov-cards">
        <article className="ov-card"><div className="ov-card-top"><span className="ov-icon blue"><Receipt size={20} /></span><span className="ov-label">Ventas en Mostrador</span></div><div className="ov-value">{data.tickets.toLocaleString("es-AR")}</div><div className="ov-sub">tickets cobrados</div></article>
        <article className="ov-card"><div className="ov-card-top"><span className="ov-icon purple"><Users size={20} /></span><span className="ov-label">Ticket promedio</span></div><div className="ov-value">{data.tickets > 0 ? money(data.posTotal / data.tickets) : "—"}</div><div className="ov-sub">lo que gasta cada cliente</div></article>
        <article className="ov-card"><div className="ov-card-top"><span className="ov-icon amber"><Clock size={20} /></span><span className="ov-label">Hora más fuerte</span></div><div className="ov-value">{w.peak ? `${DOW_SHORT[w.peak.dow - 1]} ${w.peak.hour} a ${w.peak.hour + 1}` : "—"}</div><div className="ov-sub">{w.peak ? `${money(w.peak.total)} en el período` : ""}</div></article>
        <article className="ov-card"><div className="ov-card-top"><span className="ov-icon teal"><Store size={20} /></span><span className="ov-label">Día más flojo</span></div><div className="ov-value">{w.weakest ? DOW_LONG[w.weakest.dow - 1] : "—"}</div><div className="ov-sub">{w.weakest ? `vendés ${w.weakest.lessPct}% menos que tu mejor día` : ""}</div></article>
      </section>

      {span.length > 0 && (
        <section className="panel">
          <div className="panel-title">
            <h2>Cuándo entra la gente</h2>
            <Help text="Cuanto más oscuro el cuadrito, más vendiste ese día de la semana a esa hora. Sirve para saber cuánta gente poner atendiendo y cuándo tener la mercadería lista. Solo Mostrador." />
          </div>
          <div className="ov-heat" style={{ gridTemplateColumns: `40px repeat(${span.length}, minmax(0, 1fr))` }}>
            <span />
            {span.map((h) => <span key={h} className="ov-heat-h">{h}</span>)}
            {DOW_SHORT.map((d, di) => [
              <span key={d} className="ov-heat-d">{d}</span>,
              ...span.map((h) => {
                const v = cell.get(`${di + 1}-${h}`) ?? 0;
                return <span key={`${d}-${h}`} className="ov-heat-c" style={{ background: v > 0 ? `rgba(139, 30, 30, ${0.08 + (v / max) * 0.85})` : "#f2f4f7" }} title={`${DOW_LONG[di]} ${h} h: ${money(v)}`} />;
              })
            ])}
          </div>
          <div className="ov-legend"><span>Menos ventas</span><span className="ov-heat-scale" /><span>Más ventas</span></div>
        </section>
      )}

      <section className="panel">
        <div className="panel-title"><h2>Cómo te pagan</h2></div>
        {data.payments.map((p) => (
          <div key={p.label} className="ov-payrow">
            <span>{p.label}</span>
            <MiniBar value={p.amount} max={payMax} tone={p.label === "Efectivo" ? "ok" : p.label === "A cuenta corriente" ? "warn" : "brand"} />
            <b>{money(p.amount)}</b>
            <small className="muted">{pctText(p.pct)}</small>
          </div>
        ))}
      </section>
    </>
  );
}

function dueText(s: ControlData["suppliers"][number], d: SupplierDue | null): { tone: "bad" | "warn" | "ok"; text: string } {
  if (!d) return { tone: "warn", text: s.lastPurchase ? `última compra ${dmy(s.lastPurchase)}` : "" };
  if (d.overdue > 0) return { tone: "bad", text: `vencido ${money(d.overdue)}${d.daysLate > 0 ? ` hace ${d.daysLate === 1 ? "1 día" : `${d.daysLate} días`}` : ""}` };
  if (d.dueSoon > 0 && d.nextDue) return { tone: "warn", text: `vencen ${money(d.dueSoon)} en los próximos 7 días (el primero el ${dmy(d.nextDue)})` };
  return { tone: "ok", text: d.nextDue ? `al día · próximo vencimiento ${dmy(d.nextDue)}` : "al día" };
}

function SupplierRow({ s, today }: { s: ControlData["suppliers"][number]; today: string }) {
  const [term, setTerm] = useState<number | null>(s.termDays);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(s.termDays === null ? "" : String(s.termDays));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const status = dueText(s, term === null ? null : supplierDue(s.amount, s.purchases, term, today));
  const save = async () => {
    const t = text.trim();
    const days = t === "" ? null : Number(t);
    if (days !== null && (!Number.isInteger(days) || days < 0 || days > 180)) return setErr("Entre 0 y 180 días");
    setSaving(true);
    setErr(null);
    try {
      await saveSupplierTerm(s.id, days);
      setTerm(days);
      setEditing(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo guardar");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="ov-alert">
      <span className={`ov-dot ${status.tone === "ok" ? "good" : status.tone}`}><Truck size={16} /></span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <b>{s.name}</b>
        <br />
        <span className={status.tone === "bad" ? "num-negative" : "muted"}>{status.text}</span>
        <div>
          {editing ? (
            <span className="ov-term-edit">
              Paga a <input inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} aria-label="Días de plazo" autoFocus /> días
              <button className="ov-more" disabled={saving} onClick={save}>{saving ? "Guardando…" : "Guardar"}</button>
              <button className="ov-more" onClick={() => { setEditing(false); setErr(null); }}>Cancelar</button>
              {err && <small className="num-negative">{err}</small>}
            </span>
          ) : (
            <button className="ov-more" onClick={() => setEditing(true)}>{term === null ? "Cargar plazo de pago" : `Plazo: ${term} días`}</button>
          )}
        </div>
      </div>
      <b>{money(s.amount)}</b>
    </div>
  );
}

function ControlTab({ f }: { f: ReturnType<typeof usePeriodFilter> }) {
  const { data, error, loading } = useLoad<ControlData>(f.key, f.branchIds.length > 0, () => loadControl(f.branchIds, f.range, f.previous, f.today));
  if (error) return <div className="message warning">{error}</div>;
  if (loading || !data) return <Loading />;
  const n = data.now;
  const b = data.before;

  return (
    <>
      <section className="ov-cards">
        <article className="ov-card">
          <div className="ov-card-top"><span className="ov-icon red"><Scale size={20} /></span><span className="ov-label">Merma del desposte</span><Help text="Lo que se pierde entre lo que compraste y lo que salió en cortes: hueso, grasa, oreo. Solo despostes con los cortes cargados." /></div>
          <div className="ov-value">{data.carcassPct === null ? "—" : pctText(data.carcassPct)}</div>
          <div className="ov-sub">{data.carcassPct !== null && data.carcassPctBefore !== null && <Change now={data.carcassPct} before={data.carcassPctBefore} goodWhenUp={false} />}{data.carcassPct === null ? "sin despostes en el período" : `${money(data.carcassValue)} en el período`}</div>
        </article>
        <article className="ov-card">
          <div className="ov-card-top"><span className="ov-icon amber"><Trash2 size={20} /></span><span className="ov-label">Mercadería descartada</span><Help text="Decomisos cargados en Mostrador o desde Stock → Ajustar. Descuentan stock y resultado económico." /></div>
          <div className="ov-value">{money(n.wasteLoss)}</div>
          <div className="ov-sub"><Change now={n.wasteLoss} before={b.wasteLoss} goodWhenUp={false} /> {data.wastes.reduce((s, w) => s + w.count, 0)} decomisos</div>
        </article>
        <article className="ov-card">
          <div className="ov-card-top"><span className="ov-icon purple"><Scale size={20} /></span><span className="ov-label">Ajustes de stock</span><Help text="Diferencia neta de las correcciones de stock, valuada al costo actual. No se descuenta del resultado económico." /></div>
          <div className="ov-value">{money(n.stockFound - n.stockLoss)}</div>
          <div className="ov-sub">Bajó {money(n.stockLoss)} · subió {money(n.stockFound)} · no afecta «Me quedó»</div>
        </article>
      </section>

      <section className="panel">
        <div className="panel-title"><h2>Correcciones de stock (no afectan «Me quedó»)</h2></div>
        {data.adjustments.length === 0 ? (
          <Empty>No hubo ajustes de stock en este período.</Empty>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>Producto</th><th className="num">Faltó</th><th className="num">Sobró</th><th className="num">En plata</th><th className="hide-sm">Motivo</th></tr></thead>
              <tbody>
                {data.adjustments.slice(0, 15).map((a) => (
                  <tr key={a.productId}>
                    <td><b>{a.productName}</b></td>
                    <td className="num">{a.lostQty > 0 ? <span className="ov-change bad">− {kgText(a.lostQty, a.unit)}</span> : "—"}</td>
                    <td className="num">{a.foundQty > 0 ? <span className="ov-change good">+ {kgText(a.foundQty, a.unit)}</span> : "—"}</td>
                    <td className="num">{a.foundValue - a.lostValue < 0 ? <span className="num-negative">− {money(a.lostValue - a.foundValue)}</span> : money(a.foundValue - a.lostValue)}</td>
                    <td className="hide-sm muted">{a.reasons.slice(0, 2).join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="ov-grid">
        <section className="panel">
          <div className="panel-title">
            <h2><Truck size={18} /> Lo que debo a proveedores</h2>
            <Help text="Con el plazo de pago de cada proveedor (tocá el plazo para cargarlo) te avisa qué está vencido y qué vence en los próximos 7 días. Lo que debés son las facturas más nuevas: los pagos van tapando las más viejas." />
          </div>
          {data.suppliers.length === 0 ? (
            <Empty>No le debés nada a ningún proveedor.</Empty>
          ) : (
            data.suppliers.slice(0, 10).map((s) => <SupplierRow key={s.id} s={s} today={f.today} />)
          )}
        </section>
        <section className="panel">
          <div className="panel-title"><h2><CreditCard size={18} /> Clientes atrasados</h2><Help text="Clientes que te deben y pasaron el plazo de pago que les cargaste en Clientes. Sin plazo cargado no se marcan." /></div>
          {data.overdue.length === 0 ? (
            <Empty>Ningún cliente pasó su plazo.</Empty>
          ) : (
            data.overdue.slice(0, 8).map((c) => (
              <div key={c.name} className="ov-alert">
                <span className="ov-dot bad"><Users size={16} /></span>
                <div style={{ flex: 1 }}><b>{c.name}</b><br /><span className="muted">{c.daysLate === 1 ? "1 día tarde" : `${c.daysLate} días tarde`}</span></div>
                <b>{money(c.amount)}</b>
              </div>
            ))
          )}
        </section>
      </div>
    </>
  );
}

function BranchesTab({ f }: { f: ReturnType<typeof usePeriodFilter> }) {
  const { data, error, loading } = useLoad<BranchRow[]>(`${f.key}|${f.branches.length}`, f.branches.length > 1, () => loadBranches(f.branches, f.range, f.previous));
  if (error) return <div className="message warning">{error}</div>;
  if (loading || !data) return <Loading />;
  const top = Math.max(...data.map((r) => r.sales), 1);
  const warn = branchWarning(data);
  return (
    <>
      <section className="ov-cards">
        {data.map((r) => (
          <article key={r.id} className="ov-card">
            <div className="ov-card-top"><span className="ov-icon blue"><Store size={20} /></span><span className="ov-label">{r.name}</span></div>
            <div className="ov-value">{money(r.sales)}</div>
            <div className="ov-sub"><Change now={r.sales} before={r.salesBefore} /> vs. período anterior</div>
            <MiniBar value={r.sales} max={top} />
          </article>
        ))}
      </section>
      <section className="panel">
        <div className="panel-title"><h2>Sucursal por sucursal</h2></div>
        <div className="table-scroll">
          <table className="data-table">
            <thead><tr><th>Sucursal</th><th className="num">Vendió</th><th className="num">Le deja la mercadería</th><th className="num">Ticket promedio</th><th className="num">Merma</th></tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id}>
                  <td><b>{r.name}</b></td>
                  <td className="num">{money(r.sales)}</td>
                  <td className="num">{r.grossPct === null ? "—" : <span className={`ov-change ${r.grossPct >= 28 ? "good" : "flat"}`}>{pctText(r.grossPct)}</span>}</td>
                  <td className="num">{r.ticket === null ? "—" : money(r.ticket)}</td>
                  <td className="num">{r.lossPct === null ? "—" : <span className={`ov-change ${r.lossPct < 3 ? "good" : "bad"}`}>{pctText(r.lossPct)}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {warn && <div className="ov-note warn"><AlertTriangle size={16} /> <b>{warn.worst.name}</b> tiene {pctText(warn.worst.lossPct as number)} de mercadería descartada contra {pctText(warn.best.lossPct as number)} de {warn.best.name}. Mirá los decomisos de ese local.</div>}
      </section>
    </>
  );
}

/** PDF para leer o mandar, Excel con todo el detalle. Del período y la sucursal elegidos; solo dueño/admin. */
function DownloadButtons({ f }: { f: ReturnType<typeof usePeriodFilter> }) {
  const { profile } = useAuth();
  const [busy, setBusy] = useState<"pdf" | "xlsx" | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function download(kind: "pdf" | "xlsx") {
    if (busy || f.branchIds.length === 0) return;
    setBusy(kind);
    setError(null);
    try {
      const data = await loadReportExport({ companyId: profile?.company_id, branchIds: f.branchIds, branches: f.branches, range: f.range, previous: f.previous, today: f.today, periodLabel: f.periodLabel });
      const { downloadReportPdf, downloadReportExcel } = await import("./report-export-pdf");
      await (kind === "pdf" ? downloadReportPdf(data) : downloadReportExcel(data));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo armar el archivo. Probá de nuevo.");
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="ov-download">
      <span className="muted">Descargar {/^\d/.test(f.periodLabel) ? `del ${f.periodLabel}` : f.periodLabel.toLowerCase()}:</span>
      <button className="secondary" disabled={!!busy} onClick={() => void download("pdf")}><FileText size={17} /> {busy === "pdf" ? "Armando…" : "PDF"}</button>
      <button className="secondary" disabled={!!busy} onClick={() => void download("xlsx")}><FileSpreadsheet size={17} /> {busy === "xlsx" ? "Armando…" : "Excel"}</button>
      {error && <span className="ov-download-error">{error}</span>}
    </div>
  );
}

export function ReportsHome() {
  const f = usePeriodFilter("mes");
  const tabs: [Tab, string][] = [
    ["plata", f.seesMoney ? "Qué me deja plata" : "Lo más vendido"],
    ...(f.seesMoney ? ([["precios", "Precios"]] as [Tab, string][]) : []),
    ["cuando", "Cuándo y cómo vendo"],
    ...(f.seesMoney ? ([["control", "Control"]] as [Tab, string][]) : []),
    ...(f.seesMoney && f.branches.length > 1 ? ([["sucursales", "Sucursales"]] as [Tab, string][]) : []),
    ["detalle", "Todo el detalle"]
  ];
  // "¿Cómo voy?" puede mandar directo a una pestaña (por ejemplo Precios, desde la alerta de costo).
  const [tab, setTab] = useState<Tab>(() => {
    const wanted = sessionStorage.getItem(REPORTS_TAB_KEY) as Tab | null;
    sessionStorage.removeItem(REPORTS_TAB_KEY);
    return wanted && tabs.some(([k]) => k === wanted) ? wanted : "plata";
  });

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">REPORTES</p>
          <h1>Mis ventas en detalle</h1>
          <p className="muted">{f.seesMoney ? "Qué productos te dejan plata, cuándo vendés más y dónde se te escapa." : "Qué se vende más y cuándo entra la gente."}</p>
        </div>
      </header>
      {tab !== "detalle" && tab !== "precios" && f.bar}
      {f.seesMoney && tab !== "detalle" && tab !== "precios" && <DownloadButtons f={f} />}
      <div className="page-tabs ov-subtabs">
        {tabs.map(([k, label]) => <button key={k} className={tab === k ? "page-tab active" : "page-tab"} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      {tab === "plata" && <MoneyTab f={f} />}
      {tab === "precios" && f.seesMoney && <PricesTab branchId={f.branchIds.length === 1 ? f.branchIds[0] : null} />}
      {tab === "cuando" && <WhenTab f={f} />}
      {tab === "control" && f.seesMoney && <ControlTab f={f} />}
      {tab === "sucursales" && f.seesMoney && <BranchesTab f={f} />}
      {tab === "detalle" && <Reports embedded />}
    </>
  );
}
