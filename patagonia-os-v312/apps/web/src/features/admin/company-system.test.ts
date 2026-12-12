import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SYSTEM_PLAN, systemFeatureSteps, systemOfFeatures } from "./company-system";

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

describe("Sistema Envasado (249)", () => {
  it("se lee de 'sistema_envasado' y Frigorífico le gana", () => {
    assert.equal(systemOfFeatures(["sistema_envasado"]), "envasado");
    assert.equal(systemOfFeatures(["sistema_envasado", "sistema_frigorifico"]), "frigorifico");
  });

  it("pasar a Envasado apaga los otros sistemas y va con el plan Planta", () => {
    assert.deepEqual(systemFeatureSteps(["reparto"], "envasado"), [
      { feature: "reparto", enabled: false },
      { feature: "sistema_envasado", enabled: true }
    ]);
    assert.deepEqual(systemFeatureSteps(["sistema_envasado"], "comercial"), [{ feature: "sistema_envasado", enabled: false }]);
    assert.equal(SYSTEM_PLAN.envasado, "planta");
    assert.equal(SYSTEM_PLAN.frigorifico, undefined);
  });
});

describe("Sistema Fiambrería (250)", () => {
  it("se lee de 'sistema_fiambreria' y pasar a Fiambrería apaga los otros", () => {
    assert.equal(systemOfFeatures(["sistema_fiambreria"]), "fiambreria");
    assert.deepEqual(systemFeatureSteps(["sistema_envasado"], "fiambreria"), [
      { feature: "sistema_envasado", enabled: false },
      { feature: "sistema_fiambreria", enabled: true }
    ]);
    assert.equal(SYSTEM_PLAN.fiambreria, undefined);
  });
});

describe("Sistema Supermercado (252)", () => {
  it("se lee de 'sistema_supermercado' y pasar al súper apaga los otros", () => {
    assert.equal(systemOfFeatures(["sistema_supermercado"]), "supermercado");
    assert.deepEqual(systemFeatureSteps(["sistema_fiambreria"], "supermercado"), [
      { feature: "sistema_fiambreria", enabled: false },
      { feature: "sistema_supermercado", enabled: true }
    ]);
  });
});
