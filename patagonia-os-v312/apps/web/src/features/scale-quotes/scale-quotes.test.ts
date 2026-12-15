import { test } from "node:test";
import assert from "node:assert/strict";
import { draftProblems, formatIsoDate, monthLabel, salesMonths, salesReport, emptyDraft, needsFollowUp, quoteMessage, quoteSummary, quoteTotal, photoFor, validUntil, waNumber, whatsappUrl, type Quote } from "./scale-quotes";

const item = (qty: number, unitPrice: number) => ({ model: "Kretz Report NX", description: "", qty, unitPrice });

test("el total suma las líneas y resta el descuento, sin quedar negativo", () => {
  assert.equal(quoteTotal({ items: [item(2, 850000), item(1, 120000.5)], discount: 20000 }), 1800000.5);
  assert.equal(quoteTotal({ items: [item(1, 1000)], discount: 5000 }), 0);
});

test("qué falta para mandar un presupuesto", () => {
  assert.deepEqual(draftProblems(emptyDraft()), ["Falta el nombre del cliente.", "Agregá al menos una balanza."]);
  const ok = { ...emptyDraft(), customerName: "Juan", items: [item(1, 900000)] };
  assert.deepEqual(draftProblems(ok), []);
  assert.ok(draftProblems({ ...ok, items: [item(1, 0)] }).includes("Hay una balanza sin precio."));
  assert.ok(draftProblems({ ...ok, discount: 1_000_000 }).includes("El descuento es más grande que el total."));
});

test("la validez cuenta días desde que se hizo", () => {
  assert.equal(validUntil("2026-12-14T15:00:00", 7), "21/12/2026");
  assert.equal(validUntil("2026-12-28T10:00:00", 7), "04/01/2027");
});

test("el celular pasa a formato de WhatsApp", () => {
  assert.equal(waNumber("11 7672-8221"), "5491176728221");
  assert.equal(waNumber("011 15 7672-8221"), "5491176728221");
  assert.equal(waNumber("+54 9 2944 123456"), "5492944123456");
  assert.equal(waNumber("123"), "");
  assert.ok(whatsappUrl("11 7672 8221", "hola").startsWith("https://wa.me/5491176728221?text=hola"));
});

test("el mensaje lleva número, total y validez", () => {
  const msg = quoteMessage({ number: 7, customerName: "Juan Pérez", total: 950000, validDays: 7, createdAt: "2026-12-14T12:00:00" }, "Laura Gómez");
  assert.match(msg, /^Hola Juan! Soy Laura de Patagonia System\./);
  assert.match(msg, /N\.º 0007/);
  assert.match(msg, /\$ ?950\.000/);
  assert.match(msg, /21\/12\/2026/);
});

test("foto según el modelo", () => {
  assert.equal(photoFor("Kretz Report PRO"), "/balanzas/kretz-report-pro.jpg");
  assert.equal(photoFor("kretz aura eco 2"), "/balanzas/kretz-aura-eco.jpg");
  assert.equal(photoFor("Kretz Report LT"), "/balanzas/kretz-report-lt.jpg");
  assert.equal(photoFor("Systel Cuora"), null);
});

const q = (status: Quote["status"], total: number, updatedAt = "2026-12-10T10:00:00"): Quote => ({
  ...emptyDraft(), id: status + total, number: 1, total, status, statusNote: "", soldAt: null, createdAt: updatedAt, updatedAt
});

test("resumen: vendido, abierto y cuántos se cierran", () => {
  const s = quoteSummary([q("vendido", 900000), q("perdido", 500000), q("enviado", 300000), q("aceptado", 200000), q("borrador", 1)]);
  assert.equal(s.soldAmount, 900000);
  assert.equal(s.openAmount, 500000);
  assert.equal(s.closeRate, 0.5);
  assert.equal(s.byStatus.enviado, 1);
});

test("enviado hace más de 3 días sin respuesta: hay que llamar", () => {
  const now = new Date("2026-12-14T12:00:00");
  assert.equal(needsFollowUp(q("enviado", 1, "2026-12-10T10:00:00"), now), true);
  assert.equal(needsFollowUp(q("enviado", 1, "2026-12-13T10:00:00"), now), false);
  assert.equal(needsFollowUp(q("vendido", 1, "2026-12-01T10:00:00"), now), false);
});

test("ventas del mes: total, costo, ganancia y margen; las que no tienen costo se avisan", () => {
  const sold = (id: string, total: number, soldAt: string): Quote => ({ ...q("vendido", total), id, soldAt });
  const quotes = [sold("a", 1_000_000, "2026-12-10"), sold("b", 500_000, "2026-12-02"), sold("c", 300_000, "2026-11-20"), q("enviado", 99)];
  const dic = salesReport(quotes, { a: 600_000 }, "2026-12");
  assert.equal(dic.sales.length, 2);
  assert.equal(dic.sales[0].quote.id, "a");
  assert.equal(dic.sold, 1_500_000);
  assert.equal(dic.cost, 600_000);
  assert.equal(dic.profit, 400_000);
  assert.equal(dic.margin, 0.4);
  assert.equal(dic.missingCost, 1);
  assert.equal(salesReport(quotes, {}, "").sales.length, 3);
  assert.deepEqual(salesMonths(quotes), ["2026-12", "2026-11"]);
  assert.equal(monthLabel("2026-12"), "diciembre 2026");
  assert.equal(formatIsoDate("2026-12-10"), "10/12/2026");
});
