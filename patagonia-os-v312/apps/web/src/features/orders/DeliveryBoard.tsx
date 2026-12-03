import { useCallback, useEffect, useMemo, useState } from "react";
import { amountInputText, parseAmount } from "../../lib/money";
import { formatMoney } from "../shifts/format";
import {
  COLLECT_LABELS,
  amountToCollect,
  courierLink,
  courierWhatsAppText,
  deliveryColumns,
  inFavor,
  isCharged,
  mapsLink,
  notifySummary,
  phoneDigits,
  settleDifference,
  tripSummary,
  type CollectMethod,
  type DeliveryTrip
} from "./delivery-logic";
import { dispatchTrip, loadDeliveryBoard, notifyOrder, notifyTrip, settleTrip, staffMark } from "./delivery-service";
import { itemLabel, type CustomerOrder } from "./orders-logic";
import { notifyOrdersChanged } from "./useOrdersToday";
import "./delivery.css";

// Delivery (migración 278): el tablero de los pedidos con envío del local. Para preparar → se pesa y cobra en
// Mostrador → Listos para salir → sale con un cadete (link por WhatsApp) → Entregado / No estaba → rendición del viaje.

const COURIER_KEY = "patagonia-delivery-couriers";
const NOTIFY_KEY = "patagonia-delivery-notify";

function savedCouriers(): string[] {
  try {
    return (JSON.parse(localStorage.getItem(COURIER_KEY) ?? "[]") as string[]).slice(0, 8);
  } catch {
    return [];
  }
}

function rememberCourier(name: string) {
  try {
    const list = [name, ...savedCouriers().filter((n) => n.toLowerCase() !== name.toLowerCase())].slice(0, 8);
    localStorage.setItem(COURIER_KEY, JSON.stringify(list));
  } catch {
    // sin localStorage no se recuerda
  }
}

export function DeliveryBoard({
  branchId,
  canEdit,
  canCharge,
  canNotify,
  onCharge,
  onEdit
}: {
  branchId: string;
  canEdit: boolean;
  canCharge: boolean;
  /** WhatsApp del sistema en el plan: se puede avisar al cliente cuando sale (282). */
  canNotify: boolean;
  onCharge: (order: CustomerOrder) => void;
  onEdit: (order: CustomerOrder) => void;
}) {
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [trips, setTrips] = useState<DeliveryTrip[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [courier, setCourier] = useState(() => savedCouriers()[0] ?? "");
  const [justSent, setJustSent] = useState<{ tripId: string; link: string; text: string; notice: string | null } | null>(null);
  const [notifyCustomers, setNotifyCustomers] = useState(() => localStorage.getItem(NOTIFY_KEY) !== "0");
  const [marking, setMarking] = useState<string | null>(null);
  /** Pedido en camino al que se le está cargando el celular para avisarle (284). */
  const [phoneFor, setPhoneFor] = useState<string | null>(null);
  const [phoneText, setPhoneText] = useState("");
  const [settling, setSettling] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const data = await loadDeliveryBoard(branchId);
      setOrders(data.orders);
      setTrips(data.trips);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo cargar el delivery.");
    } finally {
      setLoading(false);
    }
  }, [branchId]);

  useEffect(() => {
    void reload();
    // El cadete marca desde su celular: se actualiza solo cada 20 segundos.
    const timer = window.setInterval(() => void reload(), 20_000);
    window.addEventListener("focus", reload);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", reload);
    };
  }, [reload]);

  const cols = useMemo(() => deliveryColumns(orders), [orders]);
  const openTrips = trips.filter((t) => t.status === "en_camino");
  const settledToday = trips.filter((t) => t.status === "rendido");
  const pickedOrders = cols.listos.filter((o) => picked.includes(o.id));
  const pickedCollect = pickedOrders.reduce((s, o) => s + (amountToCollect(o) ?? 0), 0);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
      await reload();
      notifyOrdersChanged();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo hacer.");
    } finally {
      setBusy(false);
    }
  }

  function dispatch() {
    const name = courier.trim();
    if (!name) {
      setMessage("Poné el nombre del cadete.");
      return;
    }
    if (pickedOrders.length === 0) {
      setMessage("Tildá los pedidos que lleva.");
      return;
    }
    const uncharged = pickedOrders.filter((o) => !isCharged(o));
    if (uncharged.length > 0 && !window.confirm(`${uncharged.map((o) => o.customerName).join(", ")} no ${uncharged.length === 1 ? "pasó" : "pasaron"} por Mostrador (sin pesar ni cobrar). ¿Sale igual?`)) return;
    void run(async () => {
      const { tripId, token } = await dispatchTrip(pickedOrders.map((o) => o.id), name);
      rememberCourier(name);
      const link = courierLink(window.location.origin, token);
      let notice: string | null = null;
      if (canNotify && notifyCustomers) {
        try {
          notice = notifySummary(await notifyTrip(tripId));
        } catch (e) {
          notice = `El viaje salió, pero no se pudo avisar a los clientes: ${e instanceof Error ? e.message : e}`;
        }
      }
      setJustSent({ tripId, link, text: courierWhatsAppText(name, link, pickedOrders, formatMoney, pickedCollect), notice });
      setPicked([]);
    });
  }

  function notifyOne(order: CustomerOrder, phone: string | null) {
    void run(async () => {
      const r = await notifyOrder(order.id, phone);
      if (r.sent > 0) {
        setPhoneFor(null);
        setPhoneText("");
        setMessage(`Listo: le avisamos a ${order.customerName} por WhatsApp que su pedido salió.`);
      } else if (r.skipped.some((s) => s.reason === "sin_telefono")) {
        setPhoneFor(order.id);
        setMessage(`${order.customerName} no tiene celular: ponelo y tocá "Mandar aviso".`);
      } else {
        setMessage(notifySummary(r));
      }
    });
  }

  function renderNotify(order: CustomerOrder, tripId: string) {
    if (!canNotify || !canEdit) return null;
    const notified = order.deliveryNotifiedTripId === tripId;
    if (phoneFor === order.id) {
      return (
        <div className="dlv-phone">
          <input
            type="tel"
            inputMode="tel"
            placeholder="Celular con código de área (ej. 11 5555-0000)"
            value={phoneText}
            maxLength={40}
            autoFocus
            onChange={(e) => setPhoneText(e.target.value)}
          />
          <div className="dlv-actions">
            <button disabled={busy || phoneText.replace(/\D/g, "").length < 10} onClick={() => notifyOne(order, phoneText)}>Mandar aviso</button>
            <button className="secondary" onClick={() => setPhoneFor(null)}>Cancelar</button>
          </div>
        </div>
      );
    }
    return (
      <>
        {notified && <span className="badge ok">Avisado por WhatsApp</span>}
        <button
          className="secondary"
          disabled={busy}
          onClick={() => {
            if (!order.customerPhone) {
              setPhoneText("");
              setPhoneFor(order.id);
            } else notifyOne(order, null);
          }}
        >
          {notified ? "Reenviar aviso" : "Avisar por WhatsApp"}
        </button>
      </>
    );
  }

  function renderItems(order: CustomerOrder) {
    return (
      <div className="dlv-items">
        {order.items.map((item, i) => (
          <span key={`${item.productId}-${i}`}>{itemLabel(item)}{item.notes ? ` (${item.notes})` : ""}</span>
        ))}
      </div>
    );
  }

  function moneyLine(order: CustomerOrder) {
    const due = amountToCollect(order);
    const favor = inFavor(order);
    if (favor > 0) return <span className="badge warn">Le quedó a favor {formatMoney(favor)}</span>;
    if (order.paidOnline && due === 0) return <span className="badge ok">Pagado online</span>;
    if (due === null) return <span className="muted">Sin total</span>;
    return (
      <span>
        Cobrar <strong>{formatMoney(due)}</strong>
        {!isCharged(order) && <span className="muted"> (sin pesar)</span>}
        {order.paidOnline && <span className="muted"> · diferencia de peso</span>}
        {order.paymentMethod === "efectivo" && order.cashWith ? <span className="muted"> · paga con {formatMoney(order.cashWith)}</span> : null}
      </span>
    );
  }

  function orderHead(order: CustomerOrder) {
    return (
      <div className="dlv-head">
        <strong>{order.customerName}</strong>
        {order.publicCode && <span className="badge">Tienda {order.publicCode}</span>}
        {order.pickupTime && <span className="muted">{order.pickupTime}</span>}
      </div>
    );
  }

  return (
    <div className="dlv">
      {message && <div className="message warning" style={{ marginBottom: 12 }}>{message}</div>}

      {justSent && (
        <section className="panel dlv-sent">
          <div className="panel-title">
            <h2>Mandale el viaje al cadete</h2>
            <button className="secondary" onClick={() => setJustSent(null)}>Listo</button>
          </div>
          {justSent.notice && <div className="message" style={{ marginBottom: 10 }}>{justSent.notice}</div>}
          <p className="muted" style={{ marginTop: 0 }}>Con este link ve sus entregas, abre el mapa y marca cada una. No necesita usuario.</p>
          <pre className="dlv-text">{justSent.text}</pre>
          <div className="form-actions">
            <a className="button-link" href={`https://wa.me/?text=${encodeURIComponent(justSent.text)}`} target="_blank" rel="noreferrer">Mandar por WhatsApp</a>
            <button className="secondary" onClick={() => void navigator.clipboard?.writeText(justSent.text).then(() => setMessage("Copiado."))}>Copiar</button>
          </div>
        </section>
      )}

      {loading ? (
        <p className="muted">Cargando…</p>
      ) : (
        <div className="dlv-board">
          <section className="dlv-col">
            <h3>Para preparar <span className="dlv-count">{cols.preparar.length}</span></h3>
            {cols.preparar.length === 0 && <p className="muted dlv-empty">Nada para preparar.</p>}
            {cols.preparar.map((o) => (
              <article key={o.id} className="dlv-card">
                {orderHead(o)}
                <div className="muted dlv-address">{o.deliveryAddress}</div>
                {renderItems(o)}
                <div className="dlv-money">{moneyLine(o)}</div>
                {canEdit && (
                  <div className="dlv-actions">
                    {canCharge && o.items.length > 0 && <button onClick={() => onCharge(o)}>Pesar y cobrar</button>}
                    <button className="secondary" onClick={() => onEdit(o)}>Editar</button>
                  </div>
                )}
              </article>
            ))}
          </section>

          <section className="dlv-col">
            <h3>Listos para salir <span className="dlv-count">{cols.listos.length}</span></h3>
            {cols.listos.length === 0 && <p className="muted dlv-empty">Cuando cobrás un pedido en Mostrador aparece acá.</p>}
            {cols.listos.map((o) => (
              <label key={o.id} className={`dlv-card dlv-pick${picked.includes(o.id) ? " picked" : ""}`}>
                <div className="dlv-head">
                  {canEdit && (
                    <input
                      type="checkbox"
                      checked={picked.includes(o.id)}
                      onChange={(e) => setPicked((p) => (e.target.checked ? [...p, o.id] : p.filter((x) => x !== o.id)))}
                    />
                  )}
                  <strong>{o.customerName}</strong>
                  {o.deliveryResult === "no_estaba" && <span className="badge warn">No estaba: vuelve a salir</span>}
                </div>
                <div className="muted dlv-address">{o.deliveryAddress}</div>
                <div className="dlv-money">{moneyLine(o)}</div>
              </label>
            ))}
            {canEdit && cols.listos.length > 0 && (
              <div className="dlv-dispatch">
                <input list="dlv-couriers" placeholder="Cadete (ej. Juan)" value={courier} maxLength={60} onChange={(e) => setCourier(e.target.value)} />
                <datalist id="dlv-couriers">
                  {savedCouriers().map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
                <button disabled={busy || picked.length === 0} onClick={dispatch}>
                  Sale con {courier.trim() || "el cadete"}{picked.length > 0 ? ` (${picked.length})` : ""}
                </button>
                {picked.length > 0 && pickedCollect > 0 && <span className="muted">Va a cobrar {formatMoney(pickedCollect)}</span>}
                {canNotify && (
                  <label className="dlv-notify">
                    <input
                      type="checkbox"
                      checked={notifyCustomers}
                      onChange={(e) => {
                        setNotifyCustomers(e.target.checked);
                        try {
                          localStorage.setItem(NOTIFY_KEY, e.target.checked ? "1" : "0");
                        } catch {
                          // sin localStorage no se recuerda
                        }
                      }}
                    />
                    Avisarle al cliente por WhatsApp
                  </label>
                )}
              </div>
            )}
          </section>

          <section className="dlv-col">
            <h3>En camino <span className="dlv-count">{cols.enCamino.length}</span></h3>
            {openTrips.length === 0 && <p className="muted dlv-empty">No hay cadetes en la calle.</p>}
            {openTrips.map((trip) => {
              const tripOrders = orders.filter((o) => o.deliveryTripId === trip.id);
              const s = tripSummary(trip, orders);
              const link = courierLink(window.location.origin, trip.token);
              return (
                <div key={trip.id} className="dlv-trip">
                  <div className="dlv-trip-head">
                    <strong>{trip.courierName}</strong>
                    <span className="muted">
                      {s.delivered}/{s.total} entregados{s.notHome > 0 ? ` · ${s.notHome} no estaba` : ""}
                    </span>
                    <a className="dlv-link" href={`https://wa.me/?text=${encodeURIComponent(courierWhatsAppText(trip.courierName, link, tripOrders.filter((o) => o.status === "en_camino"), formatMoney, 0))}`} target="_blank" rel="noreferrer">
                      Reenviar link
                    </a>
                  </div>
                  {tripOrders.map((o) => (
                    <article key={o.id} className={`dlv-card small${o.status !== "en_camino" ? " done" : ""}`}>
                      <div className="dlv-head">
                        <strong>{o.customerName}</strong>
                        {o.deliveryResult === "entregado" && (
                          <span className="badge ok">
                            Entregado{o.collectedMethod && o.collectedMethod !== "ya_pago" ? ` · ${COLLECT_LABELS[o.collectedMethod as CollectMethod]} ${formatMoney(o.collectedAmount ?? 0)}` : ""}
                          </span>
                        )}
                        {o.deliveryResult === "no_estaba" && <span className="badge warn">No estaba</span>}
                      </div>
                      {o.status === "en_camino" && (
                        <>
                          <div className="muted dlv-address">{o.deliveryAddress}</div>
                          <div className="dlv-money">{moneyLine(o)}</div>
                          {canEdit && marking !== o.id && (
                            <div className="dlv-actions">
                              <button className="secondary" onClick={() => setMarking(o.id)}>Marcar</button>
                              {renderNotify(o, trip.id)}
                            </div>
                          )}
                          {canEdit && marking === o.id && (
                            <MarkForm
                              order={o}
                              busy={busy}
                              onCancel={() => setMarking(null)}
                              onMark={(result, method, amount) =>
                                void run(async () => {
                                  await staffMark(o.id, result, method, amount);
                                  setMarking(null);
                                })
                              }
                            />
                          )}
                        </>
                      )}
                    </article>
                  ))}
                  {s.readyToSettle && canEdit && settling !== trip.id && (
                    <div className="dlv-settle-ask">
                      <span>
                        Volvió: tiene que rendir <strong>{formatMoney(s.cash)}</strong> en efectivo
                        {s.qr + s.transfer > 0 && <> (y cobró {formatMoney(s.qr + s.transfer)} por QR/transferencia)</>}.
                      </span>
                      <button onClick={() => setSettling(trip.id)}>Rendir</button>
                    </div>
                  )}
                  {settling === trip.id && (
                    <SettleForm
                      expected={s.cash}
                      busy={busy}
                      onCancel={() => setSettling(null)}
                      onSettle={(received, note) =>
                        void run(async () => {
                          const r = await settleTrip(trip.id, received, note);
                          setSettling(null);
                          setMessage(
                            r.difference === 0
                              ? `${trip.courierName} rindió justo: ${formatMoney(r.received)}.`
                              : r.difference < 0
                                ? `${trip.courierName} rindió ${formatMoney(r.received)}: faltan ${formatMoney(-r.difference)}.`
                                : `${trip.courierName} rindió ${formatMoney(r.received)}: sobran ${formatMoney(r.difference)}.`
                          );
                        })
                      }
                    />
                  )}
                </div>
              );
            })}
          </section>

          <section className="dlv-col">
            <h3>Entregados <span className="dlv-count">{cols.entregados.length}</span></h3>
            {settledToday.length > 0 && (
              <div className="dlv-settled">
                {settledToday.map((t) => {
                  const diff = settleDifference(t.cashExpected ?? 0, t.cashReceived ?? 0);
                  return (
                    <div key={t.id}>
                      <strong>{t.courierName}</strong> rindió {formatMoney(t.cashReceived ?? 0)}
                      {diff !== 0 && <span className={`badge ${diff < 0 ? "danger" : "warn"}`}>{diff < 0 ? `Faltan ${formatMoney(-diff)}` : `Sobran ${formatMoney(diff)}`}</span>}
                    </div>
                  );
                })}
              </div>
            )}
            {cols.entregados.length === 0 && <p className="muted dlv-empty">Todavía nada entregado.</p>}
            {cols.entregados.map((o) => (
              <article key={o.id} className="dlv-card small done">
                <div className="dlv-head">
                  <strong>{o.customerName}</strong>
                  {o.collectedMethod && <span className="muted">{COLLECT_LABELS[o.collectedMethod as CollectMethod]}{o.collectedAmount ? ` ${formatMoney(o.collectedAmount)}` : ""}</span>}
                </div>
              </article>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}

/** Marcar una entrega desde el local (el cadete avisó por teléfono o no tiene celular). */
export function MarkForm({
  order,
  busy,
  onMark,
  onCancel
}: {
  order: { collectAmount?: number | null; total?: number | null; deposit?: number };
  busy: boolean;
  onMark: (result: "entregado" | "no_estaba", method: CollectMethod | null, amount: number | null) => void;
  onCancel?: () => void;
}) {
  const due = order.collectAmount ?? 0;
  const [method, setMethod] = useState<CollectMethod | null>(due > 0 ? null : "ya_pago");
  const [amountText, setAmountText] = useState(amountInputText(due));
  const [error, setError] = useState("");
  const methods: CollectMethod[] = due > 0 ? ["efectivo", "qr", "transferencia"] : ["ya_pago", "efectivo", "qr", "transferencia"];

  function deliver() {
    if (!method) {
      setError("Elegí cómo pagó.");
      return;
    }
    const amount = method === "ya_pago" ? 0 : parseAmount(amountText);
    if (method !== "ya_pago" && (!Number.isFinite(amount) || amount < 0)) {
      setError("Poné cuánto cobró.");
      return;
    }
    onMark("entregado", method, amount);
  }

  return (
    <div className="dlv-mark">
      <div className="dlv-methods">
        {methods.map((m) => (
          <button key={m} type="button" className={method === m ? "" : "secondary"} onClick={() => { setMethod(m); setError(""); }}>
            {COLLECT_LABELS[m]}
          </button>
        ))}
      </div>
      {method && method !== "ya_pago" && (
        <label className="dlv-amount">
          Cobró $
          <input type="text" inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} onFocus={(e) => e.target.select()} />
        </label>
      )}
      {error && <div className="message warning">{error}</div>}
      <div className="dlv-actions">
        <button disabled={busy} onClick={deliver}>Entregado</button>
        <button className="secondary" disabled={busy} onClick={() => onMark("no_estaba", null, null)}>No estaba</button>
        {onCancel && <button className="secondary" disabled={busy} onClick={onCancel}>Volver</button>}
      </div>
    </div>
  );
}

function SettleForm({ expected, busy, onSettle, onCancel }: { expected: number; busy: boolean; onSettle: (received: number, note: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(amountInputText(expected));
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const received = text.trim() ? parseAmount(text) : NaN;
  const diff = Number.isFinite(received) ? settleDifference(expected, received) : 0;
  return (
    <div className="dlv-mark">
      <label className="dlv-amount">
        Entregó en efectivo $
        <input type="text" inputMode="decimal" value={text} autoFocus onChange={(e) => { setText(e.target.value); setError(""); }} onFocus={(e) => e.target.select()} />
      </label>
      {Number.isFinite(received) && diff !== 0 && (
        <div className={`message ${diff < 0 ? "warning" : ""}`}>{diff < 0 ? `Faltan ${formatMoney(-diff)}` : `Sobran ${formatMoney(diff)}`}</div>
      )}
      <input placeholder="Nota (opcional, ej. le di el cambio a Marta)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      {error && <div className="message warning">{error}</div>}
      <div className="dlv-actions">
        <button
          disabled={busy}
          onClick={() => {
            if (!Number.isFinite(received) || received < 0) {
              setError("Poné cuánta plata entregó.");
              return;
            }
            onSettle(received, note);
          }}
        >
          Rendido
        </button>
        <button className="secondary" disabled={busy} onClick={onCancel}>Volver</button>
      </div>
    </div>
  );
}

/** Botones de contacto para una entrega: mapa, llamar y WhatsApp. */
export function ContactLinks({ address, phone }: { address: string | null; phone: string | null }) {
  const digits = phoneDigits(phone);
  return (
    <div className="dlv-contact">
      {address && <a className="button-link" href={mapsLink(address)} target="_blank" rel="noreferrer">Ir (mapa)</a>}
      {digits && <a className="button-link secondary" href={`tel:+${digits}`}>Llamar</a>}
      {digits && <a className="button-link secondary" href={`https://wa.me/${digits}`} target="_blank" rel="noreferrer">WhatsApp</a>}
    </div>
  );
}
