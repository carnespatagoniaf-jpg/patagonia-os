import type { UserProfile } from "./AuthProvider";

export type Permission =
  | "dashboard.view"
  | "pos.sell"
  | "pos.collect_customer"
  | "products.view"
  | "sales.create"
  | "sales.cancel"
  | "inventory.view"
  | "inventory.adjust"
  | "purchases.manage"
  | "treasury.manage"
  | "invoicing.manage"
  | "accounting.view"
  | "pos.treasury"
  | "employees.manage"
  | "profitability.view"
  | "carcass.manage"
  | "recipes.manage"
  | "creditors.manage"
  | "customers.manage"
  | "customers.payments"
  | "reports.view"
  | "users.manage"
  | "branches.manage"
  | "audit.view"
  | "import.data"
  | "scales.manage"
  | "route.sell"
  | "frigo.manage"
  | "orders.view"
  | "orders.manage"
  | "transfers.manage"
  | "planta.manage"
  | "freezer.manage"
  | "whatsapp.use";

// "owner" es interno nuestro (el equipo de Patagonia OS): ve todo, incluidas
// herramientas todavía en prueba (Auditoría) antes de decidir si pasan a
// formar parte de lo que se le vende a un cliente.
// "admin" es el techo de lo que tiene un cliente real: todo el paquete
// comercial. Usuarios (users.manage) pasó a admin para que un cliente con
// varias sucursales pueda dar de alta sus propios cajeros/encargados sin
// depender de nosotros — la pantalla ya limita los roles asignables a
// no-owner (ver ASSIGNABLE_ROLES en features/users/Users.tsx) y el
// RPC/Edge Function del lado del servidor también lo validan. Auditoría
// sigue reservada a "owner".
// "cashier" es justamente el rol pensado para el empleado que atiende el
// mostrador: solo ve Mostrador, Ventas y Productos, nada más — ni Inicio,
// ni Stock, ni (por supuesto) Tesorería/Compras/Empleados. No hace falta
// una pantalla aparte para ocultarle el resto, alcanza con darle de alta
// como "Cajero" (no "Admin") en Usuarios.
// "pos.treasury" es un permiso angosto a propósito: solo destraba los
// botones de Mostrador para cargar Movimiento de caja / Pago a proveedor /
// Vale a empleado durante el turno (y sus comprobantes). No es lo mismo que
// "treasury.manage" -- ese sigue siendo el único que abre la pantalla
// completa de Tesorería (todas las cuentas, saldos y traspasos de la
// empresa), que un cajero no debería ver. El backend (RPCs
// adjust_treasury_account / register_pos_shift_transfer /
// register_supplier_payment_from_pos_shift / register_employee_vale_from_pos_shift)
// no exige ningún rol puntual -- ya alcanzaba con pertenecer a la empresa y
// tener un turno abierto -- así que este permiso es la única traba real y
// se puede sumar sin tocar SQL.
// "products.view" es distinto de "inventory.view" (Stock): Productos es de
// solo lectura y nunca muestra costo/margen (solo nombre y precio de
// venta, con opción de imprimir una etiqueta para la góndola) — pensada
// para que el cajero conteste "¿cuánto sale esto?" sin pasar por Mostrador
// ni ver información sensible de costos.
export const rolePermissions: Record<UserProfile["role"], (Permission | "*")[]> = {
  owner: ["*"],
  admin: [
    "dashboard.view",
    "pos.sell",
    "pos.collect_customer",
    "products.view",
    "sales.create",
    "sales.cancel",
    "inventory.view",
    "inventory.adjust",
    "purchases.manage",
    "treasury.manage",
    "invoicing.manage",
    "accounting.view",
    "pos.treasury",
    "employees.manage",
    "profitability.view",
    "carcass.manage",
    "recipes.manage",
    "creditors.manage",
    "customers.manage",
    // Aparte de Clientes (2026-11-17, Punto milanesa): destildado en Usuarios, la persona carga ventas a cuenta
    // pero no registra, edita ni borra pagos.
    "customers.payments",
    "reports.view",
    "branches.manage",
    "users.manage",
    "import.data",
    "scales.manage",
    "route.sell",
    "frigo.manage",
    "transfers.manage",
    "planta.manage",
    // freezer.manage (migración 214): la pantalla solo existe si la empresa tiene 'freezer'.
    "freezer.manage",
    // whatsapp.use (migración 217): la pantalla viene con el plan Full (241) o se prende a pedido ('whatsapp').
    "whatsapp.use",
    // Pedidos: solo en empresas con 'pedidos_tienda' (196); sin eso PAGE_ONLY_ROLES se los sigue sacando.
    "orders.view",
    "orders.manage"
  ],
  // frigo.manage: el encargado carga DT, faena y salidas (incluido desde Full o habilitado a pedido).
  // transfers.manage (migración 190, plan Empresa): pedir, preparar, despachar y recibir mercadería, solo de su local.
  manager: ["dashboard.view", "sales.create", "sales.cancel", "inventory.view", "inventory.adjust", "purchases.manage", "reports.view", "frigo.manage", "orders.view", "orders.manage", "transfers.manage", "planta.manage", "freezer.manage", "whatsapp.use"],
  // "route.sell": vendedor de un camión (venta en ruta, migración 161); la pantalla además pide companies.features "venta_ruta".
  // Pedidos (migración 187): el cajero los carga y los entrega, solo en su sucursal (la base lo exige).
  cashier: ["pos.sell", "pos.collect_customer", "products.view", "sales.create", "pos.treasury", "route.sell", "orders.view", "orders.manage", "transfers.manage", "freezer.manage", "whatsapp.use"],
  // planta.manage (migración 194, plan Planta): envasar, imprimir etiquetas y despachar paquetes, solo en su local.
  production: ["dashboard.view", "inventory.view", "inventory.adjust", "transfers.manage", "planta.manage", "freezer.manage"],
  readonly: ["dashboard.view", "inventory.view", "reports.view"],
  // El contador (migración 155): solo la pantalla Contable. La base le corta toda escritura.
  accountant: ["accounting.view"]
};

/** Etiqueta en español para cada permiso — usada en Usuarios para armar los tildes de "qué puede ver esta persona en particular". */
export const PERMISSION_LABELS: Record<Permission, string> = {
  "dashboard.view": "Inicio",
  "pos.sell": "Mostrador",
  "pos.collect_customer": "Cobrar a cuenta en mostrador",
  "products.view": "Productos",
  "sales.create": "Turnos / Ventas",
  "sales.cancel": "Anular ventas",
  "inventory.view": "Stock",
  "inventory.adjust": "Ajustar stock",
  "purchases.manage": "Compras y proveedores",
  "treasury.manage": "Tesorería",
  // Aparte de Tesorería (2026-10-20): un negocio de otro país (Martínez, Bolivia) usa Tesorería pero no factura en ARCA.
  "invoicing.manage": "Facturas (ARCA)",
  "accounting.view": "Contable (libros de IVA y carpeta del contador)",
  "pos.treasury": "Movimientos de caja en Mostrador (caja, proveedor, vale)",
  "employees.manage": "Empleados",
  "profitability.view": "Rentabilidad",
  "carcass.manage": "Despiece",
  "recipes.manage": "Recetas (costos de productos elaborados)",
  "creditors.manage": "Deudas (deudores)",
  "customers.manage": "Clientes",
  "customers.payments": "Clientes: registrar, editar y borrar pagos",
  "reports.view": "Reportes",
  "users.manage": "Usuarios",
  "branches.manage": "Sucursales",
  "audit.view": "Auditoría",
  "import.data": "Importar desde Excel",
  "scales.manage": "Balanzas",
  "route.sell": "Venta en ruta (camión)",
  "frigo.manage": "Frigorífico (tropa, garrón y kilo)",
  "orders.view": "Pedidos (ver)",
  "orders.manage": "Pedidos (cargar, entregar y cancelar)",
  "transfers.manage": "Mercadería entre locales (pedir, despachar y recibir)",
  "planta.manage": "Planta (envasar, etiquetas y despachar paquetes)",
  "freezer.manage": "Freezer (guardar y sacar paquetes)",
  "whatsapp.use": "WhatsApp (leer y contestar los mensajes del local)"
};

/** Planes que se venden (migración 101). El plan de la empresa se chequea
 * también en la base (require_plan en cada función + RLS); esto es para no
 * mostrar lo que el plan no incluye. */
// "empresa" (migración 189, 2026-11-02): arriba de Full, para cadenas. Incluye todo Full, sin límites.
// "planta" (migración 194, 2026-11-03): Empresa + la pantalla Planta (paquetes con código para locales de
// autoservicio). Mismo orden que Empresa: todo lo de Empresa le sirve; lo de Planta pide el plan exacto.
export type Plan = "basico" | "estandar" | "full" | "empresa" | "planta";

export const PLAN_LABELS: Record<Plan, string> = { basico: "Básico", estandar: "Estándar", full: "Full", empresa: "Empresa", planta: "Planta" };

/** Mismos límites que plan_limits() en la base (null = sin límite). */
export const PLAN_LIMITS: Record<Plan, { maxBranches: number | null; maxUsers: number | null }> = {
  basico: { maxBranches: 1, maxUsers: 3 },
  estandar: { maxBranches: 2, maxUsers: 8 },
  full: { maxBranches: null, maxUsers: null },
  empresa: { maxBranches: null, maxUsers: null },
  planta: { maxBranches: null, maxUsers: null }
};

const PLAN_RANK: Record<Plan, number> = { basico: 1, estandar: 2, full: 3, empresa: 4, planta: 4 };

/** Permisos que solo existen desde cierto plan. Lo que no está acá va en todos. */
const PERMISSION_MIN_PLAN: Partial<Record<Permission, Plan>> = {
  "customers.manage": "estandar",
  "pos.collect_customer": "estandar",
  "customers.payments": "estandar",
  "employees.manage": "estandar",
  "carcass.manage": "estandar",
  "recipes.manage": "estandar",
  "profitability.view": "estandar",
  "creditors.manage": "estandar",
  "scales.manage": "estandar",
  "route.sell": "estandar",
  "transfers.manage": "empresa"
};

/** Permisos de un plan exacto, no "desde" (Planta tiene el orden de Empresa, pero Empresa no trae Planta). */
const PERMISSION_ONLY_PLAN: Partial<Record<Permission, Plan>> = { "planta.manage": "planta" };

/** Páginas que piden un plan más alto que su permiso (ej. Sucursales: el
 * permiso branches.manage también maneja el selector de sucursal, que
 * Estándar necesita, pero la pantalla de resumen es de Full). */
// Facturas (ARCA) bajó de Full a Estándar el 15/10/2026 (decisión del dueño; migración 121).
// Sucursales bajó a Estándar el 10/11/2026 solo para "Precios por zona" (migración 197); Branches.tsx muestra
// el tablero, la caja y la mercadería únicamente desde Full.
const PAGE_MIN_PLAN: Partial<Record<string, Plan>> = { branches: "estandar", reconciliation: "full", cheques: "full", invoicing: "estandar", accounting: "full", route_trucks: "estandar", delivery_routes: "estandar" };

/** Plan de la empresa del usuario. Sin dato (modo demo, o la base todavía
 * sin la migración 101) cuenta como Full: nunca se le saca algo a nadie por
 * un dato que falta. */
export function profilePlan(profile: UserProfile | null): Plan {
  const plan = profile?.plan;
  return plan === "basico" || plan === "estandar" || plan === "full" || plan === "empresa" || plan === "planta" ? plan : "full";
}

export function planAllows(profile: UserProfile | null, min: Plan): boolean {
  return PLAN_RANK[profilePlan(profile)] >= PLAN_RANK[min];
}

/** companies.features 'sin_carniceria' (migración 196): tienda, kiosco, etc. Se ocultan las pantallas de carne y balanza,
 * los productos nuevos arrancan por unidad y se pueden cargar con variantes. Solo web: la base no cambia. */
export function isNotButcher(profile: UserProfile | null): boolean {
  return Boolean(profile?.features?.includes("sin_carniceria"));
}
const NOT_BUTCHER_HIDDEN: Permission[] = ["carcass.manage", "scales.manage", "frigo.manage"];

/**
 * Sistema de Reparto (migración 246, decisión del dueño 29/11/2026): companies.features 'reparto'. Es otro producto,
 * con su propio menú corto (repartoNavGroups en nav.ts): solo estas pantallas, sin Mostrador, Despiece ni Sucursales.
 * 'reparto' trae incluidas las pantallas a pedido que un reparto necesita (venta en ruta, reporte de ventas, gastos).
 */
export function isReparto(profile: UserProfile | null): boolean {
  return companySystem(profile) === "reparto";
}
export const REPARTO_PAGES: readonly string[] = [
  "dashboard", "route", "route_trucks", "delivery_routes", "customers", "inventory", "products", "purchases",
  "treasury", "expenses", "sales_report", "reports", "invoicing", "users", "frigorifico"
];
const REPARTO_FEATURES = ["venta_ruta", "reporte_ventas", "gastos"];
const REPARTO_HIDDEN: Permission[] = ["pos.sell", "carcass.manage", "scales.manage", "recipes.manage", "frigo.manage", "planta.manage", "freezer.manage", "transfers.manage"];

/**
 * Sistema Frigorífico (migración 247, pedido del dueño 29/11/2026): companies.features 'sistema_frigorifico'. Tercer
 * producto, con su propio menú (frigoNavGroups en nav.ts): faena, cámaras, salidas y REC, clientes con cuenta corriente,
 * compras, caja, empleados y reportes. Sin Mostrador, Despiece ni balanzas. Trae incluida la pantalla Frigorífico
 * ('frigorifico'), el reporte de ventas y los gastos. Un frigorífico que además tiene carnicerías propias con mostrador
 * sigue siendo Comercial con la pantalla Frigorífico prendida (como hasta hoy).
 */
export function isFrigoSystem(profile: UserProfile | null): boolean {
  return companySystem(profile) === "frigorifico";
}
export const FRIGO_PAGES: readonly string[] = [
  "frigorifico", "planta", "customers", "sales_report", "inventory", "products", "purchases",
  "treasury", "expenses", "creditors", "invoicing", "reports", "employees", "users"
];
const FRIGO_FEATURES = ["frigorifico", "reporte_ventas", "gastos"];
const FRIGO_HIDDEN: Permission[] = ["pos.sell", "route.sell", "carcass.manage", "scales.manage", "recipes.manage", "freezer.manage", "transfers.manage"];

/**
 * Sistema Envasado (migración 249, pedido del dueño 29/11/2026): companies.features 'sistema_envasado', con el plan
 * Planta (el panel lo pone). La carnicería que deposta, envasa al vacío con etiqueta y vende en locales de
 * autoservicio: menú propio (envasadoNavGroups en nav.ts) que arranca por la Planta. Todo lo de la carnicería sigue,
 * menos venta en ruta, Frigorífico, Freezer y balanzas (el peso va en la etiqueta del paquete).
 */
export function isEnvasado(profile: UserProfile | null): boolean {
  return companySystem(profile) === "envasado";
}
const ENVASADO_HIDDEN: Permission[] = ["route.sell", "frigo.manage", "freezer.manage", "scales.manage"];

/** Qué producto usa la empresa. Si por error tuviera dos marcas, gana Frigorífico, después Envasado (el panel deja una sola). */
/**
 * Sistema Fiambrería (migración 250, pedido del dueño 30/11/2026): companies.features 'sistema_fiambreria'. Fiambrería,
 * quesería o almacén que vende por peso con balanza pero compra la mercadería hecha: menú propio (fiambreriaNavGroups
 * en nav.ts) sin Despiece, Frigorífico, venta en ruta, Freezer ni Planta. Precios también por 100 g (fiambreria.ts).
 */
export function isFiambreria(profile: UserProfile | null): boolean {
  return companySystem(profile) === "fiambreria";
}
const FIAMBRERIA_HIDDEN: Permission[] = ["carcass.manage", "frigo.manage", "route.sell", "freezer.manage", "planta.manage"];

/**
 * Sistema Supermercado (migración 252, pedido del dueño 30/11/2026): companies.features 'sistema_supermercado'. Pensado
 * para una cadena (varias sucursales y cajas, decenas de miles de productos con código de barras). Menú propio
 * (supermercadoNavGroups en nav.ts) con Códigos de barras; Mostrador lee varios EAN por producto y "12*código".
 * Sin Frigorífico, venta en ruta, Freezer ni Planta. Despiece queda para la carnicería del súper.
 */
export function isSupermercado(profile: UserProfile | null): boolean {
  return companySystem(profile) === "supermercado";
}
const SUPERMERCADO_HIDDEN: Permission[] = ["frigo.manage", "route.sell", "freezer.manage", "planta.manage"];

export type CompanySystem = "comercial" | "reparto" | "frigorifico" | "envasado" | "fiambreria" | "supermercado";
export function companySystem(profile: UserProfile | null): CompanySystem {
  if (profile?.features?.includes("sistema_frigorifico")) return "frigorifico";
  if (profile?.features?.includes("sistema_envasado")) return "envasado";
  if (profile?.features?.includes("sistema_fiambreria")) return "fiambreria";
  if (profile?.features?.includes("sistema_supermercado")) return "supermercado";
  if (profile?.features?.includes("reparto")) return "reparto";
  return "comercial";
}

/** La empresa tiene la pantalla a pedido, incluida en Full o en su sistema. */
export function hasCompanyFeature(profile: UserProfile | null, feature: string): boolean {
  if (profile && feature === "frigorifico" && planAllows(profile, "full")) return true;
  if (profile?.features?.includes(feature)) return true;
  if (isFrigoSystem(profile)) return FRIGO_FEATURES.includes(feature);
  return isReparto(profile) && REPARTO_FEATURES.includes(feature);
}

/** companies.features 'pedidos_tienda' (migración 196): el dueño/administrador también carga pedidos y los cobra en Mostrador. */
export function ordersForOwner(profile: UserProfile | null): boolean {
  return Boolean(profile?.features?.includes("pedidos_tienda"));
}

/** companies.features 'delivery' (migración 278, junto con 'pedidos'): tablero de envíos, cadetes y rendición. */
export function deliveryEnabled(profile: UserProfile | null): boolean {
  return Boolean(profile?.features?.includes("delivery") && profile.features.includes("pedidos"));
}

/** Con la función clientes_cajero_pagos, el cajero accede a la pantalla Clientes completa (como admin, con pagos). */
export function cashierFullCustomers(profile: UserProfile | null): boolean {
  return Boolean(profile?.role === "cashier" && profile.features?.includes("clientes_cajero_pagos"));
}

/** Con clientes_cajero el cajero entra a Clientes sin pagos; con clientes_cajero_pagos tiene Clientes completo (con pagos). */
function cashierCustomers(profile: UserProfile, permission: Permission): boolean {
  if (profile.role !== "cashier") return false;
  if (permission === "customers.manage") {
    return Boolean(profile.features?.includes("clientes_cajero") || profile.features?.includes("clientes_cajero_pagos"));
  }
  if (permission === "customers.payments") {
    return Boolean(profile.features?.includes("clientes_cajero_pagos"));
  }
  return false;
}

export function can(profile: UserProfile | null, permission: Permission) {
  if (!profile) return false;
  const minPlan = PERMISSION_MIN_PLAN[permission];
  if (minPlan && !planAllows(profile, minPlan)) return false;
  const onlyPlan = PERMISSION_ONLY_PLAN[permission];
  if (onlyPlan && profilePlan(profile) !== onlyPlan) return false;
  const permissions = rolePermissions[profile.role];
  const grantedByRole = permissions.includes("*") || permissions.includes(permission) || cashierCustomers(profile, permission);
  if (!grantedByRole) return false;
  // Empresa que no usa una pantalla (ej. La primera, fiambres: sin Despiece ni Recetas): companies.features
  // "no:<permiso>" se lo saca a TODOS sus usuarios, también a los que se creen después.
  if (profile.features?.includes(`no:${permission}`)) return false;
  // Negocio que no es carnicería (migración 196): sin Despiece ni Balanzas; Frigorífico viene desde Full.
  const frigoIncludedInPlan = permission === "frigo.manage" && planAllows(profile, "full");
  if (isNotButcher(profile) && NOT_BUTCHER_HIDDEN.includes(permission) && !frigoIncludedInPlan) return false;
  // Sistema de Reparto (246): sin Mostrador, Despiece, balanzas, recetas, freezer ni planta.
  if (isReparto(profile) && REPARTO_HIDDEN.includes(permission) && !frigoIncludedInPlan) return false;
  // Sistema Frigorífico (247): sin Mostrador, venta en ruta, Despiece, balanzas, recetas, freezer ni entre locales.
  if (isFrigoSystem(profile) && FRIGO_HIDDEN.includes(permission)) return false;
  // Sistema Envasado (249): sin venta en ruta, Freezer ni balanzas.
  if (isEnvasado(profile) && ENVASADO_HIDDEN.includes(permission) && !frigoIncludedInPlan) return false;
  // Sistema Fiambrería (250): sin Despiece, venta en ruta, Freezer ni Planta.
  if (isFiambreria(profile) && FIAMBRERIA_HIDDEN.includes(permission) && !frigoIncludedInPlan) return false;
  // Sistema Supermercado (252): sin venta en ruta, Freezer ni Planta.
  if (isSupermercado(profile) && SUPERMERCADO_HIDDEN.includes(permission) && !frigoIncludedInPlan) return false;
  // denied_permissions solo puede sacar permisos que el rol ya daba, nunca agregar.
  return !profile.denied_permissions?.includes(permission);
}

/** Inicio puede mostrar los importes de Clientes a solo lectura sin abrir la pantalla ni sus acciones de escritura. */
export function canViewDashboardCustomers(profile: UserProfile | null): boolean {
  if (can(profile, "customers.manage")) return true;
  return Boolean(profile?.role === "readonly"
    && can(profile, "dashboard.view")
    && planAllows(profile, "estandar")
    && !profile.features?.includes("no:customers.manage")
    && !profile.denied_permissions?.includes("customers.manage"));
}

/** Casilla independiente de Clientes: habilita la venta a cuenta dentro de Mostrador. */
export function canSellOnAccountFromPos(profile: UserProfile | null): boolean {
  return Boolean(profile?.features?.includes("venta_cuenta_mostrador")
    && can(profile, "pos.sell") && companySystem(profile) === "comercial"
    && !profile.features.includes("sin_carniceria") && planAllows(profile, "estandar")
    && ["cashier", "owner", "admin"].includes(profile.role));
}

/** Cobros de cuenta corriente en Mostrador, independientes de vender a cuenta y de Clientes. */
export function canCollectCustomerFromPos(profile: UserProfile | null): boolean {
  return Boolean(profile?.features?.includes("cobro_cuenta_mostrador")
    && can(profile, "pos.sell") && can(profile, "pos.collect_customer")
    && companySystem(profile) === "comercial" && !profile.features.includes("sin_carniceria")
    && ["cashier", "owner", "admin"].includes(profile.role));
}

/** Permiso requerido para cada página del menú — fuente única de verdad para el tipo Page. */
export const PAGE_PERMISSIONS = {
  dashboard: "dashboard.view",
  // Venta en ruta (migración 161), a pedido: va antes de Mostrador para que el vendedor del camión entre directo acá.
  route: "route.sell",
  sale: "pos.sell",
  // Pedidos de clientes (migración 187, a pedido): el cuaderno de cada local, solo cajero y encargado (PAGE_ONLY_ROLES).
  orders: "orders.view",
  branches: "branches.manage",
  products: "products.view",
  // Piezas (migración 251, Sistema Fiambrería): abrir y terminar hormas y bondiolas, con su merma. También la cajera.
  pieces: "products.view",
  // Códigos de barras (migración 252, Sistema Supermercado): dueño, administrador y encargado (la base exige lo mismo).
  barcodes: "purchases.manage",
  // Promociones (migración 255, Sistema Supermercado): dueño, administrador y encargado (la base exige lo mismo).
  promotions: "purchases.manage",
  // Cupones (migración 265, Sistema Supermercado): dueño, administrador y encargado (la base exige lo mismo).
  coupons: "purchases.manage",
  // Tienda online (migración 266, Sistema Supermercado): la configura el dueño o un administrador.
  online_store: "branches.manage",
  // Órdenes de compra (migración 256, Sistema Supermercado): dueño, administrador y encargado.
  purchase_orders: "purchases.manage",
  // Inventario con lector (256): quien ajusta stock.
  stock_take: "inventory.adjust",
  // Vencimientos y mermas (migración 261): quien ajusta stock (la base exige dueño, administrador, encargado o producción).
  expiries: "inventory.adjust",
  // Padrones de IIBB (migración 257, Sistema Supermercado): dueño y administrador (la base exige lo mismo).
  iibb: "invoicing.manage",
  // Reportes de cadena (migración 258, Sistema Supermercado): dueño y administrador (la base exige lo mismo).
  chain_report: "profitability.view",
  // Programa de puntos (258): configurarlo es del dueño o administrador; la caja lo usa sin entrar acá.
  loyalty: "customers.manage",
  // Remitos X (migración 259, Sistema Supermercado): buscarlos y reimprimirlos; también la cajera.
  remitos: "sales.create",
  shifts: "sales.create",
  inventory: "inventory.view",
  purchases: "purchases.manage",
  treasury: "treasury.manage",
  reconciliation: "treasury.manage",
  // Cheques (migración 150, plan Full): la base exige dueño/admin.
  cheques: "treasury.manage",
  invoicing: "invoicing.manage",
  // Contable (migración 155, plan Full).
  accounting: "accounting.view",
  employees: "employees.manage",
  profitability: "profitability.view",
  carcass: "carcass.manage",
  recipes: "recipes.manage",
  scales: "scales.manage",
  creditors: "creditors.manage",
  customers: "customers.manage",
  // "¿Cómo voy?" (2026-12): primera pestaña de Reportes; dueño/admin ven la plata, el encargado solo ventas.
  overview: "reports.view",
  reports: "reports.view",
  export: "reports.view",
  import: "import.data",
  users: "users.manage",
  audit: "audit.view",
  // A pedido (migración 143): además del permiso, la empresa tiene que tener la pantalla en companies.features.
  accounts: "treasury.manage",
  expenses: "treasury.manage",
  // A pedido (Martínez): ventas a cuenta de un período con detalle y PDF.
  sales_report: "customers.manage",
  route_trucks: "treasury.manage",
  // Recorridos (migración 245, módulo Reparto): pestaña de Camiones. La hoja de ruta del repartidor va en Venta en ruta.
  delivery_routes: "treasury.manage",
  // Frigorífico (migración 169; incluido desde Full en la 314): stock de medias por tropa, garrón y kilo.
  frigorifico: "frigo.manage",
  // Mercadería entre locales (migración 190, plan Empresa): la pantalla del local. Dueño y administrador la usan
  // como pestaña de Sucursales (PAGE_ONLY_ROLES).
  transfers: "transfers.manage",
  // Planta (migración 194, plan Planta): envasar con etiqueta, paquetes y despachar escaneando.
  planta: "planta.manage",
  // Freezer (migración 214, a pedido): qué hay guardado en el freezer del local; sale solo al venderlo en Mostrador.
  freezer: "freezer.manage",
  // WhatsApp (migración 217, a pedido): los mensajes del WhatsApp del local, contestar y mandar la lista de precios.
  whatsapp: "whatsapp.use"
} as const satisfies Record<string, Permission>;

export type Page = keyof typeof PAGE_PERMISSIONS;

/** Pantallas a pedido; Frigorífico también viene incluido desde Full. */
const PAGE_REQUIRED_FEATURE: Partial<Record<string, string>> = { accounts: "cuentas", expenses: "gastos", sales_report: "reporte_ventas", route: "venta_ruta", route_trucks: "venta_ruta", delivery_routes: "venta_ruta", frigorifico: "frigorifico", orders: "pedidos", freezer: "freezer", pieces: "sistema_fiambreria", barcodes: "sistema_supermercado", promotions: "sistema_supermercado", coupons: "sistema_supermercado", online_store: "sistema_supermercado", purchase_orders: "sistema_supermercado", stock_take: "sistema_supermercado", expiries: "sistema_supermercado", iibb: "sistema_supermercado", chain_report: "sistema_supermercado", loyalty: "sistema_supermercado", remitos: "sistema_supermercado" };

/** WhatsApp en la caja (migraciones 217 y 241): viene con el plan Full o más; a un plan menor se le prende a pedido
 * (companies.features 'whatsapp'). Igual que whatsapp_company_enabled en la base. */
export function whatsappEnabled(profile: UserProfile | null): boolean {
  return Boolean(profile?.features?.includes("whatsapp")) || planAllows(profile, "full");
}

/** Pantallas que son solo del local, no de la administración: ni el dueño ("*") ni el administrador las ven.
 * Pedidos (migración 187) es el cuaderno de cada sucursal: solo cajero y encargado (la base exige lo mismo). */
const PAGE_ONLY_ROLES: Partial<Record<string, UserProfile["role"][]>> = { orders: ["cashier", "manager"], transfers: ["manager", "cashier", "production"] };

export function canAccessPage(profile: UserProfile | null, page: Page) {
  if (page === "audit") return false;
  const onlyRoles = PAGE_ONLY_ROLES[page];
  // Pedidos para tienda (196): el dueño y el administrador también (la base exige lo mismo).
  const ownerOrders = page === "orders" && ordersForOwner(profile) && (profile?.role === "owner" || profile?.role === "admin");
  if (onlyRoles && !ownerOrders && (!profile || !onlyRoles.includes(profile.role))) return false;
  // Pantalla suelta escondida para toda la empresa (2026-11-20, Fabrica: Exportar comparte reports.view con Reportes,
  // así que "no:reports.view" se llevaría las dos). companies.features "no:page:<página>". Solo web.
  if (profile?.features?.includes(`no:page:${page}`) && !(page === "frigorifico" && planAllows(profile, "full"))) return false;
  if (isReparto(profile) && !REPARTO_PAGES.includes(page)) return false;
  if (isFrigoSystem(profile) && !FRIGO_PAGES.includes(page)) return false;
  const feature = PAGE_REQUIRED_FEATURE[page];
  if (feature && !hasCompanyFeature(profile, feature)) return false;
  if (page === "whatsapp" && !whatsappEnabled(profile)) return false;
  const minPlan = PAGE_MIN_PLAN[page];
  if (minPlan && !planAllows(profile, minPlan)) return false;
  return can(profile, PAGE_PERMISSIONS[page]);
}

/** Pantalla escondida en UN local solo (2026-12-01, Della Finca: la Planta no vende, sin Mostrador en el menú).
 * companies.features "no:page:<página>@<id del local>". Solo web y solo el menú: en los otros locales sigue igual. */
export function hiddenInBranch(profile: UserProfile | null, page: Page, branchId: string | null | undefined) {
  return Boolean(branchId && profile?.features?.includes(`no:page:${page}@${branchId}`));
}

/** Primera página del menú a la que el perfil tiene acceso — para no aterrizar a un rol como "cashier" en Inicio, que ya no ve. */
export function firstAccessiblePage(profile: UserProfile | null): Page {
  // Sistema Frigorífico (247): no tiene Inicio, entra directo a la pantalla Frigorífico (su Resumen hace de inicio).
  if (isFrigoSystem(profile) && canAccessPage(profile, "frigorifico")) return "frigorifico";
  const order = Object.keys(PAGE_PERMISSIONS) as Page[];
  return order.find((page) => canAccessPage(profile, page)) ?? "dashboard";
}
