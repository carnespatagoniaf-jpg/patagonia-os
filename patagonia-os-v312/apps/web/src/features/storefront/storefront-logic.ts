// Tienda online (migración 266). Lógica pura: el carrito y sus totales (la misma cuenta que store_place_order en la
// base, que es la que manda), y el link de WhatsApp.

import { applyPromotions, argentinaToday, promoForProduct, promoShortLabel, type Promotion } from "../pricing/promo-engine";

export interface StoreInfo {
  slug: string;
  name: string;
  pickup: boolean;
  delivery: boolean;
  deliveryFee: number;
  freeDeliveryFrom: number | null;
  minOrder: number;
  deliveryZones: string | null;
  hours: string | null;
  whatsapp: string | null;
  message: string | null;
  branch: string | null;
  bannerTitle?: string | null;
  bannerText?: string | null;
  /** Medios de pago que acepta (migración 268). */
  paymentMethods?: PaymentMethod[];
}

/** "online": pagar al hacer el pedido con Mercado Pago (migración 269); los otros, al recibir. */
export type PaymentMethod = "efectivo" | "transferencia" | "tarjeta" | "mercadopago" | "online";
export const PAYMENT_LABELS: Record<PaymentMethod, { title: string; help: string }> = {
  efectivo: { title: "Efectivo", help: "Pagás al recibir" },
  transferencia: { title: "Transferencia", help: "Te pasamos los datos" },
  tarjeta: { title: "Tarjeta", help: "Débito o crédito, con posnet al recibir" },
  mercadopago: { title: "Mercado Pago", help: "QR o link al recibir" },
  online: { title: "Pagar ahora online", help: "Tarjeta o dinero en Mercado Pago" }
};
/** Los que se pagan al recibir (el online se activa aparte: necesita la cuenta de Mercado Pago conectada). */
export const ALL_PAYMENTS: PaymentMethod[] = ["efectivo", "transferencia", "tarjeta", "mercadopago"];

/** Primero "Pagar ahora online" (si está), después los de al recibir. */
export function paymentOrder(methods: PaymentMethod[]): PaymentMethod[] {
  return [...methods].sort((a, b) => Number(b === "online") - Number(a === "online"));
}

export type OnlinePayStatus = "pendiente" | "aprobado" | "rechazado" | "devuelto";

export interface StoreProduct {
  id: string;
  name: string;
  unit: "kg" | "unit" | "box";
  price: number;
  categoryId: string | null;
  inStock: boolean;
  /** Foto (migración 268). */
  image?: string | null;
}

/** productId → cantidad (por kilo, en kilos). */
export type Cart = Record<string, number>;

/** De a cuánto se suma: por kilo, medio kilo; lo demás, de a uno. */
export const stepFor = (unit: StoreProduct["unit"]) => (unit === "kg" ? 0.5 : 1);

export function addToCart(cart: Cart, p: StoreProduct, direction: 1 | -1): Cart {
  const step = stepFor(p.unit);
  const next = Math.round(((cart[p.id] ?? 0) + direction * step) * 10) / 10;
  const out = { ...cart };
  if (next <= 0) delete out[p.id];
  else out[p.id] = Math.min(next, 100);
  return out;
}

export function cartTotals(store: StoreInfo, products: ReadonlyMap<string, StoreProduct>, cart: Cart, delivery: "retiro" | "envio") {
  let subtotal = 0;
  let items = 0;
  let hasKg = false;
  for (const [id, qty] of Object.entries(cart)) {
    const p = products.get(id);
    if (!p || !(qty > 0)) continue;
    subtotal += Math.round(p.price * qty * 100) / 100;
    items += 1;
    if (p.unit === "kg") hasKg = true;
  }
  subtotal = Math.round(subtotal * 100) / 100;
  const freeDelivery = store.freeDeliveryFrom !== null && subtotal >= store.freeDeliveryFrom;
  const fee = delivery === "envio" && !freeDelivery ? store.deliveryFee : 0;
  return {
    subtotal,
    fee,
    total: Math.round(subtotal + fee),
    items,
    hasKg,
    belowMin: subtotal < store.minOrder,
    missingForMin: Math.max(0, Math.round((store.minOrder - subtotal) * 100) / 100),
    missingForFree: store.freeDeliveryFrom !== null && !freeDelivery ? Math.round((store.freeDeliveryFrom - subtotal) * 100) / 100 : 0
  };
}

/** Saca del carrito lo que ya no está en la tienda (cambió el catálogo desde la última visita). */
export function cleanCart(cart: Cart, products: ReadonlyMap<string, StoreProduct>): Cart {
  const out: Cart = {};
  for (const [id, qty] of Object.entries(cart)) if (products.has(id) && qty > 0) out[id] = qty;
  return out;
}

/** Los días que se pueden elegir: hoy y los 7 siguientes ("AAAA-MM-DD"). */
export function orderDays(todayIso: string): Array<{ value: string; label: string }> {
  const names = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const out: Array<{ value: string; label: string }> = [];
  for (let i = 0; i <= 7; i++) {
    const d = new Date(`${todayIso}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    const iso = d.toISOString().slice(0, 10);
    const label = i === 0 ? "Hoy" : i === 1 ? "Mañana" : `${names[d.getUTCDay()]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
    out.push({ value: iso, label: label.charAt(0).toUpperCase() + label.slice(1) });
  }
  return out;
}

/** Link de WhatsApp al negocio (Argentina: 54 9 + número sin el 0 ni el 15 si los pusieron). */
export function whatsappLink(phone: string, text: string): string {
  let n = phone.replace(/\D/g, "");
  if (!n.startsWith("54")) n = `549${n.replace(/^0/, "")}`;
  return `https://wa.me/${n}?text=${encodeURIComponent(text)}`;
}

export const money = (n: number) => `$${n.toLocaleString("es-AR", { maximumFractionDigits: 2 })}`;

export function qtyText(qty: number, unit: StoreProduct["unit"]): string {
  return unit === "kg" ? `${qty.toLocaleString("es-AR", { maximumFractionDigits: 1 })} kg` : `${qty}`;
}

// Ofertas (migración 267) ----------------------------------------------------------------------------------------------

/** Una oferta de la tienda como Promotion del motor de la caja (ya viene filtrada por día, fecha y sucursal). */
export interface StorePromotion extends Promotion {
  accountName: string | null;
}

export function promoFor(p: StoreProduct, promos: StorePromotion[]): StorePromotion | null {
  const t = argentinaToday();
  return (promoForProduct(p.id, p.categoryId, promos, { date: t.date, isoDay: t.isoDay, branchId: null }) as StorePromotion | null) ?? null;
}

/** Etiqueta corta ("2x1", "−20 %") y, para los % de descuento, el precio con la oferta. */
export function promoBadge(p: StoreProduct, promo: StorePromotion | null): { label: string; offerPrice: number | null } | null {
  if (!promo) return null;
  const label = promoShortLabel(promo, money).replace(/\s%/, "%");
  const offerPrice = promo.kind === "pct" && promo.pct ? Math.round(p.price * (1 - promo.pct / 100)) : null;
  return { label, offerPrice };
}

/** Lo que se ahorra el carrito con las ofertas (la misma cuenta que hace la caja al cobrar). */
export function promoSavings(cart: Cart, products: ReadonlyMap<string, StoreProduct>, promos: StorePromotion[]): number {
  return Math.round(Object.values(promoLineSavings(cart, products, promos)).reduce((s, x) => s + x, 0));
}

/** Lo que ahorra cada producto del carrito con las ofertas de hoy (id → pesos). */
export function promoLineSavings(cart: Cart, products: ReadonlyMap<string, StoreProduct>, promos: StorePromotion[]): Record<string, number> {
  if (promos.length === 0) return {};
  const lines = Object.entries(cart).flatMap(([id, qty]) => {
    const p = products.get(id);
    return p && qty > 0 ? [{ key: id, productId: id, categoryId: p.categoryId, unit: p.unit, quantity: qty, unitPrice: p.price, manualDiscount: 0 }] : [];
  });
  const t = argentinaToday();
  const r = applyPromotions(lines, promos, { date: t.date, isoDay: t.isoDay, branchId: null, accountId: null });
  return Object.fromEntries(Object.entries(r.lines).map(([id, x]) => [id, x.amount]));
}

