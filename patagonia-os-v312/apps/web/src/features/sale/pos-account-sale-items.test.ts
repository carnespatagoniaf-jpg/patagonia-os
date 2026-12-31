import { strict as assert } from "node:assert";
import { test } from "node:test";
import { accountItemsFromCart } from "./pos-account-sale-items";
import type { TicketLine } from "./sale-model";

test("venta a cuenta conserva kilos e importe exacto de una etiqueta de balanza", () => {
  const label: TicketLine = {
    key: "balanza-1", kind: "product", productId: "producto-1", name: "Pulpa/Nalga", unit: "kg",
    quantity: 1.13, unitPrice: 22599 / 1.13, source: "scale", scaleTickets: 1,
    scaleAmount: 22599, scaleTicket: "systel:ticket:1"
  };
  const [item] = accountItemsFromCart([label], { "balanza-1": "0" });
  assert.equal(item.quantity, 1.13);
  assert.equal(item.unitPrice, 19999.12);
  assert.equal(item.scaleAmount, 22599);
  assert.equal(item.chargedAmount, 22599);
  assert.equal(item.scaleTicket, "systel:ticket:1");
  assert.equal(item.source, "scale");
});

test("venta a cuenta conserva el origen de una etiqueta pesada sin importe impreso", () => {
  const label: TicketLine = {
    key: "balanza-2", kind: "product", productId: "producto-1", name: "Vacío", unit: "kg",
    quantity: 0.75, unitPrice: 20000, source: "scale", scaleTickets: 1
  };
  const [item] = accountItemsFromCart([label], {});
  assert.equal(item.source, "scale");
  assert.equal(item.quantity, 0.75);
  assert.equal(item.scaleAmount, undefined);
  assert.equal(item.chargedAmount, undefined);
});

test("el control de balanza conserva la diferencia cuando se usa precio mayorista", () => {
  const label: TicketLine = {
    key: "balanza-3", kind: "product", productId: "producto-1", name: "Vacío", unit: "kg",
    quantity: 0.75, unitPrice: 18000, retailPrice: 20000, priceListId: "mayorista",
    source: "scale", scaleTickets: 1
  };
  const [item] = accountItemsFromCart([label], {});
  assert.equal(item.unitPrice, 18000);
  assert.equal(item.listDiscount, 1500);
});

test("precio mayorista sobre un importe impreso mantiene separado el original", () => {
  const label: TicketLine = {
    key: "balanza-4", kind: "product", productId: "producto-1", name: "Vacío", unit: "kg",
    quantity: 1.13, unitPrice: 18000, retailPrice: 20000, priceListId: "mayorista",
    source: "scale", scaleTickets: 1, scaleAmount: 22599, scaleTicket: "systel:ticket:4"
  };
  const [item] = accountItemsFromCart([label], {});
  assert.equal(item.scaleAmount, 22599);
  assert.equal(item.chargedAmount, 20339.1);
  assert.equal(item.listDiscount, 2259.9);
});
