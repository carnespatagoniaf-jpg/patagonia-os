// Sistema de cada empresa (Comercial, Reparto 219, Frigorífico 232): qué marcas de companies.features hay que prender
// o apagar para pasar de uno a otro. Lógica pura, para probarla sin Supabase.
import type { CompanySystem } from "../auth/permissions";

export const SYSTEM_LABELS: Record<CompanySystem, string> = { comercial: "Comercial", reparto: "Reparto", frigorifico: "Frigorífico" };

/** El mismo criterio que companySystem() en permissions.ts, pero sobre la lista de marcas del panel. */
export function systemOfFeatures(features: readonly string[]): CompanySystem {
  if (features.includes("sistema_frigorifico")) return "frigorifico";
  if (features.includes("reparto")) return "reparto";
  return "comercial";
}

/**
 * Cambios a mandar, en orden, para que la empresa quede en `target` con una sola marca de sistema.
 * Frigorífico también prende 'frigorifico': la base (169) solo deja usar las tablas frigo_* con esa marca.
 * Volver a Comercial no apaga 'frigorifico' (queda la pantalla, como tenían antes los frigoríficos) ni borra nada.
 */
export function systemFeatureSteps(features: readonly string[], target: CompanySystem): Array<{ feature: string; enabled: boolean }> {
  const steps: Array<{ feature: string; enabled: boolean }> = [];
  const want = (feature: string, enabled: boolean) => {
    if (features.includes(feature) !== enabled) steps.push({ feature, enabled });
  };
  want("reparto", target === "reparto");
  want("sistema_frigorifico", target === "frigorifico");
  if (target === "frigorifico") want("frigorifico", true);
  return steps;
}

export const SYSTEM_DESCRIPTIONS: Record<CompanySystem, string> = {
  comercial: "Vuelve a ver el menú de la carnicería. No se borra nada.",
  reparto:
    "Va a ver solo el menú de Reparto: Hoja de ruta, Camiones y Recorridos, Clientes, Productos y stock, Compras, Caja, Reportes y Usuarios. Mostrador, Despiece y Sucursales desaparecen. No se borra nada.",
  frigorifico:
    "Va a ver solo el menú del Frigorífico: Frigorífico (DT, faena, cámaras, salidas y trazabilidad), Envasado, Clientes, Reporte de ventas, Facturas y REC, Productos y stock, Compras, Caja y Gastos, Deudas, Reportes, Empleados y Usuarios. Mostrador, Despiece y balanzas desaparecen. Si además tiene carnicerías con mostrador, dejalo en Comercial con la pantalla Frigorífico. No se borra nada."
};
