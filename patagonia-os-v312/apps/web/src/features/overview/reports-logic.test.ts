import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ProductSalesRow } from "../shifts/sales-by-category";
import { computePeriodResult, parsePeriodResult } from "../shifts/period-result";
import { branchWarning, mergeHours, openHours, mondayOf, paymentMix, productProfits, quadrants, simulate, waterfall, weeklyClose, whenSummary } from "./reports-logic";

const row = (id: string | null, amount: number, cost: number, extra: Partial<ProductSalesRow> = {}): ProductSalesRow =>
  ({ productId: id, productName: id ?? "Sin producto", productCode: null, unit: "kg", categoryId: null, categoryName: null, quantity: 1, amount, lines: 1, cost, estimatedCostLines: 0, missingCostLines: 0, ...extra }) as ProductSalesRow;

describe("qué me deja plata", () => {
  it("ordena por plata ganada, suma sucursales y deja afuera lo que no tiene producto", () => {
    const p = productProfits([row("asado", 21840, 15940), row("falda", 2940, 2790), row("asado", 1000, 700), row(null, 5000, 0)]);
    assert.deepEqual(p.map((x) => [x.productId, x.profit]), [["asado", 6200], ["falda", 150]]);
    assert.equal(p[0].sold, 22840);
  });

  it("sin costo cargado no inventa margen", () => {
    const [p] = productProfits([row("pollo", 1000, 0, { missingCostLines: 1 })]);
    assert.equal(p.margin, null);
    assert.equal(p.missingCost, true);
  });

  it("arma los 4 grupos con la mitad de las ventas y la mitad del margen", () => {
    const q = quadrants(productProfits([
      row("asado", 20000, 14000), // vende mucho, 43 %
      row("vacio", 9000, 5000), // vende mucho, 80 %
      row("pollo", 6000, 5400), // vende poco, 11 %
      row("chorizo", 2600, 1300), // vende poco, 100 %
      row("picada", 6800, 6200) // en el medio de ventas, 10 %
    ]))!;
    // Margen del medio: 43 % (el asado, que entra en estrellas).
    assert.deepEqual(q.estrella.map((p) => p.productId), ["asado", "vacio"]);
    assert.deepEqual(q.poco_margen.map((p) => p.productId), ["picada"]);
    assert.deepEqual(q.escondido.map((p) => p.productId), ["chorizo"]);
    assert.deepEqual(q.flojo.map((p) => p.productId), ["pollo"]);
  });

  it("con menos de 4 productos con costo no arma grupos", () => {
    assert.equal(quadrants(productProfits([row("a", 10, 5), row("b", 10, 5), row("c", 10, 5)])), null);
  });
});

describe("cuándo y cómo vendo", () => {
  it("junta los medios de pago y agrega lo vendido a cuenta", () => {
    const mix = paymentMix(
      [{ accountId: "caja", amount: 600 }, { accountId: "mp", amount: 300 }, { accountId: "mp2", amount: 100 }],
      [{ id: "caja", paymentMethod: "cash" }, { id: "mp", paymentMethod: "qr" }, { id: "mp2", paymentMethod: "digital" }],
      250
    );
    assert.deepEqual(mix.map((m) => [m.label, m.amount]), [["Efectivo", 600], ["Mercado Pago / QR", 400], ["A cuenta corriente", 250]]);
    assert.equal(mix[0].pct, 48);
  });

  it("hora más fuerte y día más flojo", () => {
    const hours = mergeHours([
      [{ dow: 6, hour: 11, sales: 10, total: 400 }, { dow: 2, hour: 10, sales: 3, total: 100 }],
      [{ dow: 6, hour: 11, sales: 5, total: 100 }, { dow: 6, hour: 18, sales: 2, total: 50 }]
    ]);
    const w = whenSummary(hours);
    assert.deepEqual(w.peak, { dow: 6, hour: 11, total: 500 });
    assert.deepEqual(w.weakest, { dow: 2, lessPct: 82 });
  });
});

describe("cuadro de horas", () => {
  it("no se estira por una venta suelta de madrugada", () => {
    const h = (hour: number, total: number) => ({ dow: 1, hour, sales: 1, total });
    assert.deepEqual(openHours([h(0, 5), h(9, 1000), h(10, 900), h(12, 400), h(23, 10)]), [9, 10, 11, 12]);
    assert.deepEqual(openHours([]), []);
  });
});

describe("sucursales", () => {
  it("avisa si un local tiene el doble de merma que otro", () => {
    const r = (name: string, lossPct: number) => ({ id: name, name, sales: 100, salesBefore: 90, grossPct: 30, ticket: 9000, lossPct });
    assert.equal(branchWarning([r("Castelar", 2.1), r("Haedo", 4.6)])?.worst.name, "Haedo");
    assert.equal(branchWarning([r("Castelar", 2.1), r("Haedo", 3)]), null);
  });
});

describe("rentabilidad", () => {
  const result = computePeriodResult(parsePeriodResult({
    sales: { mostrador_total: 48600000, mostrador_sales: 1, lines: { identified_amount: 48600000, identified_cost: 34700000, unidentified_amount: 0, missing_cost_amount: 0 }, account_total: 0, account_items_cost: 0, account_without_items: 0, turnos_total: 0 },
    expenses: [{ kind: "sueldos", category: "sueldo", amount: 5200000, count: 1 }, { kind: "gasto", category: "servicios", amount: 820000, count: 1 }],
    stock_adjustments: [],
    wastes: [{ product_id: "x", product_name: "x", reason: "vencido", quantity: 1, value: 730000, count: 1 }],
    carcass: []
  }));

  it("la cuenta paso a paso termina en lo mismo que Rentabilidad", () => {
    const lines = waterfall(result, [{ name: "Alquiler", amount: 1800000 }]);
    assert.deepEqual(lines.map((l) => l.label), ["Lo que vendí", "Lo que me costó la mercadería", "Me deja la mercadería", "Sueldos y vales", "Servicios (luz, gas, alquiler)", "Alquiler (costo fijo)", "Mercadería descartada", "Me quedó"]);
    assert.equal(lines.at(-1)!.amount, 48600000 - 34700000 - 5200000 - 820000 - 1800000 - 730000);
  });

  it("una corrección de stock no aparece como gasto en la cuenta", () => {
    const lines = waterfall({ ...result, stockLoss: 1_170_000_000 }, []);
    assert.equal(lines.find((l) => l.label === "Mercadería descartada")?.amount, result.wasteLoss);
    assert.equal(lines.at(-1)?.amount, result.result);
  });

  it("¿y si…? subir 5 % los precios suma el 5 % de lo vendido", () => {
    const base = { sales: 48600000, cost: 34700000, net: 6150000 };
    assert.deepEqual(simulate(base, { priceUpPct: 5, moreKilosPct: 0, wasteDownPts: 0 }), { net: 6150000 + 2430000, extra: 2430000 });
    assert.equal(simulate(base, { priceUpPct: 0, moreKilosPct: 0, wasteDownPts: 2 }).extra, 694000);
    assert.equal(simulate(base, { priceUpPct: 0, moreKilosPct: 0, wasteDownPts: 0 }).extra, 0);
  });
});

describe("cierre semanal", () => {
  it("el ejemplo que aprobó el dueño", () => {
    const w = weeklyClose({ sales: 11900000, stockStart: 3200000, purchases: 8270000, stockEnd: 2900000, expenses: 2550000, systemCost: 8250000 });
    assert.equal(w.goodsCost, 8570000);
    assert.equal(w.goodsPct, 72);
    assert.equal(w.gross, 3330000);
    assert.equal(w.net, 780000);
    assert.equal(w.unrecorded, 320000);
  });

  it("el lunes de la semana", () => {
    assert.equal(mondayOf("2026-12-06"), "2026-11-30");
    assert.equal(mondayOf("2026-11-30"), "2026-11-30");
    assert.equal(mondayOf("2026-12-01"), "2026-11-30");
  });
});
