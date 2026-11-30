// Lista de precios en PDF (diseño "blanca con tu marca", elegido por el dueño el 30/11/2026) para mandar por WhatsApp.
// Banda bordó con el nombre del negocio, una franja por categoría, producto a la izquierda y precio por kg/unidad a la
// derecha, pie con "Pedidos por este WhatsApp" y número de página. jsPDF se carga recién al usarlo.
import type { PriceListSection } from "./whatsapp-logic";

export interface PriceListPdfInput {
  businessName: string;
  dateLabel: string;
  branchName?: string | null;
  sections: PriceListSection[];
}

const BRAND: [number, number, number] = [139, 30, 30];
const BRAND_SOFT: [number, number, number] = [246, 233, 232];
const INK: [number, number, number] = [27, 27, 27];
const MUTED: [number, number, number] = [119, 119, 119];

/** jsPDF con Helvetica no tiene el espacio fino que usa Intl en "$ 14.900": se cambia por uno común. */
const plain = (s: string) => s.replace(/[  ]/g, " ");

export async function buildPriceListPdf(input: PriceListPdfInput): Promise<Blob> {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 14;
  const subtitle = ["Lista de precios", input.dateLabel, input.branchName].filter(Boolean).join(" · ");

  const header = () => {
    doc.setFillColor(...BRAND);
    doc.rect(0, 0, pageW, 30, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(20);
    doc.text(plain(input.businessName || "Lista de precios"), margin, 15);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.text(plain(subtitle), margin, 23);
  };

  const body: any[] = [];
  for (const section of input.sections) {
    if (section.title) {
      body.push([
        {
          content: plain(section.title),
          colSpan: 2,
          styles: { fillColor: BRAND_SOFT, textColor: BRAND, fontStyle: "bold", fontSize: 12, cellPadding: { top: 3, bottom: 3, left: 4, right: 4 } }
        }
      ]);
    }
    for (const it of section.items) {
      body.push([
        { content: plain(it.name) },
        { content: `${plain(it.priceText)}  ${it.unit === "kg" ? "/kg" : it.unit === "box" ? "/caja" : "c/u"}`, styles: { halign: "right", fontStyle: "bold" } }
      ]);
    }
  }

  autoTable(doc, {
    startY: 36,
    margin: { top: 36, left: margin, right: margin, bottom: 20 },
    body,
    theme: "plain",
    styles: { font: "helvetica", fontSize: 11, textColor: INK, cellPadding: { top: 2.6, bottom: 2.6, left: 4, right: 4 }, lineColor: [235, 235, 235], lineWidth: { bottom: 0.2 } },
    columnStyles: { 0: { cellWidth: "auto" }, 1: { cellWidth: 48 } },
    willDrawPage: header
  });

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setDrawColor(235, 235, 235);
    doc.line(margin, pageH - 14, pageW - margin, pageH - 14);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...MUTED);
    doc.text("Pedidos por este WhatsApp · Precios sujetos a cambio", margin, pageH - 8);
    if (pages > 1) doc.text(`${i} de ${pages}`, pageW - margin, pageH - 8, { align: "right" });
  }
  return doc.output("blob");
}

/** El PDF en base64 (para mandarlo a la función de WhatsApp). */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
