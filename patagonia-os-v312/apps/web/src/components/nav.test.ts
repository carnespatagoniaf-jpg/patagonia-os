import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { UserProfile } from "../features/auth/AuthProvider";
import { canAccessPage, companySystem, firstAccessiblePage } from "../features/auth/permissions";
import { envasadoNavGroups, fiambreriaNavGroups, frigoNavGroups, navGroups, repartoNavGroups, supermercadoNavGroups, visibleItem } from "./nav";

const profile = (role: UserProfile["role"], plan: UserProfile["plan"] = "full", features: string[] = []): UserProfile =>
  ({ id: "u", company_id: "c", branch_id: "b", full_name: "X", role, active: true, plan, features }) as UserProfile;

function menu(p: UserProfile) {
  return navGroups
    .map((g) => ({ heading: g.heading, items: g.items.map((i) => visibleItem(i, (page) => canAccessPage(p, page))).filter((i) => i !== null) }))
    .filter((g) => g.items.length > 0);
}
const labels = (p: UserProfile) => menu(p).flatMap((g) => g.items.map((i) => i!.label));
const item = (p: UserProfile, label: string) => menu(p).flatMap((g) => g.items).find((i) => i!.label === label);

describe("Menú más simple (aprobado por el dueño 30/10)", () => {
  it("oculta Auditoría en todos los menús y bloquea abrir la pantalla", () => {
    const groups = [navGroups, repartoNavGroups, frigoNavGroups, envasadoNavGroups, fiambreriaNavGroups, supermercadoNavGroups];
    for (const group of groups) {
      assert.ok(group.every((section) => section.items.every((entry) => entry.page !== "audit" && !entry.tabs?.some((tab) => tab.page === "audit"))));
    }
    assert.equal(canAccessPage(profile("owner"), "audit"), false);
  });
  it("cliente normal (administrador, Full): Frigorífico viene incluido", () => {
    const admin = profile("admin");
    assert.deepEqual(labels(admin), ["Inicio", "Mostrador", "WhatsApp", "Clientes", "Productos", "Stock", "Compras", "Despiece", "Frigorífico", "Tesorería", "Bancos", "Contable", "Deudas", "Sucursales", "Empleados", "Usuarios", "Reportes", "Importar y exportar"]);
    assert.deepEqual(menu(admin).map((g) => g.heading), [null, "Ventas", "Producto y stock", "Finanzas", "Equipo", "Reportes"]);
  });

  it("cada botón que junta pantallas tiene sus pestañas", () => {
    const admin = profile("admin");
    assert.deepEqual(item(admin, "Stock")!.tabs.map((t) => t.label), ["Stock", "Recetas"]);
    assert.deepEqual(item(admin, "Bancos")!.tabs.map((t) => t.label), ["Conciliación", "Cheques"]);
    assert.deepEqual(item(admin, "Contable")!.tabs.map((t) => t.label), ["Contable", "Facturas"]);
    assert.deepEqual(item(admin, "Reportes")!.tabs.map((t) => t.label), ["¿Cómo voy?", "Reportes", "Rentabilidad"]);
    // El encargado no tiene Rentabilidad: el botón abre "¿Cómo voy?" (solo ventas).
    assert.deepEqual(item(profile("manager"), "Reportes")!.tabs.map((t) => t.label), ["¿Cómo voy?", "Reportes"]);
    assert.deepEqual(item(admin, "Importar y exportar")!.tabs.map((t) => t.label), ["Importar", "Exportar"]);
  });

  it("plan Estándar: sin Contable ni Bancos, el botón dice Facturas y abre Facturas", () => {
    const l = labels(profile("admin", "estandar"));
    assert.ok(l.includes("Facturas"));
    assert.ok(!l.includes("Contable"));
    assert.ok(!l.includes("Bancos"));
    assert.equal(item(profile("admin", "estandar"), "Facturas")!.page, "invoicing");
  });

  it("la cajera sigue viendo solo lo suyo (Productos aparte)", () => {
    const l = labels(profile("cashier"));
    assert.ok(l.includes("Mostrador"));
    assert.ok(l.includes("Productos"));
    for (const hidden of ["Bancos", "Contable", "Tesorería", "Importar y exportar"]) assert.ok(!l.includes(hidden), hidden);
  });

  it("Frigorífico viene con Full y se puede pedir en planes menores", () => {
    assert.ok(labels(profile("admin")).includes("Frigorífico"));
    assert.ok(!labels(profile("admin", "estandar")).includes("Frigorífico"));
    assert.ok(labels(profile("admin", "estandar", ["frigorifico"])).includes("Frigorífico"));
    assert.ok(labels(profile("admin", "full", ["frigorifico", "gastos"])).includes("Gastos"));
  });
});

describe("Sistema de Reparto (migración 246): menú propio y corto", () => {
  const repartoMenu = (p: UserProfile) =>
    repartoNavGroups
      .map((g) => ({ heading: g.heading, items: g.items.map((i) => visibleItem(i, (page) => canAccessPage(p, page))).filter((i) => i !== null) }))
      .filter((g) => g.items.length > 0);
  const repartoLabels = (p: UserProfile) => repartoMenu(p).flatMap((g) => g.items.map((i) => i!.label));

  it("el dueño ve los 9 botones de Reparto más Usuarios", () => {
    const owner = profile("owner", "estandar", ["reparto"]);
    assert.deepEqual(repartoLabels(owner), ["Inicio", "Hoja de ruta", "Camiones", "Clientes", "Productos y stock", "Compras", "Caja", "Reportes", "Usuarios"]);
    assert.deepEqual(repartoMenu(owner).find((g) => g.heading === "Reparto")!.items[1]!.tabs.map((t) => t.label), ["Camiones", "Recorridos"]);
  });

  it("incluye Frigorífico desde Full, sin Mostrador, Despiece ni Sucursales", () => {
    const admin = profile("admin", "full", ["reparto"]);
    for (const page of ["sale", "carcass", "branches", "recipes", "scales", "planta", "freezer", "transfers", "reconciliation", "accounting", "orders"] as const) {
      assert.equal(canAccessPage(admin, page), false, page);
    }
    assert.ok(repartoLabels(admin).includes("Frigorífico"));
  });

  it("trae incluida la venta en ruta, el reporte de ventas y los gastos (sin marcarlos aparte)", () => {
    const admin = profile("admin", "estandar", ["reparto"]);
    for (const page of ["route", "route_trucks", "delivery_routes", "sales_report", "expenses"] as const) assert.equal(canAccessPage(admin, page), true, page);
  });

  it("el repartidor (cajero) ve solo la hoja de ruta y los precios", () => {
    assert.deepEqual(repartoLabels(profile("cashier", "estandar", ["reparto"])), ["Hoja de ruta", "Precios"]);
  });

  it("una carnicería sin 'reparto' no cambia", () => {
    assert.ok(!canAccessPage(profile("admin"), "route"));
    assert.ok(canAccessPage(profile("admin"), "sale"));
  });
});

describe("Sistema Frigorífico (migración 247): menú propio", () => {
  const frigoLabels = (p: UserProfile) =>
    frigoNavGroups.flatMap((g) => g.items.map((i) => visibleItem(i, (page) => canAccessPage(p, page)))).filter((i) => i !== null).map((i) => i!.label);

  it("el dueño ve Frigorífico, ventas, mercadería, plata y equipo (Envasado solo con plan Planta)", () => {
    const owner = profile("owner", "estandar", ["sistema_frigorifico", "frigorifico"]);
    assert.deepEqual(frigoLabels(owner), ["Frigorífico", "Clientes", "Reporte de ventas", "Facturas y REC", "Productos y stock", "Compras", "Caja", "Deudas", "Reportes", "Empleados", "Usuarios"]);
    assert.ok(frigoLabels(profile("owner", "planta", ["sistema_frigorifico", "frigorifico"])).includes("Envasado"));
  });

  it("entra directo a Frigorífico y no ve Mostrador, Despiece, balanzas ni venta en ruta", () => {
    const admin = profile("admin", "full", ["sistema_frigorifico", "frigorifico"]);
    assert.equal(firstAccessiblePage(admin), "frigorifico");
    for (const page of ["dashboard", "sale", "carcass", "scales", "recipes", "route", "route_trucks", "freezer", "transfers", "branches", "orders"] as const) {
      assert.equal(canAccessPage(admin, page), false, page);
    }
  });

  it("trae incluidas la pantalla Frigorífico, el reporte de ventas y los gastos", () => {
    const admin = profile("admin", "estandar", ["sistema_frigorifico"]);
    for (const page of ["frigorifico", "sales_report", "expenses", "customers", "invoicing"] as const) assert.equal(canAccessPage(admin, page), true, page);
  });

  it("una carnicería con la pantalla Frigorífico (sin el sistema) no cambia", () => {
    const admin = profile("admin", "full", ["frigorifico"]);
    assert.equal(companySystem(admin), "comercial");
    assert.ok(canAccessPage(admin, "sale"));
    assert.ok(canAccessPage(admin, "frigorifico"));
    assert.equal(firstAccessiblePage(admin), "dashboard");
  });

  it("si tuviera las dos marcas, gana Frigorífico", () => {
    assert.equal(companySystem(profile("admin", "full", ["reparto", "sistema_frigorifico"])), "frigorifico");
  });
});

describe("Sistema Envasado (migración 249): menú propio que arranca por la planta", () => {
  const labels = (p: UserProfile) =>
    envasadoNavGroups.flatMap((g) => g.items.map((i) => visibleItem(i, (page) => canAccessPage(p, page)))).filter((i) => i !== null).map((i) => i!.label);

  it("el dueño (plan Planta) ve Envasado primero, después Mostrador y lo demás", () => {
    const owner = profile("owner", "planta", ["sistema_envasado"]);
    assert.equal(companySystem(owner), "envasado");
    const l = labels(owner);
    assert.deepEqual(l.slice(0, 3), ["Inicio", "Envasado", "Frigorífico"]);
    for (const x of ["Mostrador", "Clientes", "Productos y stock", "Compras", "Caja", "Locales", "Empleados", "Usuarios", "Reportes"]) assert.ok(l.includes(x), x);
  });

  it("incluye Frigorífico desde Full, sin venta en ruta, Freezer ni balanzas", () => {
    const admin = profile("admin", "planta", ["sistema_envasado", "frigorifico", "venta_ruta", "freezer"]);
    for (const page of ["route", "freezer", "scales"] as const) assert.equal(canAccessPage(admin, page), false, page);
    assert.equal(canAccessPage(admin, "frigorifico"), true);
    for (const page of ["planta", "sale", "carcass", "branches"] as const) assert.equal(canAccessPage(admin, page), true, page);
    // Entre locales: el encargado del local (el dueño lo ve en Locales, como en Comercial).
    assert.equal(canAccessPage(profile("manager", "planta", ["sistema_envasado"]), "transfers"), true);
  });

  it("el envasador (producción) ve la planta", () => {
    assert.ok(labels(profile("production", "planta", ["sistema_envasado"])).includes("Entre locales"));
    assert.ok(labels(profile("production", "planta", ["sistema_envasado"])).includes("Envasado"));
  });
});

describe("Sistema Fiambrería (migración 250): mostrador sin Despiece", () => {
  const labels = (p: UserProfile) =>
    fiambreriaNavGroups.flatMap((g) => g.items.map((i) => visibleItem(i, (page) => canAccessPage(p, page)))).filter((i) => i !== null).map((i) => i!.label);

  it("el dueño ve Mostrador, Precios, Stock y lo demás, sin Despiece", () => {
    const owner = profile("owner", "full", ["sistema_fiambreria"]);
    assert.equal(companySystem(owner), "fiambreria");
    const l = labels(owner);
    for (const x of ["Inicio", "Mostrador", "Clientes", "Precios", "Stock", "Compras", "Caja", "Usuarios", "Reportes"]) assert.ok(l.includes(x), x);
    assert.ok(!l.includes("Despiece"));
  });

  it("incluye Frigorífico desde Full, sin Despiece, venta en ruta, Freezer ni Planta", () => {
    const admin = profile("admin", "planta", ["sistema_fiambreria", "frigorifico", "venta_ruta", "freezer"]);
    for (const page of ["carcass", "route", "freezer", "planta"] as const) assert.equal(canAccessPage(admin, page), false, page);
    assert.equal(canAccessPage(admin, "frigorifico"), true);
    for (const page of ["sale", "products", "inventory", "recipes", "purchases"] as const) assert.equal(canAccessPage(admin, page), true, page);
  });
});

describe("Sistema Supermercado (migración 252)", () => {
  const labels = (p: UserProfile) =>
    supermercadoNavGroups.flatMap((g) => g.items.map((i) => visibleItem(i, (page) => canAccessPage(p, page)))).filter((i) => i !== null).map((i) => i!);

  it("el dueño ve Caja, Precios con Códigos de barras, Stock, Compras y lo demás", () => {
    const owner = profile("owner", "empresa", ["sistema_supermercado"]);
    assert.equal(companySystem(owner), "supermercado");
    const items = labels(owner);
    for (const x of ["Inicio", "Caja", "Clientes", "Precios", "Stock", "Compras", "Tesorería", "Sucursales", "Reportes"]) assert.ok(items.some((i) => i.label === x), x);
    assert.deepEqual(items.find((i) => i.label === "Precios")!.tabs.map((t) => t.label), ["Precios", "Promociones", "Cupones", "Códigos de barras"]);
  });

  it("incluye Frigorífico desde Full, sin venta en ruta, Freezer ni Planta; la cajera no carga códigos", () => {
    const admin = profile("admin", "planta", ["sistema_supermercado", "frigorifico", "venta_ruta", "freezer"]);
    for (const page of ["route", "freezer", "planta"] as const) assert.equal(canAccessPage(admin, page), false, page);
    assert.equal(canAccessPage(admin, "frigorifico"), true);
    assert.ok(canAccessPage(admin, "barcodes"));
    assert.ok(!canAccessPage(profile("cashier", "full", ["sistema_supermercado"]), "barcodes"));
    assert.ok(!canAccessPage(profile("admin", "full", []), "barcodes"));
  });
});
