import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import qrcode from "qrcode-generator";
import { formatMoney } from "../shifts/format";
import { POINT_MAX_WAIT_MS, POINT_POLL_MS, QR_MAX_WAIT_MS, pointPhase, pointPhaseText, type PointPhase } from "./point";
import { cancelPointOrder, chargePoint, chargeQr, pointOrderStatus, type PaymentTerminal, type PointOrder } from "./point-service";

// Cobro integrado con Mercado Pago, dos formas:
// - posnet Point (Supermercado, 261): manda el importe al posnet de esta caja y muestra "Pasá la tarjeta".
// - QR (286, todas las empresas): pide a Mercado Pago un QR con el importe y lo muestra en pantalla para que el cliente
//   lo escanee.
// En los dos se consulta cada 2 s. Resuelve con la orden aprobada, null si no se cobró, o "manual" si la cajera dice
// que el cliente ya pagó por fuera (QR del mostrador) porque el integrado no anduvo.

export type ChargeResult = PointOrder | "manual" | null;

interface Running {
  kind: "point" | "qr";
  amount: number;
  reference: string;
  phase: PointPhase;
  text: string;
  canceling: boolean;
  qrData: string | null;
}

const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

/** El QR como imagen SVG (data URL) para mostrar en pantalla. */
export function qrImageUrl(data: string): string {
  const qr = qrcode(0, "M");
  qr.addData(data);
  qr.make();
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true }))}`;
}

export function usePointCharge() {
  const [running, setRunning] = useState<Running | null>(null);
  const cancelRequested = useRef(false);
  /** Al terminar sin cobrar, el cartel espera que la cajera elija (Cerrar o "ya pagó por el QR del mostrador"). */
  const decide = useRef<((r: ChargeResult) => void) | null>(null);

  const finish = useCallback((phase: PointPhase, text: string): Promise<ChargeResult> => {
    setRunning((r) => (r ? { ...r, phase, text, canceling: false } : r));
    return new Promise<ChargeResult>((resolve) => {
      decide.current = resolve;
    });
  }, []);

  const run = useCallback(async (terminal: PaymentTerminal, amount: number, reference: string, description: string): Promise<ChargeResult> => {
    const kind = terminal.provider === "mp_qr" ? "qr" : "point";
    cancelRequested.current = false;
    setRunning({ kind, amount, reference, phase: "esperando", text: kind === "qr" ? "Pidiendo el QR a Mercado Pago…" : "Mandando el cobro al posnet…", canceling: false, qrData: null });
    const started = Date.now();
    const maxWait = kind === "qr" ? QR_MAX_WAIT_MS : POINT_MAX_WAIT_MS;
    let networkErrors = 0;
    try {
      let order = kind === "qr"
        ? await chargeQr({ terminalId: terminal.id, amount, reference, description })
        : await chargePoint({ terminalId: terminal.id, amount, reference, description });
      if (kind === "qr" && !order.qrData && pointPhase(order.status, order.paymentStatus) === "esperando") throw new Error("Mercado Pago no devolvió el QR.");
      for (;;) {
        const phase = pointPhase(order.status, order.paymentStatus);
        if (phase === "aprobado") {
          setRunning(null);
          return order;
        }
        if (phase !== "esperando") return finish(phase, pointPhaseText(phase, order.statusDetail, kind));
        const qrData = order.qrData ?? null;
        setRunning((r) => (r ? { ...r, phase, qrData: qrData ?? r.qrData, text: cancelRequested.current ? "Cancelando…" : pointPhaseText(phase, null, kind) } : r));
        if (Date.now() - started > maxWait) {
          await cancelPointOrder(reference).catch(() => undefined);
          return finish("cancelado", kind === "qr" ? "Pasaron más de 10 minutos sin pagar: se canceló el QR." : "Pasaron más de 5 minutos sin cobrar: se canceló en el posnet.");
        }
        await wait(POINT_POLL_MS);
        try {
          order = await pointOrderStatus(reference);
          networkErrors = 0;
        } catch (err) {
          // Un corte de internet no corta el cobro: el cliente puede estar pagando igual. Se sigue preguntando.
          networkErrors++;
          setRunning((r) => (r ? { ...r, text: `Sin respuesta (${err instanceof Error ? err.message : "error"}). Sigo preguntando…` } : r));
          if (networkErrors > 60) throw err;
        }
      }
    } catch (err) {
      return finish("rechazado", err instanceof Error ? err.message : kind === "qr" ? "No se pudo cobrar con el QR." : "No se pudo cobrar con el posnet.");
    }
  }, [finish]);

  async function cancel() {
    if (!running) return;
    cancelRequested.current = true;
    setRunning({ ...running, canceling: true, text: running.kind === "qr" ? "Cancelando el QR…" : "Cancelando en el posnet…" });
    try {
      await cancelPointOrder(running.reference);
    } catch (err) {
      // Si ya pagó (o está pagando), Mercado Pago no deja cancelar: el próximo estado lo dice.
      setRunning((r) => (r ? { ...r, canceling: false, text: err instanceof Error ? err.message : "No se pudo cancelar." } : r));
    }
  }

  function close(result: ChargeResult) {
    setRunning(null);
    decide.current?.(result);
    decide.current = null;
  }

  const qrSrc = useMemo(() => (running?.qrData ? qrImageUrl(running.qrData) : null), [running?.qrData]);

  const dialog: ReactNode = running ? (
    <div role="dialog" aria-modal="true" aria-label={running.kind === "qr" ? "Cobro con QR de Mercado Pago" : "Cobro con posnet"} style={{ position: "fixed", inset: 0, zIndex: 1000, display: "grid", placeItems: "center", background: "rgba(24, 32, 43, .45)", padding: 16 }}>
      <div className="panel" style={{ width: "min(440px, 100%)", display: "grid", gap: 12, textAlign: "center" }}>
        <p style={{ margin: 0, fontWeight: 700 }}>{running.kind === "qr" ? "Mercado Pago QR" : "Posnet"}</p>
        <p style={{ margin: 0, fontSize: 30, fontWeight: 800 }}>{formatMoney(running.amount)}</p>
        {running.kind === "qr" && running.phase === "esperando" && (
          qrSrc
            ? <img src={qrSrc} alt="QR para pagar con Mercado Pago" style={{ width: "min(300px, 70vw)", height: "auto", justifySelf: "center", background: "#fff", borderRadius: 8 }} />
            : <div style={{ width: 300, height: 300, justifySelf: "center", display: "grid", placeItems: "center" }} className="muted">Armando el QR…</div>
        )}
        <p className={running.phase === "esperando" ? undefined : "num-negative"} style={{ margin: 0, fontSize: 18 }}>{running.text}</p>
        {running.phase === "esperando" ? (
          <button className="secondary" disabled={running.canceling} onClick={() => void cancel()}>{running.canceling ? "Cancelando…" : running.kind === "qr" ? "Cancelar QR" : "Cancelar cobro"}</button>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            <button onClick={() => close(null)}>Cerrar</button>
            {running.kind === "qr" && (
              <button
                className="secondary"
                onClick={() => {
                  if (window.confirm(`¿El cliente ya te pagó ${formatMoney(running.amount)} con el QR del mostrador? Mirá en tu Mercado Pago que haya entrado antes de confirmar.`)) close("manual");
                }}
              >
                Ya pagó con el QR del mostrador
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  ) : null;

  return { run, dialog, busy: running !== null };
}
