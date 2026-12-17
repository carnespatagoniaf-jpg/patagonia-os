// "Cobrar en Mostrador" desde un pedido (migración 196, pantalla a pedido 'pedidos_tienda'). Pedidos deja el pedido acá
// y abre Mostrador, que lo toma una sola vez, carga sus productos en el ticket y, con la venta hecha, lo marca entregado.
// Sin Supabase: puro, testeado en order-to-charge.test.ts.

import type { CustomerOrder } from "./orders-logic";

export interface OrderToCharge {
  orderId: string;
  branchId: string;
  customerName: string;
  /** Seña que ya pagó: no se descuenta (no entró al sistema); Mostrador avisa que se cobre como parte del pago. */
  deposit: number;
  /** La seña la pagó online con Mercado Pago (tienda online, 269): la caja la carga sola en esa cuenta. */
  paidOnline?: boolean;
  code?: string | null;
  /** Delivery (278): es un envío. Al cobrarlo queda "listo para salir" (no entregado) y se avisa el costo del envío. */
  delivery?: { address: string | null; fee: number } | null;
  items: Array<{ productId: string; productName: string; quantity: number }>;
}

export const ORDER_TO_CHARGE_KEY = "patagonia-order-to-charge";

export function orderToCharge(order: CustomerOrder): OrderToCharge {
  return {
    orderId: order.id,
    branchId: order.branchId,
    customerName: order.customerName,
    deposit: order.deposit > 0 ? order.deposit : 0,
    paidOnline: Boolean(order.paidOnline && order.deposit > 0),
    code: order.publicCode ?? null,
    delivery: order.delivery === "envio" ? { address: order.deliveryAddress ?? null, fee: order.deliveryFee ?? 0 } : null,
    items: order.items.map((i) => ({ productId: i.productId, productName: i.productName, quantity: i.quantity }))
  };
}

/** El costo del envío entra al ticket como un renglón "Envío" (así sale en el ticket y en la factura, y el cadete lo
 * cobra con el resto). null si no es envío o no tiene costo. */
export function deliveryFeeLine(order: Pick<OrderToCharge, "orderId" | "delivery">): { key: string; kind: "manual"; name: string; unit: "unit"; quantity: number; unitPrice: number } | null {
  const fee = order.delivery?.fee ?? 0;
  if (!(fee > 0)) return null;
  return { key: `envio-${order.orderId}`, kind: "manual", name: "Envío", unit: "unit", quantity: 1, unitPrice: Math.round(fee * 100) / 100 };
}

export function saveOrderToCharge(order: OrderToCharge, storage: Pick<Storage, "setItem"> = sessionStorage): void {
  storage.setItem(ORDER_TO_CHARGE_KEY, JSON.stringify(order));
}

/** Lo saca (una sola vez) si es de esta sucursal. Si es de otra, lo deja para cuando se elija esa. */
export function takeOrderToCharge(branchId: string | null, storage: Pick<Storage, "getItem" | "removeItem"> = sessionStorage): OrderToCharge | null {
  let raw: string | null = null;
  try {
    raw = storage.getItem(ORDER_TO_CHARGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: OrderToCharge | null = null;
  try {
    parsed = JSON.parse(raw) as OrderToCharge;
  } catch {
    storage.removeItem(ORDER_TO_CHARGE_KEY);
    return null;
  }
  if (!parsed?.orderId || !Array.isArray(parsed.items)) {
    storage.removeItem(ORDER_TO_CHARGE_KEY);
    return null;
  }
  if (!branchId || parsed.branchId !== branchId) return null;
  storage.removeItem(ORDER_TO_CHARGE_KEY);
  return parsed;
}

/** Qué productos del pedido están para vender y cuáles no (dados de baja o sin stock cargado en la lista). */
export function matchOrderItems<P extends { id: string }>(order: OrderToCharge, products: P[]): { found: Array<{ product: P; quantity: number }>; missing: string[] } {
  const byId = new Map(products.map((p) => [p.id, p]));
  const found: Array<{ product: P; quantity: number }> = [];
  const missing: string[] = [];
  for (const item of order.items) {
    const product = byId.get(item.productId);
    if (product && item.quantity > 0) found.push({ product, quantity: item.quantity });
    else missing.push(item.productName);
  }
  return { found, missing };
}

/** La cuenta de cobro donde entra lo pagado online: la que se llama Mercado Pago; si no hay, la única de QR o
 * billetera virtual. null si no se puede saber (la caja avisa y el cajero la elige). */
export function onlineDepositAccount<A extends { id: string; name: string; paymentMethod?: string | null }>(accounts: A[]): A | null {
  const byName = accounts.filter((a) => /mercado\s*pago|^mp\b/i.test(a.name));
  if (byName.length > 0) return byName[0];
  const digital = accounts.filter((a) => a.paymentMethod === "qr" || a.paymentMethod === "digital");
  return digital.length === 1 ? digital[0] : null;
}
