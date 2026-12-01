// Precios programados (migración 262). Lógica pura: validar la fecha y cómo se lee cada lote en la lista.

/** null si la fecha sirve; si no, el motivo. Fechas "AAAA-MM-DD", hoy en hora argentina. */
export function scheduleDateError(applyOn: string, todayIso: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(applyOn)) return "Elegí el día en que cambian los precios.";
  if (applyOn < todayIso) return "La fecha tiene que ser hoy o más adelante.";
  const max = new Date(`${todayIso}T12:00:00Z`);
  max.setUTCFullYear(max.getUTCFullYear() + 1);
  if (applyOn > max.toISOString().slice(0, 10)) return "La fecha está a más de un año.";
  return null;
}

export const fmtDay = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Texto del estado de un lote programado. */
export function batchStatusText(b: { status: "pendiente" | "aplicado" | "cancelado"; applyOn: string; appliedCount: number | null }, todayIso: string): string {
  if (b.status === "cancelado") return "Cancelado";
  if (b.status === "aplicado") return `Aplicado${b.appliedCount !== null ? ` (${b.appliedCount} cambiaron)` : ""}`;
  if (b.applyOn <= todayIso) return "Se aplica en unos minutos";
  return `Se aplica el ${fmtDay(b.applyOn)} a las 00:00`;
}

/** Nombre por defecto que se sugiere al programar. */
export function defaultBatchName(scope: string, what: string, applyOn: string): string {
  return `${what} ${scope} desde el ${fmtDay(applyOn)}`.replace(/\s+/g, " ").trim().slice(0, 120);
}
