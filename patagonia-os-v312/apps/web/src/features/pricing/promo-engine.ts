// Motor de promociones (migración 255, Sistema Supermercado). Lógica pura: la caja la corre con cada cambio del ticket,
// también sin internet. Devuelve el descuento de cada renglón (va como descuento del renglón en create_pos_sale) y el
// del ticket por medio de pago (va como descuento del ticket).

export type PromotionKind = "nxm" | "nth_pct" | "qty_price" | "pct" | "payment_pct";

export interface Promotion {
  id: string;
  name: string;
  kind: PromotionKind;
  n: number | null;
  m: number | null;
  pct: number | null;
  minQty: number | null;
  price: number | null;
  cap: number | null;
  accountId: string | null;
  productIds: string[];
  categoryIds: string[];
  branchIds: string[];
  /** 1 = lunes … 7 = domingo; vacío = todos los días. */
  weekdays: number[];
  startsOn: string | null;
  endsOn: string | null;
  active: boolean;
}

export const KIND_LABELS: Record<PromotionKind, string> = {
  nxm: "Lleva N, paga M (2x1, 3x2)",
  nth_pct: "La unidad N al X % (segunda al 50 %)",
  qty_price: "Precio por cantidad",
  pct: "% de descuento",
  payment_pct: "% pagando con un medio de pago"
};

export interface PromoLine {
  key: string;
  productId: string | null;
  categoryId: string | null;
  unit: "kg" | "unit" | "box";
  quantity: number;
  unitPrice: number;
  /** Descuento a mano del renglón: la promo no puede dejar el renglón por debajo de 0. */
  manualDiscount: number;
}

export interface PromoResult {
  /** Descuento de cada renglón por promoción, su nombre y cuál fue (para guardar el uso, migración 260). */
  lines: Record<string, { amount: number; name: string; id: string }>;
  /** Descuento del ticket por medio de pago. */
  ticket: { amount: number; name: string; id: string } | null;
}

/** ¿La promo vale hoy en esta sucursal? `isoDay` 1 = lunes … 7 = domingo. */
export function promotionApplies(p: Promotion, date: string, isoDay: number, branchId: string | null): boolean {
  if (!p.active) return false;
  if (p.startsOn && date < p.startsOn) return false;
  if (p.endsOn && date > p.endsOn) return false;
  if (p.weekdays.length > 0 && !p.weekdays.includes(isoDay)) return false;
  if (p.branchIds.length > 0 && (!branchId || !p.branchIds.includes(branchId))) return false;
  return true;
}

function inScope(p: Promotion, line: PromoLine): boolean {
  if (!line.productId) return false;
  if (p.productIds.length === 0 && p.categoryIds.length === 0) return p.kind === "pct";
  return p.productIds.includes(line.productId) || (line.categoryId !== null && p.categoryIds.includes(line.categoryId));
}

const money = (n: number) => Math.round(n * 100) / 100;

/** Descuento que daría UNA promo a cada renglón del alcance (sin mirar las otras). */
function promoDiscounts(p: Promotion, lines: PromoLine[]): Map<string, number> {
  const out = new Map<string, number>();
  const scoped = lines.filter((l) => inScope(p, l) && l.quantity > 0 && l.unitPrice > 0);
  if (scoped.length === 0) return out;

  if (p.kind === "pct" && p.pct) {
    for (const l of scoped) out.set(l.key, money((l.quantity * l.unitPrice * p.pct) / 100));
    return out;
  }
  if (p.kind === "qty_price" && p.minQty !== null && p.price !== null) {
    // Cuenta la cantidad de todos los renglones del alcance juntos (3 gaseosas iguales en dos renglones).
    const total = scoped.reduce((t, l) => t + l.quantity, 0);
    if (total + 1e-9 < p.minQty) return out;
    for (const l of scoped) if (l.unitPrice > p.price) out.set(l.key, money(l.quantity * (l.unitPrice - p.price)));
    return out;
  }
  if ((p.kind === "nxm" || p.kind === "nth_pct") && p.n) {
    // Por unidad (no por kilo): se juntan las unidades de todo el alcance y el descuento va a las más baratas.
    const units = scoped
      .filter((l) => l.unit !== "kg")
      .flatMap((l) => Array.from({ length: Math.floor(l.quantity + 1e-9) }, () => ({ key: l.key, price: l.unitPrice })))
      .sort((a, b) => a.price - b.price);
    const groups = Math.floor(units.length / p.n);
    if (groups === 0) return out;
    const freePerGroup = p.kind === "nxm" ? p.n - (p.m ?? p.n) : 1;
    const share = p.kind === "nxm" ? 1 : (p.pct ?? 0) / 100;
    const discounted = units.slice(0, groups * freePerGroup);
    for (const u of discounted) out.set(u.key, money((out.get(u.key) ?? 0) + u.price * share));
    return out;
  }
  return out;
}

/**
 * Aplica las promociones del día al ticket. A cada renglón le toca la promo que más le descuenta (no se suman dos
 * promos en el mismo renglón), sin pasar lo que queda del renglón después del descuento a mano. La de medio de pago va
 * aparte, sobre lo que queda del ticket, con su tope.
 */
export function applyPromotions(
  lines: PromoLine[],
  promotions: Promotion[],
  ctx: { date: string; isoDay: number; branchId: string | null; accountId: string | null; ticketAfterOtherDiscounts?: number }
): PromoResult {
  const valid = promotions.filter((p) => promotionApplies(p, ctx.date, ctx.isoDay, ctx.branchId));
  const best: PromoResult["lines"] = {};
  for (const p of valid.filter((x) => x.kind !== "payment_pct")) {
    for (const [key, amount] of promoDiscounts(p, lines)) {
      const line = lines.find((l) => l.key === key)!;
      const room = Math.max(0, line.quantity * line.unitPrice - line.manualDiscount);
      const capped = money(Math.min(amount, room));
      if (capped > 0 && capped > (best[key]?.amount ?? 0)) best[key] = { amount: capped, name: p.name, id: p.id };
    }
  }

  let ticket: PromoResult["ticket"] = null;
  if (ctx.accountId) {
    const linesTotal = lines.reduce((t, l) => t + l.quantity * l.unitPrice - l.manualDiscount - (best[l.key]?.amount ?? 0), 0);
    const base = Math.max(0, ctx.ticketAfterOtherDiscounts ?? linesTotal);
    for (const p of valid.filter((x) => x.kind === "payment_pct" && x.accountId === ctx.accountId && x.pct)) {
      const amount = Math.round(Math.min((base * (p.pct as number)) / 100, p.cap ?? Infinity));
      if (amount > 0 && amount > (ticket?.amount ?? 0)) ticket = { amount, name: p.name, id: p.id };
    }
  }
  return { lines: best, ticket };
}

/** Cuánto descontó cada promoción en el ticket (para record_sale_promotions, migración 260). */
export function promoUsage(r: PromoResult): Array<{ promotionId: string; amount: number }> {
  const sum = new Map<string, number>();
  for (const l of Object.values(r.lines)) sum.set(l.id, (sum.get(l.id) ?? 0) + l.amount);
  if (r.ticket) sum.set(r.ticket.id, (sum.get(r.ticket.id) ?? 0) + r.ticket.amount);
  return [...sum].filter(([, a]) => a > 0).map(([promotionId, amount]) => ({ promotionId, amount: Math.round(amount * 100) / 100 }));
}

/** Día ISO (1 = lunes … 7 = domingo) y fecha YYYY-MM-DD en hora de Argentina. */
export function argentinaToday(now = new Date()): { date: string; isoDay: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const days: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return { date: `${get("year")}-${get("month")}-${get("day")}`, isoDay: days[get("weekday")] ?? 1 };
}

/** Texto corto para el cartel de góndola: "2x1", "2da al 50 %", "Llevando 3: $1.500 c/u", "−20 %". */
export function promoShortLabel(p: Promotion, formatMoney: (n: number) => string): string {
  if (p.kind === "nxm") return `${p.n}x${p.m}`;
  if (p.kind === "nth_pct") return p.n === 2 ? `2da al ${p.pct} %` : `${p.n}ª al ${p.pct} %`;
  if (p.kind === "qty_price") return `Llevando ${String(p.minQty).replace(".", ",")}: ${formatMoney(p.price ?? 0)} c/u`;
  if (p.kind === "pct") return `−${p.pct} %`;
  return `${p.pct} % con medio de pago`;
}

/** La promoción que vale hoy para un producto (para el cartel de góndola); la de medio de pago no va en el cartel. */
export function promoForProduct(
  productId: string,
  categoryId: string | null,
  promotions: Promotion[],
  ctx: { date: string; isoDay: number; branchId: string | null }
): Promotion | null {
  return (
    promotions.find(
      (p) =>
        p.kind !== "payment_pct" &&
        promotionApplies(p, ctx.date, ctx.isoDay, ctx.branchId) &&
        (p.productIds.includes(productId) || (categoryId !== null && p.categoryIds.includes(categoryId)) || (p.kind === "pct" && p.productIds.length === 0 && p.categoryIds.length === 0))
    ) ?? null
  );
}
