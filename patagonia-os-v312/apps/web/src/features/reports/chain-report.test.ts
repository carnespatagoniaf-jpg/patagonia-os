import assert from "node:assert/strict";
import { test } from "node:test";
import { branchShares, mapChainReport, runningOut } from "./chain-report";

test("lee el reporte de la base y calcula participación y margen", () => {
  const r = mapChainReport({
    days: 1,
    branches: [
      { branch_id: "a", name: "Norte", sales: 2500, tickets: 1, avg_ticket: 2500, returns: 0, cost: 2000, margin: 500 },
      { branch_id: "b", name: "Centro", sales: 7500, tickets: 3, avg_ticket: 2500, returns: 0, cost: 5000, margin: 2500 }
    ],
    products: [
      { product_id: "p", code: "1", name: "Leche", unit: "unit", sold: 4, amount: 6000, stock: 16, days_of_stock: 4, last_sale: "2026-12-01T12:00:00Z" },
      { product_id: "q", code: "2", name: "Yerba", unit: "unit", sold: 1, amount: 5000, stock: 30, days_of_stock: 30, last_sale: null }
    ],
    stale: [{ product_id: "z", code: "3", name: "Aceite", unit: "unit", stock: 10, value: 20000, last_sale: null }]
  });
  const shares = branchShares(r.branches);
  assert.deepEqual(shares.map((b) => [b.name, b.share, Math.round(b.marginPct * 10) / 10]), [["Centro", 75, 33.3], ["Norte", 25, 20]]);
  assert.deepEqual(runningOut(r.products).map((p) => p.name), ["Leche"]);
  assert.equal(r.stale[0].value, 20000);
});
