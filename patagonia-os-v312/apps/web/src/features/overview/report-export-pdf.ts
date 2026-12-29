// Reportes → Descargar → PDF: el resumen del período para leer tranquilo o mandar al contador / al socio.
// Misma estética que la lista de precios (banda bordó con el nombre del negocio). jsPDF se carga recién al usarlo.
import { QUADRANT_TEXT, type Quadrant } from "./reports-logic";
import { dmy, headline, moneyText, pctText, qtyText, quadrantOf, reportFileName, type ReportExportInput } from "./report-export";

const BRAND: [number, number, number] = [139, 30, 30];
const BRAND_SOFT: [number, number, number] = [246, 233, 232];
const INK: [number, number, number] = [27, 27, 27];
const MUTED: [number, number, number] = [110, 110, 110];
const GOOD: [number, number, number] = [22, 128, 61];
const BAD: [number, number, number] = [185, 28, 28];

/** Helvetica no tiene el espacio fino ni el signo menos largo. */
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ").replace(/\u2212/g, "-");

export async function buildReportPdf(i: ReportExportInput) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const m = 14;
  let y = 0;

  // Banda de arriba.
  doc.setFillColor(...BRAND);
  doc.rect(0, 0, pageW, 30, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(18);
  doc.text(plain(i.business || "Reporte"), m, 14);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10.5);
  doc.text(plain(`Reporte · ${i.periodLabel} (${dmy(i.from)} al ${dmy(i.to)}) · ${i.where}`), m, 22);
  y = 38;

  const ensure = (h: number) => {
    if (y + h > pageH - 16) {
      doc.addPage();
      y = 18;
    }
  };
  const title = (text: string, sub?: string) => {
    // Que el título no quede solo al pie: lugar para él y unas filas de la tabla.
    ensure(sub ? 34 : 28);
    doc.setTextColor(...BRAND);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text(plain(text), m, y);
    y += 5;
    if (sub) {
      doc.setTextColor(...MUTED);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      const lines = doc.splitTextToSize(plain(sub), pageW - 2 * m);
      doc.text(lines, m, y);
      y += lines.length * 4;
    }
    y += 1;
  };
  const note = (text: string) => {
    doc.setTextColor(...MUTED);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    const lines = doc.splitTextToSize(plain(text), pageW - 2 * m);
    ensure(lines.length * 4.5 + 2);
    doc.text(lines, m, y);
    y += lines.length * 4.5 + 4;
  };
  const table = (head: string[], body: (string | { content: string; styles?: Record<string, unknown> })[][], right: number[] = [], widths: Record<number, number> = {}) => {
    const columnStyles: Record<number, Record<string, unknown>> = {};
    for (const c of right) columnStyles[c] = { halign: "right" };
    for (const [c, w] of Object.entries(widths)) columnStyles[Number(c)] = { ...(columnStyles[Number(c)] ?? {}), cellWidth: w };
    autoTable(doc, {
      startY: y,
      head: [head.map(plain)],
      body: body.map((r) => r.map((c) => (typeof c === "string" ? plain(c) : { ...c, content: plain(c.content) }))),
      styles: { font: "helvetica", fontSize: 9, cellPadding: 1.8, textColor: INK },
      headStyles: { fillColor: BRAND, textColor: 255, fontStyle: "bold" },
      alternateRowStyles: { fillColor: [250, 247, 247] },
      columnStyles,
      // Los títulos de las columnas con números, a la derecha como los números.
      didParseCell: (d: { section: string; column: { index: number }; cell: { styles: { halign: string } } }) => {
        if (d.section === "head" && right.includes(d.column.index)) d.cell.styles.halign = "right";
      },
      margin: { left: m, right: m }
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  };

  // ── Los números grandes
  const head = headline(i);
  const boxW = (pageW - 2 * m - 8) / 3;
  head.slice(0, 3).forEach((h, k) => {
    const x = m + k * (boxW + 4);
    doc.setFillColor(...BRAND_SOFT);
    doc.roundedRect(x, y, boxW, 20, 2, 2, "F");
    doc.setTextColor(...MUTED);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.text(plain(h.label), x + 4, y + 7);
    const isNet = k === 2;
    doc.setTextColor(...(isNet ? (h.label === "Perdí" ? BAD : GOOD) : INK));
    doc.setFont("helvetica", "bold");
    doc.setFontSize(k === 1 ? 11 : 14);
    doc.text(plain(h.value), x + 4, y + 15);
  });
  y += 28;

  // ── La cuenta
  title("La cuenta del período", "Lo que vendiste, menos lo que te costó la mercadería, los sueldos, los gastos, los costos fijos (la parte de estos días) y las mermas.");
  table(
    ["Concepto", "Pesos"],
    i.account.map((l) => {
      const strong = l.kind !== "minus";
      const color = l.kind === "end" ? (l.amount >= 0 ? GOOD : BAD) : INK;
      return [
        { content: l.kind === "minus" ? `   menos ${l.label.toLowerCase()}` : l.label, styles: { fontStyle: strong ? "bold" : "normal", textColor: color } },
        { content: moneyText(l.kind === "minus" ? -l.amount : l.amount), styles: { fontStyle: strong ? "bold" : "normal", textColor: color } }
      ];
    }),
    [1],
    { 1: 40 }
  );

  // ── Qué me deja plata
  if (i.products.length > 0) {
    const top = i.products.slice(0, 20);
    title(
      "Los que más plata te dejan",
      `Ordenados por la plata que te dejaron (lo vendido menos lo que te costó).${i.products.length > top.length ? ` Los ${i.products.length} productos están en el Excel.` : ""}`
    );
    table(
      ["#", "Producto", "Cantidad", "Vendí", "Me dejó", "Margen"],
      top.map((p, n) => [String(n + 1), p.name, qtyText(p.quantity, p.unit), moneyText(p.sold), moneyText(p.profit), p.margin === null ? "sin costo" : pctText(p.margin)]),
      [2, 3, 4, 5],
      { 0: 9 }
    );
    const missing = i.products.filter((p) => p.missingCost).length;
    if (missing > 0) note(`${missing === 1 ? "1 producto vendido no tiene" : `${missing} productos vendidos no tienen`} costo cargado: su ganancia sale de más. Se carga en Stock.`);

    const quad = quadrantOf(i.products);
    if (quad.size > 0) {
      title("Cómo se reparten tus productos");
      const groups = (Object.keys(QUADRANT_TEXT) as Quadrant[]).map((k) => {
        const names = i.products.filter((p) => quad.get(p.productId) === k).map((p) => p.name);
        return [
          { content: `${QUADRANT_TEXT[k].title}\n${QUADRANT_TEXT[k].hint}`, styles: { fontStyle: "bold" } },
          names.length === 0 ? "Ninguno" : names.slice(0, 12).join(", ") + (names.length > 12 ? ` y ${names.length - 12} más` : "")
        ];
      });
      table(["Grupo", "Productos"], groups, [], { 0: 62 });
    }
  }

  // ── Cómo te pagan
  if (i.when.payments.length > 0) {
    title("Cómo te pagan");
    table(["Forma de pago", "Pesos", "%"], i.when.payments.map((p) => [p.label, moneyText(p.amount), pctText(p.pct)]), [1, 2], { 1: 40, 2: 22 });
    note(head.slice(3).map((h) => `${h.label}: ${h.value}`).join("  ·  "));
  }

  // ── Control
  const c = i.control;
  title("Descartes y control de stock");
  table(
    ["", "En el período", "Período anterior"],
    [
      ["Merma del desposte", c.carcassPct === null ? "sin despostes" : `${pctText(c.carcassPct)} (${moneyText(c.carcassValue)})`, c.carcassPctBefore === null ? "-" : pctText(c.carcassPctBefore)],
      ["Lo que se tiró (decomisos)", moneyText(c.now.wasteLoss), moneyText(c.before.wasteLoss)],
      ["Ajustes que bajaron stock (no afectan resultado)", moneyText(c.now.stockLoss), moneyText(c.before.stockLoss)]
    ],
    [1, 2]
  );
  const adjusted = c.adjustments.filter((a) => a.lostQty > 0 || a.foundQty > 0).slice(0, 10);
  if (adjusted.length > 0) {
    title("Correcciones de stock (no afectan el resultado)");
    table(["Producto", "Bajó", "Subió", "Neto $", "Motivo"], adjusted.map((a) => [a.productName, qtyText(a.lostQty, a.unit), qtyText(a.foundQty, a.unit), moneyText(a.foundValue - a.lostValue), a.reasons.slice(0, 2).join(", ")]), [1, 2, 3]);
  }

  if (c.suppliers.length > 0) {
    title("Lo que debo a proveedores", "Con el plazo de pago cargado se ve qué está vencido. Lo que debés son las facturas más nuevas.");
    table(
      ["Proveedor", "Le debo", "Estado"],
      c.suppliers.map((s) => {
        const d = s.due;
        const state = !d
          ? s.termDays === null ? "sin plazo cargado" : ""
          : d.overdue > 0
            ? { content: `vencido ${moneyText(d.overdue)}${d.daysLate > 0 ? ` hace ${d.daysLate === 1 ? "1 día" : `${d.daysLate} días`}` : ""}${d.dueSoon > 0 ? ` · vencen ${moneyText(d.dueSoon)} en 7 días` : ""}`, styles: { textColor: BAD, fontStyle: "bold" } }
            : d.dueSoon > 0 && d.nextDue
              ? `vencen ${moneyText(d.dueSoon)} en 7 días (el primero el ${dmy(d.nextDue)})`
              : d.nextDue ? `al día · próximo ${dmy(d.nextDue)}` : "al día";
        return [s.name, moneyText(s.amount), state];
      }),
      [1]
    );
  }

  if (c.overdue.length > 0) {
    title("Clientes atrasados", "Te deben y pasaron el plazo de pago que les cargaste.");
    table(["Cliente", "Debe", "Atraso"], c.overdue.slice(0, 20).map((o) => [o.name, moneyText(o.amount), o.daysLate === 1 ? "1 día" : `${o.daysLate} días`]), [1, 2]);
  }

  // ── Sucursales
  if (i.branches && i.branches.length > 1) {
    title("Sucursal por sucursal");
    table(
      ["Sucursal", "Vendió", "Antes", "Le deja la mercadería", "Ticket prom.", "Merma"],
      i.branches.map((b) => [b.name, moneyText(b.sales), moneyText(b.salesBefore), b.grossPct === null ? "-" : pctText(b.grossPct), b.ticket === null ? "-" : moneyText(b.ticket), b.lossPct === null ? "-" : pctText(b.lossPct)]),
      [1, 2, 3, 4, 5]
    );
  }

  // ── Precios (hoy)
  if (i.costAlerts.length > 0) {
    title("Subió el costo y el precio quedó igual", "Productos cuyo costo subió 5% o más desde la última vez que cambiaste el precio (precios de hoy).");
    table(
      ["Producto", "Antes", "Ahora", "Subió", "Precio", "Margen hoy"],
      i.costAlerts.slice(0, 20).map((a) => [a.name, moneyText(a.from), moneyText(a.to), pctText(a.risePct), a.price === null ? "-" : moneyText(a.price), a.marginNow === null ? "-" : pctText(a.marginNow)]),
      [1, 2, 3, 4, 5]
    );
  }
  const low = i.prices.filter((p) => p.status === "bajo");
  if (low.length > 0) {
    title("Precios para subir", `No llegan a lo que querés ganar. El sugerido es el costo más tu margen, redondeado a $100.${low.length > 25 ? ` Los ${low.length} están en el Excel.` : ""}`);
    table(
      ["Producto", "Costo", "Precio", "Margen", "Querés", "Sugerido"],
      low.slice(0, 25).map((p) => [p.name, moneyText(p.cost ?? 0), moneyText(p.price ?? 0), p.margin === null ? "-" : pctText(p.margin), p.target === null ? "-" : pctText(p.target), { content: moneyText(p.suggested ?? 0), styles: { fontStyle: "bold" } }]),
      [1, 2, 3, 4, 5]
    );
  }

  // Pie en cada hoja.
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p += 1) {
    doc.setPage(p);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...MUTED);
    doc.text(plain(`Patagonia System · descargado el ${dmy(i.generatedAt)}`), m, pageH - 8);
    doc.text(`Página ${p} de ${pages}`, pageW - m, pageH - 8, { align: "right" });
  }
  return doc;
}

export async function downloadReportPdf(i: ReportExportInput) {
  const doc = await buildReportPdf(i);
  doc.save(reportFileName(i.business, i.from, i.to, "pdf"));
}

export async function downloadReportExcel(i: ReportExportInput) {
  const [XLSX, { reportSheets }] = await Promise.all([import("xlsx"), import("./report-export")]);
  const wb = XLSX.utils.book_new();
  for (const sheet of reportSheets(i)) {
    const ws = XLSX.utils.aoa_to_sheet(sheet.rows);
    const widths = sheet.rows.reduce<number[]>((w, row) => {
      row.forEach((c, k) => (w[k] = Math.min(42, Math.max(w[k] ?? 8, String(c ?? "").length + 2))));
      return w;
    }, []);
    ws["!cols"] = widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, sheet.name);
  }
  XLSX.writeFile(wb, reportFileName(i.business, i.from, i.to, "xlsx"));
}
