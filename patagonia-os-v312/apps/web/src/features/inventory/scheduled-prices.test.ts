import { test } from "node:test";
import assert from "node:assert/strict";
import { batchStatusText, defaultBatchName, fmtDay, scheduleDateError } from "./scheduled-prices";

test("la fecha: hoy o después, hasta un año", () => {
  const today = "2026-12-01";
  assert.match(scheduleDateError("", today) ?? "", /Elegí el día/);
  assert.match(scheduleDateError("2026-11-30", today) ?? "", /hoy o más adelante/);
  assert.equal(scheduleDateError("2026-12-01", today), null);
  assert.equal(scheduleDateError("2027-12-01", today), null);
  assert.match(scheduleDateError("2027-12-02", today) ?? "", /más de un año/);
});

test("estado de cada cambio programado", () => {
  const today = "2026-12-01";
  assert.equal(batchStatusText({ status: "pendiente", applyOn: "2026-12-08", appliedCount: null }, today), "Se aplica el 08/12/2026 a las 00:00");
  assert.equal(batchStatusText({ status: "pendiente", applyOn: "2026-12-01", appliedCount: null }, today), "Se aplica en unos minutos");
  assert.equal(batchStatusText({ status: "aplicado", applyOn: "2026-12-01", appliedCount: 40 }, today), "Aplicado (40 cambiaron)");
  assert.equal(batchStatusText({ status: "cancelado", applyOn: "2026-12-01", appliedCount: null }, today), "Cancelado");
});

test("nombre por defecto y formato de día", () => {
  assert.equal(fmtDay("2026-12-08"), "08/12/2026");
  assert.equal(defaultBatchName('"Almacén"', "Subir 8%", "2026-12-08"), 'Subir 8% "Almacén" desde el 08/12/2026');
  assert.equal(defaultBatchName("", "Subir 8%", "2026-12-08"), "Subir 8% desde el 08/12/2026");
});
