import { useEffect, useMemo, useState } from "react";
import { parseAmount } from "../../lib/money";
import { quantityNumber } from "../sale/quantity";
import { formatMoney, localDateIso } from "../shifts/format";
import { errorText, type FrigoData } from "./FrigoShared";
import {
  BYPRODUCT_KINDS,
  PRICE_BASIS_LABELS,
  SERVICE_BASIS_LABELS,
  formatDay,
  formatKg,
  formatPct,
  isCompra,
  tropaEconomics,
  type ByproductKind,
  type FrigoDt,
  type PriceBasis,
  type ServiceBasis,
  type TropaEconomics
} from "./frigo-logic";
import { addByproduct, chargeService, listActiveCustomers, saveDtCosts, setDtOwner, voidByproduct, voidService } from "./frigo-service";

// Tropas y ganancia (migración 248): costo de la hacienda, rendimiento (gancho / vivo), lo vendido, los subproductos y
// la ganancia de cada tropa. La faena a terceros no tiene costo: se le cobra el servicio al dueño de la hacienda.

type Customer = { id: string; name: string };

export function FrigoTropas({ data, onChanged }: { data: FrigoData; onChanged: () => Promise<void> }) {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    listActiveCustomers().then(setCustomers).catch((err) => setMessage(errorText(err, "No se pudieron cargar los clientes.")));
  }, []);

  const customerName = useMemo(() => new Map(customers.map((c) => [c.id, c.name])), [customers]);
  const rows = useMemo(
    () =>
      data.dts
        .filter((d) => d.status === "faenado")
        .sort((a, b) => (b.slaughterDate ?? "").localeCompare(a.slaughterDate ?? "") || (b.tropa ?? 0) - (a.tropa ?? 0))
        .map((dt) => ({ dt, e: tropaEconomics(dt, data.medias, data.salidas, data.byproducts) })),
    [data]
  );
  const selected = rows.find((r) => r.dt.id === selectedId) ?? null;

  const withResult = rows.filter((r) => r.e.result !== null);
  const totalResult = withResult.reduce((t, r) => t + (r.e.result ?? 0), 0);
  const withYield = rows.filter((r) => r.e.yieldRatio !== null);
  const avgYield = withYield.length
    ? withYield.reduce((t, r) => t + r.e.ganchoKg, 0) / withYield.reduce((t, r) => t + (r.dt.liveKg ?? 0), 0)
    : null;
  const missingCost = rows.filter((r) => !r.dt.ownerCustomerId && r.e.totalCost === null).length;
  const pendingService = rows.filter((r) => r.dt.ownerCustomerId && !r.dt.serviceChargeId).length;

  return (
    <>
      {message && <div className="message">{message}</div>}
      <section className="kpi-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        <Kpi title="Ganancia de las tropas" value={formatMoney(totalResult)} detail={`${withResult.length} de ${rows.length} tropas con costo`} />
        <Kpi title="Rendimiento promedio" value={avgYield ? formatPct(avgYield) : "—"} detail={withYield.length ? `${withYield.length} tropas con kilos vivos` : "cargá los kilos vivos"} />
        <Kpi title="Tropas sin costo" value={String(missingCost)} detail={missingCost ? "cargales el precio de la hacienda" : "todas tienen costo"} />
        <Kpi title="Servicios sin cobrar" value={String(pendingService)} detail="faena a terceros" />
      </section>

      {selected && (
        <TropaDetail
          key={selected.dt.id}
          dt={selected.dt}
          e={selected.e}
          data={data}
          customers={customers}
          ownerName={selected.dt.ownerCustomerId ? customerName.get(selected.dt.ownerCustomerId) ?? "un cliente" : null}
          onClose={() => setSelectedId(null)}
          onChanged={onChanged}
        />
      )}

      <section className="panel" style={{ marginTop: 18 }}>
        <div className="panel-title"><h2>Tropas faenadas y compras en el gancho</h2></div>
        {rows.length === 0 ? (
          <p className="muted">Todavía no hay faenas. La ganancia aparece cuando faenás un DT y le cargás el costo.</p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Tropa</th><th>Faena</th><th>Hacienda</th><th className="num">Cab.</th><th className="num">Kg vivo</th><th className="num">Kg gancho</th>
                  <th className="num">Rend.</th><th className="num">Costo/kg</th><th className="num">Vendido</th><th className="num">Ganancia</th><th></th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ dt, e }) => (
                  <tr key={dt.id} style={{ background: dt.id === selectedId ? "#fff1f1" : undefined }}>
                    <td>{isCompra(dt) ? <>Compra<span className="muted" style={{ display: "block", fontSize: 12 }}>{dt.dtNumber}</span></> : dt.tropa}</td>
                    <td>{formatDay(dt.slaughterDate)}</td>
                    <td>
                      {dt.producer}
                      {dt.ownerCustomerId && <span className="muted" style={{ display: "block", fontSize: 12 }}>De {customerName.get(dt.ownerCustomerId) ?? "un cliente"} (a terceros)</span>}
                    </td>
                    <td className="num">{dt.heads}</td>
                    <td className="num">{dt.liveKg ? formatKg(dt.liveKg) : "—"}</td>
                    <td className="num">{formatKg(e.ganchoKg)}</td>
                    <td className="num">{e.yieldRatio ? formatPct(e.yieldRatio) : "—"}</td>
                    <td className="num">{e.costPerKg ? formatMoney(e.costPerKg) : dt.ownerCustomerId ? "—" : <span className="muted">falta</span>}</td>
                    <td className="num">{dt.ownerCustomerId ? "—" : formatMoney(e.soldRevenue)}</td>
                    <td className="num" style={{ color: (e.result ?? 0) < 0 ? "#8b1e1e" : undefined }}>{e.result === null ? "—" : formatMoney(e.result)}</td>
                    <td><button className="link-button" onClick={() => setSelectedId(dt.id === selectedId ? null : dt.id)}>{dt.id === selectedId ? "Cerrar" : "Ver"}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function TropaDetail({ dt, e, data, customers, ownerName, onClose, onChanged }: {
  dt: FrigoDt;
  e: TropaEconomics;
  data: FrigoData;
  customers: Customer[];
  ownerName: string | null;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const anySold = data.medias.some((m) => m.dtId === dt.id && m.salidaId);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    setMessage("");
    try {
      await fn();
      await onChanged();
      setMessage(label);
    } catch (err) {
      setMessage(errorText(err, "No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" style={{ marginTop: 18 }}>
      <div className="panel-title" style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <h2 style={{ margin: 0 }}>{isCompra(dt) ? `Compra en el gancho ${dt.dtNumber}` : `Tropa ${dt.tropa}`} · {dt.producer}</h2>
        <button className="secondary" onClick={onClose}>Cerrar</button>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        {isCompra(dt)
          ? `${data.medias.filter((m) => m.dtId === dt.id).length} medias · ${dt.category.toLowerCase()} · comprada el ${formatDay(dt.slaughterDate)} · ${formatKg(e.ganchoKg)} kg al gancho`
          : `DT ${dt.dtNumber} · ${dt.heads} ${dt.category.toLowerCase()} · faena ${formatDay(dt.slaughterDate)} · ${formatKg(e.ganchoKg)} kg al gancho`}
        {ownerName ? ` · hacienda de ${ownerName}` : ""}
      </p>

      <div style={{ display: "grid", gap: 18, gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", alignItems: "start" }}>
        {isCompra(dt) ? (
          <CompraBox dt={dt} e={e} />
        ) : dt.ownerCustomerId ? (
          <ServiceBox dt={dt} e={e} ownerName={ownerName ?? "el dueño"} busy={busy} run={run} />
        ) : (
          <CostBox dt={dt} e={e} busy={busy} run={run} />
        )}
        <ResultBox dt={dt} e={e} />
      </div>

      {!isCompra(dt) && (
        <>
          <OwnerBox dt={dt} customers={customers} disabled={busy || anySold || dt.serviceChargeId !== null} run={run} />
          <ByproductsBox dt={dt} data={data} customers={customers} busy={busy} run={run} />
        </>
      )}
      {message && <div className="message" style={{ marginTop: 10 }}>{message}</div>}
    </section>
  );
}

type Run = (label: string, fn: () => Promise<unknown>) => Promise<void>;

const asText = (n: number | null) => (n === null || n === 0 ? "" : String(n).replace(".", ","));

function CostBox({ dt, e, busy, run }: { dt: FrigoDt; e: TropaEconomics; busy: boolean; run: Run }) {
  const [form, setForm] = useState({
    liveKg: asText(dt.liveKg),
    priceBasis: (dt.priceBasis ?? "vivo") as PriceBasis,
    price: asText(dt.price),
    commissionPct: asText(dt.commissionPct),
    freight: asText(dt.freight),
    otherCosts: asText(dt.otherCosts)
  });
  const set = (k: keyof typeof form) => (ev: { target: { value: string } }) => setForm({ ...form, [k]: ev.target.value });

  function save() {
    const liveKg = form.liveKg.trim() ? quantityNumber(form.liveKg) : null;
    const price = form.price.trim() ? parseAmount(form.price) : null;
    void run("Costo guardado.", () =>
      saveDtCosts({
        dtId: dt.id,
        liveKg,
        priceBasis: price === null ? null : form.priceBasis,
        price,
        commissionPct: form.commissionPct.trim() ? quantityNumber(form.commissionPct) : 0,
        freight: form.freight.trim() ? parseAmount(form.freight) : 0,
        otherCosts: form.otherCosts.trim() ? parseAmount(form.otherCosts) : 0
      })
    );
  }

  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Costo de la hacienda</h3>
      <div className="cash-banner-form" style={{ flexWrap: "wrap", alignItems: "end" }}>
        <label className="field" style={{ width: 130 }}>Kilos vivos<input inputMode="decimal" value={form.liveKg} onChange={set("liveKg")} placeholder="Balanza de entrada" /></label>
        <label className="field" style={{ width: 170 }}>
          Se paga
          <select value={form.priceBasis} onChange={set("priceBasis")}>
            {(Object.keys(PRICE_BASIS_LABELS) as PriceBasis[]).map((b) => <option key={b} value={b}>{PRICE_BASIS_LABELS[b]}</option>)}
          </select>
        </label>
        <label className="field" style={{ width: 130 }}>Precio<input inputMode="decimal" value={form.price} onChange={set("price")} placeholder="$" /></label>
        <label className="field" style={{ width: 110 }}>Comisión %<input inputMode="decimal" value={form.commissionPct} onChange={set("commissionPct")} placeholder="0" /></label>
        <label className="field" style={{ width: 130 }}>Flete<input inputMode="decimal" value={form.freight} onChange={set("freight")} placeholder="$" /></label>
        <label className="field" style={{ width: 130 }}>Otros gastos<input inputMode="decimal" value={form.otherCosts} onChange={set("otherCosts")} placeholder="$" /></label>
        <button onClick={save} disabled={busy}>Guardar costo</button>
      </div>
      <Lines
        rows={[
          ["Hacienda", e.haciendaCost === null ? "—" : formatMoney(e.haciendaCost)],
          ["Comisión", formatMoney(e.commission)],
          ["Flete y otros", formatMoney(dt.freight + dt.otherCosts)],
          ["Costo total", e.totalCost === null ? "falta el precio" : formatMoney(e.totalCost)],
          ["Costo por kilo al gancho", e.costPerKg === null ? "—" : formatMoney(e.costPerKg)],
          ["Rendimiento (gancho / vivo)", e.yieldRatio === null ? "faltan los kilos vivos" : formatPct(e.yieldRatio)]
        ]}
      />
    </div>
  );
}

/** Compra en el gancho (migración 295): el costo sale de la compra; se corrige anulándola y cargándola de nuevo. */
function CompraBox({ dt, e }: { dt: FrigoDt; e: TropaEconomics }) {
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Costo de la compra</h3>
      <Lines
        rows={[
          ["Proveedor", dt.producer],
          ["Precio", dt.price === null ? "—" : `${formatMoney(dt.price)} por kilo al gancho`],
          ["Carne", e.haciendaCost === null ? "—" : formatMoney(e.haciendaCost)],
          ["Flete", formatMoney(dt.freight + dt.otherCosts)],
          ["Costo total", e.totalCost === null ? "—" : formatMoney(e.totalCost)],
          ["Costo por kilo", e.costPerKg === null ? "—" : formatMoney(e.costPerKg)]
        ]}
      />
      <p className="muted" style={{ fontSize: 13 }}>Sin IVA: el IVA y las percepciones van a la cuenta del proveedor, no al costo.</p>
    </div>
  );
}

function ServiceBox({ dt, e, ownerName, busy, run }: { dt: FrigoDt; e: TropaEconomics; ownerName: string; busy: boolean; run: Run }) {
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Servicio de faena</h3>
      <Lines
        rows={[
          ["Dueño de la hacienda", ownerName],
          ["Se cobra", dt.serviceBasis ? `${formatMoney(dt.servicePrice ?? 0)} ${SERVICE_BASIS_LABELS[dt.serviceBasis]}` : "—"],
          ["Servicio", e.serviceIncome === null ? "—" : formatMoney(e.serviceIncome)],
          ["Estado", dt.serviceChargeId ? "Cobrado a su cuenta corriente" : "Sin cobrar"]
        ]}
      />
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        {dt.serviceChargeId ? (
          <button className="secondary" disabled={busy} onClick={() => void run("Cobro del servicio anulado.", () => voidService(dt.id))}>Anular el cobro</button>
        ) : (
          <button disabled={busy || !e.serviceIncome} onClick={() => void run("Servicio cobrado a la cuenta corriente del dueño.", () => chargeService(dt.id))}>
            Cobrar {e.serviceIncome ? formatMoney(e.serviceIncome) : ""} a su cuenta corriente
          </button>
        )}
      </div>
      <p className="muted" style={{ fontSize: 13 }}>Sus medias salen hacia él desde Salidas, sin precio (o con precio si además le cobrás la carne).</p>
    </div>
  );
}

function ResultBox({ dt, e }: { dt: FrigoDt; e: TropaEconomics }) {
  const atCost = (kg: number) => (e.costPerKg === null ? "" : ` · ${formatMoney(kg * e.costPerKg)} al costo`);
  const rows: Array<[string, string]> = dt.ownerCustomerId
    ? [
        ["Servicio de faena", e.serviceIncome === null ? "—" : formatMoney(e.serviceIncome)],
        ["Subproductos", formatMoney(e.byproductsIncome)],
        ["En cámara", `${formatKg(e.stockKg)} kg (del dueño)`]
      ]
    : [
        ["Vendido", `${formatKg(e.soldKg)} kg · ${formatMoney(e.soldRevenue)}`],
        ["Subproductos", formatMoney(e.byproductsIncome)],
        ["A carnicerías propias", `${formatKg(e.ownBranchKg)} kg${atCost(e.ownBranchKg)}`],
        ["En cámara", `${formatKg(e.stockKg)} kg${atCost(e.stockKg)}`]
      ];
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>Resultado hasta hoy</h3>
      <Lines rows={rows} />
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 20, marginTop: 8 }}>
        <span>Ganancia</span>
        <strong style={{ color: (e.result ?? 0) < 0 ? "#8b1e1e" : undefined }}>{e.result === null ? "falta el costo" : formatMoney(e.result)}</strong>
      </div>
      {!dt.ownerCustomerId && (
        <p className="muted" style={{ fontSize: 13 }}>Ventas + subproductos − costo de lo vendido. Lo que queda en cámara y lo mandado a tus carnicerías va al costo.</p>
      )}
    </div>
  );
}

function OwnerBox({ dt, customers, disabled, run }: { dt: FrigoDt; customers: Customer[]; disabled: boolean; run: Run }) {
  const [owner, setOwner] = useState(dt.ownerCustomerId ?? "");
  const [basis, setBasis] = useState<ServiceBasis>(dt.serviceBasis ?? "cabeza");
  const [price, setPrice] = useState(asText(dt.servicePrice));

  function save() {
    void run(owner ? "Guardado como faena a terceros." : "Guardado como hacienda propia.", () =>
      setDtOwner({ dtId: dt.id, ownerCustomerId: owner || null, serviceBasis: owner ? basis : null, servicePrice: owner ? parseAmount(price) : null })
    );
  }

  return (
    <details style={{ marginTop: 16 }}>
      <summary>De quién es la hacienda {dt.ownerCustomerId ? "(faena a terceros)" : "(propia)"}</summary>
      <div className="cash-banner-form" style={{ flexWrap: "wrap", alignItems: "end", marginTop: 8 }}>
        <label className="field" style={{ width: 240 }}>
          Hacienda
          <select value={owner} onChange={(ev) => setOwner(ev.target.value)} disabled={disabled}>
            <option value="">Propia (la compramos)</option>
            {customers.map((c) => <option key={c.id} value={c.id}>De {c.name} (faena a terceros)</option>)}
          </select>
        </label>
        {owner && (
          <>
            <label className="field" style={{ width: 170 }}>
              Servicio
              <select value={basis} onChange={(ev) => setBasis(ev.target.value as ServiceBasis)} disabled={disabled}>
                {(Object.keys(SERVICE_BASIS_LABELS) as ServiceBasis[]).map((b) => <option key={b} value={b}>{SERVICE_BASIS_LABELS[b]}</option>)}
              </select>
            </label>
            <label className="field" style={{ width: 130 }}>Precio<input inputMode="decimal" value={price} onChange={(ev) => setPrice(ev.target.value)} disabled={disabled} placeholder="$" /></label>
          </>
        )}
        <button onClick={save} disabled={disabled}>Guardar</button>
      </div>
      {disabled && <p className="muted" style={{ fontSize: 13 }}>No se puede cambiar: ya salieron medias o el servicio ya está cobrado.</p>}
    </details>
  );
}

function ByproductsBox({ dt, data, customers, busy, run }: { dt: FrigoDt; data: FrigoData; customers: Customer[]; busy: boolean; run: Run }) {
  const list = data.byproducts.filter((b) => b.dtId === dt.id);
  const [form, setForm] = useState({ kind: "menudencias" as ByproductKind, description: "", quantity: "", amount: "", customerId: "", date: localDateIso() });
  const [voidingId, setVoidingId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const unit = BYPRODUCT_KINDS.find((k) => k.id === form.kind)?.unit ?? "kg";

  function add() {
    void run("Subproducto cargado.", async () => {
      await addByproduct({
        dtId: dt.id, kind: form.kind, description: form.description, quantity: quantityNumber(form.quantity), unit,
        amount: form.amount.trim() ? parseAmount(form.amount) : 0, customerId: form.customerId || null, date: form.date
      });
      setForm({ ...form, description: "", quantity: "", amount: "" });
    });
  }

  return (
    <div style={{ marginTop: 16 }}>
      <h3>Subproductos</h3>
      <div className="cash-banner-form" style={{ flexWrap: "wrap", alignItems: "end" }}>
        <label className="field" style={{ width: 150 }}>
          Qué
          <select value={form.kind} onChange={(ev) => setForm({ ...form, kind: ev.target.value as ByproductKind })}>
            {BYPRODUCT_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
          </select>
        </label>
        {form.kind === "otro" && <label className="field" style={{ width: 170 }}>Cuál<input value={form.description} onChange={(ev) => setForm({ ...form, description: ev.target.value })} /></label>}
        <label className="field" style={{ width: 110 }}>{unit === "kg" ? "Kilos" : "Unidades"}<input inputMode="decimal" value={form.quantity} onChange={(ev) => setForm({ ...form, quantity: ev.target.value })} /></label>
        <label className="field" style={{ width: 130 }}>Importe<input inputMode="decimal" value={form.amount} onChange={(ev) => setForm({ ...form, amount: ev.target.value })} placeholder="$" /></label>
        <label className="field" style={{ width: 200 }}>
          A cuenta de
          <select value={form.customerId} onChange={(ev) => setForm({ ...form, customerId: ev.target.value })}>
            <option value="">Nadie (cobrado o sin vender)</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="field" style={{ width: 150 }}>Fecha<input type="date" value={form.date} onChange={(ev) => setForm({ ...form, date: ev.target.value || localDateIso() })} /></label>
        <button onClick={add} disabled={busy || !form.quantity.trim()}>Agregar</button>
      </div>
      {list.length > 0 && (
        <div style={{ overflowX: "auto", marginTop: 10 }}>
          <table className="data-table">
            <thead><tr><th>Fecha</th><th>Qué</th><th className="num">Cantidad</th><th className="num">Importe</th><th>Cliente</th><th></th></tr></thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.id} style={{ opacity: b.voidedAt ? 0.55 : 1 }}>
                  <td>{formatDay(b.saleDate)}</td>
                  <td>{b.description ?? BYPRODUCT_KINDS.find((k) => k.id === b.kind)?.label}{b.voidedAt ? " · ANULADO" : ""}</td>
                  <td className="num">{b.unit === "kg" ? `${formatKg(b.quantity)} kg` : `${b.quantity} u`}</td>
                  <td className="num">{formatMoney(b.amount)}</td>
                  <td>{b.customerName ?? "—"}</td>
                  <td>{!b.voidedAt && <button className="link-button" onClick={() => { setVoidingId(b.id); setReason(""); }}>Anular</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {voidingId && (
        <div className="cash-banner-form" style={{ flexWrap: "wrap", alignItems: "end", marginTop: 10 }}>
          <label className="field" style={{ width: 280 }}>Por qué se anula<input value={reason} onChange={(ev) => setReason(ev.target.value)} autoFocus /></label>
          <button
            className="danger"
            disabled={busy || !reason.trim()}
            onClick={() => void run("Subproducto anulado.", async () => { await voidByproduct(voidingId, reason); setVoidingId(null); })}
          >
            Anular
          </button>
          <button className="secondary" onClick={() => setVoidingId(null)} disabled={busy}>No</button>
        </div>
      )}
    </div>
  );
}

function Lines({ rows }: { rows: Array<[string, string]> }) {
  return (
    <div style={{ display: "grid", gap: 4, marginTop: 10 }}>
      {rows.map(([label, value]) => (
        <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
          <span className="muted">{label}</span>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}

function Kpi({ title, value, detail }: { title: string; value: string; detail: string }) {
  return (
    <div className="panel" style={{ padding: "14px 16px" }}>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>{title}</p>
      <strong style={{ fontSize: 26 }}>{value}</strong>
      <p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>{detail}</p>
    </div>
  );
}
