// Productos dividido por categoría y la hoja de códigos para pegar en la pared (dueño 06/12/2026). Lógica pura:
// agrupa como Stock (en el orden de las categorías, "Sin categoría" al final, por código adentro) y arma el HTML
// A4 que se imprime desde un iframe (como los carteles).
import { formatPosterPrice } from "./price-poster";

export interface WallProduct {
  id: string;
  code: string;
  name: string;
  unit: "kg" | "unit" | "box";
  priceRetail: number;
  categoryId?: string | null;
}

export interface WallCategory {
  id: string;
  name: string;
}

export interface ProductGroup<T> {
  key: string;
  label: string;
  products: T[];
}

export const NO_CATEGORY_KEY = "sin-categoria";

function compareCodes(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (a.trim() !== "" && b.trim() !== "" && Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return a.localeCompare(b, "es", { numeric: true });
}

/** Grupos no vacíos, en el orden de las categorías; un producto con una categoría que ya no existe va a "Sin categoría". */
export function groupByCategory<T extends WallProduct>(products: T[], categories: WallCategory[]): ProductGroup<T>[] {
  const known = new Set(categories.map((c) => c.id));
  const byCategory = new Map<string, T[]>();
  const without: T[] = [];
  for (const p of products) {
    if (p.categoryId && known.has(p.categoryId)) {
      const list = byCategory.get(p.categoryId) ?? [];
      list.push(p);
      byCategory.set(p.categoryId, list);
    } else {
      without.push(p);
    }
  }
  const byCode = (a: T, b: T) => compareCodes(a.code, b.code);
  const groups = categories
    .map((c) => ({ key: c.id, label: c.name, products: (byCategory.get(c.id) ?? []).sort(byCode) }))
    .filter((g) => g.products.length > 0);
  if (without.length > 0) groups.push({ key: NO_CATEGORY_KEY, label: "Sin categoría", products: without.sort(byCode) });
  return groups;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

const UNIT_SHORT: Record<WallProduct["unit"], string> = { kg: "kg", unit: "u.", box: "caja" };

export interface WallListOptions {
  business: string;
  /** "06/12/2026": va en el título para saber de cuándo es la hoja. */
  date: string;
  withPrices: boolean;
}

/** Hoja A4 para la pared: código grande y nombre, por categoría, en dos columnas. Sin precio salvo que se pida. */
export function buildWallListHtml<T extends WallProduct>(groups: ProductGroup<T>[], options: WallListOptions): string {
  const sections = groups
    .map(
      (g) => `<section>
<h2>${escapeHtml(g.label)}</h2>
${g.products
  .map(
    (p) => `<div class="row"><span class="code">${escapeHtml(p.code)}</span><span class="name">${escapeHtml(p.name)}</span>${
      options.withPrices ? `<span class="price">${escapeHtml(formatPosterPrice(p.priceRetail))}<small>/${UNIT_SHORT[p.unit]}</small></span>` : ""
    }</div>`
  )
  .join("\n")}
</section>`
    )
    .join("\n");
  const count = groups.reduce((sum, g) => sum + g.products.length, 0);
  return `<!doctype html><html><head><meta charset="utf-8"><title>Códigos · ${escapeHtml(options.business)}</title>
<style>
@page { size: A4; margin: 10mm; }
* { box-sizing: border-box; }
body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; }
header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 0.6mm solid #000; padding-bottom: 2mm; margin-bottom: 3mm; }
header h1 { margin: 0; font-size: 18pt; }
header span { font-size: 9pt; }
.cols { column-count: 2; column-gap: 8mm; }
section { margin-bottom: 4mm; }
h2 { margin: 0 0 1.5mm; padding: 1mm 2mm; background: #000; color: #fff; font-size: 12pt; text-transform: uppercase; break-after: avoid; }
.row { display: flex; align-items: baseline; gap: 3mm; padding: 1mm 1mm; border-bottom: 0.2mm solid #bbb; break-inside: avoid; }
.code { flex: 0 0 16mm; font-size: 15pt; font-weight: 800; font-family: "Courier New", monospace; text-align: right; }
.name { flex: 1 1 auto; font-size: 12pt; font-weight: 600; }
.price { flex: 0 0 auto; font-size: 11pt; font-weight: 700; white-space: nowrap; }
.price small { font-weight: 400; font-size: 8pt; }
</style></head><body>
<header><h1>Códigos${options.business ? ` · ${escapeHtml(options.business)}` : ""}</h1><span>${count} productos · ${escapeHtml(options.date)}</span></header>
<div class="cols">
${sections}
</div>
</body></html>`;
}
