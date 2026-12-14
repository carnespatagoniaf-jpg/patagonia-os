import { useEffect, useMemo, useState } from "react";
import { parseAmount } from "../../lib/money";
import { quantityNumber } from "../sale/quantity";
import { formatMoney, localDateIso } from "../shifts/format";
import { useActiveBranch } from "../branches/BranchProvider";
import { FrigoLabels } from "./FrigoParts";
import { errorText, type FrigoData } from "./FrigoShared";
import {
  CATEGORIES,
  byOldest,
  compraTotals,
  formatDay,
  formatKg,
  isCompra,
  nextGarron,
  resizeCompraRows,
  sumKg,
  type CompraRow
} from "./frigo-logic";
import { buyMedias, listActiveSuppliers, voidCompra } from "./frigo-service";

// Compra en el gancho (migración 295): medias que se compran a otro frigorífico, cada una con sus kilos. Entran a
// cámara con su número y su etiqueta, la compra queda en la cuenta del proveedor, y salen por Salidas eligiendo cuáles.

type Supplier = { id: string; name: string };

export function FrigoCompra({ data, onChanged }: { data: FrigoData; onChanged: () => Promise<void> }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [labelsDtId, setLabelsDtId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [formKey, setFormKey] = useState(0);
  const camaras = data.camaras.filter((c) => c.active);

  useEffect(() => {
    listActiveSuppliers().then(setSuppliers).catch((err) => setMessage(errorText(err, "No se pudieron cargar los proveedores.")));
  }, []);

  const labelsDt = data.dts.find((d) => d.id === labelsDtId) ?? null;

  return (
    <>
      {message && <div className="message">{message}</div>}
      {labelsDt && (
        <FrigoLabels
          title={`Etiquetas · compra ${labelsDt.dtNumber} · ${labelsDt.producer}`}
          medias={data.medias.filter((m) => m.dtId === labelsDt.id).sort(byOldest)}
          data={data}
          onClose={() => setLabelsDtId(null)}
        />
      )}

      {camaras.length === 0 ? (
        <div className="message">Antes de cargar una compra, cargá las cámaras en la pestaña Cámaras.</div>
      ) : (
        <CompraForm
          key={formKey}
          data={data}
          suppliers={suppliers}
          onDone={async (dtId, text) => {
            await onChanged();
            setFormKey((k) => k + 1);
            setLabelsDtId(dtId);
            setMessage(text);
          }}
        />
      )}

      <CompraList data={data} onLabels={setLabelsDtId} onChanged={onChanged} onMessage={setMessage} />
    </>
  );
}

function CompraForm({ data, suppliers, onDone }: {
  data: FrigoData;
  suppliers: Supplier[];
  onDone: (dtId: string, message: string) => Promise<void>;
}) {
  const { branchId } = useActiveBranch();
  const camaras = data.camaras.filter((c) => c.active);
  const [supplierId, setSupplierId] = useState("");
  const [date, setDate] = useState(localDateIso());
  const [invoice, setInvoice] = useState("");
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [price, setPrice] = useState("");
  const [tax, setTax] = useState("");
  const [freight, setFreight] = useState("");
  const [count, setCount] = useState("");
  const [tropa, setTropa] = useState("");
  const [allCamara, setAllCamara] = useState(camaras[0]?.id ?? "");
  const [rows, setRows] = useState<CompraRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  // Número que va a tener la primera media: el mismo correlativo del día que la faena; lo confirma la base al guardar.
  const firstNumber = useMemo(() => nextGarron(data.medias, date), [data.medias, date]);
  const kgs = rows.map((r) => quantityNumber(r.kg));
  const weighed = kgs.filter((k) => k > 0).length;
  const priceN = price.trim() ? parseAmount(price) : 0;
  const taxN = tax.trim() ? parseAmount(tax) : 0;
  const totals = compraTotals(kgs, priceN, taxN);

  function changeCount(value: string) {
    setCount(value);
    const n = Math.round(quantityNumber(value));
    setRows((prev) => resizeCompraRows(prev, n > 0 ? n : 0, tropa, allCamara));
  }

  function applyTropa(value: string) {
    // La tropa de arriba se copia a las filas que todavía tenían la anterior (o ninguna).
    setRows((prev) => prev.map((r) => (r.tropa === tropa || !r.tropa ? { ...r, tropa: value } : r)));
    setTropa(value);
  }

  function applyCamara(id: string) {
    setAllCamara(id);
    setRows((prev) => prev.map((r) => ({ ...r, camaraId: id })));
  }

  function setRow(index: number, patch: Partial<CompraRow>) {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  }

  async function confirm() {
    if (!branchId) return setMessage("Elegí una sucursal.");
    if (!supplierId) return setMessage("Elegí el proveedor.");
    if (!(priceN > 0)) return setMessage("Poné el precio por kilo.");
    if (rows.length === 0) return setMessage("Poné cuántas medias son.");
    const missing = rows.map((r, i) => ({ r, n: i + 1 })).filter(({ r }) => !(quantityNumber(r.kg) > 0));
    if (missing.length) {
      return setMessage(`Faltan los kilos de ${missing.length} medias (fila ${missing.slice(0, 6).map((m) => m.n).join(", ")}${missing.length > 6 ? "…" : ""}).`);
    }
    const badTropa = rows.findIndex((r) => r.tropa.trim() && !/^\d+$/.test(r.tropa.trim()));
    if (badTropa >= 0) return setMessage(`La tropa de la fila ${badTropa + 1} tiene que ser un número.`);
    setBusy(true);
    setMessage("");
    try {
      const result = await buyMedias({
        branchId,
        supplierId,
        date,
        invoiceNumber: invoice,
        category,
        pricePerKg: priceN,
        tax: taxN,
        freight: freight.trim() ? parseAmount(freight) : 0,
        medias: rows.map((r) => ({ kg: Math.round(quantityNumber(r.kg) * 10) / 10, camaraId: r.camaraId, tropa: r.tropa, garron: r.garron })),
        notes: ""
      });
      await onDone(
        result.dt_id,
        `Compra cargada: ${result.medias} medias (n° ${result.first_number} al ${result.last_number}), ${formatKg(Number(result.total_kg))} kg, ${formatMoney(Number(result.total))} a la cuenta del proveedor. Ya están las etiquetas.`
      );
    } catch (err) {
      setMessage(errorText(err, "No se pudo guardar la compra."));
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-title"><h2>Compra en el gancho</h2></div>
      <p className="muted" style={{ marginTop: 0 }}>
        Cargá las medias que compraste, cada una con sus kilos. Cada una queda con su número y su etiqueta, y después las vendés desde Salidas eligiendo cuáles salen.
      </p>
      {suppliers.length === 0 && <div className="message">No hay proveedores cargados. Cargalo primero en Compras → Proveedores.</div>}

      <div className="cash-banner-form" style={{ flexWrap: "wrap", alignItems: "end" }}>
        <label className="field" style={{ width: 220 }}>
          Proveedor
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">Elegí…</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className="field" style={{ width: 160 }}>Fecha<input type="date" value={date} onChange={(e) => setDate(e.target.value || localDateIso())} /></label>
        <label className="field" style={{ width: 170 }}>Factura o remito<input value={invoice} onChange={(e) => setInvoice(e.target.value)} placeholder="0001-00001234" /></label>
        <label className="field" style={{ width: 150 }}>
          Categoría
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            <option value="Mezcla">Mezcla</option>
          </select>
        </label>
        <label className="field" style={{ width: 140 }}>Precio por kilo<input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="$" /></label>
        <label className="field" style={{ width: 160 }}>IVA y percepciones<input inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} placeholder="$ (si la factura trae)" /></label>
        <label className="field" style={{ width: 130 }}>Flete<input inputMode="decimal" value={freight} onChange={(e) => setFreight(e.target.value)} placeholder="$ (para el costo)" /></label>
      </div>

      <div className="cash-banner-form" style={{ flexWrap: "wrap", alignItems: "end", marginTop: 8 }}>
        <label className="field" style={{ width: 140 }}>Cuántas medias<input inputMode="numeric" value={count} onChange={(e) => changeCount(e.target.value)} placeholder="30" /></label>
        <label className="field" style={{ width: 170 }}>Tropa (si la trae)<input inputMode="numeric" value={tropa} onChange={(e) => applyTropa(e.target.value)} placeholder="Del proveedor" /></label>
        <label className="field" style={{ width: 180 }}>
          Cámara para todas
          <select value={allCamara} onChange={(e) => applyCamara(e.target.value)}>
            {camaras.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        {rows.length > 0 && (
          <span className="muted" style={{ paddingBottom: 10 }}>
            {weighed} de {rows.length} con kilos · {formatKg(totals.totalKg)} kg{weighed ? ` · promedio ${formatKg(totals.average)} kg` : ""}
          </span>
        )}
      </div>

      {rows.length > 0 && (
        <>
          <div style={{ overflowX: "auto", marginTop: 12 }}>
            <table className="data-table">
              <thead><tr><th>N°</th><th className="num">Kilos</th><th>Tropa</th><th>Garrón del proveedor</th><th>Cámara</th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td><strong>{firstNumber + i}</strong></td>
                    <td className="num">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={r.kg}
                        placeholder="0,0"
                        style={{ width: 90, textAlign: "right" }}
                        aria-label={`Kilos media ${i + 1}`}
                        onChange={(e) => setRow(i, { kg: e.target.value })}
                        onFocus={(e) => e.target.select()}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter") return;
                          e.preventDefault();
                          document.querySelector<HTMLInputElement>(`[aria-label="Kilos media ${i + 2}"]`)?.focus();
                        }}
                      />
                    </td>
                    <td><input inputMode="numeric" value={r.tropa} style={{ width: 90 }} aria-label={`Tropa media ${i + 1}`} onChange={(e) => setRow(i, { tropa: e.target.value })} /></td>
                    <td><input value={r.garron} style={{ width: 90 }} aria-label={`Garrón del proveedor media ${i + 1}`} onChange={(e) => setRow(i, { garron: e.target.value })} /></td>
                    <td>
                      <select value={r.camaraId} onChange={(e) => setRow(i, { camaraId: e.target.value })} aria-label={`Cámara media ${i + 1}`}>
                        {camaras.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 13 }}>
            Enter pasa a la media siguiente. Tropa y garrón del proveedor son opcionales. El número de cada media queda confirmado al guardar.
          </p>
          <div style={{ display: "grid", gap: 4, maxWidth: 380, margin: "8px 0 12px" }}>
            <Line label="Carne" value={`${formatKg(totals.totalKg)} kg × ${priceN > 0 ? formatMoney(priceN) : "$ —"}`} />
            <Line label="Subtotal" value={formatMoney(totals.lines)} />
            {taxN > 0 && <Line label="IVA y percepciones" value={formatMoney(taxN)} />}
            <Line label="A la cuenta del proveedor" value={formatMoney(totals.total)} strong />
          </div>
        </>
      )}

      {message && <div className="message">{message}</div>}
      <button onClick={() => void confirm()} disabled={busy || rows.length === 0}>{busy ? "Guardando…" : "Confirmar compra y hacer etiquetas"}</button>
    </section>
  );
}

function CompraList({ data, onLabels, onChanged, onMessage }: {
  data: FrigoData;
  onLabels: (dtId: string) => void;
  onChanged: () => Promise<void>;
  onMessage: (text: string) => void;
}) {
  const [voidingId, setVoidingId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const compras = data.dts.filter(isCompra).sort((a, b) => b.dtDate.localeCompare(a.dtDate));
  if (compras.length === 0) return null;

  async function confirmVoid(dtId: string) {
    setBusy(true);
    try {
      await voidCompra(dtId, reason);
      setVoidingId(null);
      await onChanged();
      onMessage("Compra anulada: se sacaron las medias de cámara y la deuda con el proveedor.");
    } catch (err) {
      onMessage(errorText(err, "No se pudo anular la compra."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" style={{ marginTop: 18 }}>
      <div className="panel-title"><h2>Compras cargadas</h2></div>
      <div style={{ overflowX: "auto" }}>
        <table className="data-table">
          <thead>
            <tr><th>Fecha</th><th>Proveedor</th><th>Factura</th><th className="num">Medias</th><th className="num">Kilos</th><th className="num">En cámara</th><th className="num">$ por kilo</th><th></th></tr>
          </thead>
          <tbody>
            {compras.map((d) => {
              const medias = data.medias.filter((m) => m.dtId === d.id);
              const stock = medias.filter((m) => !m.salidaId);
              const anySold = stock.length < medias.length;
              return (
                <tr key={d.id}>
                  <td>{formatDay(d.dtDate)}</td>
                  <td>{d.producer}<span className="muted" style={{ display: "block", fontSize: 12 }}>{d.category}</span></td>
                  <td>{d.dtNumber}</td>
                  <td className="num">{medias.length}</td>
                  <td className="num">{formatKg(sumKg(medias))}</td>
                  <td className="num">{stock.length} · {formatKg(sumKg(stock))} kg</td>
                  <td className="num">{d.price ? formatMoney(d.price) : "—"}</td>
                  <td>
                    <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button className="link-button" onClick={() => onLabels(d.id)}>Etiquetas</button>
                      {!anySold && <button className="link-button" onClick={() => { setVoidingId(d.id); setReason(""); }}>Anular</button>}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {voidingId && (
        <div className="cash-banner-form" style={{ flexWrap: "wrap", alignItems: "end", marginTop: 10 }}>
          <label className="field" style={{ width: 280 }}>Por qué se anula<input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
          <button className="danger" disabled={busy || !reason.trim()} onClick={() => void confirmVoid(voidingId)}>Anular la compra</button>
          <button className="secondary" onClick={() => setVoidingId(null)} disabled={busy}>No</button>
        </div>
      )}
      <p className="muted" style={{ fontSize: 13 }}>Una compra se puede anular mientras no haya salido ninguna de sus medias. La deuda y los pagos al proveedor se ven en Compras.</p>
    </section>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: strong ? 18 : undefined }}>
      <span className="muted">{label}</span>
      {strong ? <strong>{value}</strong> : <span>{value}</span>}
    </div>
  );
}
