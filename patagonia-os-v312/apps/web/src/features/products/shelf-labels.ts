// Carteles de góndola en masa (Supermercado, etapa 3): una hoja A4 con 3 × 7 etiquetas (70 × 42 mm) para cortar,
// con nombre, precio, unidad, código y la promoción del producto si tiene una. Lógica pura: devuelve el HTML que se
// imprime desde un iframe (como el cartel A4 de Precios).
import { formatPosterPrice } from "./price-poster";

export interface ShelfLabel {
  name: string;
  code: string;
  price: number;
  /** "el kilo", "la unidad", "la caja". */
  detail: string;
  /** Texto corto de la promoción ("2x1", "2da al 50 %"), o null. */
  promo: string | null;
}

export const LABELS_PER_PAGE = 21;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** Tamaño del nombre en pt: los largos bajan para entrar en dos líneas. */
export function shelfNameSize(name: string): number {
  if (name.length <= 18) return 13;
  if (name.length <= 30) return 11;
  if (name.length <= 44) return 9.5;
  return 8;
}

export function buildShelfLabelsHtml(labels: ShelfLabel[], business: string): string {
  const cells = labels
    .map(
      (l) => `<div class="cell">
  <div class="name" style="font-size:${shelfNameSize(l.name)}pt">${escapeHtml(l.name)}</div>
  ${l.promo ? `<div class="promo">${escapeHtml(l.promo)}</div>` : ""}
  <div class="price">${escapeHtml(formatPosterPrice(l.price))}</div>
  <div class="foot"><span>${escapeHtml(l.detail)}</span><span>${escapeHtml(l.code)}</span></div>
</div>`
    )
    .join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Carteles de góndola · ${escapeHtml(business)}</title>
<style>
@page { size: A4; margin: 6mm 0 0 0; }
* { box-sizing: border-box; }
body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; }
.sheet { display: grid; grid-template-columns: repeat(3, 70mm); grid-auto-rows: 42mm; }
.cell { border: 0.2mm dashed #999; padding: 2.5mm 3mm; display: flex; flex-direction: column; overflow: hidden; break-inside: avoid; }
.name { font-weight: 700; line-height: 1.1; max-height: 2.3em; overflow: hidden; }
.promo { margin-top: 1mm; align-self: flex-start; background: #000; color: #fff; font-weight: 800; font-size: 10pt; padding: 0.5mm 2mm; border-radius: 1mm; }
.price { margin-top: auto; font-size: 24pt; font-weight: 800; line-height: 1; }
.foot { display: flex; justify-content: space-between; font-size: 7.5pt; margin-top: 1mm; }
</style></head><body><div class="sheet">
${cells}
</div></body></html>`;
}
