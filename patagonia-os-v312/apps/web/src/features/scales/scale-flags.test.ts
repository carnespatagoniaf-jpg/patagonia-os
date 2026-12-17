import { test } from "node:test";
import assert from "node:assert/strict";
import { auraPrefix22, hasScaleFlag, SCALE_FLAG, setScaleFeatures } from "./scale-flags";

test("los ajustes de balanza salen de companies.features", () => {
  assert.equal(hasScaleFlag(SCALE_FLAG.reportWeight, ["etiquetas_caja", "balanza_report_peso"]), true);
  assert.equal(hasScaleFlag(SCALE_FLAG.reportPesos, ["balanza_report_peso"]), false);
  assert.equal(hasScaleFlag(SCALE_FLAG.systelPilot, null), false);
});

test("Aura con inicio 22: solo en la sucursal anotada", () => {
  const features = ["balanza_aura_22@b92aa128-3062-43ea-91f0-97f99469a173"];
  assert.equal(auraPrefix22("b92aa128-3062-43ea-91f0-97f99469a173", features), true);
  assert.equal(auraPrefix22("otra-sucursal", features), false);
  assert.equal(auraPrefix22(null, features), false);
});

test("lo que no es pantalla usa los ajustes de la sesión abierta", () => {
  setScaleFeatures(["balanza_rpx_escuchar", "balanza_aura_22@local-1"]);
  assert.equal(hasScaleFlag(SCALE_FLAG.rpxListen), true);
  assert.equal(auraPrefix22("local-1"), true);
  setScaleFeatures(null);
  assert.equal(hasScaleFlag(SCALE_FLAG.rpxListen), false);
  assert.equal(auraPrefix22("local-1"), false);
});
