// Fotos de los productos (migración 268). Lógica pura: qué código de barras buscar en Open Food Facts y cómo leer la
// respuesta.

/** Un código de barras de producto (EAN-8, UPC-A, EAN-13 o el de la caja, 14). Los internos de la balanza no sirven. */
export function isSearchableBarcode(code: string): boolean {
  return /^\d{8}$|^\d{12,14}$/.test(code) && !/^2\d{11,12}$/.test(code);
}

/** Para cada producto sin foto, el primer código buscable (el de la unidad antes que el de la caja). */
export function barcodesToSearch(
  barcodes: Array<{ productId: string; barcode: string; units: number }>,
  withPhoto: ReadonlySet<string>,
  onlyProducts?: ReadonlySet<string>
): Array<{ productId: string; barcode: string }> {
  const best = new Map<string, { barcode: string; units: number }>();
  for (const b of barcodes) {
    if (withPhoto.has(b.productId) || (onlyProducts && !onlyProducts.has(b.productId)) || !isSearchableBarcode(b.barcode)) continue;
    const cur = best.get(b.productId);
    if (!cur || b.units < cur.units) best.set(b.productId, { barcode: b.barcode, units: b.units });
  }
  return [...best.entries()].map(([productId, x]) => ({ productId, barcode: x.barcode }));
}

/** La foto de la respuesta de Open Food Facts (la de frente, si no la general). null si no hay. */
export function offImage(json: unknown): string | null {
  const r = json as { status?: number; product?: Record<string, unknown> } | null;
  if (!r || r.status !== 1 || !r.product) return null;
  for (const k of ["image_front_url", "image_url", "image_front_small_url"]) {
    const v = r.product[k];
    if (typeof v === "string" && /^https:\/\//.test(v) && v.length <= 500) return v;
  }
  return null;
}

/** Medidas para achicar una foto a lo sumo `max` px de lado, sin agrandarla. */
export function fitSize(width: number, height: number, max = 600): { width: number; height: number } {
  if (width <= max && height <= max) return { width, height };
  const k = max / Math.max(width, height);
  return { width: Math.round(width * k), height: Math.round(height * k) };
}

export const isOffImage = (url: string | null | undefined) => Boolean(url && url.includes("openfoodfacts.org"));
