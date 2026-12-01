import { test } from "node:test";
import assert from "node:assert/strict";
import { pointPhase, pointPhaseText, pointReference } from "./point";

test("esperando mientras la orden está creada o en el posnet", () => {
  assert.equal(pointPhase("created"), "esperando");
  assert.equal(pointPhase("at_terminal"), "esperando");
  assert.equal(pointPhase("action_required"), "esperando");
  assert.equal(pointPhase(undefined), "esperando");
});

test("aprobado solo con la orden procesada y el pago acreditado", () => {
  assert.equal(pointPhase("processed"), "aprobado");
  assert.equal(pointPhase("processed", "processed"), "aprobado");
  assert.equal(pointPhase("processed", "accredited"), "aprobado");
  assert.equal(pointPhase("processed", "rejected"), "rechazado");
});

test("cancelado, vencido, fallido", () => {
  assert.equal(pointPhase("canceled"), "cancelado");
  assert.equal(pointPhase("expired"), "cancelado");
  assert.equal(pointPhase("failed"), "rechazado");
  assert.equal(pointPhase("refunded"), "rechazado");
});

test("texto del rechazo con el motivo legible", () => {
  assert.match(pointPhaseText("rechazado", "insufficient_amount"), /insufficient amount/);
  assert.equal(pointPhaseText("esperando"), "Pasá la tarjeta en el posnet.");
});

test("referencia del pago para el cupón", () => {
  assert.equal(pointReference({ paymentId: "PAY01", authorizationCode: "123456", cardBrand: "visa", cardLast4: "4242" }), "MP Point · pago PAY01 · aut. 123456 · visa ****4242");
  assert.equal(pointReference({ orderId: "ORD9" }), "MP Point · orden ORD9");
});
