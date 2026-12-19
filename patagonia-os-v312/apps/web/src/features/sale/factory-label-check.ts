import type { Product } from "@patagonia/domain";
import { detectScaleConfig, type ScaleConfig } from "./scale-barcode";
import { labelWeightProblem, resolveScan } from "./scan-resolve";

/**
 * Sucursal SIN formato de etiquetas calibrado: Mostrador lee con el formato Kretz de fábrica (peso). REAL cliente 157
 * (CARNEMANIA, 19/12/2026): su balanza imprime el IMPORTE ("2 00002 021565 9" = VACIO $21.565, 1,135 kg × $19.000) y
 * con el de fábrica se leía "02156" como 2,156 kg y se cobraba $40.965. Nada en el código dice si trae peso o importe,
 * así que la primera etiqueta que se lee con el formato de fábrica se le pregunta al cajero contra el papel:
 * - coincide → se guarda el de fábrica como el formato de la sucursal (no se vuelve a preguntar);
 * - no coincide → no se agrega nada y se pide el importe del papel para detectar el formato (como "Calibrar").
 * Sin dependencias de Supabase ni del navegador, para poder probarlo solo.
 */

const fmtKg = (kg: number) => kg.toLocaleString("es-AR", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const fmtMoney = (n: number) => `$${n.toLocaleString("es-AR", { maximumFractionDigits: 2 })}`;

/** Pregunta para la primera etiqueta leída con el formato de fábrica. */
export function factoryLabelQuestion(productName: string, quantity: number, unit: string, charged: number): string {
  const qty = unit === "kg" ? `${fmtKg(quantity)} kg` : `${quantity} u.`;
  return (
    `La balanza de esta sucursal todavía no tiene el formato de etiquetas configurado.\n\n` +
    `La etiqueta se leyó como: ${productName}, ${qty} = ${fmtMoney(charged)}.\n\n` +
    `¿Coincide con lo que dice el papel de la balanza (kilos e importe de ese producto)?`
  );
}

export const FACTORY_LABEL_AMOUNT_PROMPT =
  "Entonces la balanza imprime otro formato. Escribí el IMPORTE que dice el papel para ESE producto (solo ese renglón, no el TOTAL). Ej.: 21565";

export const FACTORY_LABEL_NOT_DETECTED =
  "No se agregó nada. No se pudo detectar el formato de la etiqueta con ese importe. Buscá el producto por nombre y cargá los kilos del papel, y calibrá la balanza en Configuración (engranaje) → \"Etiquetas de la balanza\".";

/**
 * Formato de la sucursal a partir de una etiqueta y el importe del papel, o null. Solo se acepta si, leída con ese
 * formato, la etiqueta es de un producto de Patagonia, con un peso posible y con el mismo importe que dice el papel.
 */
export function calibrateFromPaperAmount(raw: string, paperAmount: number, products: Product[]): ScaleConfig | null {
  if (!(paperAmount > 0)) return null;
  const config = detectScaleConfig(raw.trim(), paperAmount, "amount");
  if (!config) return null;
  const r = resolveScan(raw, products, config);
  if (r.type !== "label" || r.amount === undefined) return null;
  if (Math.abs(r.amount - paperAmount) > 0.01) return null;
  if (labelWeightProblem(r.product.unit, r.quantity) !== null) return null;
  return config;
}
