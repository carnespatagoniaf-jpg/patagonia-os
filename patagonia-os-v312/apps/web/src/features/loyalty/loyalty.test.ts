import assert from "node:assert/strict";
import { test } from "node:test";
import { customerMatches, maxRedeem, pointsEarned, redeemValue, type LoyaltySettings } from "./loyalty";

const s: LoyaltySettings = { active: true, pesosPerPoint: 1000, pointValue: 10, minRedeem: 5 };

test("puntos que suma una venta", () => {
  assert.equal(pointsEarned(6000, s), 6);
  assert.equal(pointsEarned(9940, s), 9);
  assert.equal(pointsEarned(999, s), 0);
  assert.equal(pointsEarned(6000, { ...s, active: false }), 0);
});

test("lo más que se canjea: lo que tiene, sin pasarse del ticket y desde el mínimo", () => {
  assert.equal(maxRedeem(120, 10000, s), 120);
  assert.equal(maxRedeem(120, 500, s), 50); // el ticket es de $500: hasta 50 puntos
  assert.equal(maxRedeem(4, 10000, s), 0); // menos del mínimo
  assert.equal(redeemValue(50, s), 500);
});

test("encontrar al cliente por número, DNI, CUIT o teléfono", () => {
  const c = { id: "1", name: "Marta", number: 42, taxId: "27-23456789-4", phone: "11 4567-8901" };
  assert.ok(customerMatches(c, "42"));
  assert.ok(customerMatches(c, "0042"));
  assert.ok(!customerMatches(c, "43"));
  assert.ok(customerMatches(c, "23456789")); // DNI dentro del CUIT
  assert.ok(customerMatches(c, "27234567894"));
  assert.ok(customerMatches(c, "1145678901"));
  assert.ok(customerMatches(c, "45678901")); // teléfono sin la característica
  assert.ok(!customerMatches(c, ""));
  assert.ok(customerMatches({ ...c, taxId: "23456789" }, "23.456.789")); // DNI cargado solo
});
