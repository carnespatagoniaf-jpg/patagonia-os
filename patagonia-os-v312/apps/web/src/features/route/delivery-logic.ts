/**
 * Recorridos y hoja de ruta (migración 216, módulo Reparto etapa 1): cuentas puras, sin Supabase (delivery-logic.test.ts).
 * Días como en la base: 1 = lunes … 7 = domingo (isodow).
 */
import type { QueuedRouteSale } from "./route-logic";

export type VisitStatus = "visitado" | "no_estaba" | "no_quiso";

export interface DeliveryRoute {
  id: string;
  name: string;
  vehicleId: string | null;
  weekdays: number[];
  notes: string | null;
  active: boolean;
  stopCount: number;
}

export interface RouteStopDraft {
  customerId: string;
  name: string;
  number?: number;
  address: string;
  notes: string;
}

export interface SheetStop {
  customerId: string;
  name: string;
  number?: number;
  phone?: string;
  locality?: string;
  position: number;
  address?: string;
  notes?: string;
  balance: number;
  /** Lo vendido ese día desde el camión, ya subido. */
  sold: number;
  paid: number;
  sales: number;
  status: VisitStatus | null;
  visitNote?: string;
}

export interface RouteSheet {
  routeId: string;
  name: string;
  vehicleId: string | null;
  date: string;
  loadedAt: string;
  stops: SheetStop[];
}

/** Marca hecha en el teléfono que todavía no subió (status null = desmarcar). */
export interface PendingVisitMark {
  routeId: string;
  customerId: string;
  date: string;
  status: VisitStatus | null;
  note: string;
  markedAt: string;
}

export const WEEKDAYS: { day: number; short: string; long: string }[] = [
  { day: 1, short: "Lun", long: "lunes" },
  { day: 2, short: "Mar", long: "martes" },
  { day: 3, short: "Mié", long: "miércoles" },
  { day: 4, short: "Jue", long: "jueves" },
  { day: 5, short: "Vie", long: "viernes" },
  { day: 6, short: "Sáb", long: "sábado" },
  { day: 7, short: "Dom", long: "domingo" }
];

export const VISIT_LABELS: Record<VisitStatus, string> = {
  visitado: "Visitado",
  no_estaba: "No estaba",
  no_quiso: "No quiso"
};

/** Fecha de hoy en Argentina, YYYY-MM-DD (la misma que usa la base para route_sales). */
export function todayAR(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
}

/** Día de la semana de una fecha YYYY-MM-DD: 1 = lunes … 7 = domingo. */
export function isoWeekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return js === 0 ? 7 : js;
}

/** "Mar y Vie", "Lun a Vie", "Todos los días", "Sin día fijo". */
export function formatWeekdays(days: number[]): string {
  const sorted = [...new Set(days)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (sorted.length === 0) return "Sin día fijo";
  if (sorted.length === 7) return "Todos los días";
  const short = (d: number) => WEEKDAYS[d - 1].short;
  const consecutive = sorted.length >= 3 && sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  if (consecutive) return `${short(sorted[0])} a ${short(sorted[sorted.length - 1])}`;
  if (sorted.length === 1) return short(sorted[0]);
  return `${sorted.slice(0, -1).map(short).join(", ")} y ${short(sorted[sorted.length - 1])}`;
}

/**
 * Recorridos que este camión puede hacer (los suyos y los que no tienen camión), activos, con los del día primero.
 * vehicleId null = dueño/admin mirando todos.
 */
export function routesForDay(routes: DeliveryRoute[], date: string, vehicleId: string | null): { today: DeliveryRoute[]; other: DeliveryRoute[] } {
  const day = isoWeekday(date);
  const mine = routes
    .filter((r) => r.active && (vehicleId === null || r.vehicleId === null || r.vehicleId === vehicleId))
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
  return { today: mine.filter((r) => r.weekdays.includes(day)), other: mine.filter((r) => !r.weekdays.includes(day)) };
}

/**
 * La hoja como la ve el repartidor: lo que dice la base + lo que hizo en el teléfono y todavía no subió
 * (ventas en la cola de ese día y camión, marcas de visita pendientes). La última marca pendiente gana.
 */
export function mergeSheet(sheet: RouteSheet, queue: QueuedRouteSale[], marks: PendingVisitMark[]): SheetStop[] {
  const unsent = queue.filter(
    (s) => s.status !== "sent" && todayAR(new Date(s.createdAt)) === sheet.date && (sheet.vehicleId === null || s.vehicleId === sheet.vehicleId)
  );
  const lastMark = new Map<string, PendingVisitMark>();
  for (const m of [...marks].sort((a, b) => a.markedAt.localeCompare(b.markedAt))) {
    if (m.routeId === sheet.routeId && m.date === sheet.date) lastMark.set(m.customerId, m);
  }
  return sheet.stops.map((stop) => {
    const local = unsent.filter((s) => s.customerId === stop.customerId);
    const localTotal = local.reduce((sum, s) => sum + s.total, 0);
    const localPaid = local.reduce((sum, s) => sum + s.payments.reduce((p, x) => p + (x.amount > 0 ? x.amount : 0), 0), 0);
    const mark = lastMark.get(stop.customerId);
    return {
      ...stop,
      sold: stop.sold + localTotal,
      paid: stop.paid + localPaid,
      sales: stop.sales + local.length,
      // La venta subida ya movió el saldo en la base; la que está en la cola, todavía no.
      balance: stop.balance + localTotal - localPaid,
      status: mark ? mark.status : stop.status,
      visitNote: mark ? mark.note || undefined : stop.visitNote
    };
  });
}

/** Una parada está hecha si se le vendió o se marcó la visita. */
export function stopDone(stop: Pick<SheetStop, "sold" | "status">): boolean {
  return stop.sold > 0 || stop.status !== null;
}

export function sheetProgress(stops: SheetStop[]): { done: number; total: number; sold: number; paid: number; notHome: number; refused: number } {
  return {
    done: stops.filter(stopDone).length,
    total: stops.length,
    sold: stops.reduce((s, x) => s + x.sold, 0),
    paid: stops.reduce((s, x) => s + x.paid, 0),
    notHome: stops.filter((x) => x.status === "no_estaba" && x.sold === 0).length,
    refused: stops.filter((x) => x.status === "no_quiso" && x.sold === 0).length
  };
}

/** Índice de la próxima parada sin hacer (en orden), o -1 si están todas. */
export function nextStopIndex(stops: SheetStop[]): number {
  return stops.findIndex((s) => !stopDone(s));
}

/** Mueve una parada un lugar para arriba (-1) o para abajo (+1). Fuera de rango, la lista queda igual. */
export function moveStop<T>(list: T[], index: number, direction: -1 | 1): T[] {
  const target = index + direction;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return list;
  const next = [...list];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** Agrega un cliente al final; si ya está, la lista queda igual. */
export function addStop(list: RouteStopDraft[], stop: RouteStopDraft): RouteStopDraft[] {
  return list.some((s) => s.customerId === stop.customerId) ? list : [...list, stop];
}

/** Link a Google Maps con la dirección (y la localidad del cliente si la tiene), o null sin dirección. */
export function mapsLink(address?: string | null, locality?: string | null): string | null {
  const a = (address ?? "").trim();
  if (!a) return null;
  const l = (locality ?? "").trim();
  const q = l && !a.toLowerCase().includes(l.toLowerCase()) ? `${a}, ${l}` : a;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

/** Error para mostrar antes de guardar un recorrido, o null. */
export function routeDraftError(name: string, stops: RouteStopDraft[]): string | null {
  if (!name.trim()) return "Poné un nombre al recorrido (ej. Martes: Quilmes).";
  if (new Set(stops.map((s) => s.customerId)).size !== stops.length) return "Hay un cliente repetido.";
  return null;
}
