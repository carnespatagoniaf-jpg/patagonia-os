import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePeriodResult } from "../shifts/period-result";
import { changePct, changeTone, compareRange, dailySeries, mergePeriodData, ownerAlerts, ownerSummary, periodRange } from "./owner-summary";

const money = (n: number) => `$${Math.round(n)}`;

// La semana del ejemplo que aprobó el dueño: vendí 11.900.000, la mercadería costó 8.570.000.
const week = parsePeriodResult({
  sales: {
    mostrador_total: 10900000,
    mostrador_sales: 1100,
    lines: { identified_amount: 10900000, identified_cost: 7850000, unidentified_amount: 0, missing_cost_amount: 0 },
    account_total: 1000000,
    account_items_cost: 720000,
    account_without_items: 0,
    turnos_total: 0
  },
  expenses: [
    { kind: "sueldos", category: "sueldo", amount: 1200000, count: 3 },
    { kind: "gasto", category: "servicios", amount: 610000, count: 2 },
    { kind: "gasto", category: "impuestos", amount: 220000, count: 1 }
  ],
  stock_adjustments: [],
  wastes: [],
  carcass: []
});

describe("períodos", () => {
  it("hoy, esta semana (desde el lunes), este mes y el mes anterior completo", () => {
    assert.deepEqual(periodRange("hoy", "2026-11-28"), { from: "2026-11-28", to: "2026-11-28" });
    assert.deepEqual(periodRange("semana", "2026-11-28"), { from: "2026-11-23", to: "2026-11-28" });
    assert.deepEqual(periodRange("mes", "2026-11-28"), { from: "2026-11-01", to: "2026-11-28" });
    assert.deepEqual(periodRange("anterior", "2026-11-28"), { from: "2026-10-01", to: "2026-10-31" });
    assert.deepEqual(periodRange("anterior", "2026-01-15"), { from: "2025-12-01", to: "2025-12-31" });
  });

  it("compara sábado contra sábado, semana contra semana y mes contra los mismos días del mes pasado", () => {
    assert.deepEqual(compareRange("hoy", { from: "2026-11-28", to: "2026-11-28" }), { from: "2026-11-21", to: "2026-11-21" });
    assert.deepEqual(compareRange("semana", { from: "2026-11-23", to: "2026-11-28" }), { from: "2026-11-16", to: "2026-11-21" });
    assert.deepEqual(compareRange("mes", { from: "2026-11-01", to: "2026-11-28" }), { from: "2026-10-01", to: "2026-10-28" });
    assert.deepEqual(compareRange("mes", { from: "2026-03-01", to: "2026-03-31" }), { from: "2026-02-01", to: "2026-02-28" });
    assert.deepEqual(compareRange("anterior", { from: "2026-10-01", to: "2026-10-31" }), { from: "2026-09-01", to: "2026-09-30" });
    assert.deepEqual(compareRange("rango", { from: "2026-11-10", to: "2026-11-19" }), { from: "2026-10-31", to: "2026-11-09" });
  });
});

describe("la cuenta", () => {
  it("ventas − mercadería − gastos − costos fijos, igual que Rentabilidad", () => {
    // Alquiler 1.800.000 por mes → 7 días = 420.000.
    const s = ownerSummary(week, 1800000, 7);
    assert.equal(s.sales, 11900000);
    assert.equal(s.cost, 8570000);
    assert.equal(s.gross, 3330000);
    assert.equal(s.grossPct, 28);
    assert.equal(s.fixedPeriod, 420000);
    assert.equal(s.net, 3330000 - 1200000 - 610000 - 220000 - 420000);
    assert.equal(s.ticketAverage, Math.round(10900000 / 1100));
  });

  it("todas las sucursales suman lo de cada una", () => {
    const merged = mergePeriodData([week, week]);
    const s = ownerSummary(merged, 0, 7);
    assert.equal(s.sales, 23800000);
    assert.equal(s.cost, 17140000);
    assert.equal(s.tickets, 2200);
    assert.equal(merged.expenses.length, 6);
  });

  it("sin ventas no hay porcentajes ni ticket", () => {
    const s = ownerSummary(parsePeriodResult(null), 900000, 30);
    assert.equal(s.grossPct, null);
    assert.equal(s.ticketAverage, null);
    assert.equal(s.net, -900000);
  });

  it("las correcciones de stock no reducen lo que me quedó", () => {
    const adjusted = { ...week, stockAdjustments: [{ productId: "asado", productName: "Asado", productCode: null, unit: "kg", lostQty: 100, lostValue: 1_170_000_000, foundQty: 99, foundValue: 1_158_300_000, count: 2, reasons: ["Corrección de stock desde Editar"] }] };
    assert.equal(ownerSummary(adjusted, 0, 7).net, ownerSummary(week, 0, 7).net);
  });
});

describe("flechitas y colores", () => {
  it("verde si mejora, rojo si empeora, amarillo si casi no cambia", () => {
    assert.equal(changePct(110, 100), 10);
    assert.equal(changePct(5, 0), null);
    assert.equal(changeTone(10), "good");
    assert.equal(changeTone(-10), "bad");
    assert.equal(changeTone(1.5), "flat");
    // Lo que me deben: que suba es malo.
    assert.equal(changeTone(10, false), "bad");
    assert.equal(changeTone(null), null);
  });
});

describe("ventas por día", () => {
  it("pone en 0 los días sin ventas y suma Mostrador + a cuenta del mismo día", () => {
    const s = dailySeries({ from: "2026-11-23", to: "2026-11-25" }, [
      { date: "2026-11-23", amount: 100 },
      { date: "2026-11-23", amount: 50 },
      { date: "2026-11-25", amount: 70 }
    ]);
    assert.deepEqual(s, [
      { date: "2026-11-23", total: 150 },
      { date: "2026-11-24", total: 0 },
      { date: "2026-11-25", total: 70 }
    ]);
  });
});

describe("para mirar hoy", () => {
  const summary = ownerSummary(week, 0, 7);
  const base = { summary, previous: null, overdueCustomers: { count: 0, total: 0 }, productsWithoutCost: 0, carcassLossPct: null, carcassLossPctBefore: null, daysBelowMinimum: 0, daysWithSales: 7 };

  it("primero lo grave, máximo 3", () => {
    const losing = ownerSummary(week, 40000000, 7);
    const alerts = ownerAlerts({ ...base, summary: losing, overdueCustomers: { count: 3, total: 412000 }, productsWithoutCost: 2, carcassLossPct: 26, carcassLossPctBefore: 21, daysBelowMinimum: 5 }, money);
    assert.equal(alerts.length, 3);
    assert.equal(alerts[0].key, "net");
    assert.equal(alerts[1].text, "3 clientes pasaron su plazo y te deben $412000.");
    assert.equal(alerts[2].key, "nocost");
  });

  it("avisa proveedores vencidos y costos que subieron, y lleva a la pestaña de Reportes", () => {
    const alerts = ownerAlerts({ ...base, supplierOverdue: { count: 2, total: 350000 }, costRises: 4, productsWithoutCost: 1 }, money);
    assert.deepEqual(alerts.map((a) => [a.key, a.action?.tab]), [["suppliers", "control"], ["costrise", "precios"], ["nocost", undefined]]);
    assert.equal(alerts[0].text, "2 proveedores tienen $350000 vencidos de pagar.");
    assert.equal(alerts[1].text, "A 4 productos les subió el costo y el precio quedó igual: te dejan menos.");
  });

  it("avisa cuando la merma del desposte bajó", () => {
    const alerts = ownerAlerts({ ...base, carcassLossPct: 20.8, carcassLossPctBefore: 24 }, money);
    assert.deepEqual(alerts.map((a) => [a.key, a.tone]), [["carcass", "good"]]);
    assert.equal(alerts[0].text, "La merma del desposte bajó a 20,8% (venía en 24%).");
  });

  it("sin nada para avisar y mejor que antes, lo dice", () => {
    const worse = ownerSummary(week, 1800000, 7);
    assert.deepEqual(ownerAlerts({ ...base, previous: worse }, money).map((a) => a.key), ["ok"]);
    assert.deepEqual(ownerAlerts(base, money), []);
  });
});
