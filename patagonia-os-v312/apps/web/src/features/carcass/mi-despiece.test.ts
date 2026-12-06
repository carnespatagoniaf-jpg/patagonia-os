import assert from "node:assert/strict";
import { test } from "node:test";
import { autoLinks, miDespieceRows, miDespieceSummary } from "./mi-despiece";

const products = [
  { id: "p1", name: "VACIO", priceRetail: 20000 },
  { id: "p2", name: "Asado", priceRetail: 15000 },
  { id: "p3", name: "Asado", priceRetail: 16000 },
  { id: "p4", name: "Peceto", priceRetail: 19000, active: false },
  { id: "p5", name: "Hueso", priceRetail: 0 }
];

test("el precio sale de Stock y los kilos de una media típica", () => {
  const rows = miDespieceRows(
    [{ id: "a", cutName: "Vacío", yieldPercent: 3.5, productId: "p1" }, { id: "b", cutName: "Colita", yieldPercent: 1 }],
    products,
    110
  );
  assert.equal(rows[0].kg, 3.85);
  assert.equal(rows[0].price, 20000);
  assert.equal(rows[0].productName, "VACIO");
  assert.equal(rows[1].missingProduct, true);
  assert.equal(rows[1].price, 0);
});

test("une solo los cortes con un único producto activo del mismo nombre", () => {
  const links = autoLinks(
    [
      { id: "a", cutName: "Vacío", yieldPercent: 3 },
      { id: "b", cutName: "asado", yieldPercent: 9 },
      { id: "c", cutName: "Peceto", yieldPercent: 1 },
      { id: "d", cutName: "Vacío", yieldPercent: 1, productId: "p1" }
    ],
    products
  );
  assert.deepEqual(links, [{ templateId: "a", productId: "p1" }]);
});

test("resumen: suma, carne con precio, lo que falta y cuánto vale la media", () => {
  const rows = miDespieceRows(
    [
      { id: "a", cutName: "Vacío", yieldPercent: 50, productId: "p1" },
      { id: "b", cutName: "Hueso", yieldPercent: 20, productId: "p5" },
      { id: "c", cutName: "Colita", yieldPercent: 10 }
    ],
    products,
    100
  );
  const s = miDespieceSummary(rows, 100);
  assert.equal(s.sumPct, 80);
  assert.equal(s.pricedPct, 50);
  assert.equal(s.restPct, 20);
  assert.equal(s.value, 1000000);
  assert.equal(s.valuePerKg, 10000);
  assert.equal(s.missing, 1);
});
