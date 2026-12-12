import { test } from "node:test";
import assert from "node:assert/strict";
import { daysLabel, daysUntil, lotDraftError, lotStatus, wasteByCategory } from "./expiry-lots";

test("días hasta el vencimiento, también cruzando meses y años", () => {
  assert.equal(daysUntil("2026-12-01", "2026-12-01"), 0);
  assert.equal(daysUntil("2026-12-03", "2026-12-01"), 2);
  assert.equal(daysUntil("2026-11-30", "2026-12-01"), -1);
  assert.equal(daysUntil("2027-01-02", "2026-12-31"), 2);
});

test("estado del lote", () => {
  assert.equal(lotStatus("2026-11-29", "2026-12-01"), "vencido");
  assert.equal(lotStatus("2026-12-01", "2026-12-01"), "hoy");
  assert.equal(lotStatus("2026-12-08", "2026-12-01"), "pronto");
  assert.equal(lotStatus("2026-12-09", "2026-12-01"), "ok");
});

test("textos de los días", () => {
  assert.equal(daysLabel(-3), "venció hace 3 días");
  assert.equal(daysLabel(-1), "venció ayer");
  assert.equal(daysLabel(0), "vence hoy");
  assert.equal(daysLabel(1), "vence mañana");
  assert.equal(daysLabel(5), "en 5 días");
});

test("validación del renglón a cargar", () => {
  const today = "2026-12-01";
  assert.equal(lotDraftError({ productId: "", expiresOn: "2026-12-10", quantity: 1 }, today), "Elegí el producto.");
  assert.equal(lotDraftError({ productId: "p", expiresOn: "", quantity: 1 }, today), "Poné la fecha de vencimiento.");
  assert.equal(lotDraftError({ productId: "p", expiresOn: "2026-12-10", quantity: 0 }, today), "Poné la cantidad.");
  assert.match(lotDraftError({ productId: "p", expiresOn: "2026-09-01", quantity: 1 }, today) ?? "", /más de un mes/);
  assert.match(lotDraftError({ productId: "p", expiresOn: "2040-01-01", quantity: 1 }, today) ?? "", /10 años/);
  assert.equal(lotDraftError({ productId: "p", expiresOn: "2026-12-10", quantity: 2.5 }, today), null);
});

test("merma agrupada por rubro, de mayor a menor", () => {
  const g = wasteByCategory([
    { category: "Lácteos", reason: "vencido", items: 2, quantity: 6, cost: 3000 },
    { category: "Almacén", reason: "roto", items: 1, quantity: 1, cost: 500 },
    { category: "Lácteos", reason: "mal_estado", items: 1, quantity: 2, cost: 4000 }
  ]);
  assert.deepEqual(g.map((x) => [x.category, x.cost, x.items]), [["Lácteos", 7000, 3], ["Almacén", 500, 1]]);
  assert.deepEqual(g[0].reasons.map((r) => r.reason), ["mal_estado", "vencido"]);
});
