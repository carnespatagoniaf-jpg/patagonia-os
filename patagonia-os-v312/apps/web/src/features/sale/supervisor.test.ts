import { test } from "node:test";
import assert from "node:assert/strict";
import { discountNeedsPin, hasAnyRule, manualDiscountPct, NO_SUPERVISOR_RULES, supervisorPinError } from "./supervisor";

const rules10 = { ...NO_SUPERVISOR_RULES, discountPct: 10 };

test("sin regla de descuento nunca pide clave", () => {
  assert.equal(discountNeedsPin(NO_SUPERVISOR_RULES, 1000, 900), false);
});

test("pide clave desde el % configurado (inclusive)", () => {
  assert.equal(discountNeedsPin(rules10, 1000, 99), false);
  assert.equal(discountNeedsPin(rules10, 1000, 100), true);
  assert.equal(discountNeedsPin(rules10, 1000, 250), true);
});

test("con 0 % cualquier descuento a mano pide clave, pero sin descuento no", () => {
  const r = { ...NO_SUPERVISOR_RULES, discountPct: 0 };
  assert.equal(discountNeedsPin(r, 1000, 0), false);
  assert.equal(discountNeedsPin(r, 1000, 1), true);
});

test("lo ya autorizado no se vuelve a pedir; si lo agrandan, sí", () => {
  assert.equal(discountNeedsPin(rules10, 1000, 200, 200), false);
  assert.equal(discountNeedsPin(rules10, 1000, 150, 200), false);
  assert.equal(discountNeedsPin(rules10, 1000, 300, 200), true);
});

test("porcentaje del descuento", () => {
  assert.equal(manualDiscountPct(0, 100), 0);
  assert.equal(manualDiscountPct(2000, 500), 25);
});

test("mensajes de la clave", () => {
  assert.equal(supervisorPinError({ ok: true }), null);
  assert.match(supervisorPinError({ ok: false, locked: true }) ?? "", /bloqueada/);
  assert.match(supervisorPinError({ ok: false, reason: "sin_clave" }) ?? "", /PIN para anular/);
  assert.equal(supervisorPinError({ ok: false }), "Clave incorrecta.");
});

test("hasAnyRule", () => {
  assert.equal(hasAnyRule(NO_SUPERVISOR_RULES), false);
  assert.equal(hasAnyRule({ ...NO_SUPERVISOR_RULES, strictBlindClose: true }), true);
});
