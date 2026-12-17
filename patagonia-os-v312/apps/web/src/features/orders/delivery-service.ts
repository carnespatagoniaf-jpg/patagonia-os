import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { addDaysIso, localDateIso } from "../shifts/format";
import type { CollectMethod, DeliveryTrip, NotifyResult } from "./delivery-logic";
import type { CustomerOrder } from "./orders-logic";
import { demoList, demoWrite, withDeliveryFallback, withNames, type OrderRow } from "./orders-service";

// Delivery (migración 278). Se lee directo (RLS: empresa + local + pantallas 'pedidos' y 'delivery') y se escribe solo
// por RPC. Sin Supabase (modo demostración) usa los pedidos de ejemplo de este navegador.

interface TripRow {
  id: string;
  branch_id: string;
  courier_name: string;
  token: string;
  status: "en_camino" | "rendido";
  created_at: string;
  cash_expected: number | string | null;
  cash_received: number | string | null;
  settle_note: string | null;
  settled_at: string | null;
}

const num = (v: number | string | null): number | null => (v === null ? null : Number(v));

function tripFromRow(r: TripRow): DeliveryTrip {
  return {
    id: r.id,
    branchId: r.branch_id,
    courierName: r.courier_name,
    token: r.token,
    status: r.status,
    createdAt: r.created_at,
    cashExpected: num(r.cash_expected),
    cashReceived: num(r.cash_received),
    settleNote: r.settle_note,
    settledAt: r.settled_at
  };
}

export interface DeliveryBoardData {
  orders: CustomerOrder[];
  trips: DeliveryTrip[];
}

/** Lo del tablero: envíos abiertos (de cualquier día), entregados de hoy y los viajes de hoy o sin rendir. */
export async function loadDeliveryBoard(branchId: string): Promise<DeliveryBoardData> {
  const since = `${addDaysIso(localDateIso(), -1)}T00:00:00`;
  if (!supabase) return demoBoard(branchId, since);
  const client = supabase;
  const [open, done, trips] = await Promise.all([
    withDeliveryFallback((select) =>
      client.from("customer_orders").select(select).eq("branch_id", branchId).eq("delivery", "envio").in("status", ["pendiente", "listo", "en_camino"]).order("pickup_date").limit(300)
    ),
    withDeliveryFallback((select) =>
      client.from("customer_orders").select(select).eq("branch_id", branchId).eq("delivery", "envio").eq("status", "entregado").gte("delivered_at", since).limit(300)
    ),
    client
      .from("delivery_trips")
      .select("id,branch_id,courier_name,token,status,created_at,cash_expected,cash_received,settle_note,settled_at")
      .eq("branch_id", branchId)
      .or(`status.eq.en_camino,created_at.gte.${since}`)
      .order("created_at", { ascending: false })
      .limit(100)
  ]);
  for (const r of [open, done]) if (r.error && r.error.code !== "42703") throw toError(r.error);
  if (trips.error && !["42P01", "PGRST205"].includes(trips.error.code ?? "")) throw toError(trips.error);
  const rows = [...((open.data ?? []) as unknown as OrderRow[]), ...((done.data ?? []) as unknown as OrderRow[])];
  return { orders: await withNames(rows), trips: ((trips.data ?? []) as TripRow[]).map(tripFromRow) };
}

/** Un pedido pasa a ser con envío (o vuelve a retiro). */
export async function setOrderDelivery(id: string, delivery: "retiro" | "envio", address: string, fee: number | null): Promise<void> {
  if (!supabase) {
    demoWrite(demoList().map((o) => (o.id === id ? { ...o, delivery, deliveryAddress: delivery === "envio" ? address.trim() : null, deliveryFee: delivery === "envio" ? fee ?? 0 : null } : o)));
    return;
  }
  const { error } = await supabase.rpc("set_order_delivery", { p_id: id, p_delivery: delivery, p_address: address, p_fee: fee });
  if (error) throw toError(error);
}

/** Cobrado (pesado) en Mostrador: queda listo para salir. Devuelve cuánto cobra el cadete y si le quedó a favor. */
export async function deliveryOrderCharged(id: string, posSaleId: string | null, total: number): Promise<{ collect: number; inFavor: number }> {
  if (!supabase) {
    const order = demoList().find((o) => o.id === id);
    const collect = Math.max(0, total - (order?.deposit ?? 0));
    demoWrite(demoList().map((o) => (o.id === id ? { ...o, status: "listo" as const, chargedTotal: total, collectAmount: collect, deliveryResult: null } : o)));
    return { collect, inFavor: Math.max(0, (order?.deposit ?? 0) - total) };
  }
  const { data, error } = await supabase.rpc("delivery_order_charged", { p_id: id, p_pos_sale_id: posSaleId, p_total: total });
  if (error) throw toError(error);
  const r = (data ?? {}) as { collect_amount?: number | string; in_favor?: number | string };
  return { collect: Number(r.collect_amount ?? 0), inFavor: Number(r.in_favor ?? 0) };
}

/** Sale el cadete con estos pedidos. Devuelve el link secreto del viaje. */
export async function dispatchTrip(orderIds: string[], courierName: string): Promise<{ tripId: string; token: string }> {
  if (!supabase) {
    const tripId = `demo-trip-${Date.now()}`;
    const token = `demo${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`.padEnd(40, "0");
    const orders = demoList();
    const branchId = orders.find((o) => o.id === orderIds[0])?.branchId ?? "";
    demoWriteTrips([
      ...demoTrips(),
      { id: tripId, branchId, courierName: courierName.trim(), token, status: "en_camino", createdAt: new Date().toISOString(), cashExpected: null, cashReceived: null, settleNote: null, settledAt: null }
    ]);
    demoWrite(orders.map((o) => (orderIds.includes(o.id) ? { ...o, status: "en_camino" as const, deliveryTripId: tripId, deliveryResult: null, collectedMethod: null, collectedAmount: null } : o)));
    return { tripId, token };
  }
  const { data, error } = await supabase.rpc("delivery_dispatch", { p_order_ids: orderIds, p_courier_name: courierName });
  if (error) throw toError(error);
  const r = data as { trip_id: string; token: string };
  return { tripId: r.trip_id, token: r.token };
}

/** Le avisa a cada cliente del viaje, por el WhatsApp del sistema, que su pedido salió (migración 282). */
export async function notifyTrip(tripId: string): Promise<NotifyResult> {
  if (!supabase) {
    // Demo: "sale" para los que tienen celular.
    const mine = demoList().filter((o) => o.deliveryTripId === tripId);
    const withPhone = mine.filter((o) => (o.customerPhone ?? "").replace(/\D/g, "").length >= 8);
    demoWrite(demoList().map((o) => (withPhone.some((w) => w.id === o.id) ? { ...o, deliveryNotifiedTripId: tripId } : o)));
    return {
      sent: withPhone.length,
      reason: null,
      skipped: mine.filter((o) => !withPhone.includes(o)).map((o) => ({ name: o.customerName, reason: "sin_telefono" as const }))
    };
  }
  const { data, error } = await supabase.rpc("delivery_notify_trip", { p_trip_id: tripId });
  if (error) throw toError(error);
  const r = (data ?? {}) as { sent?: number; reason?: NotifyResult["reason"]; skipped?: Array<{ name?: string; reason: "sin_telefono" | "telefono_raro" }> };
  return { sent: Number(r.sent ?? 0), reason: r.reason ?? null, skipped: (r.skipped ?? []).map((x) => ({ name: x.name ?? "", reason: x.reason })) };
}

/** Avisar (o reenviar el aviso) a UN pedido en camino; si salió sin celular, la cajera lo pone acá (migración 284). */
export async function notifyOrder(orderId: string, phone: string | null): Promise<NotifyResult> {
  if (!supabase) {
    const order = demoList().find((o) => o.id === orderId);
    if (!order || order.status !== "en_camino") throw new Error("Solo se avisa a los pedidos que están en camino");
    const cel = phone?.trim() || order.customerPhone || "";
    if (cel.replace(/\D/g, "").length < 10) {
      if (phone?.trim()) throw new Error("Ese celular no se entiende: poné el código de área (por ejemplo 11 5555-0000)");
      return { sent: 0, reason: null, skipped: [{ name: order.customerName, reason: "sin_telefono" }] };
    }
    demoWrite(demoList().map((o) => (o.id === orderId ? { ...o, customerPhone: cel, deliveryNotifiedTripId: o.deliveryTripId ?? null } : o)));
    return { sent: 1, reason: null, skipped: [] };
  }
  const { data, error } = await supabase.rpc("delivery_notify_order", { p_order_id: orderId, p_phone: phone?.trim() || null });
  if (error) throw toError(error);
  const r = (data ?? {}) as { sent?: number; reason?: NotifyResult["reason"]; skipped?: Array<{ name?: string; reason: "sin_telefono" | "telefono_raro" }> };
  return { sent: Number(r.sent ?? 0), reason: r.reason ?? null, skipped: (r.skipped ?? []).map((x) => ({ name: x.name ?? "", reason: x.reason })) };
}

/** "Ya está listo para retirar" por el WhatsApp del sistema (migración 285). Solo pedidos de retiro en estado Listo. */
export async function notifyReady(orderId: string): Promise<{ sent: number; reason: NotifyResult["reason"]; skippedReason: "sin_telefono" | "telefono_raro" | null }> {
  if (!supabase) {
    const order = demoList().find((o) => o.id === orderId);
    if (!order || order.status !== "listo" || order.delivery === "envio") throw new Error("Solo se avisa a los pedidos para retirar que están listos");
    if ((order.customerPhone ?? "").replace(/\D/g, "").length < 10) return { sent: 0, reason: null, skippedReason: "sin_telefono" };
    demoWrite(demoList().map((o) => (o.id === orderId ? { ...o, readyNotifiedAt: new Date().toISOString() } : o)));
    return { sent: 1, reason: null, skippedReason: null };
  }
  const { data, error } = await supabase.rpc("order_notify_ready", { p_order_id: orderId });
  if (error) throw toError(error);
  const r = (data ?? {}) as { sent?: number; reason?: string | null };
  const reason = r.reason === "sin_whatsapp" || r.reason === "whatsapp_desconectado" ? r.reason : null;
  const skippedReason = r.reason === "sin_telefono" || r.reason === "telefono_raro" ? r.reason : null;
  return { sent: Number(r.sent ?? 0), reason, skippedReason };
}

/** Marcar una entrega desde el local. */
export async function staffMark(orderId: string, result: "entregado" | "no_estaba", method: CollectMethod | null, amount: number | null): Promise<void> {
  if (!supabase) {
    demoMark(orderId, result, method, amount);
    return;
  }
  const { error } = await supabase.rpc("delivery_staff_mark", { p_order_id: orderId, p_result: result, p_method: method, p_amount: amount });
  if (error) throw toError(error);
}

export async function settleTrip(tripId: string, cashReceived: number, note: string): Promise<{ expected: number; received: number; difference: number }> {
  if (!supabase) {
    const expected = demoList()
      .filter((o) => o.deliveryTripId === tripId && o.deliveryResult === "entregado" && o.collectedMethod === "efectivo")
      .reduce((s, o) => s + (o.collectedAmount ?? 0), 0);
    demoWriteTrips(demoTrips().map((t) => (t.id === tripId ? { ...t, status: "rendido" as const, cashExpected: expected, cashReceived, settleNote: note.trim() || null, settledAt: new Date().toISOString() } : t)));
    return { expected, received: cashReceived, difference: cashReceived - expected };
  }
  const { data, error } = await supabase.rpc("delivery_settle_trip", { p_trip_id: tripId, p_cash_received: cashReceived, p_note: note });
  if (error) throw toError(error);
  const r = data as { cash_expected: number | string; cash_received: number | string; difference: number | string };
  return { expected: Number(r.cash_expected), received: Number(r.cash_received), difference: Number(r.difference) };
}

// El link del cadete (sin usuario) ------------------------------------------------

export interface CourierOrder {
  id: string;
  customerName: string;
  customerPhone: string | null;
  address: string | null;
  notes: string | null;
  status: string;
  result: "entregado" | "no_estaba" | null;
  collectAmount: number | null;
  collectedMethod: CollectMethod | null;
  collectedAmount: number | null;
  paymentMethod: string | null;
  cashWith: number | null;
  items: Array<{ name: string; quantity: number; unit: string }>;
}

export interface CourierTripView {
  courier: string;
  shop: string | null;
  orders: CourierOrder[];
}

export async function courierView(token: string): Promise<CourierTripView | null> {
  if (!supabase) {
    const trip = demoTrips().find((t) => t.token === token && t.status === "en_camino");
    if (!trip) return null;
    return {
      courier: trip.courierName,
      shop: "Carnicería demo",
      orders: demoList()
        .filter((o) => o.deliveryTripId === trip.id)
        .map((o) => ({
          id: o.id,
          customerName: o.customerName,
          customerPhone: o.customerPhone,
          address: o.deliveryAddress ?? null,
          notes: o.notes,
          status: o.status,
          result: o.deliveryResult ?? null,
          collectAmount: o.collectAmount ?? null,
          collectedMethod: (o.collectedMethod as CollectMethod | null) ?? null,
          collectedAmount: o.collectedAmount ?? null,
          paymentMethod: o.paymentMethod ?? null,
          cashWith: o.cashWith ?? null,
          items: o.items.map((i) => ({ name: i.productName, quantity: i.quantity, unit: i.unit }))
        }))
    };
  }
  const { data, error } = await supabase.rpc("delivery_courier_view", { p_token: token });
  if (error) throw toError(error);
  const r = data as {
    ok: boolean;
    courier?: string;
    shop?: string | null;
    orders?: Array<{
      id: string; customer_name: string; customer_phone: string | null; address: string | null; notes: string | null; status: string;
      result: "entregado" | "no_estaba" | null; collect_amount: number | string | null; collected_method: CollectMethod | null;
      collected_amount: number | string | null; payment_method: string | null; cash_with: number | string | null;
      items: Array<{ name: string; quantity: number | string; unit: string }>;
    }>;
  };
  if (!r?.ok) return null;
  return {
    courier: r.courier ?? "",
    shop: r.shop ?? null,
    orders: (r.orders ?? []).map((o) => ({
      id: o.id,
      customerName: o.customer_name,
      customerPhone: o.customer_phone,
      address: o.address,
      notes: o.notes,
      status: o.status,
      result: o.result,
      collectAmount: num(o.collect_amount),
      collectedMethod: o.collected_method,
      collectedAmount: num(o.collected_amount),
      paymentMethod: o.payment_method,
      cashWith: num(o.cash_with),
      items: (o.items ?? []).map((i) => ({ name: i.name, quantity: Number(i.quantity), unit: i.unit }))
    }))
  };
}

export async function courierMark(token: string, orderId: string, result: "entregado" | "no_estaba", method: CollectMethod | null, amount: number | null): Promise<void> {
  if (!supabase) {
    if (!demoTrips().some((t) => t.token === token && t.status === "en_camino")) throw new Error("Este viaje ya terminó. Pedile al local el link nuevo.");
    demoMark(orderId, result, method, amount);
    return;
  }
  const { error } = await supabase.rpc("delivery_courier_mark", { p_token: token, p_order_id: orderId, p_result: result, p_method: method, p_amount: amount });
  if (error) throw toError(error);
}

// Modo demostración ---------------------------------------------------------

const DEMO_TRIPS_KEY = "patagonia-demo-delivery-trips";

function demoTrips(): DeliveryTrip[] {
  try {
    return JSON.parse(localStorage.getItem(DEMO_TRIPS_KEY) ?? "[]") as DeliveryTrip[];
  } catch {
    return [];
  }
}

function demoWriteTrips(trips: DeliveryTrip[]): void {
  try {
    localStorage.setItem(DEMO_TRIPS_KEY, JSON.stringify(trips));
  } catch {
    // sin localStorage no se guarda (solo demostración)
  }
}

function demoMark(orderId: string, result: "entregado" | "no_estaba", method: CollectMethod | null, amount: number | null): void {
  const order = demoList().find((o) => o.id === orderId);
  if (!order || order.status !== "en_camino") throw new Error("Esa entrega ya está marcada");
  const due = order.collectAmount ?? 0;
  if (result === "entregado" && due > 0 && (!method || method === "ya_pago")) throw new Error("Elegí cómo pagó");
  const m: CollectMethod = result === "entregado" ? method ?? "ya_pago" : "ya_pago";
  demoWrite(
    demoList().map((o) =>
      o.id !== orderId
        ? o
        : result === "entregado"
          ? { ...o, status: "entregado" as const, deliveryResult: "entregado" as const, collectedMethod: m, collectedAmount: m === "ya_pago" ? 0 : amount ?? due, deliveredAt: new Date().toISOString() }
          : { ...o, status: "listo" as const, deliveryResult: "no_estaba" as const, collectedMethod: null, collectedAmount: null, deliveredAt: null }
    )
  );
}

function demoBoard(branchId: string, since: string): DeliveryBoardData {
  let orders = demoList();
  if (!orders.some((o) => o.delivery === "envio")) {
    orders = [...orders, ...demoDeliverySeed(branchId)];
    demoWrite(orders);
  }
  return {
    orders: orders.filter(
      (o) => o.delivery === "envio" && (["pendiente", "listo", "en_camino"].includes(o.status) || (o.status === "entregado" && (o.deliveredAt ?? "") >= since))
    ),
    trips: demoTrips().filter((t) => t.status === "en_camino" || t.createdAt >= since)
  };
}

/** Envíos de ejemplo para ver el tablero andando en el modo demostración. */
function demoDeliverySeed(branchId: string): CustomerOrder[] {
  const today = localDateIso();
  const base = { branchId, customerId: null, pickupDate: today, pickupTime: null, notes: null, createdAt: new Date().toISOString(), delivery: "envio" as const };
  return [
    {
      ...base, id: "demo-env-1", customerName: "Marta G.", customerPhone: "11 5555-0101", deliveryAddress: "Rivadavia 15230, Haedo", deliveryFee: 1500,
      total: 45600, deposit: 0, status: "pendiente", paymentMethod: "efectivo", cashWith: 50000,
      items: [{ productId: "vacio", productName: "Vacío", quantity: 1.5, unit: "kg", notes: null }, { productId: "suprema", productName: "Suprema", quantity: 1, unit: "kg", notes: "En milanesas" }]
    },
    {
      ...base, id: "demo-env-2", customerName: "Lucía F.", customerPhone: "11 5555-0202", deliveryAddress: "Av. Vergara 900, Morón", deliveryFee: 2500,
      total: 28540, deposit: 28540, status: "pendiente", paymentMethod: "online", publicCode: "A7K2", paidOnline: true,
      items: [{ productId: "nalga", productName: "Nalga", quantity: 1.2, unit: "kg", notes: "Para milanesas" }]
    },
    {
      ...base, id: "demo-env-3", customerName: "Don Héctor", customerPhone: "11 5555-0303", deliveryAddress: "Pringles 450, Haedo", deliveryFee: 1500,
      total: 35700, deposit: 0, status: "listo", chargedTotal: 37068, collectAmount: 37068, paymentMethod: "efectivo",
      items: [{ productId: "vacio", productName: "Vacío", quantity: 1.5, unit: "kg", notes: null }]
    }
  ];
}
