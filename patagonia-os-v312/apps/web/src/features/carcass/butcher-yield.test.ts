import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { butcherYields } from "./butcher-yield";

describe("rinde por carnicero", () => {
  const rows = [
    { employeeId: "a", name: "Juan", animalType: "media_res", batches: 3, totalKg: 360, cutsKg: 352, usableKg: 252 },
    { employeeId: "b", name: "Pedro", animalType: "media_res", batches: 2, totalKg: 240, cutsKg: 228, usableKg: 175.2 },
    { employeeId: null, name: null, animalType: "media_res", batches: 1, totalKg: 120, cutsKg: 120, usableKg: 90 },
    { employeeId: "a", name: "Juan", animalType: "cerdo", batches: 1, totalKg: 100, cutsKg: 98, usableKg: 80 }
  ];

  it("filtra por animal, ordena de mejor a peor y deja al final los sin cargar", () => {
    const list = butcherYields(rows, (t) => t === "media_res");
    assert.deepEqual(list.map((y) => y.name), ["Pedro", "Juan", "Sin cargar quién"]);
    assert.equal(list[0].usablePct, 73);
    assert.equal(list[0].lossPct, 5);
    assert.equal(list[1].usablePct, 70);
  });

  it("otro animal y vacío", () => {
    assert.equal(butcherYields(rows, (t) => t === "cerdo").length, 1);
    assert.deepEqual(butcherYields(rows, (t) => t === "pollo"), []);
  });
});
