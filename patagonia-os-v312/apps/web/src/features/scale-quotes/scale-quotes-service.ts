// Presupuestos de balanzas: lectura y guardado en la base (migración 296). Solo para quien vende balanzas y el admin.
import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { type PriceListItem, type Quote, type QuoteDraft, type QuoteItem, type QuoteStatus } from "./scale-quotes";

function db() {
  if (!supabase) throw new Error("La base no está configurada.");
  return supabase;
}

type PriceRow = { id: string; model: string; description: string; price: number | string; active: boolean; sort_order: number };
type QuoteRow = {
  id: string; number: number; customer_name: string; customer_business: string; customer_phone: string; customer_locality: string;
  items: Array<{ model?: string; description?: string; qty?: number; unit_price?: number }>; discount: number | string; total: number | string;
  notes: string; valid_days: number; status: QuoteStatus; status_note: string; sold_at: string | null; created_at: string; updated_at: string;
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
  soldAt: r.sold_at ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at
});

const itemsJson = (items: QuoteItem[]) => items.map((it) => ({ model: it.model.trim(), description: it.description.trim(), qty: it.qty, unit_price: it.unitPrice }));

export async function listPriceList(): Promise<PriceListItem[]> {
  const { data, error } = await db().from("scale_price_list").select("id,model,description,price,active,sort_order").order("sort_order").order("model");
  if (error) throw toError(error);
  return (data as PriceRow[]).map(toPrice);
}

/** Guarda una balanza de la lista y devuelve su id. */
export async function savePriceItem(item: Omit<PriceListItem, "id"> & { id?: string }): Promise<string> {
  const { data, error } = await db().rpc("scale_save_price_item", {
    p_id: item.id ?? null, p_model: item.model.trim(), p_description: item.description.trim(), p_price: item.price, p_active: item.active, p_sort_order: item.sortOrder
  });
  if (error) throw toError(error);
  return String(data ?? item.id ?? "");
}

export async function deletePriceItem(id: string): Promise<void> {
  const { error } = await db().rpc("scale_delete_price_item", { p_id: id });
  if (error) throw toError(error);
}

const QUOTE_COLUMNS = "id,number,customer_name,customer_business,customer_phone,customer_locality,items,discount,total,notes,valid_days,status,status_note,sold_at,created_at,updated_at";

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
    notes: d.notes.trim(),
    valid_days: d.validDays
  };
}

/** Guarda un presupuesto nuevo (o cambia uno) y lo devuelve con su número. */
export async function saveQuote(d: QuoteDraft, status: QuoteStatus, id?: string): Promise<Quote> {
  // El total lo calcula la base (296) con la misma cuenta que quoteTotal.
  const { data, error } = await db().rpc("scale_save_quote", { p_id: id ?? null, p_data: draftRow(d), p_status: status });
  if (error) throw toError(error);
  if (!data) throw new Error("No se pudo guardar el presupuesto.");
  return toQuote(data as QuoteRow);
}

/** soldAt (AAAA-MM-DD): día de la venta cuando pasa a vendido; si no se da, el que tenía o hoy (297). */
export async function setQuoteStatus(id: string, status: QuoteStatus, statusNote: string, soldAt?: string | null): Promise<void> {
  const { error } = await db().rpc("scale_set_quote_status", { p_id: id, p_status: status, p_note: statusNote.trim(), p_sold_at: status === "vendido" ? soldAt || null : null });
  if (error) throw toError(error);
}

export async function deleteQuote(id: string): Promise<void> {
  const { error } = await db().rpc("scale_delete_quote", { p_id: id });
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

// ---- Vendedoras de balanzas (solo el admin de plataforma; altas y bajas por la función scale-seller) ----

export interface ScaleSeller { userId: string; fullName: string; phone: string | null; email: string | null; createdAt: string }

export async function listSellers(): Promise<ScaleSeller[]> {
  const { data, error } = await db().from("scale_sellers").select("user_id,full_name,phone,email,created_at").order("created_at", { ascending: true });
  if (error) throw toError(error);
  return ((data ?? []) as Array<{ user_id: string; full_name: string; phone: string | null; email: string | null; created_at: string }>).map((r) => ({
    userId: r.user_id, fullName: r.full_name, phone: r.phone, email: r.email, createdAt: r.created_at
  }));
}

async function callSellerFunction<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await db().functions.invoke("scale-seller", { body });
  if (error) {
    let message = error.message;
    const context = (error as { context?: Response }).context;
    if (context) {
      try {
        const b = await context.json();
        if (b?.error) message = b.error;
      } catch {
        // mensaje por defecto
      }
    }
    throw new Error(message);
  }
  if (!data || (data as { error?: string }).error) throw new Error((data as { error?: string })?.error ?? "No se pudo hacer.");
  return data as T;
}

/** Crea el usuario de quien vende balanzas y devuelve su contraseña temporal. */
export function createSeller(input: { fullName: string; email: string; phone: string }) {
  return callSellerFunction<{ userId: string; email: string; tempPassword: string }>({ action: "create", ...input });
}

/** Le saca el acceso a balanzas (y borra la cuenta si no es de un cliente ni admin). */
export function removeSeller(userId: string) {
  return callSellerFunction<{ ok: true }>({ action: "remove", userId });
}

// ---- Costos y ganancia (297): solo el admin de plataforma los ve y los cambia ----

/** Costo de cada balanza de la lista: { item_id: costo }. */
export async function listItemCosts(): Promise<Record<string, number>> {
  const { data, error } = await db().from("scale_item_costs").select("item_id,cost");
  if (error) throw toError(error);
  return Object.fromEntries(((data ?? []) as Array<{ item_id: string; cost: number | string }>).map((r) => [r.item_id, Number(r.cost)]));
}

/** Costo guardado de cada venta: { quote_id: costo }. */
export async function listQuoteCosts(): Promise<Record<string, number>> {
  const { data, error } = await db().from("scale_quote_costs").select("quote_id,cost");
  if (error) throw toError(error);
  return Object.fromEntries(((data ?? []) as Array<{ quote_id: string; cost: number | string }>).map((r) => [r.quote_id, Number(r.cost)]));
}

export async function setItemCost(itemId: string, cost: number): Promise<void> {
  const { error } = await db().rpc("scale_set_item_cost", { p_item_id: itemId, p_cost: cost });
  if (error) throw toError(error);
}

export async function setQuoteCost(quoteId: string, cost: number): Promise<void> {
  const { error } = await db().rpc("scale_set_quote_cost", { p_quote_id: quoteId, p_cost: cost });
  if (error) throw toError(error);
}

/** Cambia el nombre y el celular de quien vende balanzas (salen en el PDF y en el mensaje). */
export async function updateSeller(userId: string, fullName: string, phone: string): Promise<void> {
  const { error } = await db().rpc("scale_update_seller", { p_user_id: userId, p_full_name: fullName.trim(), p_phone: phone.trim() });
  if (error) throw toError(error);
}
