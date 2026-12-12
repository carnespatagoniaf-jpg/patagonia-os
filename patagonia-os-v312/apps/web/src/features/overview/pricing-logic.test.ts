import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { costAlerts, parseTarget, priceRows, suggestedPrice, supplierDue, targetFor, type PriceCheckRow } from "./pricing-logic";

const row = (o: Partial<PriceCheckRow>): PriceCheckRow => ({
  productId: o.name ?? "p",
  name: "p",
  code: null,
  unit: "kg",
  categoryId: null,
  categoryName: null,
  cost: null,
  price: null,
  priceChangedAt: null,
  costBefore: null,
  costChangedAt: null,
  buyNow: null,
  buyNowDate: null,
  buyBefore: null,
  buyBeforeDate: null,
  carcassDate: null,
  ...o
});

describe("margen que quiere ganar", () => {
  const targets = [{ categoryId: null, margin: 35 }, { categoryId: "vaca", margin: 45 }];
  it("usa el de la categoría, si no el general", () => {
    assert.equal(targetFor("vaca", targets), 45);
    assert.equal(targetFor("pollo", targets), 35);
    assert.equal(targetFor(null, targets), 35);
    assert.equal(targetFor("vaca", []), null);
  });
  it("lee 35, 35,5 y 35%; vacío lo saca; mal escrito es NaN", () => {
    assert.equal(parseTarget("35"), 35);
    assert.equal(parseTarget("35,5"), 35.5);
    assert.equal(parseTarget(" 40 % "), 40);
    assert.equal(parseTarget(""), null);
    assert.ok(Number.isNaN(parseTarget("abc")));
    assert.ok(Number.isNaN(parseTarget("900")));
  });
});

describe("precio sugerido", () => {
  it("es costo + margen sobre el costo, redondeado para arriba a $100", () => {
    assert.equal(suggestedPrice(6000, 35), 8100);
    assert.equal(suggestedPrice(10120, 40), 14200); // 14.168 → 14.200
  });

  it("marca los que no llegan al margen y ordena por lo que falta subir", () => {
    const rows = priceRows(
      [
        row({ name: "Asado", categoryId: "vaca", cost: 10000, price: 13000 }), // 30% contra 45% → 14.500
        row({ name: "Vacío", categoryId: "vaca", cost: 10000, price: 15000 }), // 50% → ok
        row({ name: "Pollo", cost: 3000, price: 3900 }), // 30% contra 35% → 4.100
        row({ name: "Sin costo", cost: 0, price: 5000 })
      ],
      [{ categoryId: null, margin: 35 }, { categoryId: "vaca", margin: 45 }]
    );
    assert.deepEqual(rows.map((r) => [r.name, r.status, r.suggested, r.gap]), [
      ["Asado", "bajo", 14500, 1500],
      ["Pollo", "bajo", 4100, 200],
      ["Vacío", "ok", 14500, -500],
      ["Sin costo", "sin_costo", null, null]
    ]);
  });

  it("sin margen cargado no sugiere nada", () => {
    assert.equal(priceRows([row({ cost: 100, price: 150 })], [])[0].status, "sin_margen");
  });
});

describe("subió el costo y el precio quedó igual", () => {
  it("avisa desde 5% por el costo cargado o por la compra, y se queda con la que más subió", () => {
    const alerts = costAlerts([
      row({ name: "Asado", cost: 10500, costBefore: 10000, price: 15000, costChangedAt: "2026-12-03T10:00:00Z" }), // 5%
      row({ name: "Vacío", cost: 10300, costBefore: 10000, price: 15000 }), // 3% → no
      row({ name: "Pollo", cost: 3000, price: 4500, buyBefore: 3000, buyNow: 3600, buyNowDate: "2026-12-04" }), // 20%
      row({ name: "Bife", cost: 11000, costBefore: 10000, price: 16000, buyBefore: 10000, buyNow: 13000, buyNowDate: "2026-12-04" })
    ]);
    assert.deepEqual(alerts.map((a) => [a.name, a.source, a.risePct]), [
      ["Bife", "compra", 30],
      ["Pollo", "compra", 20],
      ["Asado", "costo", 5]
    ]);
    // Pollo: el margen de hoy es con lo que se pagó (3.600), no con el costo viejo cargado.
    assert.equal(alerts.find((a) => a.name === "Pollo")?.marginNow, 25);
    assert.equal(alerts.find((a) => a.name === "Asado")?.since, "2026-12-03");
  });

  it("si el precio se cambió el día de la compra o después, no avisa", () => {
    assert.deepEqual(costAlerts([row({ cost: 3000, price: 4500, buyBefore: 3000, buyNow: 3600, buyNowDate: "2026-12-04", priceChangedAt: "2026-12-04T18:00:00Z" })]), []);
  });
});

describe("proveedores por vencer", () => {
  const compras = [
    { date: "2026-11-01", total: 100000 },
    { date: "2026-11-20", total: 50000 },
    { date: "2026-12-01", total: 80000 }
  ];
  it("lo que se debe son las facturas más nuevas, cada una vence a los N días", () => {
    // Debe 110.000: toda la del 01/12 (vence 16/12) y 30.000 de la del 20/11 (venció 05/12).
    assert.deepEqual(supplierDue(110000, compras, 15, "2026-12-10"), { overdue: 30000, daysLate: 5, dueSoon: 80000, nextDue: "2026-12-16" });
  });
  it("con todo al día no hay vencido", () => {
    assert.deepEqual(supplierDue(80000, compras, 30, "2026-12-06"), { overdue: 0, daysLate: 0, dueSoon: 0, nextDue: "2026-12-31" });
  });
  it("deuda más vieja que las compras que se miraron cuenta como vencida", () => {
    assert.equal(supplierDue(250000, compras, 30, "2026-12-06").overdue, 20000 + 100000);
  });
});
