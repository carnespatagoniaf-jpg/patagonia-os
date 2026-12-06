import { useEffect, useState } from "react";
import { AlertTriangle, Calculator, ChevronDown, ChevronLeft, ChevronRight, ClipboardCheck, Flag, Lock, Pencil, Plus, Printer } from "lucide-react";
import { parseAmount } from "../../lib/money";
import { useActiveBranch } from "../branches/BranchProvider";
import { Profitability } from "../profitability/Profitability";
import { closeProfitabilityPeriod } from "../profitability/profitability-service";
import { useProfitability } from "../profitability/useProfitability";
import { addDaysIso, todayIso } from "../shifts/format";
import { daysBetween } from "./owner-summary";
import { mondayOf, simulate, waterfall, weeklyClose } from "./reports-logic";
import { loadProfit, loadWeek, type ProfitData, type WeekData } from "./reports-service";
import { Help, Loading, MiniBar, dmy, money, pctText, usePeriodFilter } from "./ui-bits";

// Rentabilidad (rediseño aprobado por el dueño, 2026-12): "¿Cuánto gané?". Lo de antes queda en "Más opciones".

const DAY_NAMES = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const amountText = (n: number) => Math.round(n).toLocaleString("es-AR");

function FixedCosts() {
  const { activeBranch } = useActiveBranch();
  const { fixedCosts, addFixedCost, editFixedCost } = useProfitability();
  const [editing, setEditing] = useState<string | "nuevo" | null>(null);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const total = fixedCosts.reduce((s, f) => s + f.monthlyAmount, 0);

  async function save() {
    try {
      const value = parseAmount(amount);
      if (!name.trim()) throw new Error("Poné un nombre (por ejemplo, Alquiler).");
      if (!Number.isFinite(value) || value < 0) throw new Error("El monto no es válido.");
      if (editing === "nuevo") await addFixedCost({ name: name.trim(), monthlyAmount: value });
      else if (editing) await editFixedCost({ id: editing, name: name.trim(), monthlyAmount: value, active: true });
      setEditing(null);
      setMessage(null);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "No se pudo guardar.");
    }
  }
  async function remove(id: string) {
    const f = fixedCosts.find((x) => x.id === id);
    if (!f || !window.confirm(`¿Sacar "${f.name}"? Deja de restarse en la cuenta.`)) return;
    await editFixedCost({ id, name: f.name, monthlyAmount: f.monthlyAmount, active: false });
  }

  return (
    <section className="panel" style={{ marginTop: 16 }}>
      <div className="panel-title">
        <h2>Mis gastos fijos del mes{activeBranch ? ` · ${activeBranch.name}` : ""}</h2>
        <button className="secondary" onClick={() => { setEditing("nuevo"); setName(""); setAmount(""); }}><Plus size={16} /> Agregar gasto fijo</button>
      </div>
      <p className="muted" style={{ margin: "-6px 0 10px", fontSize: 13 }}>Lo que pagás todos los meses y <b>no</b> cargás como gasto en Tesorería (por ejemplo, el alquiler si lo pagás por afuera). Si ya lo cargás en Tesorería, no lo pongas acá: se restaría dos veces.</p>
      {editing && (
        <div className="ws-form-row" style={{ marginBottom: 12 }}>
          <label className="ws-field ws-grow">Nombre<input placeholder="Alquiler" value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="ws-field">Por mes $<input type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ width: 150 }} /></label>
          <button onClick={save}>Guardar</button>
          <button className="secondary" onClick={() => setEditing(null)}>Cancelar</button>
        </div>
      )}
      {message && <div className="message warning">{message}</div>}
      {fixedCosts.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>Todavía no cargaste gastos fijos en este local.</p>
      ) : (
        <div className="ov-fixed">
          {fixedCosts.map((f) => (
            <div key={f.id} className="ov-fixed-row">
              <span>{f.name} <button className="link-button" onClick={() => { setEditing(f.id); setName(f.name); setAmount(String(f.monthlyAmount).replace(".", ",")); }} aria-label={`Editar ${f.name}`}><Pencil size={13} /></button> <button className="link-button" onClick={() => remove(f.id)}>Sacar</button></span>
              <b>{money(f.monthlyAmount)}</b>
              <small className="muted">{total > 0 ? pctText((f.monthlyAmount / total) * 100) : ""}</small>
            </div>
          ))}
          <div className="ov-fixed-row total"><span>Total por mes</span><b>{money(total)}</b><small /></div>
        </div>
      )}
    </section>
  );
}

function PeriodView() {
  const f = usePeriodFilter("mes");
  const [data, setData] = useState<ProfitData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [priceUp, setPriceUp] = useState(5);
  const [wasteDown, setWasteDown] = useState(2);
  const [moreKilos, setMoreKilos] = useState(0);

  useEffect(() => {
    if (f.branchIds.length === 0) return;
    let cancelled = false;
    setData(null);
    setError(null);
    loadProfit(f.branchIds, f.range)
      .then((d) => !cancelled && setData(d))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "No se pudo calcular."));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.key]);

  const days = daysBetween(f.range.from, f.range.to);
  const fixed = (data?.fixed ?? []).map((x) => ({ name: x.name, amount: Math.round((x.monthlyAmount / 30) * days) }));
  const fixedMonthly = (data?.fixed ?? []).reduce((s, x) => s + x.monthlyAmount, 0);
  const lines = data ? waterfall(data.result, fixed) : [];
  const net = lines.at(-1)?.amount ?? 0;
  const r = data?.result;
  const margin = r && r.sales > 0 ? r.grossProfit / r.sales : 0;
  // Lo que se va por mes sin importar cuánto vendas: costos fijos + gastos, sueldos y mermas del período llevados a 30 días.
  const monthlyNeeds = r ? fixedMonthly + ((r.expenses + r.salaries + r.stockLoss + r.wasteLoss) / days) * 30 : 0;
  const breakEven = margin > 0 && monthlyNeeds > 0 ? Math.round(monthlyNeeds / margin / 1000) * 1000 : null;
  const monthlySales = r ? (r.sales / days) * 30 : 0;
  const progress = breakEven ? monthlySales / breakEven : 0;
  const sim = r ? simulate({ sales: r.sales, cost: r.cost, net }, { priceUpPct: priceUp, moreKilosPct: moreKilos, wasteDownPts: wasteDown }) : null;
  const servicesPaid = r?.expenseLines.find((l) => l.category === "servicios")?.amount ?? 0;

  return (
    <>
      {f.bar}
      {error && <div className="message warning">{error}</div>}
      {!data && !error ? (
        <Loading />
      ) : data && r ? (
        <>
          <div className="ov-grid">
            <section className="panel">
              <div className="panel-title">
                <h2>La cuenta del período</h2>
                <Help text="Arranca con lo que vendiste y le va restando cada cosa. La barra muestra cuánto de cada $100 vendidos se fue en eso. Los costos fijos se reparten por día." />
              </div>
              <div className="ov-fall">
                {lines.map((l) => {
                  const w = r.sales > 0 ? (Math.abs(l.amount) / r.sales) * 100 : 0;
                  return (
                    <div key={l.label} className={`ov-fall-row ${l.kind}${l.kind === "end" && l.amount < 0 ? " neg" : ""}`}>
                      <span className="ov-fall-label">{l.kind === "minus" ? "− " : l.kind === "start" ? "" : "= "}{l.label}</span>
                      <span className="ov-fall-bar"><i style={{ width: `${Math.max(Math.min(w, 100), 1)}%` }} /></span>
                      <b className="ov-fall-num">{l.amount < 0 ? "− " : ""}{money(Math.abs(l.amount))}</b>
                      <small className="ov-fall-pct">{pctText(w)}</small>
                    </div>
                  );
                })}
              </div>
              {r.estimatedSales > 0 && <p className="muted" style={{ fontSize: 12.5, margin: "10px 0 0" }}>{money(r.estimatedSales)} de ventas sin costo conocido se calcularon con el mismo % que el resto.</p>}
              {fixedMonthly > 0 && servicesPaid > 0 && <div className="ov-note warn"><AlertTriangle size={16} /> Cargaste {money(servicesPaid)} en "Servicios" en Tesorería. Si alguno también está en gastos fijos, se resta dos veces.</div>}
              <p className="muted" style={{ fontSize: 12.5, margin: "10px 0 0" }}>No se restan los pagos a proveedores (ya están en lo que costó la mercadería) ni los pases entre cuentas.</p>
            </section>

            <section className="panel">
              <div className="panel-title">
                <h2><Flag size={18} /> Para no perder plata</h2>
                <Help text="Lo que tenés que vender por mes para cubrir todos los gastos con lo que te deja la mercadería. Lo que vendas arriba de eso es ganancia." />
              </div>
              {breakEven === null ? (
                <p className="muted" style={{ margin: 0 }}>Se calcula cuando hay ventas con costo y algún gasto en el período.</p>
              ) : (
                <>
                  <div className="ov-be-big">{money(breakEven)}<small> por mes</small></div>
                  <p className="muted" style={{ margin: "0 0 14px" }}>Unos <b>{money(Math.round(breakEven / 26 / 1000) * 1000)}</b> por día, abriendo 26 días.</p>
                  <div className="ov-progress">
                    <i style={{ width: `${(Math.min(progress, 1.5) / 1.5) * 100}%`, background: progress >= 1 ? undefined : "#e8a23a" }} />
                    <span className="ov-progress-mark" style={{ left: `${(1 / 1.5) * 100}%` }} />
                  </div>
                  <div className="ov-progress-labels"><span>$ 0</span><span style={{ left: `${(1 / 1.5) * 100}%` }}>mínimo</span></div>
                  <div className={`ov-note ${progress >= 1 ? "good" : "warn"}`} style={{ marginTop: 14 }}>
                    {progress >= 1 ? (
                      <>A este ritmo vendés {money(monthlySales)} por mes: <b>{money(monthlySales - breakEven)} arriba del mínimo</b>.</>
                    ) : (
                      <>A este ritmo vendés {money(monthlySales)} por mes: <b>te faltan {money(breakEven - monthlySales)}</b> para cubrir los gastos.</>
                    )}
                  </div>
                </>
              )}
            </section>
          </div>

          {sim && r.sales > 0 && (
            <section className="panel" style={{ marginTop: 16 }}>
              <div className="panel-title">
                <h2><Calculator size={18} /> ¿Y si…?</h2>
                <Help text="Mové las barritas para ver cuánto ganarías de más en este período. Es una cuenta aproximada: los gastos quedan igual." />
              </div>
              <div className="ov-sim">
                <div className="ov-sim-controls">
                  <label className="ov-slider"><span>Subo los precios <b>{priceUp}%</b></span><input type="range" min={0} max={20} step={1} value={priceUp} onChange={(e) => setPriceUp(Number(e.target.value))} /></label>
                  <label className="ov-slider"><span>Bajo la merma <b>{wasteDown} {wasteDown === 1 ? "punto" : "puntos"}</b> (lo que me cuesta la mercadería)</span><input type="range" min={0} max={10} step={1} value={wasteDown} onChange={(e) => setWasteDown(Number(e.target.value))} /></label>
                  <label className="ov-slider"><span>Vendo <b>{moreKilos}%</b> {moreKilos < 0 ? "menos" : "más"} kilos</span><input type="range" min={-20} max={30} step={1} value={moreKilos} onChange={(e) => setMoreKilos(Number(e.target.value))} /></label>
                </div>
                <div className={`ov-sim-result ${sim.extra >= 0 ? "good" : "bad"}`}>
                  <span>Ganarías en este período</span>
                  <b>{sim.extra >= 0 ? "+ " : "− "}{money(Math.abs(sim.extra))}</b>
                  <small>Te quedarían {money(sim.net)} en vez de {money(net)}</small>
                </div>
              </div>
            </section>
          )}
        </>
      ) : null}
      <FixedCosts />
    </>
  );
}

function WeekView() {
  const { branchId, activeBranch } = useActiveBranch();
  const [monday, setMonday] = useState(() => addDaysIso(mondayOf(todayIso()), -7));
  const [data, setData] = useState<WeekData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const sunday = addDaysIso(monday, 6);
  const [showInvoices, setShowInvoices] = useState(false);

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    setData(null);
    setError(null);
    setMessage(null);
    loadWeek(branchId, monday)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setStart(d.stockStart ? amountText(d.stockStart.total) : "");
        setEnd(d.stockEnd ? amountText(d.stockEnd.total) : "");
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "No se pudo cargar la semana."));
    return () => {
      cancelled = true;
    };
  }, [branchId, monday]);

  if (error) return <div className="message warning">{error}</div>;
  if (!data) return <Loading />;

  const byDay = Array.from({ length: 7 }, (_, i) => {
    const date = addDaysIso(monday, i);
    return { date, total: data.days.filter((d) => d.date === date).reduce((s, d) => s + d.amount, 0) };
  });
  const maxDay = Math.max(...byDay.map((d) => d.total), 1);
  const sales = data.result.sales;
  const purchases = data.purchases.reduce((s, p) => s + p.total, 0);
  // Compras agrupadas por proveedor ("Frigorífico San Lorenzo · 6 compras"), de la más grande a la más chica.
  const bySupplier = [...data.purchases.reduce((m, p) => m.set(p.supplier, [...(m.get(p.supplier) ?? []), p.total]), new Map<string, number[]>()).entries()]
    .map(([name, totals]) => ({ label: `${name}${totals.length > 1 ? ` · ${totals.length} compras` : ""}`, total: totals.reduce((s, t) => s + t, 0) }))
    .sort((a, b) => b.total - a.total);
  const fixedWeek = Math.round((data.fixedMonthly / 30) * 7);
  const expenseLines = [
    ...(data.result.salaries > 0 ? [{ label: "Sueldos y vales", amount: data.result.salaries }] : []),
    ...data.result.expenseLines.filter((e) => e.amount > 0).map((e) => ({ label: e.label, amount: e.amount })),
    ...(fixedWeek > 0 ? [{ label: "Gastos fijos (la parte de la semana)", amount: fixedWeek }] : [])
  ];
  const hasCounts = start.trim() !== "" && end.trim() !== "";
  const w = weeklyClose({
    sales,
    stockStart: parseAmount(start || "0") || 0,
    purchases,
    stockEnd: parseAmount(end || "0") || 0,
    expenses: expenseLines.reduce((s, e) => s + e.amount, 0),
    systemCost: data.result.cost
  });

  async function close() {
    if (!branchId || !hasCounts) return;
    try {
      await closeProfitabilityPeriod({ branchId, periodStart: monday, periodEnd: sunday, stockStart: w.stockStart, stockEnd: w.stockEnd });
      setMessage("Semana cerrada. Queda guardada en Más opciones → Cierres guardados.");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "No se pudo cerrar la semana.");
    }
  }

  return (
    <div className="print-area">
      <div className="ov-week-bar">
        <button className="secondary ov-icon-btn no-print" aria-label="Semana anterior" onClick={() => setMonday(addDaysIso(monday, -7))}><ChevronLeft size={18} /></button>
        <div><b>Lunes {dmy(monday).slice(0, 5)} al domingo {dmy(sunday).slice(0, 5)}</b><span className="muted">{activeBranch?.name ?? ""}</span></div>
        <button className="secondary ov-icon-btn no-print" aria-label="Semana siguiente" onClick={() => setMonday(addDaysIso(monday, 7))}><ChevronRight size={18} /></button>
      </div>
      {message && <div className="message">{message}</div>}

      <div className="ov-grid">
        <section className="panel">
          <div className="panel-title"><h2>1. Lo que vendí</h2><Help text="Lo que se cobró cada día en Mostrador más lo vendido a cuenta corriente." /></div>
          {byDay.map((d) => (
            <div key={d.date} className="ov-dayrow">
              <span>{DAY_NAMES[new Date(`${d.date}T12:00:00`).getDay()]} {d.date.slice(8)}</span>
              <MiniBar value={d.total} max={maxDay} tone={d.total === maxDay && d.total > 0 ? "ok" : "brand"} />
              <b>{money(d.total)}</b>
            </div>
          ))}
          <div className="ov-dayrow total"><span>Total de la semana</span><span /><b>{money(sales)}</b></div>
        </section>

        <section className="panel">
          <div className="panel-title"><h2><ClipboardCheck size={18} /> Conteo de stock</h2><Help text="Lo que había en la cámara y la heladera, al costo: el lunes antes de abrir y el domingo al cerrar. Se completa con tus conteos de Más opciones → Conteos de stock; si no, escribilo acá." /></div>
          <label className="ov-count">
            <span>Stock del <b>lunes a la mañana</b></span>
            <div><span>$</span><input type="text" inputMode="decimal" value={start} placeholder="0" onChange={(e) => setStart(e.target.value)} /></div>
            <small className="muted">{data.stockStart ? `Del conteo del ${dmy(data.stockStart.date)}` : "No hay un conteo hasta el lunes: escribilo"}</small>
          </label>
          <label className="ov-count">
            <span>Stock del <b>domingo al cierre</b></span>
            <div><span>$</span><input type="text" inputMode="decimal" value={end} placeholder="0" onChange={(e) => setEnd(e.target.value)} /></div>
            <small className="muted">{data.stockEnd ? `Del conteo del ${dmy(data.stockEnd.date)}` : "No hay un conteo de esta semana: escribilo"}</small>
          </label>
        </section>
      </div>

      {!hasCounts ? (
        <section className="panel" style={{ marginTop: 16 }}>
          <p className="muted" style={{ margin: 0 }}>Cargá el stock del lunes y del domingo para hacer la cuenta de la semana.</p>
        </section>
      ) : (
        <>
          <section className="panel" style={{ marginTop: 16 }}>
            <div className="panel-title"><h2>2. Lo que me costó la mercadería que vendí</h2><Help text="Stock del lunes + lo que compraste en la semana − lo que quedó el domingo. Las compras salen solas de Compras." /></div>
            <div className="ov-ledger">
              <div className="ov-ledger-row strong"><span>Stock del lunes a la mañana</span><b>{money(w.stockStart)}</b></div>
              {data.purchases.length === 0 && <div className="ov-ledger-row plus"><span>+ No hay compras cargadas esta semana</span><b>$ 0</b></div>}
              {(showInvoices ? data.purchases.map((p) => ({ label: `${DAY_NAMES[new Date(`${p.date}T12:00:00`).getDay()]}: ${p.supplier}${p.invoice ? ` · ${p.invoice}` : ""}`, total: p.total })) : bySupplier).map((p, i) => (
                <div key={i} className="ov-ledger-row plus"><span>+ {p.label}</span><b>{money(p.total)}</b></div>
              ))}
              {data.purchases.length > 1 && (
                <button className="ov-more no-print" style={{ margin: "4px 0" }} onClick={() => setShowInvoices((v) => !v)}>{showInvoices ? "Ver por proveedor" : `Ver las ${data.purchases.length} facturas`} →</button>
              )}
              <div className="ov-ledger-row minus"><span>− Stock del domingo al cierre</span><b>− {money(w.stockEnd)}</b></div>
              <div className="ov-ledger-row result"><span>= Lo que me costó lo vendido</span><b>{money(w.goodsCost)} {w.goodsPct !== null && <small>{pctText(w.goodsPct)} de lo vendido</small>}</b></div>
            </div>
          </section>

          <div className="ov-grid" style={{ marginTop: 16 }}>
            <section className="panel">
              <div className="panel-title"><h2>3. La cuenta de la semana</h2></div>
              <div className="ov-ledger">
                <div className="ov-ledger-row strong"><span>Lo que vendí</span><b>{money(w.sales)}</b></div>
                <div className="ov-ledger-row minus"><span>− Lo que me costó la mercadería</span><b>− {money(w.goodsCost)}</b></div>
                <div className="ov-ledger-row sub"><span>= Me deja la mercadería</span><b>{money(w.gross)} {w.sales > 0 && <small>{pctText((w.gross / w.sales) * 100)}</small>}</b></div>
                {expenseLines.map((e) => <div key={e.label} className="ov-ledger-row minus"><span>− {e.label}</span><b>− {money(e.amount)}</b></div>)}
                <div className={`ov-ledger-row result ${w.net < 0 ? "neg" : ""}`}><span>= Me quedó en la semana</span><b>{money(w.net)} {w.netPct !== null && <small>{pctText(w.netPct)}</small>}</b></div>
              </div>
            </section>

            <section className="panel">
              <div className="panel-title"><h2><AlertTriangle size={18} /> Merma que no se anotó</h2><Help text="Con el costo de cada producto vendido, la mercadería tendría que haber costado lo que dice el sistema. Lo que da de más el conteo se perdió sin anotarse: recortes, decomisos sin cargar, regalos o algo que se fue sin cobrar. Si da muy distinto, revisá que las compras de la semana estén cargadas." /></div>
              <div className="ov-compare">
                <div><span>Según el conteo</span><b>{money(w.goodsCost)}</b></div>
                <div><span>Según lo vendido</span><b>{money(w.systemCost)}</b></div>
              </div>
              <div className={`ov-note ${w.unrecorded > 0 ? "warn" : "good"}`}>
                {w.unrecorded > 0 ? <>Se te fueron <b>{money(w.unrecorded)}</b> de mercadería sin anotar{w.sales > 0 ? ` (${pctText((w.unrecorded / w.sales) * 100)} de lo vendido)` : ""}.</> : <>El conteo da parecido o menos que lo vendido: no se ve merma sin anotar.</>}
              </div>
            </section>
          </div>

          <div className="ov-actions no-print">
            <button onClick={close}><Lock size={17} /> Cerrar la semana</button>
            <button className="secondary" onClick={() => window.print()}><Printer size={17} /> Imprimir</button>
          </div>
        </>
      )}
    </div>
  );
}

export function ProfitHome() {
  const [view, setView] = useState<"periodo" | "semana">("periodo");
  const [more, setMore] = useState(false);
  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">RENTABILIDAD</p>
          <h1>¿Cuánto gané?</h1>
          <p className="muted">De lo que vendiste, cuánto se fue en mercadería y gastos, y cuánto te quedó.</p>
        </div>
      </header>
      <div className="page-tabs ov-subtabs no-print">
        <button className={view === "periodo" ? "page-tab active" : "page-tab"} onClick={() => setView("periodo")}>Por período</button>
        <button className={view === "semana" ? "page-tab active" : "page-tab"} onClick={() => setView("semana")}>Cierre semanal</button>
      </div>
      {view === "periodo" ? <PeriodView /> : <WeekView />}
      <button className="ov-moreopts no-print" onClick={() => setMore((v) => !v)}>
        <ChevronDown size={16} style={{ transform: more ? "rotate(180deg)" : undefined }} /> Más opciones: conteos de stock, cierres guardados, compras y movimientos de caja
      </button>
      {more && <div className="no-print" style={{ marginTop: 10 }}><Profitability embedded /></div>}
    </>
  );
}
