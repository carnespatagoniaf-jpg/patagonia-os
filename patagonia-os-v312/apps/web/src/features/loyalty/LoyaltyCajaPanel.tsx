import { useState } from "react";
import { formatMoney } from "../shifts/format";
import { maxRedeem, redeemValue, type LoyaltyCustomer, type LoyaltySettings } from "./loyalty";
import { findLoyaltyCustomers, loyaltyBalance } from "./loyalty-service";

// Puntos en la caja (Supermercado, etapa 7, migración 258): la cajera escribe o pasa la tarjeta (número de cliente),
// el DNI/CUIT o el teléfono; se ve cuántos puntos tiene y, si quiere, canjea. Los puntos se suman al cobrar.

export interface LoyaltySelection {
  customer: LoyaltyCustomer;
  balance: number;
  redeem: number;
}

export function LoyaltyCajaPanel({ settings, selection, ticketTotal, onChange }: {
  settings: LoyaltySettings;
  selection: LoyaltySelection | null;
  /** Total del ticket sin el canje (para no canjear más de lo que se cobra). */
  ticketTotal: number;
  onChange: (s: LoyaltySelection | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<LoyaltyCustomer[] | null>(null);
  const [error, setError] = useState("");

  async function pick(c: LoyaltyCustomer) {
    setError("");
    try {
      onChange({ customer: c, balance: await loyaltyBalance(c.id), redeem: 0 });
      setFound(null);
      setQuery("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo traer los puntos.");
    }
  }

  async function search() {
    setError("");
    try {
      const list = await findLoyaltyCustomers(query);
      if (list.length === 1) await pick(list[0]);
      else setFound(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo buscar.");
    }
  }

  if (selection) {
    const max = maxRedeem(selection.balance, ticketTotal, settings);
    return (
      <div className="pos-subtotal-line" style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span>
          Puntos: <strong>{selection.customer.name}</strong> tiene {selection.balance.toLocaleString("es-AR")} ({formatMoney(redeemValue(selection.balance, settings))})
        </span>
        {selection.redeem > 0 ? (
          <>
            <span>· canjea {selection.redeem} = -{formatMoney(redeemValue(selection.redeem, settings))}</span>
            <button type="button" className="secondary" onClick={() => onChange({ ...selection, redeem: 0 })}>No canjear</button>
          </>
        ) : max > 0 ? (
          <button type="button" className="secondary" onClick={() => onChange({ ...selection, redeem: max })}>Canjear {max} (-{formatMoney(redeemValue(max, settings))})</button>
        ) : (
          <span className="muted">{selection.balance < settings.minRedeem ? `se canjea desde ${settings.minRedeem}` : ""}</span>
        )}
        <button type="button" className="secondary" onClick={() => onChange(null)} aria-label="Sacar el cliente de los puntos">✕</button>
      </div>
    );
  }

  return (
    <div className="pos-subtotal-line" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <input
        value={query}
        placeholder="Puntos: tarjeta, DNI o teléfono"
        aria-label="Tarjeta de puntos, DNI o teléfono del cliente"
        style={{ maxWidth: 240 }}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            void search();
          }
        }}
      />
      <button type="button" className="secondary" disabled={!query.trim()} onClick={() => void search()}>Buscar</button>
      {found && found.length === 0 && <span className="muted">No hay ningún cliente con ese número. Se carga en Clientes.</span>}
      {found && found.length > 1 && found.map((c) => (
        <button key={c.id} type="button" className="secondary" onClick={() => void pick(c)}>{c.name}{c.number ? ` (${c.number})` : ""}</button>
      ))}
      {error && <span className="muted">{error}</span>}
    </div>
  );
}
