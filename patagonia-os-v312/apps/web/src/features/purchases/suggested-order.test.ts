import assert from "node:assert/strict";
import { test } from "node:test";
import { blendedDaily, coverDaysFor, orderText, orderTotal, receiptDiff, suggestFine, suggestOrder, suggestionReason, type SuggestProduct, type SuggestionRow } from "./suggested-order";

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

// Compras finas (migración 263) ---------------------------------------------------------------------------------------

const row = (productId: string, o: Partial<SuggestionRow> = {}): SuggestionRow => ({ productId, stock: 0, soldQty: 0, soldLast7: 0, pendingQty: 0, lastCost: null, packUnits: 1, ...o });
const catalog = new Map([
  ["leche", { name: "Leche", unit: "unit" as const, minStock: 0, cost: 600 }],
  ["yerba", { name: "Yerba", unit: "unit" as const, minStock: 5, cost: 1500 }],
  ["asado", { name: "Asado", unit: "kg" as const, minStock: 0, cost: 7000 }],
  ["baja", { name: "De baja", unit: "unit" as const, minStock: 10, cost: 1, active: false }]
]);

test("venta por día: mitad el período, mitad la última semana", () => {
  assert.equal(blendedDaily(28, 7, 28), 1);
  assert.equal(blendedDaily(28, 14, 28), 1.5);
  assert.equal(blendedDaily(14, 14, 7), 2);
});

test("días a cubrir según el proveedor", () => {
  assert.equal(coverDaysFor({ orderEveryDays: null, leadDays: null }), 15);
  assert.equal(coverDaysFor({ orderEveryDays: 7, leadDays: 2 }), 9);
  assert.equal(coverDaysFor({ orderEveryDays: null, leadDays: 3 }), 10);
});

test("descuenta lo ya pedido, redondea al bulto y usa el último precio del proveedor", () => {
  // Vende 2/día parejo (56 en 28 días, 14 en 7), cubrir 10 días = 20; hay 4 y pedidas 6 → faltan 10 → bulto 12.
  const [s] = suggestFine([row("leche", { stock: 4, soldQty: 56, soldLast7: 14, pendingQty: 6, packUnits: 12, lastCost: 620 })], catalog, { salesDays: 28, coverDays: 10 });
  assert.equal(s.quantity, 12);
  assert.equal(s.unitPrice, 620);
  assert.equal(s.pending, 6);
  assert.equal(s.daysLeft, 5);
});

test("si lo pedido ya alcanza, no sugiere nada", () => {
  assert.equal(suggestFine([row("leche", { stock: 4, soldQty: 56, soldLast7: 14, pendingQty: 20 })], catalog, { salesDays: 28, coverDays: 10 }).length, 0);
});

test("sin ventas va por el mínimo; sin precio del proveedor, el costo; kilos a medio kilo; los de baja no", () => {
  const out = suggestFine([row("yerba", { stock: 2 }), row("asado", { soldQty: 28, soldLast7: 7, stock: 0.2 }), row("baja")], catalog, { salesDays: 28, coverDays: 3 });
  const yerba = out.find((x) => x.productId === "yerba");
  const asado = out.find((x) => x.productId === "asado");
  assert.equal(yerba?.quantity, 3);
  assert.equal(yerba?.unitPrice, 1500);
  assert.equal(asado?.quantity, 3);
  assert.equal(out.some((x) => x.productId === "baja"), false);
  // Primero lo que se termina antes.
  assert.equal(out[0].productId, "asado");
});

test("el bulto del código de barras se usa si el proveedor no tiene uno", () => {
  const [s] = suggestFine([row("leche", { soldQty: 28, soldLast7: 7 })], catalog, { salesDays: 28, coverDays: 5, barcodePacks: new Map([["leche", 6]]) });
  assert.equal(s.quantity, 6);
});

test("el porqué de cada renglón", () => {
  assert.equal(suggestionReason({ avgDaily: 2, pending: 6, daysLeft: 5 }), "vende 2/día · ya pedido 6 · alcanza 5 días");
  assert.equal(suggestionReason({ avgDaily: 0, pending: 0, daysLeft: null }), "sin ventas (va por el mínimo)");
  assert.equal(suggestionReason({ avgDaily: 3, pending: 0, daysLeft: 0.4 }), "vende 3/día · se termina hoy");
});

