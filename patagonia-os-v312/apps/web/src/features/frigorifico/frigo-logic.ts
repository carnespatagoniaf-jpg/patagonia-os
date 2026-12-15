// Frigorífico (migración 169): lógica pura, sin Supabase, para poder probarla.

export type DtStatus = "pendiente" | "faenado";
export type SalidaKind = "cliente" | "sucursal";

export interface FrigoCamara {
  id: string;
  number: number;
  name: string;
  capacity: number | null;
  active: boolean;
}

export interface FrigoDt {
  id: string;
  branchId: string;
  dtNumber: string;
  dtDate: string;
  producer: string;
  renspa: string | null;
  origin: string | null;
  category: string;
  heads: number;
  tropa: number | null;
  slaughterDate: string | null;
  status: DtStatus;
  notes: string | null;
  /** Migración 248. null = hacienda propia; si no, faena a terceros (el cliente dueño de la hacienda). */
  ownerCustomerId: string | null;
  liveKg: number | null;
  priceBasis: PriceBasis | null;
  price: number | null;
  commissionPct: number;
  freight: number;
  otherCosts: number;
  serviceBasis: ServiceBasis | null;
  servicePrice: number | null;
  serviceChargeId: string | null;
  /** Migración 295: 'compra' = medias compradas en el gancho (frigo_buy_medias), sin faena propia. */
  originKind: OriginKind;
  supplierId: string | null;
  purchaseId: string | null;
}

export type OriginKind = "faena" | "compra";

/** Cómo se paga la hacienda propia: por kilo vivo, por kilo al gancho o por cabeza. */
export type PriceBasis = "vivo" | "gancho" | "cabeza";
/** Cómo se cobra la faena a terceros. */
export type ServiceBasis = "cabeza" | "kg";

export const PRICE_BASIS_LABELS: Record<PriceBasis, string> = { vivo: "por kilo vivo", gancho: "por kilo al gancho", cabeza: "por cabeza" };
export const SERVICE_BASIS_LABELS: Record<ServiceBasis, string> = { cabeza: "por cabeza", kg: "por kilo al gancho" };

/** Valores de la 248 para un DT que todavía no los tiene (base sin la migración). */
export const NO_ECONOMICS: Pick<
  FrigoDt,
  "ownerCustomerId" | "liveKg" | "priceBasis" | "price" | "commissionPct" | "freight" | "otherCosts" | "serviceBasis" | "servicePrice" | "serviceChargeId"
> = {
  ownerCustomerId: null, liveKg: null, priceBasis: null, price: null, commissionPct: 0, freight: 0, otherCosts: 0,
  serviceBasis: null, servicePrice: null, serviceChargeId: null
};

/** Valores de la 295 para un DT de una base que todavía no la tiene: todo es faena. */
export const NO_COMPRA: Pick<FrigoDt, "originKind" | "supplierId" | "purchaseId"> = { originKind: "faena", supplierId: null, purchaseId: null };

export function isCompra(dt: Pick<FrigoDt, "originKind"> | undefined | null): boolean {
  return dt?.originKind === "compra";
}

/** La tropa de una media comprada puede no saberse (0). */
export function tropaLabel(tropa: number): string {
  return tropa > 0 ? String(tropa) : "—";
}

export type ByproductKind = "menudencias" | "cuero" | "grasa" | "cabeza" | "patas" | "otro";
export const BYPRODUCT_KINDS: { id: ByproductKind; label: string; unit: "kg" | "u" }[] = [
  { id: "menudencias", label: "Menudencias", unit: "kg" },
  { id: "cuero", label: "Cuero", unit: "u" },
  { id: "grasa", label: "Grasa", unit: "kg" },
  { id: "cabeza", label: "Cabeza", unit: "u" },
  { id: "patas", label: "Patas", unit: "u" },
  { id: "otro", label: "Otro", unit: "kg" }
];

export interface FrigoByproduct {
  id: string;
  dtId: string;
  kind: ByproductKind;
  description: string | null;
  quantity: number;
  unit: "kg" | "u";
  amount: number;
  customerId: string | null;
  customerName: string | null;
  saleDate: string;
  notes: string | null;
  voidedAt: string | null;
}

export interface FrigoMedia {
  id: string;
  dtId: string;
  tropa: number;
  garron: number;
  slaughterDate: string;
  animal: number;
  side: 1 | 2;
  kg: number;
  camaraId: string;
  salidaId: string | null;
  /** Migración 295: garrón con el que la trajo el proveedor (compra en el gancho). */
  extGarron: string | null;
}

export interface FrigoSalida {
  id: string;
  number: number;
  salidaDate: string;
  kind: SalidaKind;
  customerId: string | null;
  customerName: string | null;
  destBranchName: string | null;
  productName: string | null;
  pricePerKg: number | null;
  totalKg: number;
  total: number;
  notes: string | null;
  voidedAt: string | null;
  voidedReason: string | null;
}

export const CATEGORIES = ["Novillo", "Novillito", "Vaquillona", "Vaca", "Toro", "Ternero"];

/** Las medias de una faena en orden: 2 por animal (la 1 y la 2 del animal 1, después el 2…). */
export function slaughterRows(heads: number): { animal: number; side: 1 | 2 }[] {
  const rows: { animal: number; side: 1 | 2 }[] = [];
  for (let animal = 1; animal <= heads; animal++) {
    rows.push({ animal, side: 1 }, { animal, side: 2 });
  }
  return rows;
}

/** Próximo garrón del día: el garrón arranca en 1 cada día de faena. */
export function nextGarron(medias: FrigoMedia[], slaughterDate: string): number {
  return medias.filter((m) => m.slaughterDate === slaughterDate).reduce((max, m) => Math.max(max, m.garron), 0) + 1;
}

export function nextTropa(dts: FrigoDt[]): number {
  return dts.reduce((max, d) => Math.max(max, d.tropa ?? 0), 0) + 1;
}

export function sumKg(medias: { kg: number }[]): number {
  return Math.round(medias.reduce((t, m) => t + m.kg, 0) * 10) / 10;
}

export function inStock(medias: FrigoMedia[]): FrigoMedia[] {
  return medias.filter((m) => !m.salidaId);
}

export function byOldest(a: FrigoMedia, b: FrigoMedia): number {
  return a.slaughterDate.localeCompare(b.slaughterDate) || a.garron - b.garron;
}

export function stockByCamara(camaras: FrigoCamara[], medias: FrigoMedia[]) {
  const stock = inStock(medias);
  return camaras.map((camara) => {
    const inside = stock.filter((m) => m.camaraId === camara.id);
    return { camara, count: inside.length, kg: sumKg(inside) };
  });
}

/** Garrón escaneado o tipeado: la media en cámara más vieja con ese número que no esté elegida. */
export function pickByGarron(medias: FrigoMedia[], garron: number, selected: string[]): FrigoMedia | null {
  const taken = new Set(selected);
  return inStock(medias).filter((m) => m.garron === garron && !taken.has(m.id)).sort(byOldest)[0] ?? null;
}

export type TrazaQuery =
  | { kind: "tropa"; n: number }
  | { kind: "garron"; n: number }
  | { kind: "number"; n: number }
  | { kind: "text"; text: string }
  | { kind: "empty" };

/** "T101" busca la tropa, "G14" el garrón, un número solo busca los dos, y el resto busca DT o productor. */
export function parseTrazaQuery(raw: string): TrazaQuery {
  const q = raw.trim().toLowerCase();
  if (!q) return { kind: "empty" };
  const prefixed = /^(t|tropa|g|garr[oó]n)\s*(\d+)$/.exec(q);
  if (prefixed) return { kind: prefixed[1].startsWith("t") ? "tropa" : "garron", n: Number(prefixed[2]) };
  if (/^\d+$/.test(q)) return { kind: "number", n: Number(q) };
  return { kind: "text", text: q };
}

export function searchMedias(medias: FrigoMedia[], dts: FrigoDt[], raw: string): FrigoMedia[] {
  const query = parseTrazaQuery(raw);
  const dtById = new Map(dts.map((d) => [d.id, d]));
  let found: FrigoMedia[];
  switch (query.kind) {
    case "empty":
      return [];
    case "tropa":
      found = medias.filter((m) => m.tropa === query.n);
      break;
    case "garron":
      found = medias.filter((m) => m.garron === query.n);
      break;
    case "number":
      found = medias.filter((m) => m.tropa === query.n || m.garron === query.n || (dtById.get(m.dtId)?.dtNumber ?? "").includes(String(query.n)));
      break;
    case "text":
      found = medias.filter((m) => {
        const dt = dtById.get(m.dtId);
        return (dt?.producer ?? "").toLowerCase().includes(query.text) || (dt?.dtNumber ?? "").toLowerCase().includes(query.text);
      });
      break;
  }
  return found.sort(byOldest);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T12:00:00`) - Date.parse(`${fromIso}T12:00:00`)) / 86_400_000);
}

export function formatKg(kg: number): string {
  return kg.toLocaleString("es-AR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function formatDay(iso: string | null): string {
  return iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "";
}

export function remitoNumber(n: number): string {
  return `0001-${String(n).padStart(8, "0")}`;
}

/** Código de barras de la etiqueta: fecha de faena + tropa (4) + garrón (4). */
export function labelCode(m: Pick<FrigoMedia, "slaughterDate" | "tropa" | "garron">): string {
  return m.slaughterDate.replace(/-/g, "") + String(m.tropa).padStart(4, "0") + String(m.garron).padStart(4, "0");
}

/** Lee el código de la etiqueta (o un garrón suelto) y devuelve la media en cámara. */
export function findByCode(medias: FrigoMedia[], raw: string, selected: string[]): FrigoMedia | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 16) {
    const taken = new Set(selected);
    return inStock(medias).find((m) => !taken.has(m.id) && labelCode(m) === digits) ?? null;
  }
  if (digits.length > 0 && digits.length <= 5) return pickByGarron(medias, Number(digits), selected);
  return null;
}

export function sideLabel(side: 1 | 2): string {
  return `Media ${side} de 2`;
}

/* ---------------- Costo, rendimiento y ganancia de cada tropa (migración 248) ---------------- */

export interface TropaEconomics {
  /** Kilos al gancho: la suma de las medias de la faena. */
  ganchoKg: number;
  /** Gancho / vivo (0,58 = 58 %). null sin kilos vivos o sin faena. */
  yieldRatio: number | null;
  /** Lo que se paga por la hacienda (sin comisión ni gastos). null si falta el precio. */
  haciendaCost: number | null;
  commission: number;
  /** Hacienda + comisión + flete + otros. null si falta el precio. */
  totalCost: number | null;
  /** Costo total / kilos al gancho. */
  costPerKg: number | null;
  soldKg: number;
  /** Lo vendido a clientes (remitos no anulados). */
  soldRevenue: number;
  /** Kilos mandados a carnicerías propias (van al costo). */
  ownBranchKg: number;
  stockKg: number;
  byproductsIncome: number;
  /** Faena a terceros: lo que da el servicio (cobrado o no). */
  serviceIncome: number | null;
  serviceCharged: boolean;
  /**
   * Ganancia hasta hoy. Propia: ventas + subproductos − costo de lo vendido (lo que queda en cámara y lo mandado a
   * carnicerías propias va al costo: no gana ni pierde). Terceros: servicio + subproductos. null si falta el precio.
   */
  result: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function serviceAmount(dt: Pick<FrigoDt, "serviceBasis" | "servicePrice" | "heads">, ganchoKg: number): number | null {
  if (dt.serviceBasis === null || dt.servicePrice === null) return null;
  return Math.round((dt.serviceBasis === "kg" ? ganchoKg : dt.heads) * dt.servicePrice);
}

export function haciendaCost(dt: Pick<FrigoDt, "priceBasis" | "price" | "liveKg" | "heads">, ganchoKg: number): number | null {
  if (dt.priceBasis === null || dt.price === null) return null;
  if (dt.priceBasis === "vivo") return dt.liveKg === null ? null : round2(dt.liveKg * dt.price);
  if (dt.priceBasis === "gancho") return ganchoKg > 0 ? round2(ganchoKg * dt.price) : null;
  return round2(dt.heads * dt.price);
}

export function tropaEconomics(dt: FrigoDt, medias: FrigoMedia[], salidas: FrigoSalida[], byproducts: FrigoByproduct[]): TropaEconomics {
  const own = medias.filter((m) => m.dtId === dt.id);
  const salidaById = new Map(salidas.map((s) => [s.id, s]));
  const ganchoKg = sumKg(own);
  let soldKg = 0;
  let soldRevenue = 0;
  let ownBranchKg = 0;
  let stockKg = 0;
  for (const m of own) {
    const s = m.salidaId ? salidaById.get(m.salidaId) : undefined;
    if (!s || s.voidedAt) stockKg += m.kg;
    else if (s.kind === "sucursal") ownBranchKg += m.kg;
    else {
      soldKg += m.kg;
      soldRevenue += round2(m.kg * (s.pricePerKg ?? 0));
    }
  }
  const byproductsIncome = byproducts.filter((b) => b.dtId === dt.id && !b.voidedAt).reduce((t, b) => t + b.amount, 0);
  const base = {
    ganchoKg,
    yieldRatio: dt.liveKg && ganchoKg > 0 ? ganchoKg / dt.liveKg : null,
    soldKg: Math.round(soldKg * 10) / 10,
    soldRevenue: Math.round(soldRevenue),
    ownBranchKg: Math.round(ownBranchKg * 10) / 10,
    stockKg: Math.round(stockKg * 10) / 10,
    byproductsIncome
  };

  if (dt.ownerCustomerId) {
    const service = serviceAmount(dt, ganchoKg);
    return {
      ...base, haciendaCost: null, commission: 0, totalCost: null, costPerKg: null,
      serviceIncome: service, serviceCharged: dt.serviceChargeId !== null,
      result: (service ?? 0) + byproductsIncome
    };
  }

  const hacienda = haciendaCost(dt, ganchoKg);
  const commission = hacienda === null ? 0 : round2((hacienda * dt.commissionPct) / 100);
  const totalCost = hacienda === null ? null : round2(hacienda + commission + dt.freight + dt.otherCosts);
  const costPerKg = totalCost !== null && ganchoKg > 0 ? totalCost / ganchoKg : null;
  return {
    ...base, haciendaCost: hacienda, commission, totalCost, costPerKg, serviceIncome: null, serviceCharged: false,
    result: costPerKg === null ? null : Math.round(base.soldRevenue + byproductsIncome - soldKg * costPerKg)
  };
}

export function formatPct(ratio: number): string {
  return `${(ratio * 100).toLocaleString("es-AR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
}

/* ---------------- REC desde una salida ---------------- */

/** Guardado en sessionStorage para que Facturas abra el REC ya cargado (RecPanel lo lee y lo borra). */
export const REC_PREFILL_KEY = "patagonia-rec-prefill";

export interface RecPrefill {
  customerId: string;
  receptorName: string;
  notes: string;
  /** productId: desde una venta de Clientes, para que Facturas complete el código de ARCA que ya usó ese producto. */
  items: { productId?: string; productName: string; tropa: string; kilos: string; unidades: string }[];
}

/** El REC de una salida a un cliente: un renglón por tropa con los kilos y la cantidad de medias. */
export function recPrefillFromSalida(salida: FrigoSalida, medias: FrigoMedia[]): RecPrefill | null {
  if (salida.kind !== "cliente" || !salida.customerId || salida.voidedAt) return null;
  const byTropa = new Map<number, { kg: number; count: number }>();
  for (const m of medias.filter((x) => x.salidaId === salida.id)) {
    const row = byTropa.get(m.tropa) ?? { kg: 0, count: 0 };
    row.kg += m.kg;
    row.count += 1;
    byTropa.set(m.tropa, row);
  }
  if (byTropa.size === 0) return null;
  return {
    customerId: salida.customerId,
    receptorName: salida.customerName ?? "",
    notes: `Frigorífico · remito ${remitoNumber(salida.number)}`,
    items: [...byTropa.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([tropa, r]) => ({
        productName: "Media res",
        tropa: tropa > 0 ? String(tropa) : "",
        kilos: String(Math.round(r.kg * 10) / 10).replace(".", ","),
        unidades: String(r.count)
      }))
  };
}

/* ---------------- Compra en el gancho (migración 295) ---------------- */

export interface CompraRow {
  kg: string;
  tropa: string;
  garron: string;
  camaraId: string;
}

/** Filas vacías para cargar N medias, con la tropa y la cámara de arriba. */
export function compraRows(count: number, tropa: string, camaraId: string): CompraRow[] {
  return Array.from({ length: Math.max(0, Math.min(1000, Math.floor(count))) }, () => ({ kg: "", tropa, garron: "", camaraId }));
}

/** Cambia la cantidad de filas sin perder lo ya cargado. */
export function resizeCompraRows(rows: CompraRow[], count: number, tropa: string, camaraId: string): CompraRow[] {
  const n = Math.max(0, Math.min(1000, Math.floor(count)));
  if (n <= rows.length) return rows.slice(0, n);
  return [...rows, ...compraRows(n - rows.length, tropa, camaraId)];
}

/** Totales de la compra: kilos de las medias pesadas, lo que sale la carne y con impuestos. */
export function compraTotals(kgs: number[], pricePerKg: number, tax: number) {
  const totalKg = Math.round(kgs.filter((k) => k > 0).reduce((t, k) => t + Math.round(k * 10) / 10, 0) * 10) / 10;
  const lines = Math.round(totalKg * pricePerKg * 100) / 100;
  return { totalKg, lines, total: Math.round((lines + (tax > 0 ? tax : 0)) * 100) / 100, average: kgs.filter((k) => k > 0).length ? totalKg / kgs.filter((k) => k > 0).length : 0 };
}
