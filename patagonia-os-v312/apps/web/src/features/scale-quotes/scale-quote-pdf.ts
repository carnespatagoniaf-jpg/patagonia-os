// Presupuesto de balanzas en PDF: banda bordó con el logo, datos del cliente, una fila por balanza con su foto,
// totales, qué incluye la compra y pie con quién atiende y el WhatsApp de balanzas. jsPDF se carga recién al usarlo.
import { BRAND } from "../../lib/brand";
import { formatDate, formatMoney, lineTotal, photoFor, quoteNumberLabel, SCALE_SALES_PHONE, subtotal, validUntil, type Quote } from "./scale-quotes";

const BORDO: [number, number, number] = [139, 30, 30];
const BORDO_SOFT: [number, number, number] = [246, 233, 232];
const INK: [number, number, number] = [27, 27, 27];
const MUTED: [number, number, number] = [110, 110, 110];

export const QUOTE_INCLUDES = [
  "La balanza nueva, con garantía de fábrica Kretz.",
  "La conectamos a Patagonia System y le pasamos tus productos y precios.",
  "Probamos que la venta entre bien en tu caja.",
  "Te enseñamos a usarla a vos y a tu equipo.",
  "Soporte nuestro por WhatsApp, de la balanza y del sistema."
];

const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

async function toDataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export function quoteFileName(q: Pick<Quote, "number" | "customerName">): string {
  const who = q.customerName.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
  return `presupuesto-balanza-${String(q.number).padStart(4, "0")}${who ? `-${who}` : ""}.pdf`;
}

export async function buildQuotePdf(q: Quote, sellerName?: string | null): Promise<Blob> {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const M = 14;

  const logo = await toDataUrl("/icon-192.png");
  const photos = new Map<string, string | null>();
  for (const it of q.items) {
    const url = photoFor(it.model);
    if (url && !photos.has(url)) photos.set(url, await toDataUrl(url));
  }

  // Banda de arriba.
  doc.setFillColor(...BORDO);
  doc.rect(0, 0, pageW, 34, "F");
  if (logo) doc.addImage(logo, "PNG", M, 8, 18, 18);
  const tx = logo ? M + 23 : M;
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(19);
  doc.text(BRAND.name, tx, 16);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);
  doc.text("Presupuesto de balanzas Kretz", tx, 23);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text(quoteNumberLabel(q.number), pageW - M, 14, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(`Fecha: ${formatDate(q.createdAt)}`, pageW - M, 20.5, { align: "right" });
  doc.text(`Válido hasta: ${validUntil(q.createdAt, q.validDays)}`, pageW - M, 26.5, { align: "right" });

  // Cliente.
  let y = 44;
  doc.setTextColor(...MUTED);
  doc.setFontSize(9);
  doc.text("PARA", M, y);
  doc.setTextColor(...INK);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.text(plain(q.customerName), M, y + 6);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10.5);
  const extra = [q.customerBusiness, q.customerLocality, q.customerPhone].map((s) => s.trim()).filter(Boolean).join(" · ");
  if (extra) doc.text(plain(extra), M, y + 12);
  y += extra ? 20 : 14;

  // Balanzas.
  const ROW_H = 24;
  autoTable(doc, {
    startY: y,
    margin: { left: M, right: M, bottom: 24 },
    head: [["", "Balanza", "Cant.", "Precio", "Subtotal"]],
    body: q.items.map((it) => [
      "",
      `${plain(it.model)}${it.description.trim() ? `\n${plain(it.description.trim())}` : ""}`,
      String(it.qty),
      formatMoney(it.unitPrice),
      formatMoney(lineTotal(it))
    ]),
    theme: "plain",
    headStyles: { fillColor: BORDO_SOFT, textColor: BORDO, fontStyle: "bold", fontSize: 10 },
    styles: { font: "helvetica", fontSize: 10.5, textColor: INK, valign: "middle", cellPadding: { top: 2, bottom: 2, left: 3, right: 3 }, minCellHeight: ROW_H, lineColor: [232, 232, 232], lineWidth: { bottom: 0.2 } },
    columnStyles: { 0: { cellWidth: 26 }, 1: { cellWidth: "auto" }, 2: { cellWidth: 16, halign: "center" }, 3: { cellWidth: 32, halign: "right" }, 4: { cellWidth: 34, halign: "right", fontStyle: "bold" } },
    didParseCell: (data) => {
      if (data.section === "head") {
        data.cell.styles.minCellHeight = 8;
        if (data.column.index === 2) data.cell.styles.halign = "center";
        if (data.column.index >= 3) data.cell.styles.halign = "right";
      }
      if (data.section === "body" && data.column.index === 1) data.cell.styles.fontStyle = "normal";
    },
    didDrawCell: (data) => {
      if (data.section !== "body" || data.column.index !== 0) return;
      const url = photoFor(q.items[data.row.index]?.model ?? "");
      const img = url ? photos.get(url) : null;
      if (!img) return;
      const size = Math.min(data.cell.height - 3, 21);
      doc.addImage(img, "JPEG", data.cell.x + (data.cell.width - size) / 2, data.cell.y + (data.cell.height - size) / 2, size, size);
    }
  });

  // Totales.
  y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 6;
  const right = pageW - M;
  const line = (label: string, value: string, bold = false) => {
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(bold ? 13 : 10.5);
    doc.setTextColor(...(bold ? BORDO : INK));
    doc.text(label, right - 42, y, { align: "right" });
    doc.text(plain(value), right, y, { align: "right" });
    y += bold ? 8 : 6;
  };
  if (q.discount > 0) {
    line("Subtotal", formatMoney(subtotal(q.items)));
    line("Descuento", `- ${formatMoney(q.discount)}`);
  }
  line("Total", formatMoney(q.total), true);
  y += 4;

  const ensure = (h: number) => {
    if (y + h > pageH - 26) {
      doc.addPage();
      y = 20;
    }
  };

  // Qué incluye.
  ensure(44);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11.5);
  doc.setTextColor(...INK);
  doc.text("Qué incluye", M, y);
  y += 6;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10.5);
  for (const t of QUOTE_INCLUDES) {
    doc.setTextColor(...BORDO);
    doc.text("•", M + 1, y);
    doc.setTextColor(...INK);
    doc.text(t, M + 6, y);
    y += 5.6;
  }

  if (q.notes.trim()) {
    y += 3;
    const lines = doc.splitTextToSize(plain(q.notes.trim()), pageW - 2 * M);
    ensure(10 + lines.length * 5);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11.5);
    doc.text("Observaciones", M, y);
    y += 6;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10.5);
    doc.text(lines, M, y);
  }

  // Pie en cada hoja.
  const who = sellerName?.trim() ? `Te atiende ${sellerName.trim()} · ` : "";
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setDrawColor(232, 232, 232);
    doc.line(M, pageH - 16, pageW - M, pageH - 16);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...MUTED);
    doc.text(plain(`${who}WhatsApp de balanzas: ${SCALE_SALES_PHONE}`), M, pageH - 10);
    doc.text(`Precios en pesos argentinos. Válido hasta el ${validUntil(q.createdAt, q.validDays)}.`, M, pageH - 5.5);
    if (pages > 1) doc.text(`${i} de ${pages}`, pageW - M, pageH - 10, { align: "right" });
  }

  return doc.output("blob");
}
