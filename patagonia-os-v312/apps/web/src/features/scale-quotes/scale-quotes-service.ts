// Presupuestos de balanzas: lectura y guardado en la base (migración 296). Solo para quien vende balanzas y el admin.
import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { quoteTotal, type PriceListItem, type Quote, type QuoteDraft, type QuoteItem, type QuoteStatus } from "./scale-quotes";

function db() {
  if (!supabase) throw new Error("La base no está configurada.");
  return supabase;
}

type PriceRow = { id: string; model: string; description: string; price: number | string; active: boolean; sort_order: number };
type QuoteRow = {
  id: string; number: number; customer_name: string; customer_business: string; customer_phone: string; customer_locality: string;
  items: Array<{ model?: string; description?: string; qty?: number; unit_price?: number }>; discount: number | string; total: number | string;
  notes: string; valid_days: number; status: QuoteStatus; status_note: string; created_at: string; updated_at: string;
};

const toPrice = (r: PriceRow): PriceListItem => ({ id: r.id, model: r.model, description: r.description, price: Number(r.price), active: r.active, sortOrder: r.sort_order });

const toQuote = (r: QuoteRow): Quote => ({
  id: r.id,
  number: r.number,
  customerName: r.customer_name,
  customerBusiness: r.customer_business,
  customerPhone: r.customer_phone,
  customerLocality: r.customer_locality,
  items: (r.items ?? []).map((it) => ({ model: it.model ?? "", description: it.description ?? "", qty: Number(it.qty ?? 0), unitPrice: Number(it.unit_price ?? 0) })),
  discount: Number(r.discount),
  total: Number(r.total),
  notes: r.notes,
  validDays: r.valid_days,
  status: r.status,
  statusNote: r.status_note,
  createdAt: r.created_at,
  updatedAt: r.updated_at
});

const itemsJson = (items: QuoteItem[]) => items.map((it) => ({ model: it.model.trim(), description: it.description.trim(), qty: it.qty, unit_price: it.unitPrice }));

export async function listPriceList(): Promise<PriceListItem[]> {
  const { data, error } = await db().from("scale_price_list").select("id,model,description,price,active,sort_order").order("sort_order").order("model");
  if (error) throw toError(error);
  return (data as PriceRow[]).map(toPrice);
}

export async function savePriceItem(item: Omit<PriceListItem, "id"> & { id?: string }): Promise<void> {
  const row = { model: item.model.trim(), description: item.description.trim(), price: item.price, active: item.active, sort_order: item.sortOrder };
  const q = item.id ? db().from("scale_price_list").update(row).eq("id", item.id) : db().from("scale_price_list").insert(row);
  const { error } = await q;
  if (error) throw toError(error);
}

export async function deletePriceItem(id: string): Promise<void> {
  const { error } = await db().from("scale_price_list").delete().eq("id", id);
  if (error) throw toError(error);
}

const QUOTE_COLUMNS = "id,number,customer_name,customer_business,customer_phone,customer_locality,items,discount,total,notes,valid_days,status,status_note,created_at,updated_at";

export async function listQuotes(): Promise<Quote[]> {
  const { data, error } = await db().from("scale_quotes").select(QUOTE_COLUMNS).order("created_at", { ascending: false }).limit(500);
  if (error) throw toError(error);
  return (data as QuoteRow[]).map(toQuote);
}

function draftRow(d: QuoteDraft) {
  return {
    customer_name: d.customerName.trim(),
    customer_business: d.customerBusiness.trim(),
    customer_phone: d.customerPhone.trim(),
    customer_locality: d.customerLocality.trim(),
    items: itemsJson(d.items),
    discount: d.discount,
    total: quoteTotal(d),
    notes: d.notes.trim(),
    valid_days: d.validDays
  };
}

/** Guarda un presupuesto nuevo (o cambia uno) y lo devuelve con su número. */
export async function saveQuote(d: QuoteDraft, status: QuoteStatus, id?: string): Promise<Quote> {
  const row = { ...draftRow(d), status };
  const q = id ? db().from("scale_quotes").update(row).eq("id", id) : db().from("scale_quotes").insert(row);
  const { data, error } = await q.select(QUOTE_COLUMNS).single();
  if (error) throw toError(error);
  return toQuote(data as QuoteRow);
}

export async function setQuoteStatus(id: string, status: QuoteStatus, statusNote: string): Promise<void> {
  const { error } = await db().from("scale_quotes").update({ status, status_note: statusNote.trim() }).eq("id", id);
  if (error) throw toError(error);
}

export async function deleteQuote(id: string): Promise<void> {
  const { error } = await db().from("scale_quotes").delete().eq("id", id);
  if (error) throw toError(error);
}

/** Nombre y teléfono de quien vende (para el PDF y el mensaje). null si es el admin. */
export async function mySellerInfo(): Promise<{ fullName: string; phone: string | null } | null> {
  const { data: u } = await db().auth.getUser();
  if (!u.user) return null;
  const { data, error } = await db().from("scale_sellers").select("full_name,phone").eq("user_id", u.user.id).maybeSingle();
  if (error || !data) return null;
  return { fullName: (data as { full_name: string }).full_name, phone: (data as { phone: string | null }).phone };
}
