import { parseAmount } from "../../lib/money";

/** Mismos separadores que los demás campos monetarios; no acepta vacíos, exponentes ni texto. */
export function readRetailPrice(raw: string): number {
  const text = raw.trim();
  if (!/^(?:\d+(?:[,.]\d{1,2})?|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?)$/.test(text)) {
    throw new Error("Escribí un precio válido, por ejemplo 12.500,50.");
  }
  const price = parseAmount(text);
  if (!Number.isFinite(price) || price < 0 || price > 1_000_000_000) {
    throw new Error("El precio debe estar entre 0 y 1.000.000.000.");
  }
  return price;
}
