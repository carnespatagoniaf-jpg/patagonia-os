// Sistema de cada empresa (Comercial, Reparto 246, Frigorífico 247, Envasado 249): qué marcas de companies.features
// hay que prender o apagar para pasar de uno a otro, y qué plan lleva. Lógica pura, para probarla sin Supabase.
import type { CompanySystem } from "../auth/permissions";

export const SYSTEM_LABELS: Record<CompanySystem, string> = { comercial: "Comercial", reparto: "Reparto", frigorifico: "Frigorífico", envasado: "Envasado", fiambreria: "Fiambrería", supermercado: "Supermercado" };

/** El mismo criterio que companySystem() en permissions.ts, pero sobre la lista de marcas del panel. */
export function systemOfFeatures(features: readonly string[]): CompanySystem {
  if (features.includes("sistema_frigorifico")) return "frigorifico";
  if (features.includes("sistema_envasado")) return "envasado";
  if (features.includes("sistema_fiambreria")) return "fiambreria";
  if (features.includes("sistema_supermercado")) return "supermercado";
  if (features.includes("reparto")) return "reparto";
  return "comercial";
}

/**
 * Cambios a mandar, en orden, para que la empresa quede en `target` con una sola marca de sistema.
 * Frigorífico también prende 'frigorifico' para que funcione en planes menores que Full.
 * Volver a Comercial no apaga 'frigorifico' (queda la pantalla, como tenían antes los frigoríficos) ni borra nada.
 */
export function systemFeatureSteps(features: readonly string[], target: CompanySystem): Array<{ feature: string; enabled: boolean }> {
  const steps: Array<{ feature: string; enabled: boolean }> = [];
  const want = (feature: string, enabled: boolean) => {
    if (features.includes(feature) !== enabled) steps.push({ feature, enabled });
  };
  want("reparto", target === "reparto");
  want("sistema_frigorifico", target === "frigorifico");
  want("sistema_envasado", target === "envasado");
  want("sistema_fiambreria", target === "fiambreria");
  want("sistema_supermercado", target === "supermercado");
  if (target === "frigorifico") want("frigorifico", true);
  return steps;
}

export const SYSTEM_DESCRIPTIONS: Record<CompanySystem, string> = {
  comercial: "Vuelve a ver el menú de la carnicería. No se borra nada.",
  reparto:
    "Va a ver el menú de Reparto: Hoja de ruta, Camiones y Recorridos, Clientes, Productos y stock, Compras, Caja, Reportes y Usuarios. Desde Full también incluye Frigorífico. Mostrador, Despiece y Sucursales desaparecen. No se borra nada.",
  frigorifico:
    "Va a ver solo el menú del Frigorífico: Frigorífico (DT, faena, cámaras, salidas y trazabilidad), Envasado, Clientes, Reporte de ventas, Facturas y REC, Productos y stock, Compras, Caja y Gastos, Deudas, Reportes, Empleados y Usuarios. Mostrador, Despiece y balanzas desaparecen. Si además tiene carnicerías con mostrador, dejalo en Comercial con la pantalla Frigorífico. No se borra nada.",
  envasado:
    "Va a ver el menú de Envasado: arranca por la Planta (envasar con etiqueta, vencimientos, mandar a los locales), incluye Frigorífico y sigue con Mostrador, Clientes, stock, caja y reportes. Sin venta en ruta, Freezer ni balanzas. Pasa al plan Planta. No se borra nada.",
  fiambreria:
    "Va a ver el menú de Fiambrería: Mostrador con balanza, Precios (también por 100 g), Stock, Picadas y bandejas, Compras, Caja y Reportes. Desde Full también incluye Frigorífico. Sin Despiece, venta en ruta, Freezer ni Planta. En Importar tiene una plantilla con productos de fiambrería. No se borra nada.",
  supermercado:
    "Va a ver el menú de Supermercado: Caja con lector de códigos de barras, Precios y Códigos de barras (varios por producto), Stock, Compras, Entre sucursales, Tesorería y Reportes. Desde Full también incluye Frigorífico. Sin venta en ruta, Freezer ni Planta. Va con su propio precio (a definir). No se borra nada."
};

/** El sistema Envasado usa la pantalla Planta y los envíos entre locales: va con el plan Planta. */
export const SYSTEM_PLAN: Partial<Record<CompanySystem, "planta">> = { envasado: "planta" };
