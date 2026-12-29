import { ArrowLeftRight, BarChart3, Banknote, Beef, BookOpenCheck, Boxes, ClipboardList, FileText, HandCoins, Handshake, Truck, KeyRound, Landmark, MapPin, MessageCircle, NotebookPen, Upload, Package, PackagePlus, Receipt, Snowflake, Tag, Users, Wallet } from "lucide-react";
import type { Page } from "../features/auth/permissions";

export type NavItem = {
  page: Page;
  label: string;
  icon: typeof BarChart3;
  /**
   * Botón que junta varias pantallas (menú más simple, aprobado por el dueño el 30/10): abre la primera que la persona
   * puede ver y arriba muestra pestañas con las demás. Cada pestaña mantiene su propio permiso y plan. Si la persona
   * puede ver UNA sola, el botón lleva el nombre de esa pantalla (una cajera o un plan Estándar no ven "Contable" si
   * solo tienen Facturas).
   */
  tabs?: Array<{ page: Page; label: string }>;
};

/** Agrupado por tarea (no por tabla/permiso) para que el menú no sea una
 * lista plana de 15 ítems -- las tres pantallas de venta (Mostrador, Turnos,
 * Clientes) quedan juntas en vez de dispersas, etc. "Inicio" va suelto,
 * sin encabezado de grupo. */
export const navGroups: Array<{ heading: string | null; items: NavItem[] }> = [
  { heading: null, items: [{ page: "dashboard", label: "Inicio", icon: BarChart3 }] },
  {
    heading: "Ventas",
    items: [
      { page: "sale", label: "Mostrador", icon: Receipt },
      // Solo para la empresa con 'whatsapp' en companies.features (migración 217). El menú muestra cuántos sin leer hay.
      { page: "whatsapp", label: "WhatsApp", icon: MessageCircle },
      // Solo para la empresa con 'pedidos' en companies.features (migración 187). El menú muestra cuántos hay hoy.
      { page: "orders", label: "Pedidos", icon: NotebookPen },
      { page: "route", label: "Venta en ruta", icon: Truck },
      { page: "route_trucks", label: "Camiones", icon: Truck, tabs: [{ page: "route_trucks", label: "Camiones" }, { page: "delivery_routes", label: "Recorridos" }] },
      { page: "customers", label: "Clientes", icon: Handshake },
      { page: "sales_report", label: "Reporte de ventas", icon: ClipboardList }
    ]
  },
  {
    heading: "Producto y stock",
    items: [
      { page: "products", label: "Productos", icon: Tag },
      { page: "inventory", label: "Stock", icon: Boxes, tabs: [{ page: "inventory", label: "Stock" }, { page: "freezer", label: "Freezer" }, { page: "recipes", label: "Recetas" }] },
      { page: "purchases", label: "Compras", icon: PackagePlus },
      // Plan Empresa (migración 190): encargado, cajero y producción. El dueño lo ve en Sucursales.
      { page: "transfers", label: "Entre locales", icon: ArrowLeftRight },
      { page: "carcass", label: "Despiece", icon: Beef },
      // Plan Planta (migración 194): envasar con etiqueta y despachar paquetes escaneando.
      { page: "planta", label: "Planta", icon: Package },
      // Incluido desde Full; también se puede habilitar a pedido en planes menores.
      { page: "frigorifico", label: "Frigorífico", icon: Snowflake }
      // "Balanzas" (features/scales, el Scale Manager) está escondida desde el
      // 2026-09-30: duplicaba lo que ya
      // anda (Productos/Stock → "Balanza por cable" y el engranaje de
      // Mostrador). Se vuelve a mostrar agregando acá
      // la entrada de la página "scales" con el ícono Scale (importándolo)
      // si se decide que sea el único lugar (el envío de precios se probó una vez
      // con una Kretz Report LT real; el peso de la Aura, nunca).
    ]
  },
  {
    heading: "Finanzas",
    items: [
      { page: "treasury", label: "Tesorería", icon: Wallet },
      { page: "accounts", label: "Reporte de cuentas", icon: ClipboardList },
      { page: "expenses", label: "Gastos", icon: Banknote },
      { page: "reconciliation", label: "Bancos", icon: Landmark, tabs: [{ page: "reconciliation", label: "Conciliación" }, { page: "cheques", label: "Cheques" }] },
      { page: "accounting", label: "Contable", icon: BookOpenCheck, tabs: [{ page: "accounting", label: "Contable" }, { page: "invoicing", label: "Facturas" }] },
      { page: "creditors", label: "Deudas", icon: HandCoins }
    ]
  },
  {
    heading: "Equipo",
    items: [
      { page: "branches", label: "Sucursales", icon: MapPin },
      { page: "employees", label: "Empleados", icon: Users },
      { page: "users", label: "Usuarios", icon: KeyRound }
    ]
  },
  {
    heading: "Reportes",
    items: [
      { page: "reports", label: "Reportes", icon: FileText, tabs: [{ page: "overview", label: "¿Cómo voy?" }, { page: "reports", label: "Reportes" }, { page: "profitability", label: "Rentabilidad" }] },
      { page: "import", label: "Importar y exportar", icon: Upload, tabs: [{ page: "import", label: "Importar" }, { page: "export", label: "Exportar" }] }
    ]
  }
];

/**
 * Menú del Sistema de Reparto (migración 246, companies.features 'reparto'): otro producto, corto, aprobado por el dueño
 * el 29/11/2026. Sin Mostrador, Despiece, Sucursales ni balanzas. Pedidos se suma en la etapa 2.
 */
export const repartoNavGroups: Array<{ heading: string | null; items: NavItem[] }> = [
  { heading: null, items: [{ page: "dashboard", label: "Inicio", icon: BarChart3 }] },
  {
    heading: "Reparto",
    items: [
      { page: "route", label: "Hoja de ruta", icon: MapPin },
      { page: "route_trucks", label: "Camiones", icon: Truck, tabs: [{ page: "route_trucks", label: "Camiones" }, { page: "delivery_routes", label: "Recorridos" }] },
      { page: "customers", label: "Clientes", icon: Handshake }
    ]
  },
  {
    heading: "Mercadería",
    items: [
      { page: "inventory", label: "Productos y stock", icon: Boxes, tabs: [{ page: "inventory", label: "Stock" }, { page: "products", label: "Precios" }] },
      { page: "purchases", label: "Compras", icon: PackagePlus },
      { page: "frigorifico", label: "Frigorífico", icon: Snowflake }
    ]
  },
  {
    heading: "Plata",
    items: [
      { page: "treasury", label: "Caja", icon: Wallet, tabs: [{ page: "treasury", label: "Caja" }, { page: "expenses", label: "Gastos" }] },
      { page: "sales_report", label: "Reportes", icon: FileText, tabs: [{ page: "sales_report", label: "Ventas" }, { page: "reports", label: "Generales" }, { page: "invoicing", label: "Facturas" }] }
    ]
  },
  { heading: "Equipo", items: [{ page: "users", label: "Usuarios", icon: KeyRound }] }
];

/**
 * Menú del Sistema Frigorífico (migración 247, companies.features 'sistema_frigorifico'): tercer producto, pedido por el
 * dueño el 29/11/2026. Sin Inicio (entra a Frigorífico, cuyo Resumen hace de inicio), sin Mostrador, Despiece ni balanzas.
 * El REC (Remito Electrónico Cárnico) está dentro de Facturas.
 */
export const frigoNavGroups: Array<{ heading: string | null; items: NavItem[] }> = [
  {
    heading: "Planta",
    items: [
      { page: "frigorifico", label: "Frigorífico", icon: Snowflake },
      // Plan Planta (migración 194): envasar con etiqueta y despachar paquetes escaneando.
      { page: "planta", label: "Envasado", icon: Package }
    ]
  },
  {
    heading: "Ventas",
    items: [
      { page: "customers", label: "Clientes", icon: Handshake },
      { page: "sales_report", label: "Reporte de ventas", icon: ClipboardList },
      { page: "invoicing", label: "Facturas y REC", icon: FileText }
    ]
  },
  {
    heading: "Mercadería",
    items: [
      { page: "inventory", label: "Productos y stock", icon: Boxes, tabs: [{ page: "inventory", label: "Stock" }, { page: "products", label: "Precios" }] },
      { page: "purchases", label: "Compras", icon: PackagePlus }
    ]
  },
  {
    heading: "Plata",
    items: [
      { page: "treasury", label: "Caja", icon: Wallet, tabs: [{ page: "treasury", label: "Caja" }, { page: "expenses", label: "Gastos" }] },
      { page: "creditors", label: "Deudas", icon: HandCoins },
      { page: "reports", label: "Reportes", icon: BarChart3 }
    ]
  },
  {
    heading: "Equipo",
    items: [
      { page: "employees", label: "Empleados", icon: Users },
      { page: "users", label: "Usuarios", icon: KeyRound }
    ]
  }
];

/**
 * Menú del Sistema Envasado (migración 249, companies.features 'sistema_envasado', plan Planta): arranca por la planta
 * (envasar, vencimientos, mandar a los locales) y sigue como una carnicería con varios locales de autoservicio.
 */
export const envasadoNavGroups: Array<{ heading: string | null; items: NavItem[] }> = [
  { heading: null, items: [{ page: "dashboard", label: "Inicio", icon: BarChart3 }] },
  {
    heading: "Planta",
    items: [
      { page: "planta", label: "Envasado", icon: Package },
      { page: "frigorifico", label: "Frigorífico", icon: Snowflake },
      { page: "carcass", label: "Despiece", icon: Beef },
      { page: "transfers", label: "Entre locales", icon: ArrowLeftRight }
    ]
  },
  {
    heading: "Ventas",
    items: [
      { page: "sale", label: "Mostrador", icon: Receipt },
      { page: "whatsapp", label: "WhatsApp", icon: MessageCircle },
      { page: "orders", label: "Pedidos", icon: NotebookPen },
      { page: "customers", label: "Clientes", icon: Handshake },
      { page: "sales_report", label: "Reporte de ventas", icon: ClipboardList }
    ]
  },
  {
    heading: "Mercadería",
    items: [
      { page: "inventory", label: "Productos y stock", icon: Boxes, tabs: [{ page: "inventory", label: "Stock" }, { page: "products", label: "Precios" }, { page: "recipes", label: "Recetas" }] },
      { page: "purchases", label: "Compras", icon: PackagePlus }
    ]
  },
  {
    heading: "Plata",
    items: [
      { page: "treasury", label: "Caja", icon: Wallet, tabs: [{ page: "treasury", label: "Caja" }, { page: "expenses", label: "Gastos" }, { page: "accounts", label: "Cuentas" }] },
      { page: "reconciliation", label: "Bancos", icon: Landmark, tabs: [{ page: "reconciliation", label: "Conciliación" }, { page: "cheques", label: "Cheques" }] },
      { page: "accounting", label: "Contable", icon: BookOpenCheck, tabs: [{ page: "accounting", label: "Contable" }, { page: "invoicing", label: "Facturas" }] },
      { page: "creditors", label: "Deudas", icon: HandCoins }
    ]
  },
  {
    heading: "Equipo",
    items: [
      { page: "branches", label: "Locales", icon: MapPin },
      { page: "employees", label: "Empleados", icon: Users },
      { page: "users", label: "Usuarios", icon: KeyRound }
    ]
  },
  {
    heading: "Reportes",
    items: [
      { page: "reports", label: "Reportes", icon: FileText, tabs: [{ page: "reports", label: "Reportes" }, { page: "profitability", label: "Rentabilidad" }] },
      { page: "import", label: "Importar y exportar", icon: Upload, tabs: [{ page: "import", label: "Importar" }, { page: "export", label: "Exportar" }] }
    ]
  }
];

/**
 * Menú del Sistema Fiambrería (migración 250, companies.features 'sistema_fiambreria'): mostrador con balanza, sin
 * Despiece ni nada de la media res. Recetas queda para las picadas y bandejas.
 */
export const fiambreriaNavGroups: Array<{ heading: string | null; items: NavItem[] }> = [
  { heading: null, items: [{ page: "dashboard", label: "Inicio", icon: BarChart3 }] },
  {
    heading: "Ventas",
    items: [
      { page: "sale", label: "Mostrador", icon: Receipt },
      { page: "whatsapp", label: "WhatsApp", icon: MessageCircle },
      { page: "orders", label: "Pedidos", icon: NotebookPen },
      { page: "customers", label: "Clientes", icon: Handshake },
      { page: "sales_report", label: "Reporte de ventas", icon: ClipboardList }
    ]
  },
  {
    heading: "Mercadería",
    items: [
      { page: "products", label: "Precios", icon: Tag },
      { page: "inventory", label: "Stock", icon: Boxes, tabs: [{ page: "inventory", label: "Stock" }, { page: "pieces", label: "Piezas" }, { page: "recipes", label: "Picadas y bandejas" }] },
      { page: "purchases", label: "Compras", icon: PackagePlus },
      { page: "transfers", label: "Entre locales", icon: ArrowLeftRight },
      { page: "frigorifico", label: "Frigorífico", icon: Snowflake }
    ]
  },
  {
    heading: "Plata",
    items: [
      { page: "treasury", label: "Caja", icon: Wallet, tabs: [{ page: "treasury", label: "Caja" }, { page: "expenses", label: "Gastos" }, { page: "accounts", label: "Cuentas" }] },
      { page: "reconciliation", label: "Bancos", icon: Landmark, tabs: [{ page: "reconciliation", label: "Conciliación" }, { page: "cheques", label: "Cheques" }] },
      { page: "accounting", label: "Contable", icon: BookOpenCheck, tabs: [{ page: "accounting", label: "Contable" }, { page: "invoicing", label: "Facturas" }] },
      { page: "creditors", label: "Deudas", icon: HandCoins }
    ]
  },
  {
    heading: "Equipo",
    items: [
      { page: "branches", label: "Sucursales", icon: MapPin },
      { page: "employees", label: "Empleados", icon: Users },
      { page: "users", label: "Usuarios", icon: KeyRound }
    ]
  },
  {
    heading: "Reportes",
    items: [
      { page: "reports", label: "Reportes", icon: FileText, tabs: [{ page: "reports", label: "Reportes" }, { page: "profitability", label: "Rentabilidad" }] },
      { page: "import", label: "Importar y exportar", icon: Upload, tabs: [{ page: "import", label: "Importar" }, { page: "export", label: "Exportar" }] }
    ]
  }
];

/**
 * Menú del Sistema Supermercado (migración 252, companies.features 'sistema_supermercado'): caja con código de barras,
 * productos con sus EAN, compras y varias sucursales. La carnicería del súper sigue con Despiece.
 */
export const supermercadoNavGroups: Array<{ heading: string | null; items: NavItem[] }> = [
  { heading: null, items: [{ page: "dashboard", label: "Inicio", icon: BarChart3 }] },
  {
    heading: "Ventas",
    items: [
      { page: "sale", label: "Caja", icon: Receipt, tabs: [{ page: "sale", label: "Caja" }, { page: "remitos", label: "Remitos X" }] },
      { page: "customers", label: "Clientes", icon: Handshake, tabs: [{ page: "customers", label: "Clientes" }, { page: "loyalty", label: "Puntos" }] },
      { page: "orders", label: "Pedidos", icon: NotebookPen, tabs: [{ page: "orders", label: "Pedidos" }, { page: "online_store", label: "Tienda online" }] },
      { page: "whatsapp", label: "WhatsApp", icon: MessageCircle },
      { page: "sales_report", label: "Reportes", icon: ClipboardList, tabs: [{ page: "sales_report", label: "Ventas" }, { page: "chain_report", label: "Cadena" }] }
    ]
  },
  {
    heading: "Productos",
    items: [
      { page: "products", label: "Precios", icon: Tag, tabs: [{ page: "products", label: "Precios" }, { page: "promotions", label: "Promociones" }, { page: "coupons", label: "Cupones" }, { page: "barcodes", label: "Códigos de barras" }] },
      { page: "inventory", label: "Stock", icon: Boxes, tabs: [{ page: "inventory", label: "Stock" }, { page: "stock_take", label: "Inventario con lector" }, { page: "expiries", label: "Vencimientos" }, { page: "recipes", label: "Combos" }] },
      { page: "purchases", label: "Compras", icon: PackagePlus, tabs: [{ page: "purchase_orders", label: "Órdenes de compra" }, { page: "purchases", label: "Compras" }] },
      { page: "transfers", label: "Entre sucursales", icon: ArrowLeftRight },
      { page: "carcass", label: "Carnicería (despiece)", icon: Beef },
      { page: "frigorifico", label: "Frigorífico", icon: Snowflake }
    ]
  },
  {
    heading: "Plata",
    items: [
      { page: "treasury", label: "Tesorería", icon: Wallet, tabs: [{ page: "treasury", label: "Tesorería" }, { page: "expenses", label: "Gastos" }, { page: "accounts", label: "Cuentas" }] },
      { page: "reconciliation", label: "Bancos", icon: Landmark, tabs: [{ page: "reconciliation", label: "Conciliación" }, { page: "cheques", label: "Cheques" }] },
      { page: "accounting", label: "Contable", icon: BookOpenCheck, tabs: [{ page: "accounting", label: "Contable" }, { page: "invoicing", label: "Facturas" }, { page: "iibb", label: "Ingresos Brutos" }] },
      { page: "creditors", label: "Proveedores a pagar", icon: HandCoins }
    ]
  },
  {
    heading: "Equipo",
    items: [
      { page: "branches", label: "Sucursales", icon: MapPin },
      { page: "employees", label: "Empleados", icon: Users },
      { page: "users", label: "Usuarios", icon: KeyRound }
    ]
  },
  {
    heading: "Reportes",
    items: [
      { page: "reports", label: "Reportes", icon: FileText, tabs: [{ page: "reports", label: "Reportes" }, { page: "profitability", label: "Rentabilidad" }] },
      { page: "import", label: "Importar y exportar", icon: Upload, tabs: [{ page: "import", label: "Importar" }, { page: "export", label: "Exportar" }] }
    ]
  }
];

export type VisibleItem = { page: Page; label: string; icon: typeof BarChart3; pages: Page[]; tabs: Array<{ page: Page; label: string }> };

/** El botón tal como lo ve esta persona: solo las pestañas que puede abrir; null si no puede abrir ninguna. */
export function visibleItem(item: NavItem, allowed: (page: Page) => boolean): VisibleItem | null {
  if (!item.tabs) return allowed(item.page) ? { page: item.page, label: item.label, icon: item.icon, pages: [item.page], tabs: [] } : null;
  const tabs = item.tabs.filter((t) => allowed(t.page));
  if (tabs.length === 0) return null;
  return { page: tabs[0].page, label: tabs.length === 1 ? tabs[0].label : item.label, icon: item.icon, pages: tabs.map((t) => t.page), tabs };
}

