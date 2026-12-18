import type { ScaleConfig } from "../sale/scale-barcode";
import { configFromSystelTemplate } from "../sale/systel-label-format";

/**
 * Formato de etiquetas de la sucursal a partir de lo que informa la Systel al conectarla en "Mis balanzas".
 *
 * Por qué (real Punto Carne 2, 02/12/2026): la Cuora Max imprime "20" + producto en 3 cifras + kilos en 7
 * ("2002200002158" = producto 22, 0,215 kg). Patagonia leía la etiqueta con el formato de fábrica (1+5+5) y decía
 * "producto N.º 220"; "Calibrar" en Mostrador tampoco servía (elegía el producto en 5 cifras). La balanza ya le
 * dice a Patagonia su formato al conectarla (E_P), pero solo se guardaba en esa computadora y solo lo usaban las
 * empresas de la prueba piloto. Ahora, si la sucursal NO tiene formato guardado, se guarda ese.
 *
 * Nunca se pisa un formato que la sucursal ya tiene (calibrado a mano o de otra balanza): si es distinto, solo se
 * avisa a soporte. Sin formato que Patagonia entienda sin suponer (ver configFromSystelTemplate), no se guarda nada.
 */

export type SystelBranchFormatDecision =
  | { action: "guardar"; config: ScaleConfig; template: string }
  | { action: "igual" }
  | { action: "distinto"; config: ScaleConfig; template: string }
  | { action: "nada"; reason: string };

export function sameScaleConfig(a: ScaleConfig, b: ScaleConfig): boolean {
  return (
    a.prefixLength === b.prefixLength &&
    a.pluLength === b.pluLength &&
    a.weightLength === b.weightLength &&
    Number(a.weightDivisor) === Number(b.weightDivisor) &&
    a.totalLength === b.totalLength &&
    a.payloadType === b.payloadType
  );
}

/** `current` = el formato guardado de la sucursal (null = nunca se guardó ninguno: se usa el de fábrica). */
export function systelBranchFormat(weighedTemplate: string | null | undefined, current: ScaleConfig | null): SystelBranchFormatDecision {
  const template = (weighedTemplate ?? "").trim();
  if (!template) return { action: "nada", reason: "la balanza no informó su formato de pesables" };
  const config = configFromSystelTemplate(template);
  if (!config) return { action: "nada", reason: `formato de pesables que Patagonia no lee solo (${template})` };
  if (!current) return { action: "guardar", config, template };
  return sameScaleConfig(current, config) ? { action: "igual" } : { action: "distinto", config, template };
}
