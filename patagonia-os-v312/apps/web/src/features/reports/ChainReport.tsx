import { useEffect, useMemo, useState } from "react";
import { formatMoney } from "../shifts/format";
import { branchShares, runningOut, type ChainReport as Report } from "./chain-report";
import { fetchChainReport } from "./chain-report-service";

// Reportes de cadena (Supermercado, etapa 7, migración 258): cómo le va a cada sucursal, qué rota y qué está quieto.

const isoDay = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const daysAgo = (n: number) => isoDay(new Date(Date.now() - n * 86400000));
const qty = (v: number, unit: string) => (unit === "kg" ? `${v.toLocaleString("es-AR", { maximumFractionDigits: 2 })} kg` : v.toLocaleString("es-AR", { maximumFractionDigits: 0 }));
const pct = (v: number) => `${v.toLocaleString("es-AR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("es-AR") : "nunca");

export function ChainReport() {
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(daysAgo(0));
  const [report, setReport] = useState<Report | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"rotation" | "out" | "stale">("rotation");

  async function load() {
    setBusy(true);
    setMessage("");
    try {
      setReport(await fetchChainReport(from, to));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo armar el reporte.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo al entrar; después con el botón
  }, []);

  const shares = useMemo(() => (report ? branchShares(report.branches) : []), [report]);
  const totals = useMemo(() => shares.reduce((t, b) => ({ sales: t.sales + b.sales, tickets: t.tickets + b.tickets, margin: t.margin + b.margin }), { sales: 0, tickets: 0, margin: 0 }), [shares]);
  const out = useMemo(() => (report ? runningOut(report.products) : []), [report]);
  const staleValue = report?.stale.reduce((t, p) => t + p.value, 0) ?? 0;

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">REPORTES</p>
          <h1>Reportes de la cadena</h1>
          <p className="muted">Ventas y margen de cada sucursal, qué productos rotan, cuáles se están por acabar y la mercadería que no se mueve.</p>
        </div>
      </header>
      {message && <div className="message">{message}</div>}

      <section className="panel">
        <div className="form-grid no-stack" style={{ alignItems: "end" }}>
          <label>Desde<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>Hasta<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <div className="form-actions">
            <button type="button" disabled={busy} onClick={() => void load()}>{busy ? "Armando…" : "Ver"}</button>
            <button type="button" className="secondary" onClick={() => { setFrom(daysAgo(6)); setTo(daysAgo(0)); }}>7 días</button>
            <button type="button" className="secondary" onClick={() => { setFrom(daysAgo(29)); setTo(daysAgo(0)); }}>30 días</button>
          </div>
        </div>
      </section>

      {report && (
        <>
          <section className="panel" style={{ marginTop: 18 }}>
            <div className="panel-title"><h2>Sucursales</h2><span>{report.days} días</span></div>
            <div className="table-scroll">
              <table className="data-table">
                <thead><tr><th>Sucursal</th><th className="num">Ventas</th><th className="num">% de la cadena</th><th className="num">Tickets</th><th className="num">Ticket promedio</th><th className="num">Devoluciones</th><th className="num">Margen</th><th className="num">Margen %</th></tr></thead>
                <tbody>
                  {shares.map((b) => (
                    <tr key={b.branchId}>
                      <td>{b.name}</td><td className="num">{formatMoney(b.sales)}</td><td className="num">{pct(b.share)}</td>
                      <td className="num">{b.tickets.toLocaleString("es-AR")}</td><td className="num">{formatMoney(b.avgTicket)}</td>
                      <td className="num">{formatMoney(b.returns)}</td><td className="num">{formatMoney(b.margin)}</td><td className="num">{pct(b.marginPct)}</td>
                    </tr>
                  ))}
                  <tr style={{ fontWeight: 600 }}>
                    <td>Total</td><td className="num">{formatMoney(totals.sales)}</td><td className="num">100%</td><td className="num">{totals.tickets.toLocaleString("es-AR")}</td>
                    <td className="num">{formatMoney(totals.tickets ? Math.round(totals.sales / totals.tickets) : 0)}</td><td /><td className="num">{formatMoney(totals.margin)}</td>
                    <td className="num">{pct(totals.sales > 0 ? (totals.margin / totals.sales) * 100 : 0)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>El margen usa el costo de cada producto al momento de la venta (si no estaba cargado, el de hoy).</p>
          </section>

          <section className="panel" style={{ marginTop: 18 }}>
            <div className="tabs" role="tablist" style={{ display: "flex", gap: 8, marginBottom: 10 }}>
              <button type="button" className={tab === "rotation" ? "" : "secondary"} onClick={() => setTab("rotation")}>Rotación ({report.products.length})</button>
              <button type="button" className={tab === "out" ? "" : "secondary"} onClick={() => setTab("out")}>Se acaban en menos de 7 días ({out.length})</button>
              <button type="button" className={tab === "stale" ? "" : "secondary"} onClick={() => setTab("stale")}>Sin movimiento ({report.stale.length} · {formatMoney(staleValue)})</button>
            </div>
            {tab !== "stale" ? (
              <div className="table-scroll">
                <table className="data-table">
                  <thead><tr><th>Código</th><th>Producto</th><th className="num">Vendido</th><th className="num">Por día</th><th className="num">Stock (todas)</th><th className="num">Días de stock</th><th className="num">Venta $</th></tr></thead>
                  <tbody>
                    {(tab === "rotation" ? report.products : out).map((p) => (
                      <tr key={p.productId}>
                        <td>{p.code}</td><td>{p.name}</td><td className="num">{qty(p.sold, p.unit)}</td><td className="num">{qty(p.sold / Math.max(report.days, 1), p.unit)}</td>
                        <td className="num">{qty(p.stock, p.unit)}</td><td className="num">{p.daysOfStock === null ? "—" : p.daysOfStock.toLocaleString("es-AR")}</td><td className="num">{formatMoney(p.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead><tr><th>Código</th><th>Producto</th><th className="num">Stock (todas)</th><th className="num">Plata parada (al costo)</th><th>Última venta</th></tr></thead>
                  <tbody>
                    {report.stale.map((p) => (
                      <tr key={p.productId}><td>{p.code}</td><td>{p.name}</td><td className="num">{qty(p.stock, p.unit)}</td><td className="num">{formatMoney(p.value)}</td><td>{when(p.lastSale)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
