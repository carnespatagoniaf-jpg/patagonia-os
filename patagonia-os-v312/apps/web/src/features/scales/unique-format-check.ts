import { decodeStandardItem, matchesStandardLabel, UNIQUE_ITEM_FORMAT } from "./sale/standard-item-barcode";

/** Kilos de la etiqueta escritos por la persona ("0,215", "1.740", "2") a gramos enteros, o null. */
export function gramsFromPrinted(text: string): number | null {
  const t = text.trim().replace(/\s/g, "");
  if (!/^\d+([.,]\d{1,3})?$/.test(t)) return null;
  const grams = Math.round(Number(t.replace(",", ".")) * 1000);
  return grams > 0 ? grams : null;
}

/** Resultado de la prueba de etiqueta: compara lo escaneado contra lo IMPRESO en el papel (no contra el código mismo). */
export function checkUniqueLabel(scanned: string, printedPlu: string, printedKilos: string): { ok: boolean; message: string } {
  const code = scanned.trim();
  if (!code.startsWith(UNIQUE_ITEM_FORMAT.prefix)) {
    return { ok: false, message: `La etiqueta empieza con ${code.slice(0, 2) || "?"}, no con ${UNIQUE_ITEM_FORMAT.prefix}: la balanza todavía no tiene el formato de Patagonia.` };
  }
  const decoded = decodeStandardItem(code, UNIQUE_ITEM_FORMAT, 99999);
  if (!decoded) return { ok: false, message: "El código no se pudo leer (verificador o peso inválido). Volvé a escanearlo." };
  const plu = Number(printedPlu.trim());
  const grams = gramsFromPrinted(printedKilos);
  if (!Number.isInteger(plu) || plu <= 0 || grams === null) return { ok: false, message: "Escribí el N.º de producto y los kilos tal como están impresos en el papel." };
  if (!matchesStandardLabel(code, UNIQUE_ITEM_FORMAT, 99999, { plu, grams })) {
    return { ok: false, message: `No coincide: el código dice producto ${decoded.plu} y ${(decoded.grams / 1000).toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg, y el papel dice producto ${plu} y ${(grams / 1000).toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg. No cobres con esta balanza y avisá a soporte.` };
  }
  return { ok: true, message: `Coincide: producto ${plu}, ${(grams / 1000).toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg. La balanza imprime con el formato de Patagonia y la caja la lee bien.` };
}
