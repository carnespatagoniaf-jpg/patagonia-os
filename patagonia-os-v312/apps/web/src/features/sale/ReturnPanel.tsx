import { useEffect, useMemo, useRef, useState } from "react";
import type { TreasuryAccount } from "@patagonia/domain";
import { formatMoney, localDateIso } from "../shifts/format";
import { quantityNumber } from "./quantity";
import { RETURN_REASONS, remaining, returnAmount, returnProblem, returnReceiptDetail, type ReturnableSale } from "./returns-logic";
import type { MovementReceiptState } from "./sale-model";
import { createReturn, listReturnableSales } from "./returns-service";

// Devolución (migración 253, Sistema Supermercado): devolver parte de una venta, también de otro día. El stock vuelve,
// la plata sale de esta caja y, si la venta tenía factura, sale la nota de crédito por lo devuelto.

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);
const time = (iso: string) => new Date(iso).toLocaleTimeString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

export function ReturnPanel({ branchId, shiftId, accounts, pinRequired, onDone, onClose }: {
  branchId: string;
  shiftId: string;
  accounts: TreasuryAccount[];
  pinRequired: boolean;
  /** Mensaje para la caja y el papel de la devolución (se imprime como un movimiento de caja, con firma). */
  onDone: (message: string, receipt: MovementReceiptState) => Promise<void>;
  onClose: () => void;
}) {
  const [date, setDate] = useState(localDateIso());
  const [sales, setSales] = useState<ReturnableSale[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("");
  const [saleId, setSaleId] = useState<string | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState(RETURN_REASONS[0]);
  const [otherReason, setOtherReason] = useState("");
  const [accountId, setAccountId] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const key = useRef(newKey());

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setSaleId(null);
    listReturnableSales(branchId, date)
      .then((list) => !cancelled && setSales(list))
      .catch((err) => !cancelled && setMessage(errorText(err, "No se pudieron leer las ventas.")))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [branchId, date]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase().replace(/[$.\s]/g, "");
    return sales.filter((s) => !q || String(Math.round(s.total)).includes(q) || s.items.some((i) => i.name.toLowerCase().includes(filter.trim().toLowerCase())));
  }, [sales, filter]);
  const sale = sales.find((s) => s.id === saleId) ?? null;
  const quantities = useMemo(() => Object.fromEntries(Object.entries(qty).map(([id, v]) => [id, v.trim() ? quantityNumber(v) : 0])), [qty]);
  const amount = sale ? returnAmount(sale, quantities) : 0;

  function pick(s: ReturnableSale) {
    setSaleId(s.id);
    setQty({});
    setMessage("");
    key.current = newKey();
  }

  async function confirm() {
    if (!sale) return;
    const problem = returnProblem(sale, quantities);
    if (problem) return setMessage(problem);
    const why = reason === "Otro" ? otherReason.trim() : reason;
    if (!why) return setMessage("Escribí por qué se devuelve.");
    if (pinRequired && !pin.trim()) return setMessage("Para devolver hace falta el PIN de autorización.");
    setBusy(true);
    setMessage("");
    try {
      const r = await createReturn({
        saleId: sale.id,
        items: sale.items.filter((i) => (quantities[i.id] ?? 0) > 0).map((i) => ({ itemId: i.id, quantity: quantities[i.id] })),
        reason: why,
        shiftId,
        refundAccountId: accountId || null,
        authPin: pinRequired ? pin.trim() : null,
        idempotencyKey: key.current
      });
      if (!r.ok) {
        setMessage(r.error ?? "No se pudo hacer la devolución.");
        return;
      }
      await onDone(
        `Devolución N.º ${r.number}: ${formatMoney(r.total ?? 0)} devueltos. El stock volvió${r.creditNoteId ? " y la nota de crédito quedó pedida a ARCA (se ve en Facturas)" : ""}.`,
        {
          title: `DEVOLUCIÓN N.º ${r.number}`,
          date: new Date().toISOString(),
          amount: r.total ?? 0,
          accountName: accounts.find((a) => a.id === accountId)?.name ?? "Efectivo",
          detail: returnReceiptDetail(sale, quantities, why, Boolean(r.creditNoteId)),
          counterpartLabel: "Cliente",
          counterpartName: ""
        }
      );
    } catch (err) {
      setMessage(errorText(err, "No se pudo hacer la devolución."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" style={{ marginBottom: 18 }}>
      <div className="panel-title" style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
        <h2>Devolución</h2>
        <button type="button" className="secondary" onClick={onClose}>Cerrar</button>
      </div>
      {message && <div className="message">{message}</div>}

      {!sale ? (
        <>
          <div className="form-grid no-stack" style={{ alignItems: "end" }}>
            <label>Día de la venta<input type="date" value={date} max={localDateIso()} onChange={(e) => setDate(e.target.value || localDateIso())} /></label>
            <label>Buscar por total o producto<input value={filter} autoFocus placeholder="12500 o leche" onChange={(e) => setFilter(e.target.value)} /></label>
          </div>
          {loading ? (
            <p className="muted">Cargando…</p>
          ) : shown.length === 0 ? (
            <p className="muted">No hay ventas así ese día en esta sucursal.</p>
          ) : (
            <div className="table-scroll" style={{ maxHeight: 360, overflowY: "auto" }}>
              <table className="data-table">
                <thead><tr><th>Hora</th><th>Productos</th><th className="num">Total</th><th></th></tr></thead>
                <tbody>
                  {shown.slice(0, 200).map((s) => (
                    <tr key={s.id} style={{ opacity: s.voided ? 0.5 : 1 }}>
                      <td>{time(s.createdAt)}</td>
                      <td>{s.items.map((i) => i.name).slice(0, 4).join(", ")}{s.items.length > 4 ? ` y ${s.items.length - 4} más` : ""}{s.voided ? " · ANULADA" : ""}</td>
                      <td className="num">{formatMoney(s.total)}</td>
                      <td>{!s.voided && <button type="button" onClick={() => pick(s)}>Elegir</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="muted" style={{ marginTop: 0 }}>Venta de las {time(sale.createdAt)} por {formatMoney(sale.total)}. <button type="button" className="link-button" onClick={() => setSaleId(null)}>Elegir otra</button></p>
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>Producto</th><th className="num">Vendido</th><th className="num">Ya devuelto</th><th className="num">Devolver</th><th></th></tr></thead>
              <tbody>
                {sale.items.map((i) => (
                  <tr key={i.id}>
                    <td>{i.name}</td>
                    <td className="num">{i.quantity.toLocaleString("es-AR", { maximumFractionDigits: 3 })}</td>
                    <td className="num">{i.returned ? i.returned.toLocaleString("es-AR", { maximumFractionDigits: 3 }) : "—"}</td>
                    <td className="num">
                      <input inputMode="decimal" style={{ width: 90 }} value={qty[i.id] ?? ""} disabled={remaining(i) <= 0} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} />
                    </td>
                    <td>{remaining(i) > 0 && <button type="button" className="link-button" onClick={() => setQty({ ...qty, [i.id]: String(remaining(i)).replace(".", ",") })}>Todo</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="form-grid no-stack" style={{ alignItems: "end", marginTop: 12 }}>
            <label>
              Motivo
              <select value={reason} onChange={(e) => setReason(e.target.value)}>{RETURN_REASONS.map((r) => <option key={r}>{r}</option>)}</select>
            </label>
            {reason === "Otro" && <label>¿Qué pasó?<input value={otherReason} maxLength={150} onChange={(e) => setOtherReason(e.target.value)} /></label>}
            <label>
              Se devuelve en
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">Efectivo de esta caja</option>
                {accounts.filter((a) => a.paymentMethod !== "cash").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            {pinRequired && <label>PIN de autorización<input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} /></label>}
          </div>
          <div className="form-actions" style={{ marginTop: 12 }}>
            <button type="button" disabled={busy || amount <= 0} onClick={() => void confirm()}>
              {busy ? "Devolviendo…" : `Devolver ${formatMoney(amount)}`}
            </button>
            <span className="muted">El stock vuelve y, si la venta tenía factura, sale la nota de crédito por lo devuelto.</span>
          </div>
        </>
      )}
    </section>
  );
}
