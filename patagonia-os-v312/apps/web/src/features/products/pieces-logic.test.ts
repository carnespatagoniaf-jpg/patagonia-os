import assert from "node:assert/strict";
import { test } from "node:test";
import { pieceYield, realCostPerKg, summarizePieces, type FiambrePiece } from "./pieces-logic";

const piece = (p: Partial<FiambrePiece>): FiambrePiece => ({
  id: "x", branchId: "b", productId: "queso", initialKg: 4.2, unitCost: 15000, openedAt: "2026-11-20T12:00:00Z",
  status: "terminada", wasteKg: 0.3, closedAt: "2026-11-25T12:00:00Z", notes: null, ...p
});

test("rendimiento de una pieza y costo real del kilo vendible", () => {
  assert.equal(Math.round(pieceYield(piece({}))! * 10000), 9286); // 3,9 / 4,2
  assert.equal(pieceYield(piece({ status: "abierta", wasteKg: null })), null);
  assert.equal(realCostPerKg(15000, 0.9), 16667);
  assert.equal(realCostPerKg(15000, null), null);
});

test("por producto: promedio ponderado por kilos, sin las anuladas, con el costo de la última", () => {
  const s = summarizePieces([
    piece({ id: "a", initialKg: 4, wasteKg: 0.4, unitCost: 14000, closedAt: "2026-11-10T12:00:00Z" }),
    piece({ id: "b", initialKg: 6, wasteKg: 0.6, unitCost: 15000, closedAt: "2026-11-25T12:00:00Z" }),
    piece({ id: "c", status: "abierta", wasteKg: null, closedAt: null }),
    piece({ id: "d", status: "anulada", wasteKg: null }),
    piece({ id: "e", productId: "jamon", initialKg: 8, wasteKg: 0.4 })
  ]);
  const queso = s.find((r) => r.productId === "queso")!;
  assert.equal(queso.finished, 2);
  assert.equal(queso.open, 1);
  assert.equal(queso.initialKg, 10);
  assert.equal(queso.wasteKg, 1);
  assert.equal(queso.yieldRatio, 0.9);
  assert.equal(queso.lastCost, 15000);
  assert.equal(queso.realCostPerKg, 16667);
  // El que menos rinde, primero.
  assert.deepEqual(s.map((r) => r.productId), ["queso", "jamon"]);
});
