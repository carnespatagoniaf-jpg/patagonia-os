import { parseAmount } from "../../lib/money";

/** Mismos separadores que los demás campos monetarios; no acepta vacíos, exponentes ni texto. */
function readStockMoney(raw: string, field: "precio" | "costo"): number {
  const text = raw.trim();
  if (!/^(?:\d+(?:[,.]\d{1,2})?|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?)$/.test(text)) {
    throw new Error(`Escribí un ${field} válido, por ejemplo 12.500,50.`);
  }
  const value = parseAmount(text);
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000_000) {
    throw new Error(`El ${field} debe estar entre 0 y 1.000.000.000.`);
  }
  return value;
}

export const readRetailPrice = (raw: string) => readStockMoney(raw, "precio");
export const readCost = (raw: string) => readStockMoney(raw, "costo");
