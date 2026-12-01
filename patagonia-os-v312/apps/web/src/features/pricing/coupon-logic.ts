// Cupones (migración 265, Supermercado). Lógica pura: la misma cuenta que coupon_discount en la base, y la validación
// del formulario de una campaña.

export type CouponKind = "pct" | "monto";

export interface CouponDef {
  kind: CouponKind;
  value: number;
  maxDiscount: number | null;
  minPurchase: number;
}

/** Descuento del cupón sobre el total del ticket (redondeado al peso en %, nunca más que el total). */
export function couponDiscount(c: CouponDef, total: number): number {
  if (!(total > 0) || total < c.minPurchase) return 0;
  const raw = c.kind === "pct" ? Math.round((total * c.value) / 100) : c.value;
  const capped = c.kind === "pct" && c.maxDiscount !== null ? Math.min(raw, c.maxDiscount) : raw;
  return Math.max(0, Math.min(total, capped));
}

export function couponLabel(c: CouponDef): string {
  const money = (n: number) => `$${n.toLocaleString("es-AR", { maximumFractionDigits: 2 })}`;
  const what = c.kind === "pct" ? `${c.value.toLocaleString("es-AR")}% off${c.maxDiscount ? ` (hasta ${money(c.maxDiscount)})` : ""}` : `${money(c.value)} off`;
  return c.minPurchase > 0 ? `${what} en compras desde ${money(c.minPurchase)}` : what;
}

/** Código general: de 4 a 24 letras, números o guiones (en mayúsculas). */
export function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}

export interface CampaignForm {
  name: string;
  kind: CouponKind;
  value: number;
  maxDiscount: number | null;
  minPurchase: number;
  startsOn: string;
  endsOn: string;
  singleUse: boolean;
  code: string;
  count: number;
  maxUses: number | null;
}

export function campaignFormError(f: CampaignForm, todayIso: string): string | null {
  if (!f.name.trim()) return "Poné un nombre (ej. Verano 10 %).";
  if (!(f.value > 0)) return "Poné cuánto descuenta.";
  if (f.kind === "pct" && f.value > 100) return "El porcentaje va hasta 100.";
  if (f.maxDiscount !== null && !(f.maxDiscount > 0)) return "El tope tiene que ser mayor que cero (o vacío).";
  if (!(f.minPurchase >= 0)) return "La compra mínima no puede ser negativa.";
  if (f.endsOn && f.endsOn < todayIso) return "La fecha de fin ya pasó.";
  if (f.startsOn && f.endsOn && f.endsOn < f.startsOn) return "La fecha de fin es antes que la de inicio.";
  if (f.singleUse) {
    if (!(f.count >= 1 && f.count <= 5000)) return "Cuántos códigos: de 1 a 5.000.";
  } else {
    if (!/^[A-Z0-9-]{4,24}$/.test(normalizeCode(f.code))) return "El código: de 4 a 24 letras o números, sin espacios (ej. VERANO10).";
    if (f.maxUses !== null && !(f.maxUses >= 1)) return "El tope de usos tiene que ser 1 o más (o vacío).";
  }
  return null;
}
