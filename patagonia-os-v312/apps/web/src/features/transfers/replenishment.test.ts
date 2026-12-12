import { test } from "node:test";
import assert from "node:assert/strict";
import { pickingList, planReplenishment, replenishmentPlan, type ReplenishmentRow } from "./replenishment";

const CD = "cd";
const r = (branchId: string, productId: string, o: Partial<ReplenishmentRow> = {}): ReplenishmentRow => ({ branchId, productId, stock: 0, minStock: 0, soldQty: 0, soldLast7: 0, incoming: 0, ...o });
const units = new Map<string, "kg" | "unit" | "box">([["leche", "unit"], ["asado", "kg"], ["yerba", "unit"]]);

test("con stock de sobra en el centro, cada local recibe lo que le falta (descontando lo que ya va en camino)", () => {
  const { lines, shortages } = planReplenishment(
    [r(CD, "leche", { stock: 100 }), r("a", "leche", { stock: 3, minStock: 10, incoming: 4 }), r("b", "leche", { soldQty: 28, soldLast7: 7, stock: 1 })],
    CD, units, { salesDays: 28, coverDays: 7 }
  );
  assert.deepEqual(lines.map((l) => [l.branchId, l.quantity]), [["a", 3], ["b", 6]]);
  assert.equal(shortages.length, 0);
});

test("si no alcanza, reparte en proporción a lo que le falta a cada uno y avisa", () => {
  const { lines, shortages } = planReplenishment(
    [r(CD, "yerba", { stock: 6 }), r("a", "yerba", { minStock: 10 }), r("b", "yerba", { minStock: 5 })],
    CD, units, { salesDays: 28, coverDays: 7 }
  );
  assert.deepEqual(lines.map((l) => [l.branchId, l.quantity]), [["a", 4], ["b", 2]]);
  assert.deepEqual(shortages, [{ productId: "yerba", need: 15, available: 6 }]);
});

test("sin stock en el centro no manda nada, pero lo avisa", () => {
  const { lines, shortages } = planReplenishment([r("a", "leche", { minStock: 5 })], CD, units, { salesDays: 28, coverDays: 7 });
  assert.equal(lines.length, 0);
  assert.deepEqual(shortages, [{ productId: "leche", need: 5, available: 0 }]);
});

test("los de kilo van a medio kilo", () => {
  const { lines } = planReplenishment([r(CD, "asado", { stock: 50 }), r("a", "asado", { minStock: 2.2 })], CD, units, { salesDays: 28, coverDays: 7 });
  assert.equal(lines[0].quantity, 2.5);
});

test("agrupa por local y arma la lista para juntar", () => {
  const plan = replenishmentPlan([
    { branchId: "a", productId: "leche", need: 3, quantity: 3 },
    { branchId: "b", productId: "leche", need: 6, quantity: 6 },
    { branchId: "a", productId: "yerba", need: 1, quantity: 0 }
  ]);
  assert.deepEqual(plan, [{ branch_id: "a", items: [{ product_id: "leche", quantity: 3 }] }, { branch_id: "b", items: [{ product_id: "leche", quantity: 6 }] }]);
  const pick = pickingList([
    { toBranchId: "a", items: [{ productId: "leche", sent: 3, requested: null }] },
    { toBranchId: "b", items: [{ productId: "leche", sent: null, requested: 6 }, { productId: "yerba", sent: 0, requested: 2 }] }
  ]);
  assert.deepEqual(pick, [{ productId: "leche", total: 9, byBranch: [{ branchId: "a", quantity: 3 }, { branchId: "b", quantity: 6 }] }]);
});
