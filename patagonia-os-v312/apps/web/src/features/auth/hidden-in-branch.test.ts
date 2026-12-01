import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { UserProfile } from "./AuthProvider";
import { canAccessPage, hiddenInBranch } from "./permissions";

const della: UserProfile = { id: "u", company_id: "c", branch_id: "local", full_name: "Marco", role: "owner", active: true, plan: "empresa", features: ["no:page:sale@planta"] };

describe("Pantalla escondida en un local solo", () => {
  it("Mostrador no aparece en la Planta", () => {
    assert.equal(hiddenInBranch(della, "sale", "planta"), true);
  });
  it("en los otros locales sigue igual", () => {
    assert.equal(hiddenInBranch(della, "sale", "local"), false);
    assert.equal(canAccessPage(della, "sale"), true);
  });
  it("las otras pantallas de la Planta siguen", () => {
    assert.equal(hiddenInBranch(della, "inventory", "planta"), false);
  });
  it("sin local elegido no esconde nada", () => {
    assert.equal(hiddenInBranch(della, "sale", null), false);
  });
});
