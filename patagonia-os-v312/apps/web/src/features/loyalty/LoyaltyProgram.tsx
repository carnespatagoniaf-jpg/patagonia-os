import { useEffect, useState } from "react";
import { parseAmount } from "../../lib/money";
import { formatMoney } from "../shifts/format";
import { DEFAULT_LOYALTY, type LoyaltySettings } from "./loyalty";
import { getLoyaltySettings, listLoyaltyMoves, saveLoyaltySettings, type LoyaltyMove } from "./loyalty-service";

// Programa de puntos (Supermercado, etapa 7, migración 258): cuánto hay que comprar para sumar un punto, cuánto vale
// el punto al canjearlo y desde cuántos se canjea. Abajo, los últimos movimientos.

const KIND: Record<LoyaltyMove["kind"], string> = { earn: "Sumó", redeem: "Canjeó", adjust: "Ajuste" };

export function LoyaltyProgram() {
  const [form, setForm] = useState<LoyaltySettings>(DEFAULT_LOYALTY);
  const [moves, setMoves] = useState<LoyaltyMove[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getLoyaltySettings().then(setForm).catch((err) => setMessage(err instanceof Error ? err.message : "No se pudo cargar."));
    listLoyaltyMoves().then(setMoves).catch(() => undefined);
  }, []);

  async function save() {
    setBusy(true);
    try {
      await saveLoyaltySettings(form);
      setMessage(form.active ? "Guardado: la caja ya ofrece sumar y canjear puntos." : "Guardado: el programa está apagado.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  const back = form.pesosPerPoint > 0 ? (form.pointValue / form.pesosPerPoint) * 100 : 0;

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">CLIENTES</p>
          <h1>Programa de puntos</h1>
          <p className="muted">El cliente da su número de cliente, DNI o teléfono en la caja: suma puntos con cada compra y los canjea como descuento.</p>
        </div>
      </header>
      {message && <div className="message">{message}</div>}

      <section className="panel">
        <div className="panel-title"><h2>Reglas</h2></div>
        <div className="form-grid no-stack" style={{ alignItems: "end" }}>
          <label>Cada cuántos pesos se suma 1 punto<input inputMode="decimal" value={String(form.pesosPerPoint)} onChange={(e) => setForm({ ...form, pesosPerPoint: parseAmount(e.target.value) || 0 })} /></label>
          <label>Cuánto vale 1 punto al canjear ($)<input inputMode="decimal" value={String(form.pointValue)} onChange={(e) => setForm({ ...form, pointValue: parseAmount(e.target.value) || 0 })} /></label>
          <label>Se canjea desde (puntos)<input inputMode="numeric" value={String(form.minRedeem)} onChange={(e) => setForm({ ...form, minRedeem: Math.max(Math.floor(Number(e.target.value.replace(/\D/g, "")) || 0), 0) })} /></label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Programa prendido</label>
          <div className="form-actions"><button type="button" disabled={busy} onClick={() => void save()}>Guardar</button></div>
        </div>
        <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>
          Con estas reglas, el cliente recupera el {back.toLocaleString("es-AR", { maximumFractionDigits: 2 })}% de lo que compra (1 punto cada {formatMoney(form.pesosPerPoint)}, que vale {formatMoney(form.pointValue)}).
          Antes de prenderlo: el cliente tiene que aceptar que guardes sus datos (Ley 25.326) y conviene tener las bases del programa escritas (vencimiento de puntos, qué pasa si se da de baja).
        </p>
      </section>

      <section className="panel" style={{ marginTop: 18 }}>
        <div className="panel-title"><h2>Últimos movimientos</h2><span>{moves.length}</span></div>
        {moves.length === 0 ? (
          <p className="muted">Todavía nadie sumó puntos.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>Cuándo</th><th>Cliente</th><th>Qué</th><th className="num">Puntos</th><th className="num">Monto</th></tr></thead>
              <tbody>
                {moves.map((m, i) => (
                  <tr key={i}>
                    <td>{new Date(m.createdAt).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" })}</td>
                    <td>{m.customerName}</td>
                    <td>{KIND[m.kind]}</td>
                    <td className="num">{m.points > 0 ? `+${m.points}` : m.points}</td>
                    <td className="num">{formatMoney(m.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
