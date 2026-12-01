import { useCallback, useEffect, useState } from "react";
import qrcode from "qrcode-generator";
import { useAuth } from "../auth/AuthProvider";
import { useActiveBranch } from "../branches/BranchProvider";
import { formatPhone } from "./whatsapp-logic";
import { webConnect, webDisconnect, webStatus, type WaWebConnection } from "./whatsapp-service";

// WhatsApp por QR (migración 218): conectar el WhatsApp del local escaneando un QR, como WhatsApp Web. El QR lo
// escribe el puente (tools/whatsapp-puente) y se escanea desde el celular: WhatsApp → Dispositivos vinculados.

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);
/** El puente avisa cada 2,5 s que está vivo; más de 2 minutos sin avisar = está apagado. */
const BRIDGE_STALE_MS = 2 * 60_000;

function QrSvg({ text, size = 240 }: { text: string; size?: number }) {
  const qr = qrcode(0, "L");
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const cells: string[] = [];
  for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (qr.isDark(r, c)) cells.push(`M${c} ${r}h1v1h-1z`);
  return (
    <svg className="wa-qr" width={size} height={size} viewBox={`-2 -2 ${count + 4} ${count + 4}`} shapeRendering="crispEdges" role="img" aria-label="Código QR para vincular WhatsApp">
      <rect x={-2} y={-2} width={count + 4} height={count + 4} fill="#fff" />
      <path d={cells.join("")} fill="#000" />
    </svg>
  );
}

export function WhatsAppConnection({ onConnected }: { onConnected?(): void }) {
  const { profile } = useAuth();
  const { branchId, branches } = useActiveBranch();
  // El encargado conecta solo su local; el dueño y el administrador eligen (por defecto, todos los locales).
  const isManager = profile?.role === "manager";
  const [list, setList] = useState<WaWebConnection[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forBranch, setForBranch] = useState<string>(isManager ? branchId ?? "" : "");
  const [open, setOpen] = useState(false);

  const reload = useCallback(async () => {
    try {
      setList(await webStatus());
    } catch (err) {
      setError(errorText(err, "No se pudo leer la conexión"));
    }
  }, []);

  const waiting = (list ?? []).some((w) => w.status === "pendiente" || w.status === "qr");
  useEffect(() => {
    void reload();
    const id = window.setInterval(() => document.visibilityState === "visible" && void reload(), waiting ? 2000 : 15000);
    return () => window.clearInterval(id);
  }, [reload, waiting]);

  const connected = (list ?? []).filter((w) => w.status === "conectado");
  const wasWaiting = useState({ v: false })[0];
  useEffect(() => {
    if (wasWaiting.v && !waiting && connected.length) onConnected?.();
    wasWaiting.v = waiting;
  }, [waiting, connected.length, onConnected, wasWaiting]);

  if (list === null) return null;
  const canManage = list.length === 0 ? true : list.some((w) => w.canManage);
  const now = Date.now();

  async function connect(target: string | null) {
    setBusy(true);
    setError(null);
    try {
      await webConnect(target);
      await reload();
    } catch (err) {
      setError(errorText(err, "No se pudo pedir la conexión"));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(w: WaWebConnection) {
    if (!window.confirm("¿Desconectar este WhatsApp del sistema? El celular sigue andando igual. Para volver a conectarlo hay que escanear el QR de nuevo.")) return;
    setBusy(true);
    try {
      await webDisconnect(w.numberId);
      await reload();
    } catch (err) {
      setError(errorText(err, "No se pudo desconectar"));
    } finally {
      setBusy(false);
    }
  }

  // Nada conectado todavía: un solo botón grande.
  if (list.length === 0 || list.every((w) => w.status === "desconectado" && !w.error)) {
    if (!canManage) return null;
    return (
      <section className="panel wa-connect">
        <div>
          <strong>Conectá el WhatsApp del local</strong>
          <p className="muted" style={{ margin: "4px 0 0" }}>Aparece un código QR: lo escaneás desde el celular del local y los mensajes empiezan a llegar acá. El celular sigue andando igual.</p>
        </div>
        {branches.length > 1 && !isManager && (
          <label>
            Para
            <select value={forBranch} onChange={(e) => setForBranch(e.target.value)}>
              <option value="">Todos los locales</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </label>
        )}
        <button onClick={() => void connect(forBranch || (isManager ? branchId : null))} disabled={busy}>
          {busy ? "Pidiendo el QR…" : "Conectar WhatsApp"}
        </button>
        {error && <div className="message warning">{error}</div>}
      </section>
    );
  }

  return (
    <>
      {list.map((w) => {
        const bridgeOff = !w.bridgeSeenAt || now - new Date(w.bridgeSeenAt).getTime() > BRIDGE_STALE_MS;
        const where = w.branchName ? ` · ${w.branchName}` : "";
        if (w.status === "conectado") {
          if (!bridgeOff && !open) {
            return (
              <div key={w.numberId} className="wa-status-line">
                <span className="badge ok">WhatsApp conectado</span>
                <span className="muted">{w.phone ? formatPhone(w.phone) : ""}{where}</span>
                {w.canManage && <button className="link-button" onClick={() => setOpen(true)}>Ver</button>}
              </div>
            );
          }
          return (
            <section key={w.numberId} className="panel wa-connect">
              <div>
                <strong>WhatsApp conectado{w.phone ? `: ${formatPhone(w.phone)}` : ""}{where}</strong>
                {bridgeOff ? (
                  <p className="message warning" style={{ margin: "6px 0 0" }}>
                    El programa que mantiene la conexión no está prendido: los mensajes nuevos no llegan y lo que mandes queda en espera. Avisale a Patagonia.
                  </p>
                ) : (
                  <p className="muted" style={{ margin: "4px 0 0" }}>El celular sigue andando igual. Lo que contestes desde el celular también aparece acá.</p>
                )}
              </div>
              {w.canManage && (
                <div className="row-actions">
                  {open && <button className="secondary" onClick={() => setOpen(false)}>Cerrar</button>}
                  <button className="secondary" onClick={() => void disconnect(w)} disabled={busy}>Desconectar</button>
                </div>
              )}
            </section>
          );
        }
        if (!w.canManage) {
          return (
            <div key={w.numberId} className="message warning">
              El WhatsApp del local no está conectado. Pedile al encargado o al dueño que lo conecte desde esta pantalla.
            </div>
          );
        }
        return (
          <section key={w.numberId} className="panel wa-connect">
            <div style={{ flex: 1, minWidth: 240 }}>
              <strong>Conectar WhatsApp{where}</strong>
              {w.status === "qr" && w.qr ? (
                <ol className="wa-steps">
                  <li>En el celular del local, abrí <b>WhatsApp</b>.</li>
                  <li>Tocá los tres puntitos (o Configuración en iPhone) → <b>Dispositivos vinculados</b> → <b>Vincular un dispositivo</b>.</li>
                  <li>Apuntá la cámara a este código.</li>
                </ol>
              ) : w.status === "pendiente" ? (
                <p className="muted">{bridgeOff ? "El programa que hace la conexión no está prendido. Avisale a Patagonia." : "Preparando el código QR…"}</p>
              ) : (
                <p className="message warning" style={{ marginTop: 6 }}>{w.error ?? "Se desconectó."}</p>
              )}
              <div className="row-actions">
                {(w.status === "desconectado" || bridgeOff) && <button onClick={() => void connect(w.branchId)} disabled={busy}>Conectar de nuevo</button>}
                {w.status !== "desconectado" && <button className="secondary" onClick={() => void disconnect(w)} disabled={busy}>Cancelar</button>}
              </div>
            </div>
            {w.status === "qr" && w.qr && <QrSvg text={w.qr} />}
          </section>
        );
      })}
      {error && <div className="message warning">{error}</div>}
    </>
  );
}
