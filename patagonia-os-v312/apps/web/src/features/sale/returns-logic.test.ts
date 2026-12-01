import assert from "node:assert/strict";
import { test } from "node:test";
import { remaining, returnAmount, returnProblem, returnReceiptDetail, type ReturnableSale } from "./returns-logic";

// 4 leches (6.000) + 1 yerba (5.000) con $1.100 de descuento del ticket = 9.900 (igual que tests/sql/253).
const sale = (returnedLeche = 0): ReturnableSale => ({
  id: "v", createdAt: "2026-11-30T15:00:00Z", total: 9900, voided: false,
  items: [
    { id: "leche", productId: "p1", name: "Leche", quantity: 4, lineTotal: 6000, returned: returnedLeche },
    { id: "yerba", productId: "p2", name: "Yerba", quantity: 1, lineTotal: 5000, returned: 0 }
  ]
});

test("importe con el descuento del ticket repartido, en pesos enteros", () => {
  assert.equal(returnAmount(sale(), { leche: 2 }), 2700);
  assert.equal(returnAmount(sale(), { leche: 2, yerba: 1 }), 7200);
  assert.equal(returnAmount(sale(), {}), 0);
});

test("no se devuelve más de lo que queda", () => {
  assert.equal(remaining(sale(2).items[0]), 2);
  assert.equal(returnProblem(sale(2), { leche: 2 }), null);
  assert.match(returnProblem(sale(2), { leche: 3 }) ?? "", /quedan 2/);
  assert.match(returnProblem(sale(), {}) ?? "", /Elegí/);
  assert.match(returnProblem({ ...sale(), voided: true }, { leche: 1 }) ?? "", /anulada/);
});

test("el papel de la devolución lista lo devuelto y el motivo", () => {
  assert.equal(returnReceiptDetail(sale(), { leche: 2 }, "Vencida", true), ["2 x Leche", "Motivo: Vencida", "Con nota de crédito (ARCA)"].join("\n"));
  assert.equal(returnReceiptDetail(sale(), { leche: 1, yerba: 1 }, "Se arrepintió", false), ["1 x Leche", "1 x Yerba", "Motivo: Se arrepintió"].join("\n"));
});
