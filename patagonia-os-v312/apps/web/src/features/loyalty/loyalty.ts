// Programa de puntos (Supermercado, etapa 7, migración 258). Lógica pura.
//
// Cada venta suma floor(total / pesos por punto). Canjear N puntos es un descuento de N × valor del punto en el
// ticket. La base vuelve a calcular todo con el total real de la venta (loyalty_apply): esto es para mostrarlo en la
// caja antes de cobrar.

export interface LoyaltySettings {
  active: boolean;
  pesosPerPoint: number;
  pointValue: number;
  minRedeem: number;
}

export const DEFAULT_LOYALTY: LoyaltySettings = { active: false, pesosPerPoint: 1000, pointValue: 10, minRedeem: 100 };

export interface LoyaltyCustomer {
  id: string;
  name: string;
  number: number | null;
  taxId: string | null;
  phone: string | null;
}

/** Puntos que suma una venta de ese total. */
export function pointsEarned(total: number, s: LoyaltySettings): number {
  if (!s.active || s.pesosPerPoint <= 0 || total <= 0) return 0;
  return Math.floor(total / s.pesosPerPoint + 1e-9);
}

/** Lo más que se puede canjear en este ticket: lo que tiene, sin pasarse del total y desde el mínimo (si no, 0). */
export function maxRedeem(balance: number, ticketTotal: number, s: LoyaltySettings): number {
  if (!s.active || s.pointValue <= 0) return 0;
  const n = Math.min(Math.max(Math.floor(balance), 0), Math.floor(ticketTotal / s.pointValue + 1e-9));
  return n >= s.minRedeem && n > 0 ? n : 0;
}

/** Pesos de descuento por canjear esos puntos. */
export const redeemValue = (points: number, s: LoyaltySettings) => Math.round(Math.max(points, 0) * s.pointValue * 100) / 100;

const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

/**
 * Qué se escribió en la caja para identificar al cliente: número de cliente (la "tarjeta"), DNI/CUIT o teléfono.
 * Con 1 a 6 números es el número de cliente; con más, DNI/CUIT o teléfono (el DNI también se encuentra dentro del CUIT).
 */
export function customerMatches(c: LoyaltyCustomer, query: string): boolean {
  const q = digits(query);
  if (!q) return false;
  if (q.length <= 6) return c.number !== null && c.number === Number(q);
  const tax = digits(c.taxId);
  const phone = digits(c.phone);
  if (tax && tax === q) return true;
  const dni = (s: string) => s.replace(/^0+/, "");
  if (q.length <= 8 && tax.length === 11 && dni(tax.slice(2, 10)) === dni(q)) return true;
  if (q.length <= 8 && tax.length <= 8 && tax && dni(tax) === dni(q)) return true;
  return phone.length >= 7 && (phone.endsWith(q) || q.endsWith(phone));
}
