import { parseAmount } from "../../lib/money";
import { lineGross, type TicketLine } from "./sale-model";
import type { PosAccountSaleInput } from "./pos-account-sale-service";

/** Conserva el importe impreso aunque importe / kilos tenga más de dos decimales. */
export function accountItemsFromCart(cart: TicketLine[], itemDiscounts: Record<string, string>): PosAccountSaleInput["items"] {
  return cart.map((line) => ({
    productId: line.kind === "product" ? line.productId : undefined,
    description: line.kind === "manual" ? line.name : undefined,
    quantity: line.quantity,
    unitPrice: Math.round(line.unitPrice * 100) / 100,
    discountAmount: parseAmount(itemDiscounts[line.key] || "0") || 0,
    source: line.source,
    scaleTickets: line.scaleTickets,
    scaleAmount: line.scaleAmount,
    chargedAmount: line.scaleAmount !== undefined ? lineGross(line) : undefined,
    listDiscount: line.source && line.retailPrice
      ? Math.round(((line.scaleAmount ?? line.quantity * line.retailPrice) - lineGross(line)) * 100) / 100
      : undefined,
    scaleTicket: line.scaleTicket,
    scaleCode: line.scalePaper ? line.scaleCode : undefined
  }));
}
