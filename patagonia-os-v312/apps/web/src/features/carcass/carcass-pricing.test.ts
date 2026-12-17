import assert from "node:assert/strict";
import { test } from "node:test";
import { suggestPrices, supplierYields, yieldGap } from "./carcass-pricing";

// Media de 100 kg pagada a $10.000 el kg = $1.000.000. Lomo 10 kg a $40.000, falda 50 kg a $12.000, hueso sin precio.
const rows = [
  { id: "l", cutName: "Lomo", kg: 10, price: 40000 },
  { id: "f", cutName: "Falda", kg: 50, price: 12000 },
  { id: "h", cutName: "Hueso", kg: 20, price: 0 }
];

test("según lo que vale: todos dejan el mismo margen y los sugeridos suben parejo", () => {
  const s = suggestPrices(rows, 100, 10000, 30, "value")!;
  // Vale 400.000 + 600.000 = 1.000.000 = lo que se pagó: margen 0.
  assert.equal(s.currentMargin, 0);
  assert.equal(s.rows.length, 2);
  assert.equal(s.rows[0].margin, 0);
  // Para ganarle 30 % a lo que cuesta: 1.300.000 → +30 %.
  assert.equal(s.change, 30);
  assert.equal(s.rows[0].suggested, 52000);
  assert.equal(s.rows[1].suggested, 15600);
  assert.equal(s.losses, 0);
});

test("costo parejo: el corte barato queda en rojo", () => {
  const s = suggestPrices(rows, 100, 10000, 30, "average")!;
  // 1.000.000 / 60 kg con precio = 16.667 el kg para todos.
  const falda = s.rows.find((r) => r.id === "f")!;
  assert.equal(falda.costPerKg, 16667);
  assert.equal(falda.loss, true);
  assert.equal(s.losses, 1);
  assert.equal(falda.margin, -28);
  assert.equal(s.rows.find((r) => r.id === "l")!.loss, false);
});

test("sin precios o sin costo no hay sugerencia", () => {
  assert.equal(suggestPrices([{ id: "h", cutName: "Hueso", kg: 20, price: 0 }], 100, 10000, 30, "value"), null);
  assert.equal(suggestPrices(rows, 100, 0, 30, "value"), null);
});

test("rinde por proveedor: solo pesadas de los últimos 60 días, el que más rinde primero", () => {
  const batches = [
    { id: "n1", supplierId: "norte", batchDate: "2026-12-01", totalWeight: 100, totalCost: 960000 },
    { id: "n2", supplierId: "norte", batchDate: "2026-11-20", totalWeight: 100, totalCost: 960000 },
    { id: "s1", supplierId: "sur", batchDate: "2026-11-25", totalWeight: 100, totalCost: 940000 },
    { id: "s2", supplierId: "sur", batchDate: "2026-11-28", totalWeight: 110, totalCost: 1034000 }, // estimada: no cuenta
    { id: "v", supplierId: "viejo", batchDate: "2026-08-01", totalWeight: 100, totalCost: 900000 }
  ];
  const t: Record<string, { cuts: number; estimated: number; sellableWeight: number }> = {
    n1: { cuts: 20, estimated: 0, sellableWeight: 65 },
    n2: { cuts: 20, estimated: 0, sellableWeight: 64 },
    s1: { cuts: 20, estimated: 0, sellableWeight: 61 },
    s2: { cuts: 20, estimated: 20, sellableWeight: 70 },
    v: { cuts: 20, estimated: 0, sellableWeight: 70 }
  };
  const ys = supplierYields(batches, (b) => t[b.id], "2026-12-06");
  assert.deepEqual(ys.map((y) => y.supplierId), ["norte", "sur"]);
  assert.equal(ys[0].yieldPct, 64.5);
  assert.equal(ys[0].weighed, 2);
  assert.equal(ys[1].yieldPct, 61);
  assert.equal(ys[1].perMonth, 2);
  assert.equal(ys[1].usableCostPerKg, 15410);
  const gap = yieldGap(ys[0], ys[1], 110);
  assert.equal(gap.kgLess, 3.9);
  assert.equal(gap.perMedia, 36660);
  assert.equal(gap.perMonth, 73320);
});
