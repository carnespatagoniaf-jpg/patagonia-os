// Vencimientos y mermas (Supermercado, fase 2, migración 261). Lógica pura: en qué estado está cada lote según su
// fecha y los totales de la merma.

export type LotStatus = "vencido" | "hoy" | "pronto" | "ok";

/** Días entre hoy y el vencimiento (fechas "AAAA-MM-DD", sin hora). Negativo = ya venció. */
export function daysUntil(expiresOn: string, todayIso: string): number {
  const a = Date.UTC(Number(todayIso.slice(0, 4)), Number(todayIso.slice(5, 7)) - 1, Number(todayIso.slice(8, 10)));
  const b = Date.UTC(Number(expiresOn.slice(0, 4)), Number(expiresOn.slice(5, 7)) - 1, Number(expiresOn.slice(8, 10)));
  return Math.round((b - a) / 86_400_000);
}

/** "pronto" = vence dentro de `soonDays` días (por defecto 7). */
export function lotStatus(expiresOn: string, todayIso: string, soonDays = 7): LotStatus {
  const d = daysUntil(expiresOn, todayIso);
  if (d < 0) return "vencido";
  if (d === 0) return "hoy";
  if (d <= soonDays) return "pronto";
  return "ok";
}

export function daysLabel(days: number): string {
  if (days < -1) return `venció hace ${-days} días`;
  if (days === -1) return "venció ayer";
  if (days === 0) return "vence hoy";
  if (days === 1) return "vence mañana";
  return `en ${days} días`;
}

export interface WasteRow {
  category: string;
  reason: string;
  items: number;
  quantity: number;
  cost: number;
}

export const WASTE_REASON_LABEL: Record<string, string> = { vencido: "Vencido", mal_estado: "Mal estado", roto: "Roto", otro: "Otro" };

/** Merma agrupada por rubro (con el detalle por motivo), de mayor a menor costo. */
export function wasteByCategory(rows: WasteRow[]): Array<{ category: string; cost: number; items: number; reasons: WasteRow[] }> {
  const map = new Map<string, { category: string; cost: number; items: number; reasons: WasteRow[] }>();
  for (const r of rows) {
    const g = map.get(r.category) ?? { category: r.category, cost: 0, items: 0, reasons: [] };
    g.cost += r.cost;
    g.items += r.items;
    g.reasons.push(r);
    map.set(r.category, g);
  }
  return [...map.values()]
    .map((g) => ({ ...g, cost: Math.round(g.cost * 100) / 100, reasons: g.reasons.sort((a, b) => b.cost - a.cost) }))
    .sort((a, b) => b.cost - a.cost);
}

/** Renglón para cargar: valida antes de mandar a la base (que vuelve a validar). */
export function lotDraftError(d: { productId: string; expiresOn: string; quantity: number }, todayIso: string): string | null {
  if (!d.productId) return "Elegí el producto.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.expiresOn)) return "Poné la fecha de vencimiento.";
  if (!(d.quantity > 0)) return "Poné la cantidad.";
  const days = daysUntil(d.expiresOn, todayIso);
  if (days < -30) return "Esa fecha ya pasó hace más de un mes.";
  if (days > 3650) return "Esa fecha está a más de 10 años.";
  return null;
}
