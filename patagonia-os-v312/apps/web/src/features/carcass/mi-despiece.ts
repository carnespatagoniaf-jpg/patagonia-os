import { carcassNorm } from "./carcass-types";

/** "Mi despiece" (Etapa 1, 2026-12-06): una sola lista por animal. Lógica pura, sin Supabase. */

interface TemplateLike { id: string; cutName: string; yieldPercent: number; productId?: string }
interface ProductLike { id: string; name: string; priceRetail: number; active?: boolean }

export interface MiDespieceRow {
  id: string;
  cutName: string;
  pct: number;
  kg: number;
  productId?: string;
  productName?: string;
  /** El precio sale siempre de Stock; 0 = sin producto o producto sin precio (merma). */
  price: number;
  missingProduct: boolean;
}

export function miDespieceRows(templates: TemplateLike[], products: ProductLike[], refKg: number): MiDespieceRow[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  return templates.map((t) => {
    const p = t.productId ? byId.get(t.productId) : undefined;
    return {
      id: t.id,
      cutName: t.cutName,
      pct: t.yieldPercent,
      kg: Math.round(((t.yieldPercent / 100) * refKg) * 1000) / 1000,
      productId: p?.id,
      productName: p?.name,
      price: p?.priceRetail ?? 0,
      missingProduct: !p
    };
  });
}

/** Cortes sin producto que tienen UN producto activo con el mismo nombre en Stock ("Vacío" y "VACIO"). */
export function autoLinks(templates: TemplateLike[], products: ProductLike[]): Array<{ templateId: string; productId: string }> {
  const byNorm = new Map<string, ProductLike[]>();
  for (const p of products) {
    if (p.active === false) continue;
    const key = carcassNorm(p.name);
    byNorm.set(key, [...(byNorm.get(key) ?? []), p]);
  }
  const out: Array<{ templateId: string; productId: string }> = [];
  for (const t of templates) {
    if (t.productId) continue;
    const found = byNorm.get(carcassNorm(t.cutName)) ?? [];
    if (found.length === 1) out.push({ templateId: t.id, productId: found[0].id });
  }
  return out;
}

/** Cuánto vale una media de refKg vendida entera a los precios de Stock, y cuánto es carne con precio. */
export function miDespieceSummary(rows: MiDespieceRow[], refKg: number) {
  const sumPct = Math.round(rows.reduce((s, r) => s + r.pct, 0) * 100) / 100;
  const pricedPct = Math.round(rows.filter((r) => r.price > 0).reduce((s, r) => s + r.pct, 0) * 100) / 100;
  const value = Math.round(rows.reduce((s, r) => s + r.kg * r.price, 0));
  return {
    sumPct,
    pricedPct,
    restPct: Math.max(0, Math.round((100 - sumPct) * 100) / 100),
    value,
    valuePerKg: refKg > 0 ? Math.round(value / refKg) : 0,
    missing: rows.filter((r) => r.missingProduct).length
  };
}
