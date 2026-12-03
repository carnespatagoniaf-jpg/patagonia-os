// Delivery (migración 278): lógica pura del tablero, del link del cadete y del control de peso. Sin Supabase
// (testeada en delivery-logic.test.ts).

import type { CustomerOrder } from "./orders-logic";

export interface DeliveryTrip {
  id: string;
  branchId: string;
  courierName: string;
  token: string;
  status: "en_camino" | "rendido";
  createdAt: string;
  cashExpected: number | null;
  cashReceived: number | null;
  settleNote: string | null;
  settledAt: string | null;
}

export type CollectMethod = "efectivo" | "qr" | "transferencia" | "ya_pago";

export const COLLECT_LABELS: Record<CollectMethod, string> = {
  efectivo: "Efectivo",
  qr: "QR / Mercado Pago",
  transferencia: "Transferencia",
  ya_pago: "Ya estaba pago"
};

export function isDelivery(order: Pick<CustomerOrder, "delivery">): boolean {
  return order.delivery === "envio";
}

/** Columnas del tablero: para preparar, listos para salir, en camino y entregados (del día). */
export function deliveryColumns(orders: CustomerOrder[]) {
  const envio = orders.filter(isDelivery);
  const byTime = (a: CustomerOrder, b: CustomerOrder) =>
    `${a.pickupDate} ${a.pickupTime ?? "99"}`.localeCompare(`${b.pickupDate} ${b.pickupTime ?? "99"}`) || a.createdAt.localeCompare(b.createdAt);
  return {
    preparar: envio.filter((o) => o.status === "pendiente").sort(byTime),
    listos: envio.filter((o) => o.status === "listo").sort(byTime),
    enCamino: envio.filter((o) => o.status === "en_camino").sort(byTime),
    entregados: envio
      .filter((o) => o.status === "entregado")
      .sort((a, b) => (b.deliveredAt ?? b.createdAt).localeCompare(a.deliveredAt ?? a.createdAt))
  };
}

/** ¿Ya pasó por Mostrador (pesado y cobrado)? Un "listo" sin cobrar se marcó a mano. */
export function isCharged(order: Pick<CustomerOrder, "chargedTotal">): boolean {
  return order.chargedTotal !== null && order.chargedTotal !== undefined;
}

/** Lo que tiene que cobrar el cadete en la puerta. Sin pasar por Mostrador: el saldo estimado del pedido (o null). */
export function amountToCollect(order: Pick<CustomerOrder, "chargedTotal" | "collectAmount" | "total" | "deposit">): number | null {
  if (order.collectAmount !== null && order.collectAmount !== undefined) return order.collectAmount;
  if (order.total === null) return null;
  return Math.max(0, order.total - order.deposit);
}

/** Si al pesar dio menos de lo que ya pagó, le queda a favor. */
export function inFavor(order: Pick<CustomerOrder, "chargedTotal" | "deposit">): number {
  if (order.chargedTotal === null || order.chargedTotal === undefined) return 0;
  return Math.max(0, Math.round((order.deposit - order.chargedTotal) * 100) / 100);
}

export interface TripSummary {
  total: number;
  pending: number;
  delivered: number;
  notHome: number;
  cash: number;
  qr: number;
  transfer: number;
  /** Ya estaba pago (online o seña completa). */
  prepaid: number;
  /** Todas las entregas marcadas: se puede rendir. */
  readyToSettle: boolean;
}

export function tripSummary(trip: Pick<DeliveryTrip, "id">, orders: CustomerOrder[]): TripSummary {
  const mine = orders.filter((o) => o.deliveryTripId === trip.id);
  const delivered = mine.filter((o) => o.deliveryResult === "entregado");
  const sum = (method: string) =>
    Math.round(delivered.filter((o) => o.collectedMethod === method).reduce((s, o) => s + (o.collectedAmount ?? 0), 0) * 100) / 100;
  const pending = mine.filter((o) => o.status === "en_camino").length;
  return {
    total: mine.length,
    pending,
    delivered: delivered.length,
    notHome: mine.filter((o) => o.deliveryResult === "no_estaba").length,
    cash: sum("efectivo"),
    qr: sum("qr"),
    transfer: sum("transferencia"),
    prepaid: delivered.filter((o) => o.collectedMethod === "ya_pago").length,
    readyToSettle: mine.length > 0 && pending === 0
  };
}

/** Diferencia de la rendición: lo que entregó − lo que dijo que cobró en efectivo. Negativo = falta plata. */
export function settleDifference(expectedCash: number, received: number): number {
  return Math.round((received - expectedCash) * 100) / 100;
}

/** Link del viaje para el cadete (sin usuario). */
export function courierLink(origin: string, token: string): string {
  return `${origin.replace(/\/$/, "")}/cadete/${token}`;
}

/** Abre Google Maps (o la app de mapas del celular) con la dirección. */
export function mapsLink(address: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

/** Solo dígitos, con 54 adelante si es un número argentino sin código de país (para wa.me y tel:). */
export function phoneDigits(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 8) return null;
  if (digits.startsWith("54")) return digits;
  return `54${digits.replace(/^0/, "")}`;
}

/** El mensaje para mandarle el viaje al cadete por WhatsApp. */
export function courierWhatsAppText(courierName: string, link: string, orders: Pick<CustomerOrder, "customerName" | "deliveryAddress">[], money: (n: number) => string, toCollect: number): string {
  const lines = orders.map((o, i) => `${i + 1}. ${o.customerName} — ${o.deliveryAddress ?? "sin dirección"}`);
  const out = [`Hola ${courierName}! Tus entregas (${orders.length}):`, ...lines];
  if (toCollect > 0) out.push(`A cobrar en total: ${money(toCollect)}`);
  out.push("", `Abrí este link y marcá cada entrega: ${link}`);
  return out.join("\n");
}

export interface WeightWarning {
  productName: string;
  ordered: number;
  real: number;
  /** +0.3 = 30 % más de lo pedido. */
  change: number;
}

/** Tope del aviso de pesaje: se pasa (o le falta) más de esto contra lo pedido. */
export const WEIGHT_WARNING = 0.1;

/** Productos por kilo del pedido que al pesar dieron más de un 10 % distinto de lo pedido (en el ticket de Mostrador). */
export function weightWarnings(
  ordered: Array<{ productId: string; productName: string; quantity: number }>,
  cart: Array<{ productId: string; quantity: number; unit?: string }>,
  limit: number = WEIGHT_WARNING
): WeightWarning[] {
  const real = new Map<string, { quantity: number; unit?: string }>();
  for (const line of cart) {
    const current = real.get(line.productId);
    real.set(line.productId, { quantity: (current?.quantity ?? 0) + line.quantity, unit: line.unit });
  }
  const out: WeightWarning[] = [];
  for (const item of ordered) {
    const line = real.get(item.productId);
    if (!line || item.quantity <= 0 || line.unit !== "kg") continue;
    const change = (line.quantity - item.quantity) / item.quantity;
    if (Math.abs(change) > limit + 1e-9) {
      out.push({ productName: item.productName, ordered: item.quantity, real: Math.round(line.quantity * 1000) / 1000, change: Math.round(change * 1000) / 1000 });
    }
  }
  return out;
}

/** Resultado del aviso al cliente por el WhatsApp del sistema (migración 282). */
export interface NotifyResult {
  sent: number;
  /** El aviso no salió para nadie: sin WhatsApp en el plan o el WhatsApp del local desconectado. */
  reason: "sin_whatsapp" | "whatsapp_desconectado" | null;
  skipped: Array<{ name: string; reason: "sin_telefono" | "telefono_raro" }>;
}

/** La línea que ve el local después de mandar el viaje. */
export function notifySummary(r: NotifyResult): string {
  if (r.reason === "sin_whatsapp") return "Los avisos al cliente salen con el WhatsApp del sistema, que tu plan no tiene.";
  if (r.reason === "whatsapp_desconectado") return "No se avisó a los clientes: el WhatsApp del sistema está desconectado. Conectalo desde WhatsApp.";
  const parts: string[] = [];
  if (r.sent > 0) parts.push(`Le avisamos por WhatsApp a ${r.sent === 1 ? "1 cliente" : `${r.sent} clientes`} que su pedido salió.`);
  const noPhone = r.skipped.filter((s) => s.reason === "sin_telefono").map((s) => s.name);
  const odd = r.skipped.filter((s) => s.reason === "telefono_raro").map((s) => s.name);
  if (noPhone.length) parts.push(`Sin celular: ${noPhone.join(", ")}.`);
  if (odd.length) parts.push(`Celular que no se entiende (poné código de área): ${odd.join(", ")}.`);
  return parts.join(" ") || "No había clientes para avisar.";
}

/** "Listo para retirar" (285): lo que ve la cajera. null = no decir nada (el plan no tiene WhatsApp). */
export function readySummary(name: string, r: Pick<NotifyResult, "sent" | "reason"> & { skippedReason?: "sin_telefono" | "telefono_raro" | null }): string | null {
  if (r.sent > 0) return `Le avisamos a ${name} por WhatsApp que ya puede pasar a retirar.`;
  if (r.reason === "sin_whatsapp") return null;
  if (r.reason === "whatsapp_desconectado") return `No se le avisó a ${name}: el WhatsApp del sistema está desconectado. Conectalo desde WhatsApp.`;
  if (r.skippedReason === "telefono_raro") return `No se le avisó a ${name}: el celular no se entiende (poné el código de área).`;
  return `${name} no tiene celular cargado: no se le pudo avisar por WhatsApp.`;
}

/** Un envío necesita celular con código de área: si no, no le llega el aviso por WhatsApp. null si está bien. */
export function deliveryPhoneProblem(isEnvio: boolean, phone: string | null | undefined): string | null {
  if (!isEnvio) return null;
  const digits = (phone ?? "").replace(/\D/g, "");
  if (!digits) return "Para los envíos poné el celular del cliente: así le llega el aviso por WhatsApp cuando sale.";
  if (digits.length < 10) return "El celular tiene que llevar el código de área (por ejemplo 11 5555-0000).";
  return null;
}

/** El cliente de Clientes con ese celular (últimos 10 números), si hay uno solo. */
export function customerByPhone<C extends { phone: string | null }>(customers: C[], phone: string): C | null {
  const last10 = phone.replace(/\D/g, "").slice(-10);
  if (last10.length < 10) return null;
  const hits = customers.filter((c) => (c.phone ?? "").replace(/\D/g, "").slice(-10) === last10);
  return hits.length === 1 ? hits[0] : null;
}

export interface CashOnStreet {
  courierName: string;
  /** Efectivo que el cadete ya cobró y todavía no rindió. */
  cash: number;
  /** Lo que le falta cobrar de las entregas que todavía no marcó. */
  toCollect: number;
}

/** Al cerrar la caja: la plata de los viajes sin rendir (está en la calle, no en el cajón). Un renglón por cadete. */
export function cashOnStreet(trips: Pick<DeliveryTrip, "id" | "status" | "courierName">[], orders: CustomerOrder[]): CashOnStreet[] {
  const byCourier = new Map<string, CashOnStreet>();
  for (const t of trips.filter((x) => x.status === "en_camino")) {
    const mine = orders.filter((o) => o.deliveryTripId === t.id);
    const toCollect = mine.filter((o) => o.status === "en_camino").reduce((s, o) => s + (amountToCollect(o) ?? 0), 0);
    const key = t.courierName.trim().toLowerCase();
    const prev = byCourier.get(key) ?? { courierName: t.courierName.trim(), cash: 0, toCollect: 0 };
    byCourier.set(key, {
      ...prev,
      cash: Math.round((prev.cash + tripSummary(t, orders).cash) * 100) / 100,
      toCollect: Math.round((prev.toCollect + toCollect) * 100) / 100
    });
  }
  return [...byCourier.values()].filter((c) => c.cash > 0 || c.toCollect > 0);
}

/** El aviso del cierre de caja. null si no hay plata en la calle. */
export function cashOnStreetWarning(list: CashOnStreet[], money: (n: number) => string): string | null {
  if (list.length === 0) return null;
  const parts = list.map((c) => {
    const bits = [c.cash > 0 ? `tiene ${money(c.cash)} en efectivo` : null, c.toCollect > 0 ? `le falta cobrar ${money(c.toCollect)}` : null].filter(Boolean);
    return `${c.courierName} todavía no rindió: ${bits.join(" y ")}.`;
  });
  return `${parts.join(" ")} Esa plata no está en el cajón: si cerrás ahora, rendilo después desde Pedidos → Delivery.`;
}
