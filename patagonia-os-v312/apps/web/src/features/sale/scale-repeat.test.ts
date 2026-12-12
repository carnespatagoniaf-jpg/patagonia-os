import test from "node:test";
import assert from "node:assert/strict";
import { DOUBLE_READ_MS, sameLabelNeedsQuestion } from "./scale-repeat";

test("etiqueta repetida: solo pregunta si entra dos veces casi al mismo tiempo", () => {
  assert.equal(sameLabelNeedsQuestion(undefined, 10_000), false, "primera vez: entra directo");
  assert.equal(sameLabelNeedsQuestion(10_000, 10_300), true, "doble lectura del lector: pregunta");
  assert.equal(sameLabelNeedsQuestion(10_000, 10_000 + DOUBLE_READ_MS), false, "otra bandeja igual un rato después: suma sin preguntar");
  assert.equal(sameLabelNeedsQuestion(10_000, 60_000), false);
});
