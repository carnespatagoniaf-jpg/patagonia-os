import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { repartoHomeSummary } from "./reparto-home";

describe("Inicio del Sistema de Reparto", () => {
  it("suma los camiones (sin los que no se pudieron leer) y separa lo que quedó a cuenta", () => {
    const s = repartoHomeSummary(
      [{ sales: { count: 3, total: 120000, paid: 70000 } }, null, { sales: { count: 1, total: 30000, paid: 30000 } }],
      []
    );
    assert.equal(s.sold, 150000);
    assert.equal(s.paid, 100000);
    assert.equal(s.onAccount, 50000);
  });

  it("lo que te deben ignora saldos a favor y ordena de mayor a menor", () => {
    const s = repartoHomeSummary([], [
      { id: "a", name: "A", balance: 1000 },
      { id: "b", name: "B", balance: -5000 },
      { id: "c", name: "C", balance: 90000 },
      { id: "d", name: "D", balance: 0.2 }
    ], 1);
    assert.equal(s.owed, 91000);
    assert.equal(s.debtorCount, 2);
    assert.deepEqual(s.topDebtors.map((d) => d.id), ["c"]);
  });
});
