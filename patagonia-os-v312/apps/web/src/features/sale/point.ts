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

export function pointPhaseText(phase: PointPhase, detail?: string | null): string {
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
export function pointReference(r: { paymentId?: string | null; authorizationCode?: string | null; cardBrand?: string | null; cardLast4?: string | null; orderId?: string | null }): string {
  const parts = ["MP Point"];
  if (r.paymentId) parts.push(`pago ${r.paymentId}`);
  else if (r.orderId) parts.push(`orden ${r.orderId}`);
  if (r.authorizationCode) parts.push(`aut. ${r.authorizationCode}`);
  if (r.cardBrand) parts.push(`${r.cardBrand}${r.cardLast4 ? ` ****${r.cardLast4}` : ""}`);
  return parts.join(" · ").slice(0, 120);
}

/** Cada cuánto se consulta el posnet y cuánto se espera como mucho (la orden vence a los 5 minutos). */
export const POINT_POLL_MS = 2000;
export const POINT_MAX_WAIT_MS = 6 * 60 * 1000;
