import assert from "node:assert/strict";
import { test } from "node:test";
import { remitoHeaderLines, remitoMatches, remitoRef, remitoXError } from "./remito-x";

test("remito X: encabezado con referencia y cliente", () => {
  assert.equal(remitoRef("a1b2c3d4-0000-4000-8000-000000000000"), "A1B2C3D4");
  assert.equal(remitoRef(null), null);
  assert.deepEqual(remitoHeaderLines({ number: 123, ref: "A1B2C3D4", customerName: " Almacén Don José ", customerDoc: "30712345678" }), [
    "REMITO X", "DOCUMENTO NO VÁLIDO COMO FACTURA", "N° 00000123", "Ref. venta A1B2C3D4", "Cliente: Almacén Don José", "CUIT: 30-71234567-8"
  ]);
  assert.deepEqual(remitoHeaderLines({ number: null, ref: null, customerName: "", customerDoc: "23.456.789" }), [
    "REMITO X", "DOCUMENTO NO VÁLIDO COMO FACTURA", "N° pendiente", "DNI: 23456789"
  ]);
});

test("remito X: el documento, si se escribe, tiene que ser DNI o CUIT", () => {
  assert.equal(remitoXError({ wanted: true, name: "", doc: "" }), null);
  assert.equal(remitoXError({ wanted: true, name: "", doc: "20-12345678-9" }), null);
  assert.match(remitoXError({ wanted: true, name: "", doc: "123" }) ?? "", /DNI/);
  assert.equal(remitoXError({ wanted: false, name: "", doc: "123" }), null);
});

test("buscar remitos por número, cliente o CUIT", () => {
  const r = { id: "1", number: 42, branchId: "b", branchName: "Centro", saleId: "s", createdAt: "", customerName: "Kiosco Ana", customerDoc: "27234567894", total: 0, discount: 0, surcharge: 0, voided: false, items: [] };
  assert.ok(remitoMatches(r, ""));
  assert.ok(remitoMatches(r, "42"));
  assert.ok(remitoMatches(r, "00000042"));
  assert.ok(!remitoMatches(r, "43"));
  assert.ok(remitoMatches(r, "kiosco"));
  assert.ok(remitoMatches(r, "23456789"));
  assert.ok(remitoMatches(r, "27-23456789-4"));
});
