import assert from "node:assert/strict";
import { test } from "node:test";
import {
  amountToCollect,
  cashOnStreet,
  cashOnStreetWarning,
  courierLink,
  courierWhatsAppText,
  customerByPhone,
  deliveryPhoneProblem,
  deliveryColumns,
  inFavor,
  mapsLink,
  notifySummary,
  phoneDigits,
  readySummary,
  settleDifference,
  tripSummary,
  weightWarnings
} from "./delivery-logic";
import type { CustomerOrder } from "./orders-logic";

function order(partial: Partial<CustomerOrder>): CustomerOrder {
  return {
    id: partial.id ?? "o1",
    branchId: "b1",
    customerId: null,
    customerName: "Marta",
    customerPhone: null,
    pickupDate: "2026-12-03",
    pickupTime: null,
    notes: null,
    total: null,
    deposit: 0,
    status: "pendiente",
    createdAt: "2026-12-03T10:00:00Z",
    items: [],
    delivery: "envio",
    deliveryAddress: "Rivadavia 15230",
    ...partial
  };
}

test("columnas: solo envíos, cada uno en su estado", () => {
  const cols = deliveryColumns([
    order({ id: "a", status: "pendiente" }),
    order({ id: "b", status: "listo" }),
    order({ id: "c", status: "en_camino" }),
    order({ id: "d", status: "entregado" }),
    order({ id: "e", status: "cancelado" }),
    order({ id: "f", status: "pendiente", delivery: "retiro" })
  ]);
  assert.deepEqual(cols.preparar.map((o) => o.id), ["a"]);
  assert.deepEqual(cols.listos.map((o) => o.id), ["b"]);
  assert.deepEqual(cols.enCamino.map((o) => o.id), ["c"]);
  assert.deepEqual(cols.entregados.map((o) => o.id), ["d"]);
});

test("a cobrar: lo de Mostrador manda; sin pasar por Mostrador, el saldo estimado", () => {
  assert.equal(amountToCollect(order({ collectAmount: 2000, total: 25000, deposit: 25000 })), 2000);
  assert.equal(amountToCollect(order({ collectAmount: null, total: 30000, deposit: 10000 })), 20000);
  assert.equal(amountToCollect(order({ collectAmount: null, total: null })), null);
});

test("si al pesar dio menos de lo que pagó, le queda a favor", () => {
  assert.equal(inFavor(order({ chargedTotal: 23500, deposit: 25000 })), 1500);
  assert.equal(inFavor(order({ chargedTotal: 27000, deposit: 25000 })), 0);
  assert.equal(inFavor(order({ chargedTotal: null, deposit: 25000 })), 0);
});

test("resumen del viaje: efectivo, QR y pendientes", () => {
  const orders = [
    order({ id: "1", deliveryTripId: "t", status: "entregado", deliveryResult: "entregado", collectedMethod: "efectivo", collectedAmount: 2000 }),
    order({ id: "2", deliveryTripId: "t", status: "entregado", deliveryResult: "entregado", collectedMethod: "efectivo", collectedAmount: 33800.5 }),
    order({ id: "3", deliveryTripId: "t", status: "entregado", deliveryResult: "entregado", collectedMethod: "qr", collectedAmount: 15000 }),
    order({ id: "4", deliveryTripId: "t", status: "listo", deliveryResult: "no_estaba" }),
    order({ id: "5", deliveryTripId: "t", status: "en_camino" }),
    order({ id: "6", deliveryTripId: "otro", status: "entregado", deliveryResult: "entregado", collectedMethod: "efectivo", collectedAmount: 999 })
  ];
  const s = tripSummary({ id: "t" }, orders);
  assert.equal(s.total, 5);
  assert.equal(s.delivered, 3);
  assert.equal(s.notHome, 1);
  assert.equal(s.pending, 1);
  assert.equal(s.cash, 35800.5);
  assert.equal(s.qr, 15000);
  assert.equal(s.readyToSettle, false);
  assert.equal(tripSummary({ id: "t" }, orders.filter((o) => o.id !== "5")).readyToSettle, true);
});

test("rendición: negativo es plata que falta", () => {
  assert.equal(settleDifference(35800.5, 35000), -800.5);
  assert.equal(settleDifference(2000, 2000), 0);
});

test("links del cadete, mapas y teléfono", () => {
  assert.equal(courierLink("https://patagoniasystem.com.ar/", "abc"), "https://patagoniasystem.com.ar/cadete/abc");
  assert.equal(mapsLink("Rivadavia 15.230, Haedo"), "https://www.google.com/maps/search/?api=1&query=Rivadavia%2015.230%2C%20Haedo");
  assert.equal(phoneDigits("11 5555-0000"), "541155550000");
  assert.equal(phoneDigits("+54 9 11 5555 0000"), "5491155550000");
  assert.equal(phoneDigits("123"), null);
});

test("mensaje de WhatsApp para el cadete", () => {
  const text = courierWhatsAppText("Juan", "https://x/cadete/t", [order({ customerName: "Marta" }), order({ customerName: "Pablo", deliveryAddress: "Gaona 3400" })], (n) => `$${n}`, 35800);
  assert.match(text, /Hola Juan! Tus entregas \(2\):/);
  assert.match(text, /2\. Pablo — Gaona 3400/);
  assert.match(text, /A cobrar en total: \$35800/);
  assert.match(text, /\n\nAbrí este link y marcá cada entrega: https:\/\/x\/cadete\/t$/);
  assert.doesNotMatch(courierWhatsAppText("Juan", "l", [order({})], String, 0), /A cobrar/);
});

test("aviso de pesaje: más de 10 % distinto, solo productos por kilo", () => {
  const ordered = [
    { productId: "vacio", productName: "Vacío", quantity: 1 },
    { productId: "asado", productName: "Asado", quantity: 2 },
    { productId: "chori", productName: "Chorizo", quantity: 6 },
    { productId: "nalga", productName: "Nalga", quantity: 1 }
  ];
  const cart = [
    { productId: "vacio", quantity: 1.08, unit: "kg" },
    { productId: "asado", quantity: 1.5, unit: "kg" },
    { productId: "asado", quantity: 0.9, unit: "kg" },
    { productId: "chori", quantity: 9, unit: "unit" },
    { productId: "nalga", quantity: 1.1, unit: "kg" }
  ];
  const w = weightWarnings(ordered, cart);
  assert.deepEqual(w, [{ productName: "Asado", ordered: 2, real: 2.4, change: 0.2 }]);
  assert.deepEqual(weightWarnings([{ productId: "vacio", productName: "Vacío", quantity: 1 }], [{ productId: "vacio", quantity: 0.85, unit: "kg" }]), [
    { productName: "Vacío", ordered: 1, real: 0.85, change: -0.15 }
  ]);
});

test("aviso al cliente: lo que se le muestra al local", () => {
  assert.equal(notifySummary({ sent: 2, reason: null, skipped: [] }), "Le avisamos por WhatsApp a 2 clientes que su pedido salió.");
  assert.equal(
    notifySummary({ sent: 1, reason: null, skipped: [{ name: "Ana", reason: "sin_telefono" }, { name: "Leo", reason: "telefono_raro" }] }),
    "Le avisamos por WhatsApp a 1 cliente que su pedido salió. Sin celular: Ana. Celular que no se entiende (poné código de área): Leo."
  );
  assert.match(notifySummary({ sent: 0, reason: "whatsapp_desconectado", skipped: [] }), /desconectado/);
  assert.equal(notifySummary({ sent: 0, reason: null, skipped: [] }), "No había clientes para avisar.");
});

test("envío: el celular es obligatorio y con código de área", () => {
  assert.equal(deliveryPhoneProblem(false, ""), null);
  assert.match(deliveryPhoneProblem(true, "") ?? "", /poné el celular/);
  assert.match(deliveryPhoneProblem(true, "4444-3333") ?? "", /código de área/);
  assert.equal(deliveryPhoneProblem(true, "11 4444-3333"), null);
  assert.equal(deliveryPhoneProblem(true, "011 15 4444-3333"), null);
});

test("el celular encuentra al cliente de Clientes", () => {
  const customers = [{ id: "a", name: "Ana", phone: "+54 9 11 4444-3333" }, { id: "b", name: "Leo", phone: "221 555 1234" }, { id: "c", name: "Leo 2", phone: "2215551234" }];
  assert.equal(customerByPhone(customers, "11 4444-3333")?.id, "a");
  assert.equal(customerByPhone(customers, "221 5551234"), null); // dos con el mismo: no adivina
  assert.equal(customerByPhone(customers, "4444"), null);
});

test("cierre de caja: la plata que está con el cadete", () => {
  const trips = [
    { id: "t", status: "en_camino" as const, courierName: "Juan" },
    { id: "r", status: "rendido" as const, courierName: "Leo" },
    { id: "v", status: "en_camino" as const, courierName: "Vacío" },
    { id: "t2", status: "en_camino" as const, courierName: "juan " }
  ];
  const orders = [
    order({ id: "1", deliveryTripId: "t", status: "entregado", deliveryResult: "entregado", collectedMethod: "efectivo", collectedAmount: 12000 }),
    order({ id: "2", deliveryTripId: "t", status: "entregado", deliveryResult: "entregado", collectedMethod: "qr", collectedAmount: 5000 }),
    order({ id: "3", deliveryTripId: "t", status: "en_camino", collectAmount: 8000.5 }),
    order({ id: "4", deliveryTripId: "r", status: "entregado", deliveryResult: "entregado", collectedMethod: "efectivo", collectedAmount: 999 }),
    order({ id: "5", deliveryTripId: "v", status: "en_camino", collectAmount: 0 }),
    order({ id: "6", deliveryTripId: "t2", status: "en_camino", collectAmount: 1000 })
  ];
  const list = cashOnStreet(trips, orders);
  assert.deepEqual(list, [{ courierName: "Juan", cash: 12000, toCollect: 9000.5 }]);
  assert.equal(
    cashOnStreetWarning(list, (n) => `$${n}`),
    "Juan todavía no rindió: tiene $12000 en efectivo y le falta cobrar $9000.5. Esa plata no está en el cajón: si cerrás ahora, rendilo después desde Pedidos → Delivery."
  );
  assert.equal(cashOnStreetWarning([], String), null);
});

test("listo para retirar: lo que ve la cajera", () => {
  assert.equal(readySummary("Marta", { sent: 1, reason: null }), "Le avisamos a Marta por WhatsApp que ya puede pasar a retirar.");
  assert.equal(readySummary("Marta", { sent: 0, reason: "sin_whatsapp" }), null);
  assert.match(readySummary("Marta", { sent: 0, reason: "whatsapp_desconectado" }) ?? "", /desconectado/);
  assert.match(readySummary("Marta", { sent: 0, reason: null, skippedReason: "telefono_raro" }) ?? "", /código de área/);
  assert.match(readySummary("Marta", { sent: 0, reason: null, skippedReason: "sin_telefono" }) ?? "", /no tiene celular/);
});
