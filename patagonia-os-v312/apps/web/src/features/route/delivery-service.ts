import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import type { DeliveryRoute, PendingVisitMark, RouteSheet, RouteStopDraft, SheetStop, VisitStatus } from "./delivery-logic";

/** Recorridos y hoja de ruta (migración 245). Sin la migración, la lista viene vacía (no rompe la venta en ruta). */

function db() {
  if (!supabase) throw new Error("Sin conexión a la base");
  return supabase;
}

function missingTable(error: { code?: string } | null): boolean {
  return error?.code === "42P01" || error?.code === "PGRST205";
}

export async function listDeliveryRoutes(): Promise<DeliveryRoute[]> {
  const { data, error } = await db()
    .from("delivery_routes")
    .select("id,name,vehicle_branch_id,weekdays,notes,active,delivery_route_stops(count)")
    .order("name");
  if (missingTable(error)) return [];
  if (error) throw toError(error);
  return (data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    vehicleId: r.vehicle_branch_id,
    weekdays: (r.weekdays ?? []).map(Number),
    notes: r.notes,
    active: r.active,
    stopCount: Number((r.delivery_route_stops as unknown as { count: number }[] | null)?.[0]?.count ?? 0)
  }));
}

export async function listRouteStops(routeId: string): Promise<RouteStopDraft[]> {
  const { data, error } = await db()
    .from("delivery_route_stops")
    .select("customer_id,position,address,notes,customers(name,number)")
    .eq("route_id", routeId)
    .order("position");
  if (error) throw toError(error);
  return (data ?? []).map((s) => {
    const c = s.customers as unknown as { name: string; number: number | null } | null;
    return { customerId: s.customer_id, name: c?.name ?? "(cliente borrado)", number: c?.number ?? undefined, address: s.address ?? "", notes: s.notes ?? "" };
  });
}

export async function saveDeliveryRoute(input: { id: string | null; name: string; vehicleId: string | null; weekdays: number[]; notes: string }): Promise<string> {
  const { data, error } = await db().rpc("delivery_route_save", {
    p_id: input.id,
    p_name: input.name,
    p_vehicle: input.vehicleId,
    p_weekdays: input.weekdays,
    p_notes: input.notes || null
  });
  if (error) throw toError(error);
  return data as string;
}

export async function saveRouteStops(routeId: string, stops: RouteStopDraft[]): Promise<number> {
  const { data, error } = await db().rpc("delivery_route_set_stops", {
    p_route: routeId,
    p_stops: stops.map((s) => ({ customer_id: s.customerId, address: s.address, notes: s.notes }))
  });
  if (error) throw toError(error);
  return Number(data);
}

export async function setDeliveryRouteActive(routeId: string, active: boolean): Promise<void> {
  const { error } = await db().rpc("delivery_route_set_active", { p_id: routeId, p_active: active });
  if (error) throw toError(error);
}

interface SheetRow {
  route_id: string;
  name: string;
  vehicle_id: string | null;
  date: string;
  stops: {
    customer_id: string; name: string; number: number | null; phone: string | null; locality: string | null; position: number;
    address: string | null; notes: string | null; balance: number; sold: number; paid: number; sales: number;
    status: VisitStatus | null; visit_note: string | null;
  }[];
}

export async function loadRouteSheet(routeId: string, date: string): Promise<RouteSheet> {
  const { data, error } = await db().rpc("delivery_route_sheet", { p_route: routeId, p_date: date });
  if (error) throw toError(error);
  const r = data as SheetRow;
  return {
    routeId: r.route_id,
    name: r.name,
    vehicleId: r.vehicle_id,
    date: r.date,
    loadedAt: new Date().toISOString(),
    stops: r.stops.map((s): SheetStop => ({
      customerId: s.customer_id,
      name: s.name,
      number: s.number ?? undefined,
      phone: s.phone ?? undefined,
      locality: s.locality ?? undefined,
      position: s.position,
      address: s.address ?? undefined,
      notes: s.notes ?? undefined,
      balance: Number(s.balance),
      sold: Number(s.sold),
      paid: Number(s.paid),
      sales: Number(s.sales),
      status: s.status,
      visitNote: s.visit_note ?? undefined
    }))
  };
}

export async function sendVisitMark(mark: PendingVisitMark): Promise<void> {
  const { error } = await db().rpc("delivery_visit_mark", {
    p_route: mark.routeId,
    p_customer: mark.customerId,
    p_date: mark.date,
    p_status: mark.status,
    p_note: mark.note || null
  });
  if (error) throw toError(error);
}

// --- Guardado en el teléfono (sin señal) ---

const SHEET_KEY = (routeId: string, date: string) => `patagonia-route-sheet-${routeId}-${date}`;
const ROUTES_KEY = "patagonia-route-routes";
const MARKS_KEY = "patagonia-route-visit-marks";

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const readCachedRoutes = () => readJson<DeliveryRoute[]>(ROUTES_KEY, []);
export const writeCachedRoutes = (routes: DeliveryRoute[]) => writeJson(ROUTES_KEY, routes);
export const readCachedSheet = (routeId: string, date: string) => readJson<RouteSheet | null>(SHEET_KEY(routeId, date), null);
export const writeCachedSheet = (sheet: RouteSheet) => writeJson(SHEET_KEY(sheet.routeId, sheet.date), sheet);
export const readVisitMarks = () => readJson<PendingVisitMark[]>(MARKS_KEY, []);
export const writeVisitMarks = (marks: PendingVisitMark[]) => writeJson(MARKS_KEY, marks);
