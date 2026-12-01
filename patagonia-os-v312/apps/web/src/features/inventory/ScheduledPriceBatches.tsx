import { Fragment, useCallback, useEffect, useState } from "react";
import { isSupabaseConfigured } from "../../lib/supabase";
import { argentinaToday } from "../pricing/promo-engine";
import { formatMoney } from "../shifts/format";
import { batchStatusText, fmtDay } from "./scheduled-prices";
import { closePriceBatch, listPriceBatchItems, listPriceBatches, type PriceBatch, type PriceBatchItem } from "./scheduled-prices-service";

// Precios programados (migración 262, Supermercado): los cambios que se aplican solos un día, con su detalle,
// "Aplicar ya" y "Cancelar". `refreshKey` cambia cuando se programa uno nuevo.

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

export function ScheduledPriceBatches({ refreshKey, currentPrices, onApplied }: {
  refreshKey: number;
  /** Precio actual de cada producto, para mostrar "de → a" en el detalle. */
  currentPrices: ReadonlyMap<string, number>;
  onApplied: () => Promise<void> | void;
}) {
  const today = argentinaToday().date;
  const [batches, setBatches] = useState<PriceBatch[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [items, setItems] = useState<PriceBatchItem[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const reload = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    try {
      setBatches(await listPriceBatches());
    } catch (err) {
      setMessage(errorText(err, "No se pudieron cargar los cambios programados."));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  async function toggle(id: string) {
    if (open === id) {
      setOpen(null);
      return;
    }
    setOpen(id);
    setItems([]);
    try {
      setItems(await listPriceBatchItems(id));
    } catch (err) {
      setMessage(errorText(err, "No se pudo cargar el detalle."));
    }
  }

  async function close(b: PriceBatch, action: "aplicar" | "cancelar") {
    const ask = action === "aplicar"
      ? `¿Aplicar ya "${b.name}"? Cambian ${b.itemsCount} precios ahora, sin esperar al ${fmtDay(b.applyOn)}.`
      : `¿Cancelar "${b.name}"? Los precios quedan como están.`;
    if (!window.confirm(ask)) return;
    setBusy(true);
    setMessage("");
    try {
      const r = await closePriceBatch(b.id, action);
      setMessage(action === "aplicar" ? `Listo: cambiaron ${r.applied ?? 0} precios.` : "Cambio de precios cancelado.");
      await reload();
      if (action === "aplicar") await onApplied();
    } catch (err) {
      setMessage(errorText(err, "No se pudo."));
    } finally {
      setBusy(false);
    }
  }

  if (batches.length === 0 && !message) return null;
  const pending = batches.filter((b) => b.status === "pendiente");
  const shown = showAll ? batches : batches.filter((b) => b.status === "pendiente" || b.createdAt.slice(0, 10) >= addDays(today, -14));

  return (
    <div className="panel" style={{ padding: 12, marginBottom: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <p style={{ margin: 0, fontWeight: 700, flex: 1 }}>
          Precios programados{pending.length > 0 ? ` · ${pending.length} pendiente${pending.length === 1 ? "" : "s"}` : ""}
        </p>
        {batches.length > shown.length || showAll ? (
          <button type="button" className="link-button" onClick={() => setShowAll((v) => !v)}>{showAll ? "Ver menos" : "Ver todos"}</button>
        ) : null}
      </div>
      {message && <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>{message}</p>}
      <table className="data-table" style={{ marginTop: 8 }}>
        <thead><tr><th>Cambio</th><th>Día</th><th className="num">Productos</th><th>Estado</th><th></th></tr></thead>
        <tbody>
          {shown.map((b) => (
            <Fragment key={b.id}>
              <tr>
                <td><button type="button" className="link-button" onClick={() => void toggle(b.id)}>{b.name}</button></td>
                <td>{fmtDay(b.applyOn)}</td>
                <td className="num">{b.itemsCount}</td>
                <td className={b.status === "pendiente" ? undefined : "muted"}>{batchStatusText(b, today)}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {b.status === "pendiente" && (
                    <>
                      <button type="button" className="secondary" disabled={busy} onClick={() => void close(b, "aplicar")}>Aplicar ya</button>{" "}
                      <button type="button" className="secondary" disabled={busy} onClick={() => void close(b, "cancelar")}>Cancelar</button>
                    </>
                  )}
                </td>
              </tr>
              {open === b.id && (
                <tr>
                  <td colSpan={5}>
                    {items.length === 0 ? (
                      <span className="muted">Cargando…</span>
                    ) : (
                      <div className="price-tools-preview">
                        <table className="data-table">
                          <thead><tr><th>Producto</th><th className="num">{b.status === "pendiente" ? "Precio hoy" : "Precio actual"}</th><th className="num">Precio programado</th></tr></thead>
                          <tbody>
                            {items.map((i) => (
                              <tr key={i.productId}>
                                <td>{i.name}</td>
                                <td className="num">{currentPrices.has(i.productId) ? formatMoney(currentPrices.get(i.productId) ?? 0) : "-"}</td>
                                <td className="num"><strong>{formatMoney(i.priceRetail)}</strong></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
