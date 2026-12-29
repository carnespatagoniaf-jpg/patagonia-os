/**
 * Reportes: "Descargar" en PDF y Excel (2026-12-07). Junta lo que muestran las pestañas de Reportes
 * (Qué me deja plata, Precios, Cuándo y cómo vendo, Control, Sucursales) más la cuenta de Rentabilidad,
 * para el período y la sucursal elegidos. Solo dueño/admin: tiene costos y ganancias.
 * Acá va lo puro (las hojas del Excel y los textos), probado en report-export.test.ts.
 */
import type { CostAlert, PriceRow } from "./pricing-logic";
import { DOW_LONG, QUADRANT_TEXT, quadrants, whenSummary, type BranchRow, type ProductProfit, type Quadrant, type WaterfallLine } from "./reports-logic";
import type { ControlData, WhenData } from "./reports-service";

export interface ReportExportInput {
  business: string;
  /** "Este mes", "Esta semana", "01/11/2026 al 15/11/2026"… */
  periodLabel: string;
  from: string;
  to: string;
  /** "Todas las sucursales" o el nombre de la sucursal. */
  where: string;
  generatedAt: string;
  /** La cuenta de Rentabilidad, con los costos fijos llevados a los días del período. */
  account: WaterfallLine[];
  products: ProductProfit[];
  when: WhenData;
  control: ControlData;
  /** Solo con más de una sucursal y "todas" elegidas. */
  branches: BranchRow[] | null;
  /** Precios de hoy (no dependen del período). Vacío si no cargó cuánto quiere ganar. */
  prices: PriceRow[];
  costAlerts: CostAlert[];
}

export interface Sheet {
  name: string;
  rows: (string | number | null)[][];
}

export const dmy = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");
/** Sin espacios raros ni el signo menos largo: Helvetica del PDF no los tiene. */
export const moneyText = (n: number) => `${Math.round(n) < 0 ? "- " : ""}$ ${Math.abs(Math.round(n)).toLocaleString("es-AR")}`;
export const pctText = (n: number) => `${(Math.round(n * 10) / 10).toLocaleString("es-AR")}%`;
export const qtyText = (n: number, unit: string | null) =>
  unit === "kg" ? `${n.toLocaleString("es-AR", { maximumFractionDigits: 1 })} kg` : `${Math.round(n).toLocaleString("es-AR")} u.`;
const r1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);
const r0 = (n: number) => Math.round(n);

/** "Reporte - CARNES PATAGONIA - 2026-12-01 al 2026-12-07.pdf" */
export function reportFileName(business: string, from: string, to: string, ext: "pdf" | "xlsx"): string {
  const safe = business.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "Reporte";
  return `Reporte - ${safe} - ${from === to ? from : `${from} al ${to}`}.${ext}`;
}

export function quadrantOf(products: ProductProfit[]): Map<string, Quadrant> {
  const q = quadrants(products);
  const out = new Map<string, Quadrant>();
  if (!q) return out;
  for (const k of Object.keys(q) as Quadrant[]) for (const p of q[k]) out.set(p.productId, k);
  return out;
}

/** Los números que van arriba del todo, en el PDF y en la hoja "Resumen". */
export function headline(i: ReportExportInput): { label: string; value: string }[] {
  const sold = i.account.find((l) => l.kind === "start")?.amount ?? 0;
  const gross = i.account.find((l) => l.kind === "sub")?.amount ?? 0;
  const net = i.account.find((l) => l.kind === "end")?.amount ?? 0;
  const w = whenSummary(i.when.hours);
  return [
    { label: "Lo que vendí", value: moneyText(sold) },
    { label: "Me deja la mercadería", value: sold > 0 ? `${moneyText(gross)} (${pctText((gross / sold) * 100)})` : moneyText(gross) },
    { label: net >= 0 ? "Me quedó" : "Perdí", value: moneyText(Math.abs(net)) },
    { label: "Tickets en Mostrador", value: i.when.tickets.toLocaleString("es-AR") },
    { label: "Ticket promedio", value: i.when.tickets > 0 ? moneyText(i.when.posTotal / i.when.tickets) : "-" },
    { label: "Hora más fuerte", value: w.peak ? `${DOW_LONG[w.peak.dow - 1]} de ${w.peak.hour} a ${w.peak.hour + 1}` : "-" },
    { label: "Día más flojo", value: w.weakest ? `${DOW_LONG[w.weakest.dow - 1]} (${w.weakest.lessPct}% menos que el mejor)` : "-" }
  ];
}

export function reportSheets(i: ReportExportInput): Sheet[] {
  const sheets: Sheet[] = [];
  const c = i.control;

  sheets.push({
    name: "Resumen",
    rows: [
      [i.business || "Reporte"],
      ["Período", `${i.periodLabel} (${dmy(i.from)} al ${dmy(i.to)})`],
      ["Sucursal", i.where],
      ["Descargado", dmy(i.generatedAt)],
      [],
      ["La cuenta", "Pesos"],
      ...i.account.map((l) => [l.kind === "minus" ? `  menos ${l.label.toLowerCase()}` : l.label, r0(l.kind === "minus" ? -l.amount : l.amount)]),
      [],
      ...headline(i).slice(3).map((h) => [h.label, h.value]),
      [],
      ["Merma del desposte %", r1(c.carcassPct)],
      ["Merma del desposte en pesos", r0(c.carcassValue)],
      ["Lo que se tiró (decomisos, al costo)", r0(c.now.wasteLoss)],
      ["Ajustes que bajaron stock (no afectan resultado)", r0(c.now.stockLoss)],
      ["Ajustes que subieron stock (no afectan resultado)", r0(c.now.stockFound)]
    ]
  });

  const quad = quadrantOf(i.products);
  sheets.push({
    name: "Productos",
    rows: [
      ["#", "Producto", "Código", "Cantidad", "Unidad", "Vendí $", "Me dejó $", "Margen sobre el costo %", "Grupo"],
      ...i.products.map((p, n) => [
        n + 1,
        p.name,
        p.code,
        Math.round(p.quantity * 1000) / 1000,
        p.unit === "kg" ? "kg" : "unidad",
        r0(p.sold),
        r0(p.profit),
        p.margin === null ? "sin costo" : r1(p.margin),
        quad.has(p.productId) ? QUADRANT_TEXT[quad.get(p.productId) as Quadrant].title : ""
      ])
    ]
  });

  sheets.push({
    name: "Cómo te pagan",
    rows: [["Forma de pago", "Pesos", "%"], ...i.when.payments.map((p) => [p.label, r0(p.amount), r1(p.pct)])]
  });

  const hours = [...new Set(i.when.hours.filter((h) => h.total > 0).map((h) => h.hour))].sort((a, b) => a - b);
  if (hours.length > 0) {
    const cell = new Map(i.when.hours.map((h) => [`${h.dow}-${h.hour}`, h.total]));
    sheets.push({
      name: "Ventas por hora",
      rows: [
        ["Día", ...hours.map((h) => `${h} a ${h + 1} h`)],
        ...DOW_LONG.map((d, di) => [d, ...hours.map((h) => r0(cell.get(`${di + 1}-${h}`) ?? 0))])
      ]
    });
  }

  sheets.push({
    name: "Diferencias de stock",
    rows: [
      ["Producto", "Bajó", "Subió", "Unidad", "Bajó $", "Subió $", "Diferencia neta $ (no afecta resultado)", "Motivo"],
      ...c.adjustments.map((a) => [a.productName, a.lostQty, a.foundQty, a.unit === "kg" ? "kg" : "unidad", r0(a.lostValue), r0(a.foundValue), r0(a.foundValue - a.lostValue), a.reasons.join(", ")])
    ]
  });

  sheets.push({
    name: "Proveedores",
    rows: [
      ["Proveedor", "Le debo $", "Plazo (días)", "Vencido $", "Días de atraso", "Vence en 7 días $", "Próximo vencimiento", "Última compra"],
      ...c.suppliers.map((s) => [
        s.name,
        s.amount,
        s.termDays,
        s.due ? r0(s.due.overdue) : null,
        s.due ? s.due.daysLate : null,
        s.due ? r0(s.due.dueSoon) : null,
        s.due?.nextDue ? dmy(s.due.nextDue) : null,
        s.lastPurchase ? dmy(s.lastPurchase) : null
      ])
    ]
  });

  sheets.push({
    name: "Clientes atrasados",
    rows: [["Cliente", "Debe $", "Días de atraso"], ...c.overdue.map((o) => [o.name, o.amount, o.daysLate])]
  });

  if (i.branches && i.branches.length > 1) {
    sheets.push({
      name: "Sucursales",
      rows: [
        ["Sucursal", "Vendió $", "Período anterior $", "Le deja la mercadería %", "Ticket promedio $", "Merma %"],
        ...i.branches.map((b) => [b.name, r0(b.sales), r0(b.salesBefore), r1(b.grossPct), b.ticket, r1(b.lossPct)])
      ]
    });
  }

  if (i.prices.length > 0) {
    sheets.push({
      name: "Precios (hoy)",
      rows: [
        ["Producto", "Código", "Categoría", "Costo $", "Precio $", "Margen %", "Quiero ganar %", "Precio sugerido $", "Falta subir $", "Estado"],
        ...i.prices.map((p) => [
          p.name,
          p.code,
          p.categoryName,
          p.cost,
          p.price,
          r1(p.margin),
          p.target,
          p.suggested,
          p.gap !== null && p.gap > 0 ? p.gap : null,
          p.status === "bajo" ? "Para subir" : p.status === "ok" ? "Bien" : p.status === "sin_costo" ? "Sin costo o sin precio" : "Sin margen cargado"
        ])
      ]
    });
  }

  if (i.costAlerts.length > 0) {
    sheets.push({
      name: "Subió el costo",
      rows: [
        ["Producto", "Antes $", "Ahora $", "Subió %", "Desde", "Según", "Precio $", "Margen hoy %"],
        ...i.costAlerts.map((a) => [a.name, a.from, a.to, a.risePct, a.since ? dmy(a.since) : null, a.source === "compra" ? "la compra" : "el costo cargado", a.price, a.marginNow])
      ]
    });
  }

  return sheets;
}
