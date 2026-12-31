import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { UserProfile } from "./AuthProvider";
import { can, canAccessPage, canCollectCustomerFromPos, canSellOnAccountFromPos, canViewDashboardCustomers, cashierFullCustomers, planAllows, profilePlan, type Plan } from "./permissions";

function owner(plan?: Plan | string): UserProfile {
  return { id: "u", company_id: "c", branch_id: "b", full_name: "Dueño", role: "owner", active: true, plan: plan as Plan };
}

describe("Frigorífico incluido desde Full", () => {
  it("se habilita sin marca en Full, Empresa y Planta", () => {
    for (const plan of ["full", "empresa", "planta"] as const) {
      assert.equal(canAccessPage(owner(plan), "frigorifico"), true, plan);
      assert.equal(canAccessPage({ ...owner(plan), features: ["no:page:frigorifico"] }, "frigorifico"), true, plan);
    }
  });

  it("en planes menores requiere la marca y conserva los permisos por rol", () => {
    for (const plan of ["basico", "estandar"] as const) {
      assert.equal(canAccessPage(owner(plan), "frigorifico"), false, plan);
      assert.equal(canAccessPage({ ...owner(plan), features: ["frigorifico"] }, "frigorifico"), true, plan);
    }
    assert.equal(canAccessPage({ ...owner("full"), role: "manager" }, "frigorifico"), true);
    assert.equal(canAccessPage({ ...owner("full"), role: "cashier" }, "frigorifico"), false);
  });

  it("se ve también en los sistemas con menú propio cuando el plan es Full", () => {
    for (const feature of ["reparto", "sistema_frigorifico", "sistema_envasado", "sistema_fiambreria", "sistema_supermercado", "sin_carniceria"]) {
      assert.equal(canAccessPage({ ...owner("full"), features: [feature] }, "frigorifico"), true, feature);
      if (feature !== "sistema_frigorifico") assert.equal(canAccessPage({ ...owner("estandar"), features: [feature] }, "frigorifico"), false, feature);
    }
  });
});

describe("Inicio de solo lectura", () => {
  it("incluye Clientes en los totales sin habilitar la pantalla ni la edición", () => {
    const readonly = { ...owner("full"), role: "readonly" as const };
    assert.equal(canViewDashboardCustomers(readonly), true);
    assert.equal(can(readonly, "customers.manage"), false);
    assert.equal(canAccessPage(readonly, "customers"), false);
    assert.equal(canViewDashboardCustomers({ ...readonly, role: "manager" }), false);
  });

  it("respeta el plan y los bloqueos de Clientes e Inicio", () => {
    const readonly = { ...owner("estandar"), role: "readonly" as const };
    assert.equal(canViewDashboardCustomers(readonly), true);
    assert.equal(canViewDashboardCustomers({ ...readonly, plan: "basico" }), false);
    assert.equal(canViewDashboardCustomers({ ...readonly, features: ["no:customers.manage"] }), false);
    assert.equal(canViewDashboardCustomers({ ...readonly, denied_permissions: ["customers.manage"] }), false);
    assert.equal(canViewDashboardCustomers({ ...readonly, denied_permissions: ["dashboard.view"] }), false);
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

describe("Clientes del cajero (companies.features 'clientes_cajero')", () => {
  const cashier: UserProfile = { ...owner("estandar"), role: "cashier" };
  it("el cajero abre Clientes solo con la función activa, sin poder registrar pagos", () => {
    assert.equal(canAccessPage(cashier, "customers"), false);
    assert.equal(canAccessPage({ ...cashier, features: ["venta_cuenta_mostrador"] }, "customers"), false);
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

describe("Clientes del cajero con pagos (companies.features 'clientes_cajero_pagos')", () => {
  const cashier: UserProfile = { ...owner("estandar"), role: "cashier" };
  it("habilita la pestaña Clientes completa y pagos de forma independiente", () => {
    const on: UserProfile = { ...cashier, features: ["clientes_cajero_pagos"] };
    assert.equal(canAccessPage(on, "customers"), true);
    assert.equal(can(on, "customers.manage"), true);
    assert.equal(can(on, "customers.payments"), true);
    assert.equal(cashierFullCustomers(on), true);
    assert.equal(cashierFullCustomers({ ...cashier, features: ["clientes_cajero"] }), false);
  });
  it("respeta plan, rol y permisos denegados", () => {
    const features = ["clientes_cajero_pagos"];
    assert.equal(canAccessPage({ ...owner("estandar"), role: "production", features }, "customers"), false);
    assert.equal(can({ ...owner("estandar"), role: "production", features }, "customers.payments"), false);
    assert.equal(canAccessPage({ ...cashier, plan: "basico", features }, "customers"), false);
    assert.equal(can({ ...cashier, plan: "basico", features }, "customers.payments"), false);
    assert.equal(canAccessPage({ ...cashier, features, denied_permissions: ["customers.manage"] }, "customers"), false);
    assert.equal(can({ ...cashier, features, denied_permissions: ["customers.payments"] }, "customers.payments"), false);
  });
});

describe("Venta a cuenta en Mostrador (función independiente)", () => {
  const cashier: UserProfile = { ...owner("estandar"), role: "cashier" };
  it("una casilla no habilita la otra", () => {
    assert.equal(canSellOnAccountFromPos({ ...cashier, features: ["clientes_cajero"] }), false);
    assert.equal(canAccessPage({ ...cashier, features: ["venta_cuenta_mostrador"] }, "customers"), false);
    assert.equal(canSellOnAccountFromPos({ ...cashier, features: ["venta_cuenta_mostrador"] }), true);
    assert.equal(canSellOnAccountFromPos({ ...cashier, features: ["clientes_cajero", "venta_cuenta_mostrador"] }), true);
  });
  it("respeta rol, plan, permisos y sistema", () => {
    assert.equal(canSellOnAccountFromPos({ ...cashier, plan: "basico", features: ["venta_cuenta_mostrador"] }), false);
    assert.equal(canSellOnAccountFromPos({ ...cashier, features: ["venta_cuenta_mostrador"], denied_permissions: ["pos.sell"] }), false);
    assert.equal(canSellOnAccountFromPos({ ...cashier, features: ["venta_cuenta_mostrador", "sin_carniceria"] }), false);
    assert.equal(canSellOnAccountFromPos({ ...cashier, role: "manager", features: ["venta_cuenta_mostrador"] }), false);
  });
});

describe("Cobrar a cuenta en mostrador (función independiente)", () => {
  const cashier: UserProfile = { ...owner("estandar"), role: "cashier" };
  it("se habilita por empresa sin abrir Clientes ni venta a cuenta", () => {
    const on = { ...cashier, features: ["cobro_cuenta_mostrador"] };
    assert.equal(canCollectCustomerFromPos(on), true);
    assert.equal(canAccessPage(on, "customers"), false);
    assert.equal(canSellOnAccountFromPos(on), false);
    assert.equal(canCollectCustomerFromPos({ ...cashier, features: ["venta_cuenta_mostrador"] }), false);
  });
  it("respeta plan, rol y permisos individuales", () => {
    const features = ["cobro_cuenta_mostrador"];
    assert.equal(canCollectCustomerFromPos({ ...cashier, plan: "basico", features }), false);
    assert.equal(canCollectCustomerFromPos({ ...cashier, role: "manager", features }), false);
    assert.equal(canCollectCustomerFromPos({ ...cashier, features, denied_permissions: ["pos.collect_customer"] }), false);
    assert.equal(canCollectCustomerFromPos({ ...cashier, features, denied_permissions: ["pos.sell"] }), false);
    assert.equal(canCollectCustomerFromPos({ ...cashier, features: [...features, "sin_carniceria"] }), false);
  });
});
