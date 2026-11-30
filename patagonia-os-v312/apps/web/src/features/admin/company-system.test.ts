import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { systemFeatureSteps, systemOfFeatures } from "./company-system";

describe("Sistema de la empresa (panel de plataforma)", () => {
  it("lee el sistema de las marcas", () => {
    assert.equal(systemOfFeatures([]), "comercial");
    assert.equal(systemOfFeatures(["frigorifico"]), "comercial");
    assert.equal(systemOfFeatures(["reparto"]), "reparto");
    assert.equal(systemOfFeatures(["reparto", "sistema_frigorifico"]), "frigorifico");
  });

  it("pasar a Frigorífico prende las dos marcas y apaga Reparto", () => {
    assert.deepEqual(systemFeatureSteps(["reparto", "gastos"], "frigorifico"), [
      { feature: "reparto", enabled: false },
      { feature: "sistema_frigorifico", enabled: true },
      { feature: "frigorifico", enabled: true }
    ]);
    assert.deepEqual(systemFeatureSteps(["frigorifico"], "frigorifico"), [{ feature: "sistema_frigorifico", enabled: true }]);
  });

  it("volver a Comercial deja la pantalla Frigorífico", () => {
    assert.deepEqual(systemFeatureSteps(["sistema_frigorifico", "frigorifico"], "comercial"), [{ feature: "sistema_frigorifico", enabled: false }]);
  });

  it("pasar a Reparto apaga Frigorífico como sistema", () => {
    assert.deepEqual(systemFeatureSteps(["sistema_frigorifico", "frigorifico"], "reparto"), [
      { feature: "reparto", enabled: true },
      { feature: "sistema_frigorifico", enabled: false }
    ]);
  });

  it("si ya está, no manda nada", () => {
    assert.deepEqual(systemFeatureSteps(["sistema_frigorifico", "frigorifico"], "frigorifico"), []);
    assert.deepEqual(systemFeatureSteps([], "comercial"), []);
  });
});
