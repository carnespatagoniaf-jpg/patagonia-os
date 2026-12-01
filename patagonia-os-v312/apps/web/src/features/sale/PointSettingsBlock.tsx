import { useCallback, useEffect, useState } from "react";
import type { TreasuryAccount } from "@patagonia/domain";
import {
  deletePointToken,
  listMpTerminals,
  listPaymentTerminals,
  pointStatus,
  savePaymentTerminal,
  savePointToken,
  setupMpTerminal,
  type MpTerminal,
  type PaymentTerminal
} from "./point-service";

// Posnet integrado (Supermercado, fase 2, migración 261): conectar la cuenta de Mercado Pago del negocio y asignar
// cada posnet Point a una caja de esta sucursal con su cuenta de cobro. La clave de acceso se guarda cifrada en el
// servidor (Edge Function mp-point); el navegador nunca la vuelve a ver.

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

export function PointSettingsBlock({ branchId, accounts, onMessage, onChanged }: {
  branchId: string;
  /** Cuentas de cobro (sin la caja fuerte). */
  accounts: TreasuryAccount[];
  onMessage: (m: string) => void;
  /** Para que la Caja recargue su posnet. */
  onChanged: () => void;
}) {
  const [status, setStatus] = useState<{ hasToken: boolean; tokenLast4: string | null } | null>(null);
  const [assigned, setAssigned] = useState<PaymentTerminal[]>([]);
  const [mpTerminals, setMpTerminals] = useState<MpTerminal[] | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [assign, setAssign] = useState<{ terminalId: string; registerNo: number; accountId: string; name: string } | null>(null);
  const nonCash = accounts.filter((a) => a.paymentMethod !== "cash");

  const reload = useCallback(async () => {
    try {
      const [s, t] = await Promise.all([pointStatus(), listPaymentTerminals()]);
      setStatus(s);
      setAssigned(t.filter((x) => x.branchId === branchId && x.active));
    } catch (err) {
      setError(errorText(err, "No se pudo cargar el posnet."));
    }
  }, [branchId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(errorText(err, "No se pudo."));
    } finally {
      setBusy(false);
    }
  }

  const connect = () => act(async () => {
    const r = await savePointToken(token.trim());
    setToken("");
    onMessage(`Cuenta de Mercado Pago conectada (clave terminada en ${r.tokenLast4}).`);
    await reload();
  });

  const disconnect = () => {
    if (!window.confirm("¿Desconectar la cuenta de Mercado Pago? Las cajas dejan de cobrar con el posnet integrado.")) return;
    void act(async () => {
      await deletePointToken();
      setMpTerminals(null);
      onMessage("Cuenta de Mercado Pago desconectada.");
      await reload();
    });
  };

  const search = () => act(async () => setMpTerminals(await listMpTerminals()));

  const setupPdv = (id: string) => act(async () => {
    await setupMpTerminal(id);
    onMessage("Listo: el posnet queda en modo integrado. Reinicialo para que tome el cambio.");
    setMpTerminals(await listMpTerminals());
  });

  const saveAssign = () => {
    if (!assign) return;
    if (!assign.accountId) {
      setError("Elegí en qué cuenta entra la plata de este posnet.");
      return;
    }
    void act(async () => {
      await savePaymentTerminal({ branchId, registerNo: assign.registerNo, terminalId: assign.terminalId, name: assign.name, accountId: assign.accountId, active: true });
      setAssign(null);
      onMessage(`Posnet asignado a la caja ${assign.registerNo}.`);
      await reload();
      onChanged();
    });
  };

  const unassign = (t: PaymentTerminal) => {
    if (!window.confirm(`¿Sacar el posnet de la caja ${t.registerNo}? Esa caja vuelve a cobrar con tarjeta tipeando el cupón.`)) return;
    void act(async () => {
      await savePaymentTerminal({ branchId, registerNo: t.registerNo, terminalId: t.terminalId, name: t.name ?? "", accountId: t.accountId, active: false });
      await reload();
      onChanged();
    });
  };

  const accountName = (id: string) => accounts.find((a) => a.id === id)?.name ?? "-";

  return (
    <div className="panel" style={{ padding: 12, marginBottom: 14, display: "grid", gap: 10 }}>
      <p style={{ margin: 0, fontWeight: 700 }}>Posnet integrado (Mercado Pago Point)</p>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        La caja manda el importe al posnet: la cajera no tipea el monto ni el cupón, y cada venta queda unida a su cobro.
      </p>
      {status === null ? (
        <p className="muted" style={{ margin: 0 }}>Cargando…</p>
      ) : !status.hasToken ? (
        <div style={{ display: "grid", gap: 8, maxWidth: 520 }}>
          <p style={{ margin: 0, fontSize: 13 }}>
            Pegá la <strong>clave de acceso (Access Token) de producción</strong> de la cuenta de Mercado Pago del negocio: Mercado Pago → Tu negocio → Configuración → Credenciales.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input type="password" autoComplete="off" placeholder="APP_USR-…" value={token} onChange={(e) => setToken(e.target.value)} style={{ flex: 1, minWidth: 240 }} />
            <button disabled={busy || token.trim().length < 20} onClick={() => void connect()}>{busy ? "Probando…" : "Conectar"}</button>
          </div>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span className="num-positive">Conectado</span>
            <span className="muted" style={{ fontSize: 13 }}>clave terminada en {status.tokenLast4}</span>
            <button className="secondary" disabled={busy} onClick={() => void search()}>Buscar posnet de la cuenta</button>
            <button className="secondary" disabled={busy} onClick={disconnect}>Desconectar</button>
          </div>

          {assigned.length > 0 && (
            <table className="data-table">
              <thead><tr><th>Caja</th><th>Posnet</th><th>Entra en</th><th></th></tr></thead>
              <tbody>
                {assigned.map((t) => (
                  <tr key={t.id}>
                    <td>Caja {t.registerNo}</td>
                    <td>{t.name ?? t.terminalId}<span className="muted" style={{ display: "block", fontSize: 12 }}>{t.terminalId}</span></td>
                    <td>{accountName(t.accountId)}</td>
                    <td><button type="button" className="link-button" disabled={busy} onClick={() => unassign(t)}>Sacar</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {mpTerminals && (
            mpTerminals.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>Esa cuenta no tiene posnet Point vinculados.</p>
            ) : (
              <table className="data-table">
                <thead><tr><th>Posnet de la cuenta</th><th>Modo</th><th></th></tr></thead>
                <tbody>
                  {mpTerminals.map((t) => {
                    const used = assigned.find((a) => a.terminalId === t.id);
                    return (
                      <tr key={t.id}>
                        <td>{t.id}</td>
                        <td>{t.operatingMode === "PDV" ? "Integrado" : <span className="num-negative">{t.operatingMode ?? "Sin integrar"}</span>}</td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          {t.operatingMode !== "PDV" && <button className="secondary" disabled={busy} onClick={() => void setupPdv(t.id)}>Pasar a integrado</button>}{" "}
                          {used ? <span className="muted">en la caja {used.registerNo}</span> : (
                            <button className="secondary" disabled={busy} onClick={() => setAssign({ terminalId: t.id, registerNo: 1, accountId: nonCash[0]?.id ?? "", name: "" })}>Asignar a una caja</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          )}

          {assign && (
            <div className="panel" style={{ padding: 10, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
              <label className="muted" style={{ fontSize: 13 }}>Caja
                <select value={assign.registerNo} onChange={(e) => setAssign({ ...assign, registerNo: Number(e.target.value) })} style={{ display: "block" }}>
                  {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>Caja {n}</option>)}
                </select>
              </label>
              <label className="muted" style={{ fontSize: 13 }}>La plata entra en
                <select value={assign.accountId} onChange={(e) => setAssign({ ...assign, accountId: e.target.value })} style={{ display: "block" }}>
                  <option value="">Elegí la cuenta</option>
                  {nonCash.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
              <label className="muted" style={{ fontSize: 13 }}>Nombre (opcional)
                <input value={assign.name} maxLength={60} placeholder="Ej. Point caja 1" onChange={(e) => setAssign({ ...assign, name: e.target.value })} style={{ display: "block" }} />
              </label>
              <button disabled={busy} onClick={saveAssign}>Asignar</button>
              <button className="secondary" onClick={() => setAssign(null)}>Cancelar</button>
            </div>
          )}
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            En la caja, elegí la cuenta del posnet como forma de pago y tocá Cobrar: el importe aparece en el posnet de esa caja. Si la caja ya tenía un posnet, el nuevo lo reemplaza.
          </p>
        </>
      )}
      {error && <p className="num-negative" style={{ margin: 0 }}>{error}</p>}
    </div>
  );
}
