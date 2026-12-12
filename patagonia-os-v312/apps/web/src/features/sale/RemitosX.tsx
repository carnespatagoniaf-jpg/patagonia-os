import { useEffect, useMemo, useState } from "react";
import { formatMoney } from "../shifts/format";
import { formatRemitoNumber, remitoMatches, remitoRef, type SavedRemito } from "./remito-x";
import { listRemitosX } from "./remito-x-service";
import { ReceiptView } from "./SaleReceipts";
import type { ReceiptState } from "./sale-model";
import { buildReceiptTicket } from "./sale-tickets";
import { isThermalPrinterPaired, printBytes } from "./thermal-printer";

// Remitos X (Supermercado, migración 259): buscar un remito por número, cliente o CUIT/DNI y reimprimirlo igual que
// salió de la caja.

const isoDay = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const daysAgo = (n: number) => isoDay(new Date(Date.now() - n * 86400000));
const docLabel = (doc: string) => (doc.length === 11 ? `${doc.slice(0, 2)}-${doc.slice(2, 10)}-${doc.slice(10)}` : doc);

function receiptOf(r: SavedRemito): ReceiptState {
  return {
    items: r.items.map((i) => ({ name: i.name, unit: i.unit, quantity: i.quantity, unitPrice: i.unitPrice, discountAmount: i.discount })),
    saleDiscount: r.discount,
    saleSurcharge: r.surcharge,
    total: r.total,
    soldAt: r.createdAt,
    paymentSummary: "",
    amountTendered: null,
    change: null,
    remito: { number: r.number, ref: remitoRef(r.saleId), customerName: r.customerName, customerDoc: r.customerDoc }
  };
}

export function RemitosX() {
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(daysAgo(0));
  const [list, setList] = useState<SavedRemito[]>([]);
  const [query, setQuery] = useState("");
  const [branch, setBranch] = useState("");
  const [selected, setSelected] = useState<SavedRemito | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    setMessage("");
    try {
      setList(await listRemitosX(from, to, null));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudieron traer los remitos.");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo al entrar; después con el botón
  }, []);

  const branches = useMemo(() => [...new Map(list.map((r) => [r.branchId, r.branchName])).entries()], [list]);
  const shown = useMemo(() => list.filter((r) => (!branch || r.branchId === branch) && remitoMatches(r, query)), [list, branch, query]);

  async function reprint(r: SavedRemito, copies = 1) {
    setMessage("");
    try {
      if (await isThermalPrinterPaired()) {
        const bytes = buildReceiptTicket(receiptOf(r), r.branchName);
        for (let i = 0; i < copies; i++) await printBytes(bytes);
        return;
      }
    } catch (err) {
      setMessage(err instanceof Error ? `No salió por la térmica: ${err.message}` : "No salió por la térmica.");
    }
    for (let i = 0; i < copies; i++) window.print();
  }

  return (
    <div>
      <header className="page-header no-print">
        <div>
          <p className="eyebrow">VENTAS</p>
          <h1>Remitos X</h1>
          <p className="muted">Buscá un remito por número, cliente o CUIT/DNI y reimprimilo. Cada sucursal tiene su propia numeración.</p>
        </div>
      </header>
      {message && <div className="message no-print">{message}</div>}

      <section className="panel no-print">
        <div className="form-grid no-stack" style={{ alignItems: "end" }}>
          <label>Buscar<input value={query} placeholder="N°, cliente o CUIT/DNI" onChange={(e) => setQuery(e.target.value)} autoFocus /></label>
          <label>Desde<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>Hasta<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          {branches.length > 1 && (
            <label>Sucursal
              <select value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">Todas</option>
                {branches.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          )}
          <div className="form-actions"><button type="button" disabled={busy} onClick={() => void load()}>{busy ? "Buscando…" : "Traer"}</button></div>
        </div>
      </section>

      <section className="panel no-print" style={{ marginTop: 18 }}>
        <div className="panel-title"><h2>Remitos</h2><span>{shown.length}{list.length === 500 ? " (los últimos 500: acortá las fechas)" : ""}</span></div>
        {shown.length === 0 ? (
          <p className="muted">{list.length === 0 ? "No hay remitos en esas fechas." : "Ningún remito coincide con la búsqueda."}</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>N°</th><th>Fecha</th><th>Sucursal</th><th>Cliente</th><th>CUIT/DNI</th><th className="num">Total</th><th /></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} style={{ cursor: "pointer", background: selected?.id === r.id ? "var(--accent-soft, #fdeeed)" : undefined }} onClick={() => setSelected(r)}>
                    <td><strong>{formatRemitoNumber(r.number)}</strong></td>
                    <td>{new Date(r.createdAt).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" })}</td>
                    <td>{r.branchName}</td>
                    <td>{r.customerName || "—"}</td>
                    <td>{r.customerDoc ? docLabel(r.customerDoc) : "—"}</td>
                    <td className="num">{formatMoney(r.total)}</td>
                    <td>{r.voided ? <span className="setting-status">Venta anulada</span> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selected && (
        <>
          {selected.voided && <div className="message no-print" style={{ marginTop: 18 }}>Ojo: la venta de este remito está anulada.</div>}
          <ReceiptView
            title={`Remito X N° ${formatRemitoNumber(selected.number)}`}
            receipt={receiptOf(selected)}
            branchName={selected.branchName}
            thermalPrintBusy={false}
            onPrint={(copies) => void reprint(selected, copies)}
            onThermalPrint={() => void reprint(selected)}
          />
        </>
      )}
    </div>
  );
}
