import { test } from "node:test";
import assert from "node:assert/strict";
import { chargeTerminalFor, pointPhase, pointPhaseText, pointReference } from "./point";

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

// QR de Mercado Pago (286)
const term = (over: Partial<{ id: string; active: boolean; branchId: string; registerNo: number; accountId: string; provider: "mp_point" | "mp_qr" }>) => ({
  id: "t", active: true, branchId: "b1", registerNo: 1, accountId: "mp", provider: "mp_qr" as const, ...over
});

test("el QR se usa con la cuenta del QR de esta caja", () => {
  const list = [term({ id: "qr" })];
  assert.equal(chargeTerminalFor(list, "b1", 1, "mp", false)?.id, "qr");
  assert.equal(chargeTerminalFor(list, "b1", 1, "efectivo", false), null);
  assert.equal(chargeTerminalFor(list, "b2", 1, "mp", false), null);
  assert.equal(chargeTerminalFor(list, "b1", 2, "mp", false), null);
  assert.equal(chargeTerminalFor([term({ active: false })], "b1", 1, "mp", false), null);
});

test("el posnet solo con Supermercado, y gana si comparte la cuenta", () => {
  const list = [term({ id: "qr" }), term({ id: "point", provider: "mp_point" })];
  assert.equal(chargeTerminalFor(list, "b1", 1, "mp", true)?.id, "point");
  assert.equal(chargeTerminalFor(list, "b1", 1, "mp", false)?.id, "qr");
});

test("textos y referencia del QR", () => {
  assert.match(pointPhaseText("esperando", null, "qr"), /escanee el QR/);
  assert.match(pointPhaseText("cancelado", null, "qr"), /venció/);
  assert.equal(pointReference({ paymentId: "PAY7", qrData: "000201" }), "MP QR · pago PAY7");
  assert.equal(pointReference({ orderId: "ORD1" }, "qr"), "MP QR · orden ORD1");
});
