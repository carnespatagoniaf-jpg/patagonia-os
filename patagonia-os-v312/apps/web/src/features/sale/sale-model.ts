import type { RemitoXPrint } from "./remito-x";
import type { Product } from "@patagonia/domain";
import { POS_LAST_RECEIPT_KEY } from "../../lib/pos-receipt-storage";
import type { InvoicePrint } from "../invoicing/invoicing-view";
import { productPrice, scaleAmountForList } from "../pricing/price-lists";

// Tipos, constantes y funciones sueltas de Mostrador (sin React), separados de
// Sale.tsx para que la pantalla no sea un solo archivo de miles de líneas.

export const UNIT_LABELS: Record<Product["unit"], string> = { kg: "kg", unit: "unidad", box: "caja" };

export interface TicketLine {
  key: string;
  kind: "product" | "manual";
  productId?: string;
  name: string;
  unit: Product["unit"];
  quantity: number;
  unitPrice: number;
  /** Vino de escanear un ticket de la balanza (control de balanza, migración 104). */
  source?: "scale" | "scale_total";
  /** Cuántos tickets de balanza escaneados representa (dos etiquetas del mismo producto van juntas). */
  scaleTickets?: number;
  /** Importe que cobró la balanza por este artículo (ticket leído de una Systel, migración 118). */
  scaleAmount?: number;
  /** Identidad del ticket de la balanza del que salió este artículo. */
  scaleTicket?: string;
  /** Código del paquete de la planta escaneado (plan Planta, migración 194): viaja en scale_ticket y lo marca vendido. */
  packageCode?: string;
  /** Etiqueta de una Systel esperando el código del TOTAL para saber su importe (no se puede cobrar así). */
  scalePending?: boolean;
  /** Papel de la balanza ("artículos + TOTAL", migración 119) al que pertenece esta línea. */
  scalePaper?: string;
  /** Código de la balanza que se escaneó (null = venta libre agregada a mano). */
  scaleCode?: number | null;
  /** Producto detallado de un ticket de TOTAL (ticket-detail.ts): la clave de la línea de ese TOTAL. */
  detailOf?: string;
  /** Lista de precios con la que se cobra (Mayorista, migración 167). Sin lista = minorista. */
  priceListId?: string;
  /** Precio minorista por unidad (el de la balanza): con lista, unitPrice es el de la lista. */
  retailPrice?: number;
}

/**
 * Redondea al peso igual que el servidor (create_pos_sale: round() de numeric, el ,50 sube).
 * Antes se usaba Math.round sobre la cuenta en coma flotante: 1,035 kg × $14.300 daba 14.800,4999… → $14.800,
 * pero el servidor calcula 14.800,50 exacto → $14.801, y rechazaba el cobro con "Los medios de pago no suman
 * el total de la venta". Se limpia el error de coma flotante (a 6 decimales) antes de redondear.
 */
export function roundToPeso(n: number): number {
  const clean = Math.round(n * 1e6) / 1e6;
  return Math.sign(clean) * Math.round(Math.abs(clean));
}

/**
 * Importe de una línea antes de descuentos: el de la balanza si vino de un ticket leído de ella.
 * Con lista de precios, el importe de la balanza se cobra en proporción (igual que pos_list_scale_amount).
 */
export function lineGross(l: Pick<TicketLine, "quantity" | "unitPrice" | "scaleAmount" | "priceListId" | "retailPrice">): number {
  if (l.scaleAmount !== undefined) {
    return l.priceListId && l.retailPrice ? scaleAmountForList(l.scaleAmount, l.retailPrice, l.unitPrice) : l.scaleAmount;
  }
  return l.quantity * l.unitPrice;
}

/**
 * Pone (o saca) una lista de precios en una línea de producto. Siempre parte de los datos de origen
 * (precio minorista e importe de la balanza), así aplicarla dos veces o sacarla deja todo igual.
 * Las etiquetas de Systel que esperan su TOTAL y las líneas a mano no cambian.
 */
export function withPriceList(l: TicketLine, product: Product | undefined, listId: string | null): TicketLine {
  if (l.kind !== "product" || !product || l.scalePending) return l;
  const retail = l.retailPrice ?? (l.scaleAmount !== undefined ? product.priceRetail : l.unitPrice);
  if (!listId) {
    if (l.priceListId === undefined && l.retailPrice === undefined) return l;
    const { priceListId: _list, retailPrice: _retail, ...rest } = l;
    return { ...rest, unitPrice: l.scaleAmount !== undefined ? l.scaleAmount / l.quantity : retail };
  }
  return { ...l, priceListId: listId, retailPrice: retail, unitPrice: productPrice(product, listId) };
}

/**
 * Minorista y mayorista en el mismo ticket (2026-11-10). `lineLists` = la lista propia de cada renglón
 * (null = minorista); un renglón sin entrada sigue al botón de arriba (`ticketList`).
 */
export function lineListFor(key: string, lineLists: Record<string, string | null>, ticketList: string | null): string | null {
  return key in lineLists ? lineLists[key] : ticketList;
}

/** Al tocar el botón de arriba, lo que ya está en el ticket se queda con la lista que tenía. */
export function keepCurrentLists(lineLists: Record<string, string | null>, lines: Pick<TicketLine, "key" | "kind">[], ticketList: string | null): Record<string, string | null> {
  const next = { ...lineLists };
  for (const l of lines) if (l.kind === "product" && !(l.key in next)) next[l.key] = ticketList;
  return next;
}

export interface PaymentRow {
  accountId: string;
  amount: string;
  /** Cupón o número de operación -- se pide solo si la cuenta elegida no
   * es efectivo (ver checkout()), para que no se pueda marcar "Tarjeta" o
   * "Transferencia" sin tener el comprobante real en la mano. */
  reference: string;
}

export interface ReceiptLine {
  name: string;
  unit: Product["unit"];
  quantity: number;
  unitPrice: number;
  discountAmount: number;
}

export interface ReceiptState {
  accountSale?: boolean;
  items: ReceiptLine[];
  saleDiscount: number;
  saleSurcharge: number;
  total: number;
  soldAt: string;
  paymentSummary: string;
  amountTendered: number | null;
  change: number | null;
  /** true si esta venta se guardó localmente porque no había conexión al
   * cobrar -- todavía no llegó al servidor, se sube sola cuando vuelva
   * internet (ver features/sale/offline-queue.ts). */
  pending?: boolean;
  /** Identifica la venta para actualizar su comprobante al sincronizarla. */
  idempotencyKey?: string;
  /** Factura de ARCA autorizada de esta venta: el papel sale como factura
   * (datos del negocio, CAE y QR) en vez de "no válido como factura". */
  invoice?: InvoicePrint;
  /** Remito X (Supermercado): el papel sale como detalle con el cliente, "documento no válido como factura". */
  remito?: RemitoXPrint;
}

/** Comprobante imprimible para movimientos que no son una venta -- caja,
 * pago a proveedor, vale a empleado -- con renglón de firma, para que el
 * proveedor o el empleado firmen que recibieron la plata. */
export interface MovementReceiptState {
  title: string;
  date: string;
  amount: number;
  accountName: string;
  detail: string;
  counterpartLabel?: string;
  counterpartName?: string;
}

const AUTO_PRINT_KEY = "patagonia-auto-print-enabled";

/** Pasadas estas horas se avisa que el turno hay que cerrarlo: la plata de las
 * ventas no llega a Tesorería hasta el cierre, y un turno de días descuadra
 * el arqueo y le pone a todo la fecha del día en que finalmente se cierre. */
export const STALE_SHIFT_HOURS = 18;

export function formatShiftStart(openedAt: string): string {
  const opened = new Date(openedAt);
  if (opened.toDateString() === new Date().toDateString()) return opened.toLocaleTimeString("es-AR", { hourCycle: "h23" });
  return opened.toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", hourCycle: "h23", minute: "2-digit" });
}

/** Por caja/equipo (localStorage), no por empresa -- cada mostrador puede
 * tener o no una impresora conectada. Por defecto apagado: a quien nunca
 * lo prendió no le tiene que aparecer un diálogo de impresión de la nada. */
export function getAutoPrintEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_PRINT_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveAutoPrintEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_PRINT_KEY, enabled ? "1" : "0");
  } catch {
    // localStorage lleno o bloqueado -- no es crítico.
  }
}

/** El "Último comprobante" vivía solo en el estado de React -- al salir de
 * Mostrador (a Turnos, Productos, lo que sea) el componente se desmonta y
 * se perdía, aunque la venta ya esté guardada. sessionStorage lo mantiene
 * mientras dure la pestaña/turno, sin guardarlo para siempre. AuthProvider
 * limpia esta misma clave al cerrar sesión, para que no quede pegado el
 * comprobante de una empresa al entrar con otra cuenta en la misma pestaña. */
export function loadStoredReceipt(): ReceiptState | null {
  try {
    const raw = sessionStorage.getItem(POS_LAST_RECEIPT_KEY);
    return raw ? (JSON.parse(raw) as ReceiptState) : null;
  } catch {
    return null;
  }
}

export function saveStoredReceipt(receipt: ReceiptState | null): void {
  try {
    if (receipt) sessionStorage.setItem(POS_LAST_RECEIPT_KEY, JSON.stringify(receipt));
    else sessionStorage.removeItem(POS_LAST_RECEIPT_KEY);
  } catch {
    // sessionStorage lleno o bloqueado -- no es crítico.
  }
}

export function syncReceipt(receipt: ReceiptState | null, idempotencyKey: string): ReceiptState | null {
  if (!receipt?.pending || receipt.idempotencyKey !== idempotencyKey) return receipt;
  return { ...receipt, pending: false };
}

/** Reconciliación por clave, también válida al recibir un aviso desde otra pestaña. */
export async function reconcileReceiptFromSync(
  read: () => ReceiptState | null,
  isSynced: (idempotencyKey: string) => Promise<boolean>,
  save: (receipt: ReceiptState) => void
): Promise<void> {
  const receipt = read();
  const idempotencyKey = receipt?.pending ? receipt.idempotencyKey : undefined;
  if (!idempotencyKey || !await isSynced(idempotencyKey)) return;
  const current = read();
  const updated = syncReceipt(current, idempotencyKey);
  if (updated && updated !== current) save(updated);
}
