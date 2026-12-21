/**
 * Ajustes de balanza por cliente (auditoría del 02/12/2026, A-07). Antes eran listas de empresas y sucursales escritas
 * en el código (había que publicar para sumar un cliente); desde la migración 276 son textos en companies.features:
 *
 *   balanza_systel_piloto          Systel por cable: Stock → Balanza y leer el detalle del TOTAL en Mostrador.
 *   balanza_report_peso            Kretz Report imprime el PESO por kilo; Mostrador cobra kilos × precio (Carplat).
 *   balanza_report_pesos           Kretz Report en 2-5-5 con importe en pesos enteros, junto a una Aura (El Abastero).
 *   balanza_report_plu5            Kretz Report por USB/Bluetooth igual que por red: "21" + producto 5 + gramos 5 (Oliem).
 *   balanza_rpx_escuchar           Report vieja RPX: botón "Escuchar la balanza" y flag decimal 0 (Darío, Don Raúl).
 *   balanza_aura_22@<sucursal>     Esa sucursal tiene una Aura con inicio "22" (comparte local con una Report).
 *   balanza_agrega_cualquiera      Cualquier usuario de la empresa (no solo dueño/admin) puede agregar una balanza
 *                                  (Carnes Patagonia, 19/12/2026, migración 302; se prende en Pantallas a pedido). Cambiar nombre y quitar siguen siendo
 *                                  de dueño/admin.
 *
 * Por qué cada uno: Carplat (18/11) envasa con días de anticipación y el precio lo pone el sistema; El Abastero (24/11)
 * tiene Report en pesos enteros junto a una Aura en centavos, y la Aura con "22" (25/11) para no chocar con la Report
 * "20"; Oliem (25/11) tiene una Report por red y otra por USB con códigos 6000-6xxx; Darío (02/12) tiene una RPX vieja
 * que imprime 240.00 en vez de 24000 con el flag decimal 2.
 *
 * Para habilitar un cliente: update companies set features = array_append(features, '<ajuste>') where id = '<empresa>';
 */
export const SCALE_FLAG = {
  systelPilot: "balanza_systel_piloto",
  reportWeight: "balanza_report_peso",
  reportPesos: "balanza_report_pesos",
  reportPlu5: "balanza_report_plu5",
  rpxListen: "balanza_rpx_escuchar",
  anyRoleAdds: "balanza_agrega_cualquiera"
} as const;
export type ScaleFlag = (typeof SCALE_FLAG)[keyof typeof SCALE_FLAG];

// Los ajustes de la empresa con la sesión abierta, para el código que no es pantalla (motor de balanzas, lectura del
// formato del local). Lo carga AuthProvider junto con el perfil.
let current: readonly string[] = [];

export function setScaleFeatures(features: readonly string[] | null | undefined): void {
  current = features ?? [];
}

export function hasScaleFlag(flag: ScaleFlag, features: readonly string[] | null | undefined = current): boolean {
  return (features ?? []).includes(flag);
}

export function auraPrefix22(branchId: string | null | undefined, features: readonly string[] | null | undefined = current): boolean {
  return Boolean(branchId) && (features ?? []).includes(`balanza_aura_22@${branchId}`);
}
