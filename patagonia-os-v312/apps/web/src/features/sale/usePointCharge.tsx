import { useCallback, useRef, useState, type ReactNode } from "react";
import { formatMoney } from "../shifts/format";
import { POINT_MAX_WAIT_MS, POINT_POLL_MS, pointPhase, pointPhaseText, type PointPhase } from "./point";
import { cancelPointOrder, chargePoint, pointOrderStatus, type PaymentTerminal, type PointOrder } from "./point-service";

// Cobro con el posnet integrado (migración 261): manda el importe al posnet de esta caja y muestra "Pasá la tarjeta"
// mientras consulta cada 2 s. Resuelve con la orden aprobada, o null si se rechazó o se canceló.

interface Running {
  amount: number;
  reference: string;
  phase: PointPhase;
  text: string;
  canceling: boolean;
}

const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

export function usePointCharge() {
  const [running, setRunning] = useState<Running | null>(null);
  const cancelRequested = useRef(false);

  const run = useCallback(async (terminal: PaymentTerminal, amount: number, reference: string, description: string): Promise<PointOrder | null> => {
    cancelRequested.current = false;
    setRunning({ amount, reference, phase: "esperando", text: "Mandando el cobro al posnet…", canceling: false });
    const started = Date.now();
    let networkErrors = 0;
    try {
      let order = await chargePoint({ terminalId: terminal.id, amount, reference, description });
      for (;;) {
        const phase = pointPhase(order.status, order.paymentStatus);
        if (phase === "aprobado") {
          setRunning(null);
          return order;
        }
        if (phase !== "esperando") {
          setRunning((r) => (r ? { ...r, phase, text: pointPhaseText(phase, order.statusDetail), canceling: false } : r));
          return null;
        }
        setRunning((r) => (r ? { ...r, phase, text: cancelRequested.current ? "Cancelando en el posnet…" : pointPhaseText(phase) } : r));
        if (Date.now() - started > POINT_MAX_WAIT_MS) {
          await cancelPointOrder(reference).catch(() => undefined);
          setRunning((r) => (r ? { ...r, phase: "cancelado", text: "Pasaron más de 5 minutos sin cobrar: se canceló en el posnet.", canceling: false } : r));
          return null;
        }
        await wait(POINT_POLL_MS);
        try {
          order = await pointOrderStatus(reference);
          networkErrors = 0;
        } catch (err) {
          // Un corte de internet no corta el cobro: la tarjeta puede estar pasando igual. Se sigue preguntando.
          networkErrors++;
          setRunning((r) => (r ? { ...r, text: `Sin respuesta (${err instanceof Error ? err.message : "error"}). Sigo preguntando…` } : r));
          if (networkErrors > 60) throw err;
        }
      }
    } catch (err) {
      setRunning((r) => (r ? { ...r, phase: "rechazado", text: err instanceof Error ? err.message : "No se pudo cobrar con el posnet.", canceling: false } : r));
      return null;
    }
  }, []);

  async function cancel() {
    if (!running) return;
    cancelRequested.current = true;
    setRunning({ ...running, canceling: true, text: "Cancelando en el posnet…" });
    try {
      await cancelPointOrder(running.reference);
    } catch (err) {
      // Si ya pasaron la tarjeta, Mercado Pago no deja cancelar: el próximo estado lo dice.
      setRunning((r) => (r ? { ...r, canceling: false, text: err instanceof Error ? err.message : "No se pudo cancelar." } : r));
    }
  }

  const dialog: ReactNode = running ? (
    <div role="dialog" aria-modal="true" aria-label="Cobro con posnet" style={{ position: "fixed", inset: 0, zIndex: 1000, display: "grid", placeItems: "center", background: "rgba(24, 32, 43, .45)", padding: 16 }}>
      <div className="panel" style={{ width: "min(420px, 100%)", display: "grid", gap: 12, textAlign: "center" }}>
        <p style={{ margin: 0, fontWeight: 700 }}>Posnet</p>
        <p style={{ margin: 0, fontSize: 30, fontWeight: 800 }}>{formatMoney(running.amount)}</p>
        <p className={running.phase === "esperando" ? undefined : "num-negative"} style={{ margin: 0, fontSize: 18 }}>{running.text}</p>
        {running.phase === "esperando" ? (
          <button className="secondary" disabled={running.canceling} onClick={() => void cancel()}>{running.canceling ? "Cancelando…" : "Cancelar cobro"}</button>
        ) : (
          <button onClick={() => setRunning(null)}>Cerrar</button>
        )}
      </div>
    </div>
  ) : null;

  return { run, dialog, busy: running !== null };
}
