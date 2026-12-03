import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "../shifts/format";
import { ContactLinks, MarkForm } from "./DeliveryBoard";
import { COLLECT_LABELS, type CollectMethod } from "./delivery-logic";
import { courierMark, courierView, type CourierTripView } from "./delivery-service";
import "./delivery.css";

// Delivery (migración 277): la página del cadete, /cadete/<link>. Sin usuario ni el resto del sistema: ve solo las
// entregas de su viaje, abre el mapa, llama al cliente y marca cada una (entregado y cómo pagó, o no estaba).

function unitLabel(quantity: number, unit: string): string {
  const q = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 }).format(quantity);
  return unit === "kg" ? `${q} kg` : unit === "box" ? `${q} caja${quantity === 1 ? "" : "s"}` : q;
}

export function CourierTrip({ token }: { token: string }) {
  const [view, setView] = useState<CourierTripView | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await courierView(token));
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cargar el viaje.");
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function mark(orderId: string, result: "entregado" | "no_estaba", method: CollectMethod | null, amount: number | null) {
    setBusyId(orderId);
    setError("");
    try {
      await courierMark(token, orderId, result, method, amount);
      setOpen(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo marcar. Probá de nuevo.");
    } finally {
      setBusyId(null);
    }
  }

  if (view === undefined) return <div className="courier"><p className="muted">Cargando…</p></div>;
  if (view === null) {
    return (
      <div className="courier">
        <h1>Este viaje ya terminó</h1>
        <p className="muted">El local ya lo rindió o pasó mucho tiempo. Pedile el link nuevo.</p>
      </div>
    );
  }

  const pending = view.orders.filter((o) => o.status === "en_camino");
  const done = view.orders.filter((o) => o.status !== "en_camino");
  const cash = done.filter((o) => o.result === "entregado" && o.collectedMethod === "efectivo").reduce((s, o) => s + (o.collectedAmount ?? 0), 0);
  const toCollect = pending.reduce((s, o) => s + (o.collectAmount ?? 0), 0);

  return (
    <div className="courier">
      <div className="courier-top">
        <h1>Hola {view.courier}</h1>
        <span className="muted">{view.shop}</span>
      </div>
      <p className="muted" style={{ margin: 0 }}>
        {pending.length === 0 ? "Terminaste. Volvé al local a rendir." : `Te ${pending.length === 1 ? "queda 1 entrega" : `quedan ${pending.length} entregas`}.`}
      </p>
      <div className="courier-totals">
        <div>Efectivo cobrado<strong>{formatMoney(cash)}</strong></div>
        <div>Falta cobrar<strong>{formatMoney(toCollect)}</strong></div>
      </div>
      {error && <div className="message warning" style={{ marginBottom: 12 }}>{error}</div>}

      {pending.map((o, index) => (
        <article key={o.id} className="dlv-card">
          <div className="dlv-head">
            <span className="dlv-count">{index + 1}</span>
            <strong>{o.customerName}</strong>
          </div>
          <div className="dlv-address">{o.address ?? "Sin dirección"}</div>
          {o.notes && <div className="muted">{o.notes}</div>}
          <div className="dlv-items">
            {o.items.map((i, k) => (
              <span key={k}>{unitLabel(i.quantity, i.unit)} {i.name}</span>
            ))}
          </div>
          <div className="courier-collect">
            {(o.collectAmount ?? 0) > 0 ? (
              <>Cobrar <strong>{formatMoney(o.collectAmount ?? 0)}</strong>{o.cashWith ? <span className="muted"> · paga con {formatMoney(o.cashWith)}</span> : null}</>
            ) : (
              <strong>No cobrar nada: ya está pago</strong>
            )}
          </div>
          <ContactLinks address={o.address} phone={o.customerPhone} />
          {open === o.id ? (
            <MarkForm order={{ collectAmount: o.collectAmount }} busy={busyId === o.id} onMark={(r, m, a) => void mark(o.id, r, m, a)} onCancel={() => setOpen(null)} />
          ) : (
            <div className="dlv-actions">
              <button onClick={() => setOpen(o.id)}>Ya llegué: marcar</button>
            </div>
          )}
        </article>
      ))}

      {done.length > 0 && <h2 style={{ fontSize: 15, margin: "18px 0 8px" }}>Hechas</h2>}
      {done.map((o) => (
        <article key={o.id} className="dlv-card small done">
          <div className="dlv-head">
            <strong>{o.customerName}</strong>
            {o.result === "entregado" ? (
              <span className="badge ok">
                Entregado{o.collectedMethod && o.collectedMethod !== "ya_pago" ? ` · ${COLLECT_LABELS[o.collectedMethod]} ${formatMoney(o.collectedAmount ?? 0)}` : ""}
              </span>
            ) : (
              <span className="badge warn">No estaba: lo devolvés al local</span>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}
