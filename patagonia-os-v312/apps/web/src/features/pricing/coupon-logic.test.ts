import { test } from "node:test";
import assert from "node:assert/strict";
import { campaignFormError, couponDiscount, couponLabel, normalizeCode, type CampaignForm } from "./coupon-logic";

const pct = { kind: "pct" as const, value: 10, maxDiscount: 1500, minPurchase: 5000 };
const fijo = { kind: "monto" as const, value: 500, maxDiscount: null, minPurchase: 0 };

test("porcentaje con tope y compra mínima (igual que coupon_discount en la base)", () => {
  assert.equal(couponDiscount(pct, 4999), 0);
  assert.equal(couponDiscount(pct, 10000), 1000);
  assert.equal(couponDiscount(pct, 50000), 1500);
  assert.equal(couponDiscount({ ...pct, maxDiscount: null }, 50000), 5000);
  assert.equal(couponDiscount(pct, 12345), 1235);
});

test("monto fijo: nunca más que el total", () => {
  assert.equal(couponDiscount(fijo, 5000), 500);
  assert.equal(couponDiscount(fijo, 300), 300);
  assert.equal(couponDiscount(fijo, 0), 0);
});

test("texto del cupón", () => {
  assert.equal(couponLabel(pct), "10% off (hasta $1.500) en compras desde $5.000");
  assert.equal(couponLabel(fijo), "$500 off");
});

test("código en mayúsculas sin espacios", () => {
  assert.equal(normalizeCode(" verano 10 "), "VERANO10");
});

const form = (o: Partial<CampaignForm> = {}): CampaignForm => ({ name: "Verano", kind: "pct", value: 10, maxDiscount: null, minPurchase: 0, startsOn: "", endsOn: "", singleUse: false, code: "VERANO10", count: 50, maxUses: null, ...o });

test("validación de la campaña", () => {
  const today = "2026-12-01";
  assert.equal(campaignFormError(form(), today), null);
  assert.match(campaignFormError(form({ name: " " }), today) ?? "", /nombre/);
  assert.match(campaignFormError(form({ value: 120 }), today) ?? "", /hasta 100/);
  assert.match(campaignFormError(form({ code: "AB" }), today) ?? "", /4 a 24/);
  assert.match(campaignFormError(form({ endsOn: "2026-11-30" }), today) ?? "", /ya pasó/);
  assert.match(campaignFormError(form({ startsOn: "2026-12-10", endsOn: "2026-12-05" }), today) ?? "", /antes que/);
  assert.equal(campaignFormError(form({ singleUse: true, code: "", count: 100 }), today), null);
  assert.match(campaignFormError(form({ singleUse: true, count: 0 }), today) ?? "", /1 a 5.000/);
});
