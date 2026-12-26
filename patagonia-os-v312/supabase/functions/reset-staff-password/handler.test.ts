import assert from "node:assert/strict";
import { test } from "node:test";
import { handleResetStaffPassword, type Dependencies, type Profile } from "./handler.ts";

const actorId = "00000000-0000-4000-8000-000000000001";
const targetId = "00000000-0000-4000-8000-000000000002";
const companyId = "00000000-0000-4000-8000-000000000003";
const otherCompanyId = "00000000-0000-4000-8000-000000000004";
const chosenPassword = "ClaveDePrueba2026!";

function fixture(actorRole = "owner", targetRole = "cashier") {
  const actor: Profile = { id: actorId, company_id: companyId, role: actorRole, active: true, full_name: "Actor" };
  const target: Profile = { id: targetId, company_id: companyId, role: targetRole, active: true, full_name: "Objetivo" };
  let updates = 0;
  let audits = 0;
  let storedPassword = "anterior";
  let auditData: { actorId: string; target: Profile } | null = null;
  const deps: Dependencies = {
    getCaller: async () => actorId,
    getProfile: async (id) => id === actorId ? actor : id === targetId ? target : null,
    getAccountHolder: async () => null,
    updatePassword: async (_id, password) => {
      updates++;
      storedPassword = password;
      return true;
    },
    audit: async (who, whom) => {
      audits++;
      auditData = { actorId: who, target: whom };
      return true;
    }
  };
  const call = (password: unknown = chosenPassword) => handleResetStaffPassword(new Request("http://localhost/reset", {
    method: "POST", headers: { Authorization: "Bearer test" }, body: JSON.stringify({ userId: targetId, password })
  }), deps);
  return { actor, target, deps, call, get updates() { return updates; }, get audits() { return audits; }, get storedPassword() { return storedPassword; }, get auditData() { return auditData; } };
}

test("owner y admin cambian la clave de su empleado y se audita actor, objetivo y empresa", async () => {
  for (const role of ["owner", "admin"]) {
    const f = fixture(role);
    const response = await f.call();
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.auditLogged, true);
    assert.equal(body.tempPassword, undefined);
    assert.ok(!JSON.stringify(body).includes(chosenPassword));
    assert.equal(f.storedPassword, chosenPassword);
    assert.notEqual(f.storedPassword, "anterior");
    assert.equal(f.updates, 1);
    assert.equal(f.audits, 1);
    assert.deepEqual(f.auditData, { actorId, target: f.target });
    assert.equal(f.auditData?.target.company_id, companyId);
    assert.ok(!JSON.stringify(f.auditData).includes(chosenPassword));
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
});

test("rechaza contraseñas cortas, débiles o nulas antes de tocar Auth", async () => {
  const short = fixture();
  assert.equal((await short.call("corta")).status, 400);
  assert.equal(short.updates, 0);

  const weak = fixture();
  assert.equal((await weak.call("solominusculaslargas")).status, 400);
  assert.equal(weak.updates, 0);

  const missing = fixture();
  assert.equal((await missing.call(null)).status, 400);
  assert.equal(missing.updates, 0);
});

test("la web anterior puede seguir usando la clave generada durante el despliegue", async () => {
  const f = fixture();
  const response = await handleResetStaffPassword(new Request("http://localhost/reset", {
    method: "POST", headers: { Authorization: "Bearer test" }, body: JSON.stringify({ userId: targetId })
  }), f.deps);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.match(body.tempPassword, /^[0-9a-f]{48}!aA1$/);
  assert.equal(body.tempPassword, f.storedPassword);
  assert.equal(f.updates, 1);
});

test("empleado, perfil inactivo y sesión inválida no pueden actualizar", async () => {
  const employee = fixture("cashier");
  assert.equal((await employee.call()).status, 403);
  assert.equal(employee.updates, 0);

  const inactive = fixture();
  inactive.actor.active = false;
  assert.equal((await inactive.call()).status, 403);
  assert.equal(inactive.updates, 0);

  const invalid = fixture();
  invalid.deps.getCaller = async () => null;
  assert.equal((await invalid.call()).status, 401);
  assert.equal(invalid.updates, 0);
});

test("otra empresa, ID arbitrario, usuario inactivo y owner protegido", async () => {
  const otherCompany = fixture("admin");
  otherCompany.target.company_id = otherCompanyId;
  assert.equal((await otherCompany.call()).status, 404);
  assert.equal(otherCompany.updates, 0);

  const missing = fixture();
  missing.deps.getProfile = async (id) => id === actorId ? missing.actor : null;
  assert.equal((await missing.call()).status, 404);
  assert.equal(missing.updates, 0);

  const inactive = fixture();
  inactive.target.active = false;
  assert.equal((await inactive.call()).status, 409);
  assert.equal(inactive.updates, 0);

  const owner = fixture("admin", "owner");
  assert.equal((await owner.call()).status, 403);
  assert.equal(owner.updates, 0);

  const holder = fixture("admin", "admin");
  holder.deps.getAccountHolder = async () => targetId;
  assert.equal((await holder.call()).status, 403);
  assert.equal(holder.updates, 0);
});

test("fallo de Auth no audita ni entrega una clave; fallo de auditoría declara el cambio parcial", async () => {
  const authFailure = fixture();
  authFailure.deps.updatePassword = async () => false;
  const failedResponse = await authFailure.call();
  assert.equal(failedResponse.status, 502);
  assert.equal(authFailure.audits, 0);
  assert.equal((await failedResponse.json()).tempPassword, undefined);

  const auditFailure = fixture();
  auditFailure.deps.audit = async () => false;
  const partialResponse = await auditFailure.call();
  const partial = await partialResponse.json();
  assert.equal(partialResponse.status, 200);
  assert.equal(partial.auditLogged, false);
  assert.equal(partial.tempPassword, undefined);
  assert.equal(auditFailure.storedPassword, chosenPassword);
  assert.match(partial.warning, /auditoría/);
});
