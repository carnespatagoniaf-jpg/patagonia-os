// Remito X en la Caja del súper (pedido del dueño 01/12/2026, prueba piloto): en vez del ticket interno, un detalle
// de la compra con los datos del cliente, "documento no válido como factura". Lo elige la cajera; si se pide factura,
// sale la factura. Lógica pura.

export interface RemitoXDraft {
  wanted: boolean;
  name: string;
  doc: string;
}

export interface RemitoXPrint {
  /** Número propio del remito, correlativo por sucursal (migración 259). null si no se pudo pedir (sin conexión). */
  number: number | null;
  /** Referencia de la venta (los primeros 8 caracteres de su número interno), para encontrarla después. */
  ref: string | null;
  customerName: string;
  customerDoc: string;
}

export const emptyRemitoX = (): RemitoXDraft => ({ wanted: false, name: "", doc: "" });

/** Referencia corta de la venta: "A1B2C3D4". Sin número (venta guardada sin conexión), null. */
export const remitoRef = (saleId: string | null) => (saleId ? saleId.replace(/-/g, "").slice(0, 8).toUpperCase() : null);

/** null si se puede imprimir; si no, el motivo. El cliente es opcional; el documento, si se escribe, tiene que ser válido. */
export function remitoXError(d: RemitoXDraft): string | null {
  if (!d.wanted) return null;
  const doc = d.doc.replace(/\D/g, "");
  if (doc && ![7, 8, 11].includes(doc.length)) return "El documento del remito tiene que ser un DNI (7 u 8 números) o un CUIT (11).";
  return null;
}

/** Número del remito como se imprime: 00000123. */
export const formatRemitoNumber = (n: number) => String(n).padStart(8, "0");

/** Lo que va arriba del detalle, en el papel y en la impresora térmica. */
export function remitoHeaderLines(r: RemitoXPrint): string[] {
  const lines = ["REMITO X", "DOCUMENTO NO VÁLIDO COMO FACTURA"];
  if (r.number !== null) lines.push(`N° ${formatRemitoNumber(r.number)}`);
  else lines.push("N° pendiente");
  if (r.ref) lines.push(`Ref. venta ${r.ref}`);
  if (r.customerName.trim()) lines.push(`Cliente: ${r.customerName.trim()}`);
  const doc = r.customerDoc.replace(/\D/g, "");
  if (doc) lines.push(doc.length === 11 ? `CUIT: ${doc.slice(0, 2)}-${doc.slice(2, 10)}-${doc.slice(10)}` : `DNI: ${doc}`);
  return lines;
}

/** Un remito guardado (migración 259) con su venta, para buscarlo y reimprimirlo. */
export interface SavedRemito {
  id: string;
  number: number;
  branchId: string;
  branchName: string;
  saleId: string;
  createdAt: string;
  customerName: string;
  customerDoc: string;
  total: number;
  discount: number;
  surcharge: number;
  voided: boolean;
  items: Array<{ name: string; unit: "kg" | "unit"; quantity: number; unitPrice: number; discount: number }>;
}

/**
 * Filtro de la pantalla Remitos X: un número busca ese número; texto con letras busca en el cliente; 7 a 11 números
 * buscan el DNI/CUIT. Vacío: todos (los del período).
 */
export function remitoMatches(r: SavedRemito, query: string): boolean {
  const q = query.trim();
  if (!q) return true;
  const digits = q.replace(/\D/g, "");
  if (/^[\d\s.\-/]+$/.test(q)) {
    // "00000042" es el número 42 (como sale impreso); 7 a 11 cifras de verdad son DNI/CUIT.
    if (digits.length >= 7 && Number(digits) >= 1_000_000) return r.customerDoc.includes(digits);
    return r.number === Number(digits);
  }
  return r.customerName.toLowerCase().includes(q.toLowerCase());
}
