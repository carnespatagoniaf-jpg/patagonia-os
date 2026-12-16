import { supabase } from "../../lib/supabase";
import { arcaQrUrl, invoiceLabel, parseInvoiceVatLines, type InvoiceVatLine, type CustomerCondition, type InvoiceDraft, type InvoiceLetter, type InvoicePrint, type IssuerCondition } from "./invoicing-view";
import { toError } from "../../lib/supabase-error";

// Factura electrónica ARCA (migración 113). Lectura directa de las tablas (la
// política de seguridad deja ver solo las de la empresa, y solo en plan Full);
// todo lo que escribe va por funciones de la base. La autorización ante ARCA
// (CAE) la hace la Edge Function arca-invoice (parte 2, migración 136).

export interface FiscalSettings {
  cuit: string;
  businessName: string;
  /** Nombre de fantasía: va grande arriba de la factura (migración 138). La razón social sigue, más chica. */
  tradeName: string;
  taxCondition: IssuerCondition;
  pointOfSale: number;
  address: string;
  grossIncomeNumber: string;
  activityStart: string;
  defaultVatRate: number;
  enabled: boolean;
  lastCheckAt: string | null;
  lastCheckOk: boolean | null;
  lastCheckMessage: string | null;
}

export async function getFiscalSettings(): Promise<FiscalSettings | null> {
  if (!supabase) return null;
  const { data, error } = await supabase
    .from("company_fiscal_settings")
    .select("cuit,business_name,trade_name,tax_condition,point_of_sale,address,gross_income_number,activity_start,default_vat_rate,enabled,last_check_at,last_check_ok,last_check_message")
    .maybeSingle();
  // Antes de la migración (o en un plan sin factura) la tabla no existe o se lee vacía: es "sin configurar".
  if (error) return null;
  if (!data) return null;
  return {
    cuit: data.cuit,
    businessName: data.business_name,
    tradeName: data.trade_name ?? "",
    taxCondition: data.tax_condition,
    pointOfSale: Number(data.point_of_sale),
    address: data.address ?? "",
    grossIncomeNumber: data.gross_income_number ?? "",
    activityStart: data.activity_start ?? "",
    defaultVatRate: Number(data.default_vat_rate),
    enabled: Boolean(data.enabled),
    lastCheckAt: data.last_check_at,
    lastCheckOk: data.last_check_ok,
    lastCheckMessage: data.last_check_message
  };
}

export async function saveFiscalSettings(input: Omit<FiscalSettings, "enabled" | "lastCheckAt" | "lastCheckOk" | "lastCheckMessage" | "tradeName">): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("save_fiscal_settings", {
    p_cuit: input.cuit,
    p_business_name: input.businessName,
    p_tax_condition: input.taxCondition,
    p_point_of_sale: input.pointOfSale,
    p_address: input.address,
    p_gross_income_number: input.grossIncomeNumber,
    p_activity_start: input.activityStart || null,
    p_default_vat_rate: input.defaultVatRate
  });
  if (error) throw toError(error);
}

/** Nombre de fantasía de la factura (vacío = sale solo la razón social). */
export async function setFiscalTradeName(tradeName: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("set_fiscal_trade_name", { p_trade_name: tradeName });
  if (error) throw toError(error);
}

export type InvoiceStatus = "pendiente" | "autorizada" | "rechazada";

export interface Invoice {
  id: string;
  posSaleId: string | null;
  customerChargeId: string | null;
  kind: "factura" | "nota_credito";
  letter: InvoiceLetter;
  voucherType: number;
  pointOfSale: number;
  number: number | null;
  status: InvoiceStatus;
  cae: string | null;
  caeDue: string | null;
  issuedOn: string | null;
  customerDocType: number;
  customerDocNumber: string;
  customerName: string | null;
  customerTaxCondition: CustomerCondition;
  total: number;
  net: number;
  vat: number;
  vatRate: number;
  vatLines: InvoiceVatLine[] | null;
  relatedInvoiceId: string | null;
  errorMessage: string | null;
  createdAt: string;
  /** Domicilio del local que la emitió (plan Empresa, migración 191). null = el de los datos generales. */
  issuerAddress: string | null;
}

const BASE_INVOICE_COLUMNS =
  "id,pos_sale_id,customer_charge_id,kind,letter,voucher_type,point_of_sale,number,status,cae,cae_due,issued_on,customer_doc_type,customer_doc_number,customer_name,customer_tax_condition,total,net,vat,vat_rate,vat_breakdown,related_invoice_id,error_message,created_at";
// issuer_address es de la migración 191: si la base todavía no la tiene (42703), se pide sin ella y se recuerda.
let INVOICE_COLUMNS = `${BASE_INVOICE_COLUMNS},issuer_address`;

async function selectInvoices<T>(run: (columns: string) => PromiseLike<{ data: T; error: { code?: string } | null }>): Promise<{ data: T; error: { code?: string } | null }> {
  const first = await run(INVOICE_COLUMNS);
  if (first.error?.code !== "42703" || INVOICE_COLUMNS === BASE_INVOICE_COLUMNS) return first;
  INVOICE_COLUMNS = BASE_INVOICE_COLUMNS;
  return run(INVOICE_COLUMNS);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapInvoice(row: any): Invoice {
  return {
    id: row.id,
    posSaleId: row.pos_sale_id,
    customerChargeId: row.customer_charge_id ?? null,
    kind: row.kind,
    letter: row.letter,
    voucherType: Number(row.voucher_type),
    pointOfSale: Number(row.point_of_sale),
    number: row.number === null ? null : Number(row.number),
    status: row.status,
    cae: row.cae,
    caeDue: row.cae_due,
    issuedOn: row.issued_on ?? null,
    customerDocType: Number(row.customer_doc_type),
    customerDocNumber: row.customer_doc_number,
    customerName: row.customer_name,
    customerTaxCondition: row.customer_tax_condition,
    total: Number(row.total),
    net: Number(row.net),
    vat: Number(row.vat),
    vatRate: Number(row.vat_rate),
    vatLines: parseInvoiceVatLines(row.vat_breakdown),
    relatedInvoiceId: row.related_invoice_id ?? null,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    issuerAddress: row.issuer_address ?? null
  };
}

export async function listInvoices(limit = 200): Promise<Invoice[]> {
  if (!supabase) return [];
  const db = supabase;
  const { data, error } = await selectInvoices((columns) => db.from("invoices").select(columns).order("created_at", { ascending: false }).limit(limit));
  if (error) throw toError(error);
  return (data ?? []).map(mapInvoice);
}

/** ¿Hay alguna factura o nota de crédito esperando a ARCA? (consulta liviana, para el reintento automático) */
export async function hasPendingInvoices(): Promise<boolean> {
  if (!supabase) return false;
  const { data, error } = await supabase.from("invoices").select("id").eq("status", "pendiente").lt("created_at", new Date(Date.now() - 120_000).toISOString()).limit(1);
  if (error) return false;
  return (data ?? []).length > 0;
}

export interface UninvoicedSale {
  id: string;
  total: number;
  createdAt: string;
}

export interface PosFiscalTask {
  id: string;
  saleId: string;
  status: "pendiente" | "procesando" | "factura_pendiente" | "autorizada" | "rechazada";
  invoiceId: string | null;
  customerCondition: InvoiceDraft["customerCondition"];
  doc: string;
  name: string;
  errorMessage: string | null;
  total: number;
  createdAt: string;
}

export async function listPosFiscalTasks(branchId: string, offset = 0): Promise<PosFiscalTask[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("pos_fiscal_tasks")
    .select("id,sale_id,status,invoice_id,customer_tax_condition,customer_doc,customer_name,error_message,created_at,pos_sales!inner(total,branch_id)")
    .eq("pos_sales.branch_id", branchId).in("status", ["pendiente", "procesando", "factura_pendiente", "rechazada"])
    .order("created_at", { ascending: false }).range(offset, offset + 19);
  if (error) throw toError(error);
  const rows = (data ?? []) as unknown as Array<{
    id: string; sale_id: string; status: PosFiscalTask["status"]; invoice_id: string | null;
    customer_tax_condition: InvoiceDraft["customerCondition"]; customer_doc: string; customer_name: string;
    error_message: string | null; created_at: string; pos_sales: { total: number };
  }>;
  return rows.map((row) => ({
    id: row.id, saleId: row.sale_id, status: row.status, invoiceId: row.invoice_id,
    customerCondition: row.customer_tax_condition, doc: row.customer_doc, name: row.customer_name,
    errorMessage: row.error_message, total: Number(row.pos_sales.total), createdAt: row.created_at
  }));
}

export async function correctPosFiscalTask(taskId: string, draft: InvoiceDraft): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("correct_pos_fiscal_task", {
    p_task_id: taskId, p_condition: draft.customerCondition, p_doc: draft.doc, p_name: draft.name
  });
  if (error) throw toError(error);
}

export async function resumePosFiscalTask(taskId: string): Promise<{ invoiceId?: string; status: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("resume_pos_fiscal_task", { p_task_id: taskId });
  if (error) throw toError(error);
  return { invoiceId: data.invoice_id ?? undefined, status: data.status };
}

export async function listUninvoicedButcherSales(branchId: string, amount = "", offset = 0): Promise<UninvoicedSale[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc("list_uninvoiced_pos_sales", {
    p_branch_id: branchId, p_amount: amount, p_offset: offset, p_limit: 20
  });
  if (error) throw toError(error);
  return (data ?? []).map((row: { id: string; total: number; created_at: string }) => ({
    id: row.id, total: Number(row.total), createdAt: row.created_at
  }));
}

/** Ventas de Mostrador de los últimos días que no tienen factura (para facturar después de cobrar). */
export async function listUninvoicedSales(branchId: string, days = 7): Promise<UninvoicedSale[]> {
  if (!supabase) return [];
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data: sales, error } = await supabase
    .from("pos_sales")
    .select("id,total,created_at")
    .eq("branch_id", branchId)
    .is("voided_at", null)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw toError(error);
  const ids = (sales ?? []).map((s) => s.id);
  if (ids.length === 0) return [];
  const { data: invoiced, error: invError } = await supabase
    .from("invoices")
    .select("pos_sale_id,status")
    .in("pos_sale_id", ids)
    .eq("kind", "factura")
    .neq("status", "rechazada");
  if (invError) throw toError(invError);
  const taken = new Set((invoiced ?? []).map((i) => i.pos_sale_id));
  return (sales ?? []).filter((s) => !taken.has(s.id)).map((s) => ({ id: s.id, total: Number(s.total), createdAt: s.created_at }));
}

export async function requestInvoice(saleId: string, draft: InvoiceDraft, recoverExisting = false): Promise<{ invoiceId: string; letter: InvoiceLetter }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("request_invoice", {
    p_sale_id: saleId,
    p_customer_tax_condition: draft.customerCondition,
    p_customer_doc: draft.doc,
    p_customer_name: draft.name
  });
  if (error) {
    if (recoverExisting) {
      const existing = await getSaleInvoice(saleId);
      if (existing && existing.status !== "rechazada") return { invoiceId: existing.id, letter: existing.letter };
    }
    throw toError(error);
  }
  return { invoiceId: data.invoice_id, letter: data.letter };
}

export async function getSaleInvoice(saleId: string): Promise<Invoice | null> {
  if (!supabase) return null;
  const db = supabase;
  const { data, error } = await selectInvoices((columns) => db.from("invoices").select(columns)
    .eq("pos_sale_id", saleId).eq("kind", "factura").neq("status", "rechazada")
    .order("created_at", { ascending: false }).limit(1).maybeSingle());
  if (error) throw toError(error);
  return data ? mapInvoice(data) : null;
}

/** Texto de error de una Edge Function (viene en el cuerpo, no en error.message). */
async function invokeArca<T>(body: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.functions.invoke("arca-invoice", { body });
  if (error) {
    let message = error.message;
    const context = (error as { context?: Response }).context;
    if (context) {
      try {
        const payload = await context.json();
        if (payload?.error) message = payload.error;
      } catch {
        // queda el mensaje de supabase-js
      }
    }
    throw new Error(message);
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}

/** "Probar conexión con ARCA": si da bien, la factura queda activa (enabled). */
export async function checkArcaConnection(): Promise<{ ok: boolean; message: string; env: "homo" | "prod" }> {
  return invokeArca({ action: "check" });
}

/** Prueba con ARCA el punto de venta propio de un local (plan Empresa, migración 191). No activa ni desactiva la factura. */
export async function checkBranchArcaConnection(branchId: string): Promise<{ ok: boolean; message: string; env: "homo" | "prod" }> {
  return invokeArca({ action: "check", branchId });
}

export interface BranchFiscal {
  branchId: string;
  pointOfSale: number;
  address: string | null;
  lastCheckAt: string | null;
  lastCheckOk: boolean | null;
  lastCheckMessage: string | null;
}

/** Punto de venta y domicilio de cada local que tiene los suyos. Sin la migración 191, vacío. */
export async function listBranchFiscal(): Promise<BranchFiscal[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from("branch_fiscal_settings").select("branch_id,point_of_sale,address,last_check_at,last_check_ok,last_check_message");
  if (error) return [];
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    branchId: String(r.branch_id),
    pointOfSale: Number(r.point_of_sale),
    address: (r.address as string | null) ?? null,
    lastCheckAt: (r.last_check_at as string | null) ?? null,
    lastCheckOk: (r.last_check_ok as boolean | null) ?? null,
    lastCheckMessage: (r.last_check_message as string | null) ?? null
  }));
}

/** pointOfSale null = el local vuelve a facturar con los datos generales. */
export async function saveBranchFiscal(branchId: string, pointOfSale: number | null, address: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("save_branch_fiscal_settings", { p_branch_id: branchId, p_point_of_sale: pointOfSale, p_address: address });
  if (error) throw toError(error);
}

export interface AuthorizeOutcome {
  id: string;
  status: InvoiceStatus;
  letter: InvoiceLetter;
  kind: "factura" | "nota_credito";
  number: number | null;
  cae: string | null;
  caeDue: string | null;
  message: string | null;
}

/** Pide el CAE de esa factura (o de todas las pendientes de la empresa, hasta 10). */
export async function authorizeInvoices(invoiceId?: string, olderThanSeconds?: number): Promise<AuthorizeOutcome[]> {
  const data = await invokeArca<{ results: AuthorizeOutcome[] }>({ action: "authorize", invoiceId, ...(olderThanSeconds ? { olderThanSeconds } : {}) });
  return data.results ?? [];
}

/** Descarta una factura pendiente que nunca se pidió a ARCA (migración 183; dueño o administrador). */
export async function discardPendingInvoice(invoiceId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("discard_pending_invoice", { p_invoice_id: invoiceId });
  if (error) throw new Error(error.message);
}

/** Factura de una venta en cuenta corriente (Clientes). Sin factura, sigue saliendo el remito. */
export async function requestChargeInvoice(chargeId: string, draft: InvoiceDraft): Promise<{ invoiceId: string; letter: InvoiceLetter }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("request_charge_invoice", {
    p_charge_id: chargeId,
    p_customer_tax_condition: draft.customerCondition,
    p_customer_doc: draft.doc,
    p_customer_name: draft.name
  });
  if (error) throw toError(error);
  return { invoiceId: data.invoice_id, letter: data.letter };
}

/** Anular una factura autorizada: deja su nota de crédito pendiente (después, authorizeInvoices). */
export async function requestCreditNote(invoiceId: string): Promise<string> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("request_credit_note", { p_invoice_id: invoiceId });
  if (error) throw toError(error);
  return data as string;
}

export async function getInvoice(invoiceId: string): Promise<Invoice | null> {
  if (!supabase) return null;
  const db = supabase;
  const { data, error } = await selectInvoices((columns) => db.from("invoices").select(columns).eq("id", invoiceId).maybeSingle());
  if (error) throw toError(error);
  return data ? mapInvoice(data) : null;
}

/** Facturas de un grupo de ventas en cuenta corriente (para marcar cuáles ya tienen). */
export async function listChargeInvoices(chargeIds: string[]): Promise<Invoice[]> {
  if (!supabase || chargeIds.length === 0) return [];
  const db = supabase;
  const { data, error } = await selectInvoices((columns) => db.from("invoices").select(columns).in("customer_charge_id", chargeIds));
  if (error) throw toError(error);
  return (data ?? []).map(mapInvoice);
}

/** Todo lo que lleva impreso un comprobante autorizado (emisor, cliente, CAE y QR). */
export function invoicePrintFrom(inv: Invoice, fiscal: FiscalSettings, related?: Invoice | null): InvoicePrint | null {
  if (inv.status !== "autorizada" || inv.number === null || !inv.cae) return null;
  const issuedOn = inv.issuedOn ?? inv.createdAt.slice(0, 10);
  return {
    voucherType: inv.voucherType,
    letter: inv.letter,
    pointOfSale: inv.pointOfSale,
    number: inv.number,
    cae: inv.cae,
    caeDue: inv.caeDue ?? "",
    issuedOn,
    issuer: {
      businessName: fiscal.businessName,
      tradeName: fiscal.tradeName,
      cuit: fiscal.cuit,
      taxCondition: fiscal.taxCondition,
      // El domicilio del local que la emitió, si tiene uno propio (plan Empresa, migración 191).
      address: inv.issuerAddress ?? fiscal.address,
      grossIncomeNumber: fiscal.grossIncomeNumber,
      activityStart: fiscal.activityStart
    },
    customer: { name: inv.customerName, docType: inv.customerDocType, docNumber: inv.customerDocNumber, taxCondition: inv.customerTaxCondition },
    total: inv.total,
    net: inv.net,
    vat: inv.vat,
    vatRate: inv.vatRate,
    vatLines: inv.vatLines,
    qrUrl: arcaQrUrl({
      issuedOn,
      cuit: fiscal.cuit,
      pointOfSale: inv.pointOfSale,
      voucherType: inv.voucherType,
      number: inv.number,
      total: inv.total,
      docType: inv.customerDocType,
      docNumber: inv.customerDocNumber,
      cae: inv.cae
    }),
    relatedLabel: related ? invoiceLabel(related) : undefined
  };
}

export interface InvoiceItemLine {
  name: string;
  quantity: number;
  unit: "kg" | "unit" | "box";
  unitPrice: number;
  lineTotal: number;
}

/** Unidad (kg / unidad / caja) de cada renglón, por id de renglón. Si no se puede leer, el renglón queda sin unidad. */
async function productUnits(lines: { id: string; product_id: string | null }[]): Promise<Map<string, "kg" | "unit" | "box">> {
  const out = new Map<string, "kg" | "unit" | "box">();
  const ids = [...new Set(lines.map((l) => l.product_id).filter((id): id is string => !!id))];
  if (!supabase || ids.length === 0) return out;
  // products_price_list: los cajeros no leen products (051), esta vista sí y no trae costo.
  const { data } = await supabase.from("products_price_list").select("id,unit").in("id", ids);
  const byProduct = new Map(((data ?? []) as { id: string; unit: "kg" | "unit" | "box" }[]).map((p) => [p.id, p.unit]));
  for (const l of lines) {
    const unit = l.product_id ? byProduct.get(l.product_id) : undefined;
    if (unit) out.set(l.id, unit);
  }
  return out;
}

/** Renglones de la venta facturada, para reimprimir desde Facturas. */
export async function loadInvoiceItems(inv: Invoice): Promise<InvoiceItemLine[]> {
  if (!supabase) return [];
  if (inv.customerChargeId) {
    const { data, error } = await supabase.rpc("get_customer_charge_items", { p_charge_id: inv.customerChargeId });
    if (error) throw toError(error);
    const rows = (data ?? []) as { id: string; product_name: string; quantity: number; unit_price: number; line_total: number }[];
    // La función no trae el producto: se busca el de cada renglón para imprimir kg o unidad (antes salía todo "unidad").
    const units = await productUnits(
      await supabase.from("customer_charge_items").select("id,product_id").eq("charge_id", inv.customerChargeId).then(({ data: items }) => (items ?? []) as { id: string; product_id: string | null }[])
    );
    return rows.map((r) => ({
      name: r.product_name,
      quantity: Number(r.quantity),
      unit: units.get(r.id) ?? "unit",
      unitPrice: Number(r.unit_price),
      lineTotal: Number(r.line_total)
    }));
  }
  if (!inv.posSaleId) return [];
  const { data, error } = await supabase.from("pos_sale_items").select("quantity,unit_price,line_total,description,product_id").eq("sale_id", inv.posSaleId);
  if (error) throw toError(error);
  const rows = (data ?? []) as { quantity: number; unit_price: number; line_total: number; description: string | null; product_id: string | null }[];
  const ids = [...new Set(rows.map((r) => r.product_id).filter((id): id is string => !!id))];
  const products = new Map<string, { name: string; unit: "kg" | "unit" | "box" }>();
  if (ids.length > 0) {
    // products_price_list: los cajeros no leen products (051), esta vista sí y no trae costo.
    const { data: list, error: listError } = await supabase.from("products_price_list").select("id,name,unit").in("id", ids);
    if (listError) throw toError(listError);
    for (const p of (list ?? []) as { id: string; name: string; unit: "kg" | "unit" | "box" }[]) products.set(p.id, { name: p.name, unit: p.unit });
  }
  return rows.map((r) => ({
    name: (r.product_id && products.get(r.product_id)?.name) || r.description || "-",
    quantity: Number(r.quantity),
    unit: (r.product_id && products.get(r.product_id)?.unit) || "unit",
    unitPrice: Number(r.unit_price),
    lineTotal: Number(r.line_total)
  }));
}

/** CUIT/DNI y condición que se usaron en la última factura de este cliente (migración 136). */
export async function getCustomerTaxData(customerId: string): Promise<{ taxId: string; taxCondition: CustomerCondition | null }> {
  if (!supabase) return { taxId: "", taxCondition: null };
  const { data, error } = await supabase.from("customers").select("tax_id,tax_condition").eq("id", customerId).maybeSingle();
  // Antes de la migración 136 las columnas no existen: se arranca vacío.
  if (error || !data) return { taxId: "", taxCondition: null };
  return { taxId: data.tax_id ?? "", taxCondition: data.tax_condition ?? null };
}

export interface ArcaCertificateStatus {
  env: "homo" | "prod";
  /** Alias con el que se da de alta en ARCA (siempre "patagonia"). */
  alias: string;
  /** Carnes Patagonia: factura con el certificado de Patagonia OS, que es de su propio CUIT. */
  usesShared: boolean;
  hasRequest: boolean;
  csrPem: string | null;
  hasCertificate: boolean;
  certExpiresAt: string | null;
}

/** Estado del certificado propio del negocio (migración 137). */
export async function getArcaCertificateStatus(): Promise<ArcaCertificateStatus> {
  return invokeArca({ action: "cert_status" });
}

/** Genera (o devuelve el que ya estaba) el pedido de certificado para subir en ARCA. */
export async function requestArcaCertificate(regenerate = false): Promise<{ csrPem: string; alias: string }> {
  return invokeArca({ action: "cert_request", regenerate });
}

/** Guarda el certificado que el negocio bajó de ARCA (el servidor lo valida contra su pedido). */
export async function uploadArcaCertificate(pem: string): Promise<{ ok: boolean; certExpiresAt: string }> {
  return invokeArca({ action: "cert_upload", pem });
}
