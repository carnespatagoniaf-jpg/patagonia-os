import assert from "node:assert/strict";
import { test } from "node:test";
import { promoUsage, applyPromotions, argentinaToday, promotionApplies, promoShortLabel, type PromoLine, type Promotion } from "./promo-engine";

const promo = (p: Partial<Promotion>): Promotion => ({
  id: "p", name: "Promo", kind: "pct", n: null, m: null, pct: null, minQty: null, price: null, cap: null, accountId: null,
  productIds: [], categoryIds: [], branchIds: [], weekdays: [], startsOn: null, endsOn: null, active: true, ...p
});
const line = (key: string, productId: string, quantity: number, unitPrice: number, extra: Partial<PromoLine> = {}): PromoLine => ({
  key, productId, categoryId: null, unit: "unit", quantity, unitPrice, manualDiscount: 0, ...extra
});
const ctx = { date: "2026-12-02", isoDay: 3, branchId: "b1", accountId: null };

test("2x1: cada 2 unidades una gratis; mezclando productos salen gratis las más baratas", () => {
  const p = promo({ name: "2x1 gaseosas", kind: "nxm", n: 2, m: 1, categoryIds: ["gaseosas"] });
  const r = applyPromotions([line("a", "coca", 3, 2000, { categoryId: "gaseosas" })], [p], ctx);
  assert.deepEqual(strip(r.lines), { a: { amount: 2000, name: "2x1 gaseosas" } });
  const mixed = applyPromotions([line("a", "coca", 1, 2000, { categoryId: "gaseosas" }), line("b", "sprite", 1, 1800, { categoryId: "gaseosas" })], [p], ctx);
  assert.deepEqual(strip(mixed.lines), { b: { amount: 1800, name: "2x1 gaseosas" } });
});

test("3x2 y segunda al 50 %", () => {
  const r32 = applyPromotions([line("a", "x", 7, 1000)], [promo({ kind: "nxm", n: 3, m: 2, productIds: ["x"] })], ctx);
  assert.equal(r32.lines.a.amount, 2000); // dos grupos de 3: dos gratis
  const r2 = applyPromotions([line("a", "x", 5, 1000)], [promo({ kind: "nth_pct", n: 2, pct: 50, productIds: ["x"] })], ctx);
  assert.equal(r2.lines.a.amount, 1000); // 2 pares × 500
});

test("precio por cantidad y % de descuento", () => {
  const q = promo({ kind: "qty_price", minQty: 3, price: 1500, productIds: ["x"] });
  assert.deepEqual(applyPromotions([line("a", "x", 2, 2000)], [q], ctx).lines, {});
  assert.equal(applyPromotions([line("a", "x", 3, 2000)], [q], ctx).lines.a.amount, 1500);
  const pct = promo({ kind: "pct", pct: 10, productIds: ["x"] });
  assert.equal(applyPromotions([line("a", "x", 2, 2000)], [pct], ctx).lines.a.amount, 400);
});

test("los productos por kilo no entran en 2x1, sí en %", () => {
  const kg = [line("a", "x", 2.5, 1000, { unit: "kg" })];
  assert.deepEqual(applyPromotions(kg, [promo({ kind: "nxm", n: 2, m: 1, productIds: ["x"] })], ctx).lines, {});
  assert.equal(applyPromotions(kg, [promo({ kind: "pct", pct: 10, productIds: ["x"] })], ctx).lines.a.amount, 250);
});

test("a cada renglón le toca la mejor promo, sin pasar lo que queda después del descuento a mano", () => {
  const lines = [line("a", "x", 2, 1000, { manualDiscount: 1500 })];
  const r = applyPromotions(lines, [promo({ name: "10%", kind: "pct", pct: 10, productIds: ["x"] }), promo({ name: "2x1", kind: "nxm", n: 2, m: 1, productIds: ["x"] })], ctx);
  assert.deepEqual({ amount: r.lines.a.amount, name: r.lines.a.name }, { amount: 500, name: "2x1" });
});

test("medio de pago: % del ticket con tope, solo con esa cuenta", () => {
  const p = promo({ name: "Banco X 20%", kind: "payment_pct", pct: 20, cap: 3000, accountId: "bancox" });
  const lines = [line("a", "x", 10, 2000)];
  assert.equal(applyPromotions(lines, [p], ctx).ticket, null);
  const t = applyPromotions(lines, [p], { ...ctx, accountId: "bancox" });
  assert.deepEqual({ amount: t.ticket?.amount, name: t.ticket?.name }, { amount: 3000, name: "Banco X 20%" });
  assert.deepEqual(promoUsage(t).map((u) => u.amount), [3000]);
  assert.equal(applyPromotions([line("a", "x", 1, 2000)], [p], { ...ctx, accountId: "bancox" }).ticket?.amount, 400);
});

test("cuándo vale: activa, días, fechas y sucursales", () => {
  assert.ok(promotionApplies(promo({}), "2026-12-02", 3, "b1"));
  assert.ok(!promotionApplies(promo({ active: false }), "2026-12-02", 3, "b1"));
  assert.ok(!promotionApplies(promo({ weekdays: [1, 2] }), "2026-12-02", 3, "b1"));
  assert.ok(!promotionApplies(promo({ startsOn: "2026-12-03" }), "2026-12-02", 3, "b1"));
  assert.ok(!promotionApplies(promo({ endsOn: "2026-12-01" }), "2026-12-02", 3, "b1"));
  assert.ok(!promotionApplies(promo({ branchIds: ["b2"] }), "2026-12-02", 3, "b1"));
  // Un % sin productos es para todo; un 2x1 sin productos no aplica a nada.
  assert.ok(applyPromotions([line("a", "x", 2, 1000)], [promo({ kind: "pct", pct: 5 })], ctx).lines.a);
  assert.deepEqual(applyPromotions([line("a", "x", 2, 1000)], [promo({ kind: "nxm", n: 2, m: 1 })], ctx).lines, {});
});

test("fecha y día de Argentina, y textos del cartel", () => {
  assert.deepEqual(argentinaToday(new Date("2026-12-02T02:00:00Z")), { date: "2026-12-01", isoDay: 2 });
  const money = (n: number) => `$${n}`;
  assert.equal(promoShortLabel(promo({ kind: "nxm", n: 2, m: 1 }), money), "2x1");
  assert.equal(promoShortLabel(promo({ kind: "nth_pct", n: 2, pct: 50 }), money), "2da al 50 %");
  assert.equal(promoShortLabel(promo({ kind: "qty_price", minQty: 3, price: 1500 }), money), "Llevando 3: $1500 c/u");
});

test("la promo de un producto para el cartel: por producto, por rubro o % general; nunca la de medio de pago", async () => {
  const { promoForProduct } = await import("./promo-engine");
  const today = { date: "2026-12-02", isoDay: 3, branchId: "b1" };
  const list = [
    promo({ id: "pay", kind: "payment_pct", pct: 20, accountId: "x" }),
    promo({ id: "cat", kind: "nxm", n: 2, m: 1, categoryIds: ["gaseosas"] })
  ];
  assert.equal(promoForProduct("coca", "gaseosas", list, today)?.id, "cat");
  assert.equal(promoForProduct("leche", "lacteos", list, today), null);
});

const strip = (lines: Record<string, { amount: number; name: string; id: string }>) =>
  Object.fromEntries(Object.entries(lines).map(([k, v]) => [k, { amount: v.amount, name: v.name }]));
