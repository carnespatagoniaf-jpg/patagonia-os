// Posnet integrado (Mercado Pago Point, API de Orders; migración 261 + Edge Function mp-point). Lógica pura: cómo
// leer el estado de un cobro mandado al posnet.

export type PointPhase = "esperando" | "aprobado" | "rechazado" | "cancelado";

/**
 * Estados de la orden de Mercado Pago: created / at_terminal (esperando la tarjeta), processed (cobrado; el pago
 * "processed"/"accredited"), canceled, expired, failed, refunded, action_required.
 */
export function pointPhase(status: string | null | undefined, paymentStatus?: string | null): PointPhase {
  const s = (status ?? "").toLowerCase();
  const p = (paymentStatus ?? "").toLowerCase();
  if (s === "processed" && (p === "" || p === "processed" || p === "accredited" || p === "approved")) return "aprobado";
  if (s === "canceled" || s === "cancelled" || s === "expired") return "cancelado";
  if (s === "failed" || s === "refunded" || (s === "processed" && p !== "")) return "rechazado";
  return "esperando";
}

export function pointPhaseText(phase: PointPhase, detail?: string | null, kind: "point" | "qr" = "point"): string {
  if (kind === "qr") {
    switch (phase) {
      case "aprobado":
        return "Pago acreditado.";
      case "cancelado":
        return "El QR se canceló (o se venció sin que el cliente pague).";
      case "rechazado":
        return `Mercado Pago no aprobó el pago${detail ? ` (${detail.replace(/_/g, " ")})` : ""}. Que pruebe de nuevo o cobrá de otra forma.`;
      default:
        return "Que el cliente escanee el QR con la app de Mercado Pago o de su banco.";
    }
  }
  switch (phase) {
    case "aprobado":
      return "Cobro aprobado.";
    case "cancelado":
      return "El cobro se canceló en el posnet (o se venció sin pasar la tarjeta).";
    case "rechazado":
      return `El posnet rechazó el cobro${detail ? ` (${detail.replace(/_/g, " ")})` : ""}. Probá con otra tarjeta o cobrá de otra forma.`;
    default:
      return "Pasá la tarjeta en el posnet.";
  }
}

/** Lo que va como "cupón / N° de operación" del pago de la venta. */
export function pointReference(r: { paymentId?: string | null; authorizationCode?: string | null; cardBrand?: string | null; cardLast4?: string | null; orderId?: string | null; qrData?: string | null }, kind: "point" | "qr" = r.qrData ? "qr" : "point"): string {
  const parts = [kind === "qr" ? "MP QR" : "MP Point"];
  if (r.paymentId) parts.push(`pago ${r.paymentId}`);
  else if (r.orderId) parts.push(`orden ${r.orderId}`);
  if (r.authorizationCode) parts.push(`aut. ${r.authorizationCode}`);
  if (r.cardBrand) parts.push(`${r.cardBrand}${r.cardLast4 ? ` ****${r.cardLast4}` : ""}`);
  return parts.join(" · ").slice(0, 120);
}

/** Cada cuánto se consulta el posnet y cuánto se espera como mucho (la orden vence a los 5 minutos; el QR, a los 10). */
export const POINT_POLL_MS = 2000;
export const POINT_MAX_WAIT_MS = 6 * 60 * 1000;
export const QR_MAX_WAIT_MS = 11 * 60 * 1000;

/** La caja de Mercado Pago (posnet o QR) que corresponde a esta caja y a la cuenta elegida para cobrar. */
export function chargeTerminalFor<T extends { active: boolean; branchId: string; registerNo: number; accountId: string; provider: "mp_point" | "mp_qr" }>(
  terminals: T[], branchId: string | null | undefined, registerNo: number, accountId: string | null | undefined, allowPoint: boolean
): T | null {
  if (!branchId || !accountId) return null;
  const mine = terminals.filter((t) => t.active && t.branchId === branchId && t.registerNo === registerNo && t.accountId === accountId);
  return mine.find((t) => t.provider === "mp_point" && allowPoint) ?? mine.find((t) => t.provider === "mp_qr") ?? null;
}
