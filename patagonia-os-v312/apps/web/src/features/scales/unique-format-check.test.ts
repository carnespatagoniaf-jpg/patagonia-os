import assert from "node:assert/strict";
import test from "node:test";
import { checkUniqueLabel, gramsFromPrinted } from "./unique-format-check";
import { withCheckDigit } from "./sale/label-template";

test("kilos impresos a gramos", () => {
  assert.equal(gramsFromPrinted("0,215"), 215);
  assert.equal(gramsFromPrinted("1.740"), 1740);
  assert.equal(gramsFromPrinted("2"), 2000);
  assert.equal(gramsFromPrinted("abc"), null);
});

test("prueba de etiqueta: coincide solo si el código dice lo mismo que el papel", () => {
  const code = withCheckDigit("250002200215");
  assert.equal(checkUniqueLabel(code, "22", "0,215").ok, true);
  assert.equal(checkUniqueLabel(code, "22", "2,15").ok, false);
  assert.equal(checkUniqueLabel(code, "220", "0,215").ok, false);
  assert.match(checkUniqueLabel("2002200002158", "22", "0,215").message, /no con 25/);
});
