import { useState } from "react";
import { formatMoney } from "../shifts/format";
import { couponDiscount, couponLabel } from "./coupon-logic";
import { reserveCoupon, type ReservedCoupon } from "./coupons-service";

// Cupón en la caja (migración 265, Supermercado): la cajera escribe (o escanea) el código; la base lo reserva para este
// ticket y el descuento va como descuento del ticket. Se confirma al cobrar; si se saca o se cancela el ticket, se
// libera (lo hace la caja).

export function CouponCajaPanel({ coupon, ticketTotal, branchId, disabled, onChange }: {
  coupon: ReservedCoupon | null;
  /** Total del ticket antes del cupón y de los puntos. */
  ticketTotal: number;
  branchId: string | null;
  disabled?: boolean;
  onChange: (c: ReservedCoupon | null) => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function apply() {
    if (!code.trim() || !branchId) return;
    setBusy(true);
    setError("");
    try {
      const r = await reserveCoupon(code, ticketTotal, branchId);
      if ("error" in r) {
        setError(r.error);
        return;
      }
      onChange(r.coupon);
      setCode("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo controlar el cupón (¿sin internet?).");
    } finally {
      setBusy(false);
    }
  }

  if (coupon) {
    const discount = couponDiscount(coupon, ticketTotal);
    return (
      <div className="pos-subtotal-line" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span>
          Cupón <strong>{coupon.code}</strong> ({coupon.name}): {discount > 0 ? <>-{formatMoney(discount)}</> : <span className="num-negative">no llega a la compra mínima ({couponLabel(coupon)})</span>}
        </span>
        <button type="button" className="secondary" disabled={disabled} onClick={() => onChange(null)} aria-label="Sacar el cupón">✕</button>
      </div>
    );
  }

  return (
    <div className="pos-subtotal-line" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <input
        value={code}
        placeholder="Cupón"
        aria-label="Código del cupón"
        style={{ maxWidth: 160, textTransform: "uppercase" }}
        disabled={disabled || busy}
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void apply();
          }
        }}
      />
      <button type="button" className="secondary" disabled={disabled || busy || !code.trim()} onClick={() => void apply()}>{busy ? "Controlando…" : "Aplicar cupón"}</button>
      {error && <span className="num-negative" style={{ fontSize: 13 }}>{error}</span>}
    </div>
  );
}
