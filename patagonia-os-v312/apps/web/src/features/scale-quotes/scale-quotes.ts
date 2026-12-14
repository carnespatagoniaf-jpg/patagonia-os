// Presupuestos de balanzas (migración 296): la lógica sin base ni pantalla, para poder probarla.

export type QuoteStatus = "borrador" | "enviado" | "aceptado" | "vendido" | "perdido";

export const QUOTE_STATUSES: QuoteStatus[] = ["borrador", "enviado", "aceptado", "vendido", "perdido"];

export const QUOTE_STATUS_LABEL: Record<QuoteStatus, string> = {
  borrador: "Borrador",
  enviado: "Enviado",
  aceptado: "Aceptado",
  vendido: "Vendido",
  perdido: "Perdido"
};

/** WhatsApp de venta de balanzas (el de la página). */
export const SCALE_SALES_PHONE = "11 7672-8221";

export interface PriceListItem {
  id: string;
  model: string;
  description: string;
  price: number;
  active: boolean;
  sortOrder: number;
}

export interface QuoteItem {
  model: string;
  description: string;
  qty: number;
  unitPrice: number;
}

export interface QuoteDraft {
  customerName: string;
  customerBusiness: string;
  customerPhone: string;
  customerLocality: string;
  items: QuoteItem[];
  discount: number;
  notes: string;
  validDays: number;
}

export interface Quote extends QuoteDraft {
  id: string;
  number: number;
  total: number;
  status: QuoteStatus;
  statusNote: string;
  /** Día de la venta (AAAA-MM-DD), solo si está vendido (297). */
  soldAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function emptyDraft(): QuoteDraft {
  return { customerName: "", customerBusiness: "", customerPhone: "", customerLocality: "", items: [], discount: 0, notes: "", validDays: 7 };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function lineTotal(item: QuoteItem): number {
  return round2(Math.max(0, item.qty) * Math.max(0, item.unitPrice));
}

export function subtotal(items: QuoteItem[]): number {
  return round2(items.reduce((sum, it) => sum + lineTotal(it), 0));
}

/** El descuento nunca deja el total en negativo. */
export function quoteTotal(draft: Pick<QuoteDraft, "items" | "discount">): number {
  return round2(Math.max(0, subtotal(draft.items) - Math.max(0, draft.discount)));
}

export function itemFromPriceList(p: PriceListItem): QuoteItem {
  return { model: p.model, description: p.description, qty: 1, unitPrice: p.price };
}

/** Qué falta para poder guardar o mandar el presupuesto (vacío = está listo). */
export function draftProblems(draft: QuoteDraft): string[] {
  const out: string[] = [];
  if (!draft.customerName.trim()) out.push("Falta el nombre del cliente.");
  if (draft.items.length === 0) out.push("Agregá al menos una balanza.");
  if (draft.items.some((it) => !it.model.trim())) out.push("Hay una línea sin modelo.");
  if (draft.items.some((it) => !(it.qty > 0))) out.push("La cantidad tiene que ser mayor a cero.");
  if (draft.items.some((it) => !(it.unitPrice > 0))) out.push("Hay una balanza sin precio.");
  if (draft.discount > subtotal(draft.items)) out.push("El descuento es más grande que el total.");
  if (!(draft.validDays >= 1 && draft.validDays <= 90)) out.push("La validez va de 1 a 90 días.");
  return out;
}

/** Fecha hasta la que vale el presupuesto, en formato dd/mm/aaaa. */
export function validUntil(createdAt: string | Date, validDays: number): string {
  const d = new Date(createdAt);
  d.setDate(d.getDate() + validDays);
  return formatDate(d);
}

export function formatDate(d: string | Date): string {
  const x = new Date(d);
  const dd = String(x.getDate()).padStart(2, "0");
  const mm = String(x.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${x.getFullYear()}`;
}

export function formatMoney(n: number): string {
  return new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 2, minimumFractionDigits: 0 })
    .format(n)
    .replace(/[\u00a0\u202f]/g, " ");
}

export function quoteNumberLabel(n: number): string {
  return `N.º ${String(n).padStart(4, "0")}`;
}

/** Celular argentino a formato de wa.me (549 + característica + número). Vacío si no parece un teléfono. */
export function waNumber(raw: string): string {
  let d = raw.replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("54")) d = d.slice(2);
  if (d.startsWith("9")) d = d.slice(1);
  if (d.startsWith("0")) d = d.slice(1);
  // 11 15 5555-5555 → 11 5555-5555 (el 15 va después de la característica de 2 a 4 cifras).
  const m = d.match(/^(\d{2,4})15(\d{6,8})$/);
  if (m && (m[1].length + m[2].length === 10)) d = m[1] + m[2];
  return d.length === 10 ? `549${d}` : "";
}

/** Mensaje para acompañar el PDF por WhatsApp. */
export function quoteMessage(q: Pick<Quote, "number" | "customerName" | "total" | "validDays" | "createdAt">, sellerName?: string): string {
  const first = q.customerName.trim().split(/\s+/)[0];
  const who = sellerName?.trim() ? `Soy ${sellerName.trim().split(/\s+/)[0]} de Patagonia System. ` : "";
  return `Hola ${first}! ${who}Te paso el presupuesto ${quoteNumberLabel(q.number)} de la balanza: total ${formatMoney(q.total)}, válido hasta el ${validUntil(q.createdAt, q.validDays)}. Te la entregamos conectada al sistema, con tus productos y precios ya pasados. Cualquier duda, escribime por acá.`;
}

export function whatsappUrl(phone: string, text: string): string {
  const n = waNumber(phone);
  return `https://wa.me/${n}?text=${encodeURIComponent(text)}`;
}

/** Foto de la balanza para el PDF, según el modelo (null si no la tenemos). */
export function photoFor(model: string): string | null {
  const m = model.toLowerCase();
  if (m.includes("aura")) return "/balanzas/kretz-aura-eco.jpg";
  if (m.includes("pro")) return "/balanzas/kretz-report-pro.jpg";
  if (m.includes("nx")) return "/balanzas/kretz-report-nx.jpg";
  if (m.includes("lt")) return "/balanzas/kretz-report-lt.jpg";
  return null;
}

/** Resumen para el tablero: cuántos hay por estado y cuánto se vendió. */
export function quoteSummary(quotes: Quote[]) {
  const byStatus = Object.fromEntries(QUOTE_STATUSES.map((s) => [s, 0])) as Record<QuoteStatus, number>;
  let soldAmount = 0;
  let openAmount = 0;
  for (const q of quotes) {
    byStatus[q.status] += 1;
    if (q.status === "vendido") soldAmount += q.total;
    if (q.status === "enviado" || q.status === "aceptado") openAmount += q.total;
  }
  const decided = byStatus.vendido + byStatus.perdido;
  return { byStatus, soldAmount: round2(soldAmount), openAmount: round2(openAmount), closeRate: decided ? byStatus.vendido / decided : null };
}

/** Hoy en formato AAAA-MM-DD (hora de Argentina, la de la PC). */
export function todayIso(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** "2026-12-10" → "10/12/2026". */
export function formatIsoDate(iso: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
/** "2026-12" → "diciembre 2026". */
export function monthLabel(ym: string): string {
  const [y, m] = ym.split("-");
  return `${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

/** Costo de un presupuesto con los costos de la lista (cada balanza se busca por el nombre del modelo). */
export function estimatedCost(items: QuoteItem[], prices: PriceListItem[], itemCosts: Record<string, number>): number {
  const byModel = new Map(prices.filter((p) => p.id in itemCosts).map((p) => [p.model.trim().toLowerCase(), itemCosts[p.id]]));
  return round2(items.reduce((s, it) => s + Math.max(0, it.qty) * (byModel.get(it.model.trim().toLowerCase()) ?? 0), 0));
}

export interface Sale {
  quote: Quote;
  /** Costo guardado de esa venta; null si todavía no tiene. */
  cost: number | null;
  profit: number | null;
}

/** Ventas (presupuestos vendidos) de un mes ("2026-12") o de todos (""), con costo y ganancia. Solo para el admin. */
export function salesReport(quotes: Quote[], costs: Record<string, number>, month = "") {
  const sales: Sale[] = quotes
    .filter((q) => q.status === "vendido" && (!month || (q.soldAt ?? "").startsWith(month)))
    .map((q) => {
      const cost = q.id in costs ? costs[q.id] : null;
      return { quote: q, cost, profit: cost === null ? null : round2(q.total - cost) };
    })
    .sort((a, b) => (b.quote.soldAt ?? "").localeCompare(a.quote.soldAt ?? "") || b.quote.number - a.quote.number);
  const sold = round2(sales.reduce((s, x) => s + x.quote.total, 0));
  const withCost = sales.filter((x) => x.cost !== null);
  const cost = round2(withCost.reduce((s, x) => s + (x.cost ?? 0), 0));
  const profit = round2(withCost.reduce((s, x) => s + (x.profit ?? 0), 0));
  const soldWithCost = withCost.reduce((s, x) => s + x.quote.total, 0);
  return { sales, sold, cost, profit, margin: soldWithCost > 0 ? profit / soldWithCost : null, missingCost: sales.length - withCost.length };
}

/** Meses con ventas, del más nuevo al más viejo ("2026-12"). */
export function salesMonths(quotes: Quote[]): string[] {
  return [...new Set(quotes.filter((q) => q.status === "vendido" && q.soldAt).map((q) => q.soldAt!.slice(0, 7)))].sort().reverse();
}

/** Un presupuesto enviado hace más de `days` días sin respuesta: hay que llamar. */
export function needsFollowUp(q: Pick<Quote, "status" | "updatedAt">, now: Date = new Date(), days = 3): boolean {
  if (q.status !== "enviado") return false;
  return now.getTime() - new Date(q.updatedAt).getTime() > days * 86_400_000;
}
