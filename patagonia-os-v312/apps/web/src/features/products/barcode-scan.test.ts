import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBarcodesCell } from "../import/import-parse";
import { barcodeMap, barcodeProblem, findByBarcode, splitQuantityPrefix, validGtin } from "./barcode-scan";

test("dígito verificador de EAN-13, EAN-8, UPC y DUN-14", () => {
  assert.ok(validGtin("7790080000016"));
  assert.ok(!validGtin("7790080000012"));
  assert.ok(validGtin("96385074")); // EAN-8
  assert.ok(validGtin("036000291452")); // UPC-A
  assert.ok(validGtin("17790080000013")); // DUN-14
  assert.ok(!validGtin("12345"));
});

test("qué se puede guardar como código", () => {
  assert.equal(barcodeProblem("7790080000016"), null);
  assert.match(barcodeProblem("12ab") ?? "", /6 a 14 números/);
  assert.match(barcodeProblem("7790080000012") ?? "", /último número/);
  assert.equal(barcodeProblem("123456"), null); // código propio corto, sin verificador
});

test("multiplicador adelante: 12*, 12x, 12 x", () => {
  assert.deepEqual(splitQuantityPrefix("12*7790080000016"), { times: 12, code: "7790080000016" });
  assert.deepEqual(splitQuantityPrefix("3x7790080000016"), { times: 3, code: "7790080000016" });
  assert.deepEqual(splitQuantityPrefix("3 X 1001"), { times: 3, code: "1001" });
  assert.deepEqual(splitQuantityPrefix("7790080000016"), { times: 1, code: "7790080000016" });
  assert.deepEqual(splitQuantityPrefix("0*1001"), { times: 1, code: "0*1001" });
});

test("un código de barras es su producto, con las unidades del código (caja de 12) por el multiplicador", () => {
  const map = barcodeMap([
    { barcode: "7790080000016", productId: "leche", units: 1 },
    { barcode: "17790080000013", productId: "leche", units: 12 }
  ]);
  assert.deepEqual(findByBarcode("7790080000016", map), { productId: "leche", quantity: 1 });
  assert.deepEqual(findByBarcode("17790080000013", map, 2), { productId: "leche", quantity: 24 });
  assert.equal(findByBarcode("7790000000000", map), null);
});

test("Importar: uno o varios códigos por celda, también el número que guarda Excel", () => {
  assert.deepEqual(parseBarcodesCell("7790080000016, 17790080000013"), { valid: ["7790080000016", "17790080000013"], invalid: [] });
  assert.deepEqual(parseBarcodesCell(7790080000016), { valid: ["7790080000016"], invalid: [] });
  assert.deepEqual(parseBarcodesCell("7790080000016/abc"), { valid: ["7790080000016"], invalid: ["abc"] });
  assert.deepEqual(parseBarcodesCell(""), { valid: [], invalid: [] });
});
