import assert from "node:assert/strict";
import test from "node:test";
import { mayManageOwnPassword } from "./password-policy.ts";

test("solo dueño y administrador tienen cambio propio en la interfaz", () => {
  assert.equal(mayManageOwnPassword("owner"), true);
  assert.equal(mayManageOwnPassword("admin"), true);
  for (const role of ["manager", "cashier", "production", "readonly", "accountant", null] as const) {
    assert.equal(mayManageOwnPassword(role), false, String(role));
  }
});
