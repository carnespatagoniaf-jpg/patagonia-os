import assert from "node:assert/strict";
import { test } from "node:test";
import { orderText, orderTotal, receiptDiff, suggestOrder, type SuggestProduct } from "./suggested-order";

const p = (id: string, stock: number, minStock: number, unit: SuggestProduct["unit"] = "unit"): SuggestProduct => ({ id, name: id, unit, stock, minStock, cost: 100 });

test("pide lo que falta para cubrir los días, redondeado a la caja del proveedor", () => {
  // Leche: vende 60 en 30 días = 2/día; cubrir 15 días = 30; hay 8 → faltan 22 → cajas de 12 → 24.
  const s = suggestOrder([p("leche", 8, 0)], new Map([["leche", 60]]), { salesDays: 30, coverDays: 15, packUnits: new Map([["leche", 12]]) });
  assert.deepEqual(s.map((x) => [x.productId, x.quantity, x.avgDaily, x.target]), [["leche", 24, 2, 30]]);
});

test("usa el mínimo si es más que la venta, no pide lo que sobra y redondea kilos a medio", () => {
  const s = suggestOrder([p("yerba", 1, 6), p("arroz", 50, 5), p("queso", 1.2, 3, "kg")], new Map(), { salesDays: 30, coverDays: 7 });
  assert.deepEqual(s.map((x) => [x.productId, x.quantity]).sort(), [["queso", 2], ["yerba", 5]]);
});

test("primero lo que se queda sin stock antes", () => {
  const s = suggestOrder([p("a", 10, 0), p("b", 1, 0)], new Map([["a", 30], ["b", 30]]), { salesDays: 30, coverDays: 30 });
  assert.deepEqual(s.map((x) => x.productId), ["b", "a"]);
});

test("diferencias de la recepción, total y texto para el proveedor", () => {
  const d = receiptDiff([{ productId: "leche", quantity: 24, received: 0 }, { productId: "yerba", quantity: 10, received: 4 }], new Map([["leche", 20], ["azucar", 5]]));
  assert.deepEqual(d.map((r) => [r.productId, r.missing, r.extra]), [["leche", 4, false], ["yerba", 6, false], ["azucar", 0, true]]);
  assert.equal(orderTotal([{ quantity: 24, unitPrice: 850 }, { quantity: 2.5, unitPrice: 1000 }]), 22900);
  assert.equal(
    orderText({ number: 7, supplierName: "Distribuidora", branchName: "Centro", expectedOn: "2026-12-03", notes: null }, [{ name: "Leche", code: "1001", quantity: 24 }]),
    ["Orden de compra N.º 7 — Distribuidora", "Entregar en: Centro · para el 03/12/2026", "", "24 × Leche (1001)"].join("\n")
  );
});
