import { test } from "node:test";
import assert from "node:assert/strict";
import { addToCart, cartTotals, cleanCart, orderDays, paymentOrder, qtyText, whatsappLink, type StoreInfo, type StoreProduct } from "./storefront-logic";

const store: StoreInfo = { slug: "s", name: "Súper", pickup: true, delivery: true, deliveryFee: 1500, freeDeliveryFrom: 30000, minOrder: 3000, deliveryZones: null, hours: null, whatsapp: null, message: null, branch: null };
const yerba: StoreProduct = { id: "y", name: "Yerba", unit: "unit", price: 2200, categoryId: null, inStock: true };
const asado: StoreProduct = { id: "a", name: "Asado", unit: "kg", price: 10000, categoryId: null, inStock: true };
const byId = new Map([[yerba.id, yerba], [asado.id, asado]]);

test("sumar y sacar: de a uno, y de a medio kilo lo que va por kilo", () => {
  let c = addToCart({}, yerba, 1);
  c = addToCart(c, yerba, 1);
  c = addToCart(c, asado, 1);
  c = addToCart(c, asado, 1);
  c = addToCart(c, asado, 1);
  assert.deepEqual(c, { y: 2, a: 1.5 });
  c = addToCart(c, yerba, -1);
  c = addToCart(c, yerba, -1);
  assert.deepEqual(c, { a: 1.5 });
});

test("totales como la base: envío y envío gratis desde un monto", () => {
  const t = cartTotals(store, byId, { y: 2, a: 1.5 }, "envio");
  assert.equal(t.subtotal, 19400);
  assert.equal(t.fee, 1500);
  assert.equal(t.total, 20900);
  assert.equal(t.hasKg, true);
  assert.equal(t.missingForFree, 10600);
  assert.equal(cartTotals(store, byId, { a: 3.5 }, "envio").fee, 0);
  assert.equal(cartTotals(store, byId, { y: 2 }, "retiro").fee, 0);
});

test("compra mínima", () => {
  const t = cartTotals(store, byId, { y: 1 }, "retiro");
  assert.equal(t.belowMin, true);
  assert.equal(t.missingForMin, 800);
});

test("el carrito se limpia de lo que ya no está", () => {
  assert.deepEqual(cleanCart({ y: 1, viejo: 3 }, byId), { y: 1 });
});

test("días para elegir y textos", () => {
  const d = orderDays("2026-12-04");
  assert.equal(d.length, 8);
  assert.deepEqual(d.slice(0, 3).map((x) => x.label), ["Hoy", "Mañana", "Domingo 06/12"]);
  assert.equal(qtyText(1.5, "kg"), "1,5 kg");
  assert.equal(whatsappLink("011 5555-1234", "Hola"), "https://wa.me/5491155551234?text=Hola");
  assert.equal(whatsappLink("5491155551234", "a b"), "https://wa.me/5491155551234?text=a%20b");
});

test("paymentOrder: primero el pago online y el resto como estaba", () => {
  assert.deepEqual(paymentOrder(["efectivo", "online", "tarjeta"]), ["online", "efectivo", "tarjeta"]);
  assert.deepEqual(paymentOrder(["efectivo", "transferencia"]), ["efectivo", "transferencia"]);
});
