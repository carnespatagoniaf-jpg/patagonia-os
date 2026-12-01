import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { recPrefillFromCharge } from "./rec-from-charge";

const charge = { customerId: "c1", customerName: "Carnicería Juan", date: "2026-12-01", detail: "Venta" };

describe("Remito cárnico desde una venta de Clientes", () => {
  it("un renglón por producto, kilos o unidades según el producto", () => {
    const p = recPrefillFromCharge(charge, [
      { productId: "asado", name: "Asado", quantity: 12.5, unit: "kg" },
      { productId: "media", name: "Media res", quantity: 2, unit: "unit" }
    ]);
    assert.ok(p);
    assert.equal(p.customerId, "c1");
    assert.equal(p.receptorName, "Carnicería Juan");
    assert.equal(p.notes, "Venta del 01/12/2026 · Venta");
    assert.deepEqual(p.items, [
      { productId: "asado", productName: "Asado", tropa: "", kilos: "12.5", unidades: "" },
      { productId: "media", productName: "Media res", tropa: "", kilos: "", unidades: "2" }
    ]);
  });
  it("el mismo producto en dos renglones se suma", () => {
    const p = recPrefillFromCharge(charge, [
      { productId: "asado", name: "Asado", quantity: 1.2, unit: "kg" },
      { productId: "asado", name: "Asado", quantity: 0.3, unit: "kg" }
    ]);
    assert.equal(p?.items.length, 1);
    assert.equal(p?.items[0].kilos, "1.5");
  });
  it("sin productos (venta cargada solo con monto) no arma nada", () => {
    assert.equal(recPrefillFromCharge(charge, []), null);
    assert.equal(recPrefillFromCharge(charge, [{ name: "x", quantity: 0 }]), null);
  });
});
