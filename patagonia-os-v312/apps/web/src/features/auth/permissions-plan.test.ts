import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { UserProfile } from "./AuthProvider";
import { can, canAccessPage, planAllows, profilePlan, type Plan } from "./permissions";

function owner(plan?: Plan | string): UserProfile {
  return { id: "u", company_id: "c", branch_id: "b", full_name: "Dueño", role: "owner", active: true, plan: plan as Plan };
}

describe("Freezer de carnicerías", () => {
  it("requiere la habilitación por empresa y el permiso del usuario", () => {
    assert.equal(canAccessPage(owner("full"), "freezer"), false);
    const enabled = { ...owner("full"), features: ["freezer"] };
    for (const role of ["owner", "admin", "manager", "production", "cashier"] as const) {
      assert.equal(canAccessPage({ ...enabled, role }, "freezer"), true, role);
    }
    for (const role of ["readonly", "accountant"] as const) assert.equal(canAccessPage({ ...enabled, role }, "freezer"), false);
    assert.equal(canAccessPage({ ...enabled, denied_permissions: ["freezer.manage"] }, "freezer"), false);
    assert.equal(canAccessPage({ ...enabled, features: ["freezer", "no:page:freezer"] }, "freezer"), false);
    for (const feature of ["sin_carniceria", "reparto", "sistema_frigorifico", "sistema_envasado", "sistema_fiambreria", "sistema_supermercado"]) {
      assert.equal(canAccessPage({ ...enabled, features: ["freezer", feature] }, "freezer"), false, feature);
    }
  });
});

describe("WhatsApp viene con el plan Full (migración 241)", () => {
  it("Full, Empresa y Planta lo ven sin pedirlo; Estándar y Básico no", () => {
    for (const plan of ["full", "empresa", "planta"] as const) assert.equal(canAccessPage(owner(plan), "whatsapp"), true, plan);
    for (const plan of ["estandar", "basico"] as const) assert.equal(canAccessPage(owner(plan), "whatsapp"), false, plan);
  });
  it("a un Estándar se le puede prender a pedido, y a un Full esconder", () => {
    assert.equal(canAccessPage({ ...owner("estandar"), features: ["whatsapp"] }, "whatsapp"), true);
    assert.equal(canAccessPage({ ...owner("full"), features: ["no:page:whatsapp"] }, "whatsapp"), false);
  });
  it("la caja de un Full lo ve; el contador no", () => {
    assert.equal(canAccessPage({ ...owner("full"), role: "cashier" }, "whatsapp"), true);
    assert.equal(canAccessPage({ ...owner("full"), role: "accountant" }, "whatsapp"), false);
  });
});

describe("planes: qué ve cada uno", () => {
  it("Básico no ve lo de Estándar ni lo de Full", () => {
    const p = owner("basico");
    for (const page of ["customers", "employees", "carcass", "recipes", "profitability", "creditors", "scales", "branches"] as const) {
      assert.equal(canAccessPage(p, page), false, page);
    }
  });

  it("Básico sí ve lo de todos los planes", () => {
    const p = owner("basico");
    for (const page of ["dashboard", "sale", "products", "inventory", "purchases", "treasury", "reports", "export", "import", "users"] as const) {
      assert.equal(canAccessPage(p, page), true, page);
    }
  });

  it("Estándar ve Clientes, Despiece, Recetas, Balanzas y Sucursales (solo Precios por zona, migración 197)", () => {
    const p = owner("estandar");
    for (const page of ["customers", "employees", "carcass", "recipes", "profitability", "creditors", "scales", "branches"] as const) {
      assert.equal(canAccessPage(p, page), true, page);
    }
    assert.equal(planAllows(p, "full"), false, "el tablero de Sucursales sigue siendo de Full");
    assert.equal(canAccessPage(p, "reconciliation"), false, "Conciliación es de Full");
  });

  it("Estándar puede cambiar de sucursal (el selector usa branches.manage)", () => {
    assert.equal(can(owner("estandar"), "branches.manage"), true);
    assert.equal(can(owner("basico"), "branches.manage"), true);
  });

  it("Full ve todo", () => {
    const p = owner("full");
    for (const page of ["customers", "recipes", "scales", "branches", "reconciliation"] as const) {
      assert.equal(canAccessPage(p, page), true, page);
    }
  });

  it("sin dato de plan (modo demo o base sin migrar) cuenta como Full", () => {
    assert.equal(profilePlan(owner(undefined)), "full");
    assert.equal(profilePlan(owner("raro")), "full");
    assert.equal(canAccessPage(owner(undefined), "branches"), true);
  });

  it("el plan nunca le da a un rol algo que su rol no tiene", () => {
    const cashier: UserProfile = { ...owner("full"), role: "cashier" };
    assert.equal(canAccessPage(cashier, "customers"), false);
    assert.equal(planAllows(cashier, "full"), true);
  });
});

describe("pantallas que una empresa no usa (companies.features 'no:<permiso>')", () => {
  it("se le sacan a todos sus usuarios, incluido el dueño, y nada más", () => {
    const features = ["venta_ruta", "no:carcass.manage", "no:recipes.manage"];
    const admin: UserProfile = { ...owner("estandar"), role: "admin", features };
    const ownerUser: UserProfile = { ...owner("estandar"), features };
    for (const p of [admin, ownerUser]) {
      assert.equal(canAccessPage(p, "carcass"), false);
      assert.equal(canAccessPage(p, "recipes"), false);
      assert.equal(canAccessPage(p, "customers"), true);
      assert.equal(canAccessPage(p, "route"), true);
    }
  });
});

describe("Clientes sin cobrar (customers.payments, 2026-11-17)", () => {
  function admin(denied: string[] = []): UserProfile {
    return { id: "u", company_id: "c", branch_id: "b", full_name: "Cajera", role: "admin", active: true, plan: "full", denied_permissions: denied };
  }
  it("un administrador registra pagos por defecto", () => {
    assert.equal(can(admin(), "customers.payments"), true);
  });
  it("destildado: sigue viendo Clientes pero no registra pagos", () => {
    const p = admin(["customers.payments"]);
    assert.equal(canAccessPage(p, "customers"), true);
    assert.equal(can(p, "customers.payments"), false);
  });
  it("Básico no tiene Clientes ni sus pagos", () => {
    assert.equal(can(owner("basico"), "customers.payments"), false);
  });
});

describe("pantalla suelta escondida (no:page:<página>, 2026-11-20)", () => {
  it("Fabrica: sin Exportar pero con Reportes", () => {
    const p: UserProfile = { ...owner("estandar"), role: "admin", features: ["no:page:export"] };
    assert.equal(canAccessPage(p, "export"), false);
    assert.equal(canAccessPage(p, "reports"), true);
    assert.equal(canAccessPage(p, "profitability"), true);
  });
});

describe("Clientes para los cajeros (companies.features 'clientes_cajero', migración 294)", () => {
  const cashier: UserProfile = { ...owner("estandar"), role: "cashier" };
  it("sin la pantalla a pedido el cajero no ve Clientes; con ella sí, pero no los pagos", () => {
    assert.equal(canAccessPage(cashier, "customers"), false);
    const on: UserProfile = { ...cashier, features: ["clientes_cajero"] };
    assert.equal(canAccessPage(on, "customers"), true);
    assert.equal(can(on, "customers.payments"), false);
  });
  it("no se lo da a otros roles, ni en Básico, ni si se lo sacaron a la persona", () => {
    const features = ["clientes_cajero"];
    assert.equal(canAccessPage({ ...owner("estandar"), role: "production", features }, "customers"), false);
    assert.equal(canAccessPage({ ...cashier, plan: "basico", features }, "customers"), false);
    assert.equal(canAccessPage({ ...cashier, features, denied_permissions: ["customers.manage"] }, "customers"), false);
  });
});
