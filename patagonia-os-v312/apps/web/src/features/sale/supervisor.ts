// Supermercado, fase 2 (migración 261): qué pide la clave del supervisor en la caja. La clave es la misma de
// "PIN para anular ventas" (149); el bloqueo (5 errores en 15 minutos) y la auditoría los hace la base.

export type SupervisorAction = "quitar_producto" | "cancelar_ticket" | "descuento" | "ver_cierre" | "control_caja";

export interface SupervisorRules {
  removeLine: boolean;
  cancelTicket: boolean;
  /** Descuento a mano desde este % del subtotal pide la clave; null = nunca. */
  discountPct: number | null;
  /** Caja a ciegas estricta: nadie ve el resultado del cierre (ni con el usuario del dueño) sin la clave. */
  strictBlindClose: boolean;
}

export const NO_SUPERVISOR_RULES: SupervisorRules = { removeLine: false, cancelTicket: false, discountPct: null, strictBlindClose: false };

export function hasAnyRule(r: SupervisorRules): boolean {
  return r.removeLine || r.cancelTicket || r.discountPct !== null || r.strictBlindClose;
}

/** Porcentaje del descuento a mano (renglones + ticket) sobre el subtotal. Las promociones y los puntos no cuentan. */
export function manualDiscountPct(grossTotal: number, manualDiscount: number): number {
  if (!(grossTotal > 0) || !(manualDiscount > 0)) return 0;
  return (manualDiscount / grossTotal) * 100;
}

/** ¿El descuento a mano de este ticket necesita la clave? `authorizedUpTo`: lo que ya autorizó el supervisor en este
 * ticket (si después lo agrandan, la vuelve a pedir). */
export function discountNeedsPin(rules: SupervisorRules, grossTotal: number, manualDiscount: number, authorizedUpTo = 0): boolean {
  if (rules.discountPct === null) return false;
  if (manualDiscount <= authorizedUpTo + 0.005) return false;
  return manualDiscountPct(grossTotal, manualDiscount) >= rules.discountPct - 1e-9 && manualDiscount > 0;
}

/** Mensaje para la cajera según lo que devolvió verify_supervisor_pin. null = autorizado. */
export function supervisorPinError(result: { ok: boolean; locked?: boolean; reason?: string }): string | null {
  if (result.ok) return null;
  if (result.reason === "sin_clave") return "No hay clave de supervisor cargada: el dueño la pone en Caja → Control de caja → PIN para anular ventas.";
  if (result.locked) return "Demasiados intentos con la clave equivocada: queda bloqueada 15 minutos.";
  return "Clave incorrecta.";
}

export const SUPERVISOR_ACTION_TITLE: Record<SupervisorAction, string> = {
  quitar_producto: "Quitar un producto del ticket",
  cancelar_ticket: "Cancelar el ticket",
  descuento: "Descuento a mano",
  ver_cierre: "Ver el resultado del cierre",
  control_caja: "Abrir el control de caja"
};
