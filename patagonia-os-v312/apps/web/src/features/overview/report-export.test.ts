import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildReportPdf } from "./report-export-pdf";
import { headline, reportFileName, reportSheets, type ReportExportInput } from "./report-export";
import type { PeriodResult } from "../shifts/period-result";

const result = (o: Partial<PeriodResult>) => ({ wasteLoss: 0, stockLoss: 0, stockFound: 0, ...o }) as PeriodResult;

const product = (name: string, sold: number, profit: number, margin: number | null) => ({
  productId: name, name, code: null, unit: "kg", quantity: 10, sold, profit, margin, missingCost: margin === null
});

const input: ReportExportInput = {
  business: "Carnes Patagonia",
  periodLabel: "Este mes",
  from: "2026-12-01",
  to: "2026-12-07",
  where: "Todas las sucursales",
  generatedAt: "2026-12-07",
  account: [
    { label: "Lo que vendí", amount: 1000000, kind: "start" },
    { label: "Lo que me costó la mercadería", amount: 700000, kind: "minus" },
    { label: "Me deja la mercadería", amount: 300000, kind: "sub" },
    { label: "Sueldos y vales", amount: 120000, kind: "minus" },
    { label: "Me quedó", amount: 180000, kind: "end" }
  ],
  products: [product("Asado", 400000, 120000, 42.9), product("Vacío", 300000, 90000, 42.9), product("Pollo", 200000, 30000, 17.6), product("Chorizo", 100000, 40000, 66.7), product("Huevos", 5000, 5000, null)],
  when: {
    hours: [{ dow: 6, hour: 10, sales: 30, total: 300000 }, { dow: 1, hour: 18, sales: 10, total: 100000 }],
    tickets: 120,
    posTotal: 960000,
    payments: [{ label: "Efectivo", amount: 600000, pct: 62.5 }, { label: "Mercado Pago / QR", amount: 360000, pct: 37.5 }]
  },
  control: {
    now: result({ wasteLoss: 15000, stockLoss: 22000 }),
    before: result({ wasteLoss: 9000, stockLoss: 30000 }),
    carcassPct: 21.4,
    carcassPctBefore: 23,
    carcassValue: 85000,
    adjustments: [{ productId: "Asado", productName: "Asado", productCode: null, unit: "kg", lostQty: 2.5, lostValue: 22000, foundQty: 0, foundValue: 0, count: 1, reasons: ["conteo"] }],
    wastes: [],
    suppliers: [{ id: "s1", name: "Frigorífico", amount: 500000, lastPurchase: "2026-12-01", termDays: 15, due: { overdue: 200000, daysLate: 4, dueSoon: 0, nextDue: "2026-12-16" }, purchases: [] }],
    overdue: [{ name: "Don Armando", amount: 45000, daysLate: 12 }]
  } as unknown as ReportExportInput["control"],
  branches: [
    { id: "a", name: "Haedo", sales: 600000, salesBefore: 550000, grossPct: 31, ticket: 8000, lossPct: 1.2 },
    { id: "b", name: "Morón", sales: 400000, salesBefore: 420000, grossPct: 28, ticket: 7500, lossPct: 3.4 }
  ],
  prices: [
    { productId: "Asado", name: "Asado", code: "1", unit: "kg", categoryId: null, categoryName: "Vaca", cost: 10000, price: 13000, priceChangedAt: null, costBefore: null, costChangedAt: null, buyNow: null, buyNowDate: null, buyBefore: null, buyBeforeDate: null, carcassDate: null, margin: 30, target: 40, suggested: 14000, gap: 1000, status: "bajo" }
  ],
  costAlerts: [{ productId: "Pollo", name: "Pollo", unit: "kg", source: "compra", from: 3000, to: 3600, risePct: 20, since: "2026-12-04", price: 4500, marginNow: 25 }]
};

describe("descargar reportes", () => {
  it("nombre del archivo con el negocio y las fechas", () => {
    assert.equal(reportFileName("Carnes Patagonia", "2026-12-01", "2026-12-07", "pdf"), "Reporte - Carnes Patagonia - 2026-12-01 al 2026-12-07.pdf");
    assert.equal(reportFileName("A/B", "2026-12-07", "2026-12-07", "xlsx"), "Reporte - A B - 2026-12-07.xlsx");
  });

  it("los números de arriba salen de la cuenta y de las ventas", () => {
    const h = headline(input);
    assert.deepEqual(h.slice(0, 3).map((x) => x.label), ["Lo que vendí", "Me deja la mercadería", "Me quedó"]);
    assert.equal(h[1].value, "$ 300.000 (30%)");
    assert.equal(h[4].value, "$ 8.000");
    assert.equal(h[5].value, "Sábado de 10 a 11");
  });

  it("una hoja por pestaña, con números de verdad (no texto) para poder sumar", () => {
    const sheets = reportSheets(input);
    assert.deepEqual(sheets.map((s) => s.name), ["Resumen", "Productos", "Cómo te pagan", "Ventas por hora", "Diferencias de stock", "Proveedores", "Clientes atrasados", "Sucursales", "Precios (hoy)", "Subió el costo"]);
    for (const s of sheets) assert.ok(s.name.length <= 31 && !/[\\/?*[\]:]/.test(s.name), s.name);
    const resumen = sheets[0].rows;
    assert.deepEqual(resumen.find((r) => r[0] === "  menos sueldos y vales"), ["  menos sueldos y vales", -120000]);
    const productos = sheets[1].rows;
    assert.deepEqual(productos[1].slice(0, 8), [1, "Asado", null, 10, "kg", 400000, 120000, 42.9]);
    assert.equal(productos[5][7], "sin costo");
    const prov = sheets.find((s) => s.name === "Proveedores")!.rows[1];
    assert.deepEqual(prov, ["Frigorífico", 500000, 15, 200000, 4, 0, "16/12/2026", "01/12/2026"]);
  });

  it("sin margen cargado ni alertas ni varias sucursales, esas hojas no van", () => {
    const names = reportSheets({ ...input, prices: [], costAlerts: [], branches: null }).map((s) => s.name);
    assert.ok(!names.includes("Precios (hoy)") && !names.includes("Subió el costo") && !names.includes("Sucursales"));
  });

  it("arma el PDF", async () => {
    const doc = await buildReportPdf(input);
    assert.ok(doc.getNumberOfPages() >= 1);
    assert.ok(doc.output("arraybuffer").byteLength > 3000);
  });
});
