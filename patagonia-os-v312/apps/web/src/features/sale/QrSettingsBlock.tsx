import { useCallback, useEffect, useState } from "react";
import type { TreasuryAccount } from "@patagonia/domain";
import { deletePointToken, listMpStores, listPaymentTerminals, pointStatus, removeQr, savePointToken, setupQr, type MpStore, type PaymentTerminal } from "./point-service";

// QR de Mercado Pago integrado (286, todas las empresas): conectar la cuenta de Mercado Pago del negocio y activar el
// QR en cada caja con su cuenta de cobro. Al cobrar con esa cuenta, la caja muestra un QR con el importe de la venta y
// guarda la venta sola cuando el pago se acredita. La clave de acceso es la misma del posnet Point (una por empresa) y
// queda cifrada en el servidor (Edge Function mp-point).

const PROVINCIAS = [
  "Buenos Aires", "Capital Federal", "Catamarca", "Chaco", "Chubut", "Córdoba", "Corrientes", "Entre Ríos", "Formosa", "Jujuy", "La Pampa",
  "La Rioja", "Mendoza", "Misiones", "Neuquén", "Río Negro", "Salta", "San Juan", "San Luis", "Santa Cruz", "Santa Fe", "Santiago del Estero",
  "Tierra del Fuego", "Tucumán"
];

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

interface SetupForm {
  registerNo: number;
  accountId: string;
  /** "" = local nuevo con la dirección de abajo. */
  storeId: string;
  street: string;
  number: string;
  city: string;
  state: string;
}

export function QrSettingsBlock({ branchId, accounts, multiRegister, onMessage, onChanged }: {
  branchId: string;
  /** Cuentas de cobro (sin la caja fuerte). */
  accounts: TreasuryAccount[];
  /** Supermercado: varias cajas por sucursal. Si no, una sola (la 1). */
  multiRegister: boolean;
  onMessage: (m: string) => void;
  /** Para que la Caja recargue sus cobros integrados. */
  onChanged: () => void;
}) {
  const [status, setStatus] = useState<{ hasToken: boolean; tokenLast4: string | null } | null>(null);
  const [assigned, setAssigned] = useState<PaymentTerminal[]>([]);
  const [stores, setStores] = useState<MpStore[] | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState<SetupForm | null>(null);
  const nonCash = accounts.filter((a) => a.paymentMethod !== "cash");
  const suggested = nonCash.find((a) => a.paymentMethod === "qr" || /mercado\s*pago/i.test(a.name)) ?? nonCash[0];

  const reload = useCallback(async () => {
    try {
      const [s, t] = await Promise.all([pointStatus(), listPaymentTerminals()]);
      setStatus(s);
      setAssigned(t.filter((x) => x.branchId === branchId && x.active && x.provider === "mp_qr"));
    } catch (err) {
      setError(errorText(err, "No se pudo cargar el QR de Mercado Pago."));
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
    if (!window.confirm("¿Desconectar la cuenta de Mercado Pago? La caja deja de mostrar el QR con el importe (y el posnet integrado, si hay).")) return;
    void act(async () => {
      await deletePointToken();
      onMessage("Cuenta de Mercado Pago desconectada.");
      await reload();
    });
  };

  const startSetup = () => act(async () => {
    const list = await listMpStores();
    setStores(list);
    setForm({ registerNo: 1, accountId: suggested?.id ?? "", storeId: list[0]?.id ?? "", street: "", number: "", city: "", state: "Buenos Aires" });
  });

  const saveSetup = () => {
    if (!form) return;
    if (!form.accountId) {
      setError("Elegí en qué cuenta entra la plata del QR.");
      return;
    }
    if (!form.storeId && (!form.street.trim() || !form.number.trim() || !form.city.trim())) {
      setError("Completá la dirección del local (calle, número y ciudad): Mercado Pago la pide.");
      return;
    }
    void act(async () => {
      await setupQr({
        branchId,
        registerNo: form.registerNo,
        accountId: form.accountId,
        ...(form.storeId ? { storeId: form.storeId } : { address: { street: form.street.trim(), number: form.number.trim(), city: form.city.trim(), state: form.state } })
      });
      setForm(null);
      onMessage(multiRegister ? `QR de Mercado Pago activado en la caja ${form.registerNo}.` : "QR de Mercado Pago activado en la caja.");
      await reload();
      onChanged();
    });
  };

  const remove = (t: PaymentTerminal) => {
    if (!window.confirm(`¿Sacar el QR de Mercado Pago${multiRegister ? ` de la caja ${t.registerNo}` : ""}? Esa cuenta vuelve a pedir el número de operación.`)) return;
    void act(async () => {
      await removeQr(t.id);
      await reload();
      onChanged();
    });
  };

  const accountName = (id: string) => accounts.find((a) => a.id === id)?.name ?? "-";

  return (
    <div className="panel" style={{ padding: 12, marginBottom: 14, display: "grid", gap: 10 }}>
      <p style={{ margin: 0, fontWeight: 700 }}>QR de Mercado Pago en la caja</p>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        Al cobrar con la cuenta de Mercado Pago, la pantalla muestra un QR con el importe de la venta. El cliente lo escanea, paga, y la venta se guarda sola cuando entra la plata: no hay que mirar el celular ni tipear el número de operación.
      </p>
      {status === null ? (
        <p className="muted" style={{ margin: 0 }}>Cargando…</p>
      ) : !status.hasToken ? (
        <div style={{ display: "grid", gap: 8, maxWidth: 560 }}>
          <p style={{ margin: 0, fontSize: 13 }}>
            Pegá la <strong>clave de acceso (Access Token) de producción</strong> de la cuenta de Mercado Pago del negocio (donde querés que entre la plata): Mercado Pago Developers → Tus integraciones → crear una aplicación → Credenciales de producción.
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
            {!form && (multiRegister || assigned.length === 0) && (
              <button disabled={busy} onClick={() => void startSetup()}>{busy ? "Buscando…" : assigned.length ? "Activar en otra caja" : "Activar el QR en la caja"}</button>
            )}
            <button className="secondary" disabled={busy} onClick={disconnect}>Desconectar</button>
          </div>

          {assigned.length > 0 && (
            <table className="data-table">
              <thead><tr>{multiRegister && <th>Caja</th>}<th>QR</th><th>Entra en</th><th></th></tr></thead>
              <tbody>
                {assigned.map((t) => (
                  <tr key={t.id}>
                    {multiRegister && <td>Caja {t.registerNo}</td>}
                    <td>{t.name ?? "QR"}<span className="muted" style={{ display: "block", fontSize: 12 }}>{t.terminalId}</span></td>
                    <td>{accountName(t.accountId)}</td>
                    <td><button type="button" className="link-button" disabled={busy} onClick={() => remove(t)}>Sacar</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {form && (
            <div className="panel" style={{ padding: 10, display: "grid", gap: 8 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
                {multiRegister && (
                  <label className="muted" style={{ fontSize: 13 }}>Caja
                    <select value={form.registerNo} onChange={(e) => setForm({ ...form, registerNo: Number(e.target.value) })} style={{ display: "block" }}>
                      {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>Caja {n}</option>)}
                    </select>
                  </label>
                )}
                <label className="muted" style={{ fontSize: 13 }}>La plata entra en
                  <select value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })} style={{ display: "block" }}>
                    <option value="">Elegí la cuenta</option>
                    {nonCash.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </label>
                <label className="muted" style={{ fontSize: 13 }}>Local en Mercado Pago
                  <select value={form.storeId} onChange={(e) => setForm({ ...form, storeId: e.target.value })} style={{ display: "block" }}>
                    {(stores ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}{s.address ? ` — ${s.address}` : ""}</option>)}
                    <option value="">Crear un local nuevo…</option>
                  </select>
                </label>
              </div>
              {!form.storeId && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
                  <label className="muted" style={{ fontSize: 13 }}>Calle
                    <input value={form.street} maxLength={80} onChange={(e) => setForm({ ...form, street: e.target.value })} style={{ display: "block" }} />
                  </label>
                  <label className="muted" style={{ fontSize: 13 }}>Número
                    <input value={form.number} maxLength={10} onChange={(e) => setForm({ ...form, number: e.target.value })} style={{ display: "block", width: 90 }} />
                  </label>
                  <label className="muted" style={{ fontSize: 13 }}>Ciudad / localidad
                    <input value={form.city} maxLength={60} onChange={(e) => setForm({ ...form, city: e.target.value })} style={{ display: "block" }} />
                  </label>
                  <label className="muted" style={{ fontSize: 13 }}>Provincia
                    <select value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} style={{ display: "block" }}>
                      {PROVINCIAS.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </label>
                </div>
              )}
              <div style={{ display: "flex", gap: 8 }}>
                <button disabled={busy} onClick={saveSetup}>{busy ? "Activando…" : "Activar"}</button>
                <button className="secondary" onClick={() => setForm(null)}>Cancelar</button>
              </div>
            </div>
          )}
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            En la caja, elegí la cuenta del QR como forma de pago y tocá Cobrar: aparece el QR con el importe. Si no anda internet o Mercado Pago, el cartel deja confirmar que el cliente pagó con el QR del mostrador.
          </p>
        </>
      )}
      {error && <p className="num-negative" style={{ margin: 0 }}>{error}</p>}
    </div>
  );
}
