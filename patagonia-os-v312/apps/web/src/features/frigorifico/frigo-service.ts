import { supabase } from "../../lib/supabase";
import { fetchProductNames } from "../products/product-names";
import { NO_COMPRA, NO_ECONOMICS, type ByproductKind, type OriginKind, type FrigoByproduct, type FrigoCamara, type FrigoDt, type FrigoMedia, type FrigoSalida, type PriceBasis, type SalidaKind, type ServiceBasis } from "./frigo-logic";
import { toError } from "../../lib/supabase-error";

// Frigorífico (migración 169): las tablas se leen directo (RLS por empresa y
// pantalla 'frigorifico') y todo cambio pasa por las funciones de la base.

function requireClient() {
  if (!supabase) throw new Error("Supabase no está configurado.");
  return supabase;
}

const PAGE_SIZE = 1000;

/** Supabase devuelve como máximo 1000 filas por consulta: se pide por páginas. */
async function allRows<T>(table: string, columns: string, order: string): Promise<T[]> {
  const client = requireClient();
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await client.from(table).select(columns).order(order).order("id").range(from, from + PAGE_SIZE - 1);
    if (error) throw toError(error);
    rows.push(...((data ?? []) as unknown as T[]));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

export async function listCamaras(): Promise<FrigoCamara[]> {
  const rows = await allRows<{ id: string; number: number; name: string; capacity: number | null; active: boolean }>(
    "frigo_camaras", "id,number,name,capacity,active", "number"
  );
  return rows;
}

const DT_COLUMNS = "id,branch_id,dt_number,dt_date,producer,renspa,origin,category,heads,tropa,slaughter_date,status,notes";
// Migración 248: costo de la hacienda y faena a terceros.
const DT_ECONOMICS_COLUMNS = "owner_customer_id,live_kg,price_basis,price,commission_pct,freight,other_costs,service_basis,service_price,service_charge_id";
// Migración 295: compra de medias en el gancho.
const DT_COMPRA_COLUMNS = "origin_kind,supplier_id,purchase_id";

/** La base todavía sin una migración: columna o tabla que no existe. */
function isMissing(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  const msg = String((err as { message?: string } | null)?.message ?? "");
  return code === "42703" || code === "42P01" || code === "PGRST205" || code === "PGRST204" || code === "PGRST202" || /does not exist|could not find/i.test(msg);
}

type DtRow = {
  id: string; branch_id: string; dt_number: string; dt_date: string; producer: string; renspa: string | null; origin: string | null;
  category: string; heads: number; tropa: number | null; slaughter_date: string | null; status: FrigoDt["status"]; notes: string | null;
  owner_customer_id?: string | null; live_kg?: number | string | null; price_basis?: PriceBasis | null; price?: number | string | null;
  commission_pct?: number | string | null; freight?: number | string | null; other_costs?: number | string | null;
  service_basis?: ServiceBasis | null; service_price?: number | string | null; service_charge_id?: string | null;
  origin_kind?: OriginKind; supplier_id?: string | null; purchase_id?: string | null;
};

/** Lee con las columnas más nuevas y, si la base todavía no tiene una migración, con menos. */
async function rowsWithFallback<T>(table: string, columnSets: string[], order: string): Promise<T[]> {
  for (let i = 0; ; i++) {
    try {
      return await allRows<T>(table, columnSets[i], order);
    } catch (err) {
      if (!isMissing(err) || i === columnSets.length - 1) throw err;
    }
  }
}

const numOrNull = (v: number | string | null | undefined) => (v === null || v === undefined ? null : Number(v));

export async function listDts(): Promise<FrigoDt[]> {
  const rows = await rowsWithFallback<DtRow>(
    "frigo_dts",
    [`${DT_COLUMNS},${DT_ECONOMICS_COLUMNS},${DT_COMPRA_COLUMNS}`, `${DT_COLUMNS},${DT_ECONOMICS_COLUMNS}`, DT_COLUMNS],
    "created_at"
  );
  return rows.map((r) => ({
    ...NO_ECONOMICS,
    ...NO_COMPRA,
    ...(r.origin_kind !== undefined && { originKind: r.origin_kind, supplierId: r.supplier_id ?? null, purchaseId: r.purchase_id ?? null }),
    id: r.id, branchId: r.branch_id, dtNumber: r.dt_number, dtDate: r.dt_date, producer: r.producer, renspa: r.renspa, origin: r.origin,
    category: r.category, heads: r.heads, tropa: r.tropa, slaughterDate: r.slaughter_date, status: r.status, notes: r.notes,
    ...(r.commission_pct !== undefined && {
      ownerCustomerId: r.owner_customer_id ?? null,
      liveKg: numOrNull(r.live_kg),
      priceBasis: r.price_basis ?? null,
      price: numOrNull(r.price),
      commissionPct: Number(r.commission_pct ?? 0),
      freight: Number(r.freight ?? 0),
      otherCosts: Number(r.other_costs ?? 0),
      serviceBasis: r.service_basis ?? null,
      servicePrice: numOrNull(r.service_price),
      serviceChargeId: r.service_charge_id ?? null
    })
  }));
}

/** Subproductos (migración 248). Sin la migración, ninguno. */
export async function listByproducts(): Promise<FrigoByproduct[]> {
  let rows: Array<{
    id: string; dt_id: string; kind: ByproductKind; description: string | null; quantity: number | string; unit: "kg" | "u";
    amount: number | string; customer_id: string | null; sale_date: string; notes: string | null; voided_at: string | null;
    customers: { name: string } | null;
  }>;
  try {
    rows = await allRows("frigo_byproducts", "id,dt_id,kind,description,quantity,unit,amount,customer_id,sale_date,notes,voided_at,customers(name)", "created_at");
  } catch (err) {
    if (isMissing(err)) return [];
    throw err;
  }
  return rows.map((r) => ({
    id: r.id, dtId: r.dt_id, kind: r.kind, description: r.description, quantity: Number(r.quantity), unit: r.unit, amount: Number(r.amount),
    customerId: r.customer_id, customerName: r.customers?.name ?? null, saleDate: r.sale_date, notes: r.notes, voidedAt: r.voided_at
  }));
}

export async function saveDtCosts(input: {
  dtId: string; liveKg: number | null; priceBasis: PriceBasis | null; price: number | null; commissionPct: number; freight: number; otherCosts: number;
}) {
  const { error } = await requireClient().rpc("frigo_save_dt_costs", {
    p_dt_id: input.dtId, p_live_kg: input.liveKg, p_price_basis: input.priceBasis, p_price: input.price,
    p_commission_pct: input.commissionPct, p_freight: input.freight, p_other_costs: input.otherCosts
  });
  if (error) throw toError(error);
}

export async function setDtOwner(input: { dtId: string; ownerCustomerId: string | null; serviceBasis: ServiceBasis | null; servicePrice: number | null }) {
  const { error } = await requireClient().rpc("frigo_set_dt_owner", {
    p_dt_id: input.dtId, p_owner_customer_id: input.ownerCustomerId, p_service_basis: input.serviceBasis, p_service_price: input.servicePrice
  });
  if (error) throw toError(error);
}

export async function chargeService(dtId: string) {
  const { data, error } = await requireClient().rpc("frigo_charge_service", { p_dt_id: dtId });
  if (error) throw toError(error);
  return data as { charge_id: string; amount: number };
}

export async function voidService(dtId: string) {
  const { error } = await requireClient().rpc("frigo_void_service", { p_dt_id: dtId });
  if (error) throw toError(error);
}

export async function addByproduct(input: {
  dtId: string; kind: ByproductKind; description: string; quantity: number; unit: "kg" | "u"; amount: number; customerId: string | null; date: string;
}) {
  const { error } = await requireClient().rpc("frigo_add_byproduct", {
    p_dt_id: input.dtId, p_kind: input.kind, p_description: input.description, p_quantity: input.quantity, p_unit: input.unit,
    p_amount: input.amount, p_customer_id: input.customerId, p_sale_date: input.date, p_notes: null
  });
  if (error) throw toError(error);
}

export async function voidByproduct(id: string, reason: string) {
  const { error } = await requireClient().rpc("frigo_void_byproduct", { p_id: id, p_reason: reason });
  if (error) throw toError(error);
}

export async function listMedias(): Promise<FrigoMedia[]> {
  const base = "id,dt_id,tropa,garron,slaughter_date,animal,side,kg,camara_id,salida_id";
  const rows = await rowsWithFallback<{
    id: string; dt_id: string; tropa: number; garron: number; slaughter_date: string; animal: number; side: 1 | 2;
    kg: number | string; camara_id: string; salida_id: string | null; ext_garron?: string | null;
  }>("frigo_medias", [`${base},ext_garron`, base], "slaughter_date");
  return rows.map((r) => ({
    id: r.id, dtId: r.dt_id, tropa: r.tropa, garron: r.garron, slaughterDate: r.slaughter_date, animal: r.animal, side: r.side,
    kg: Number(r.kg), camaraId: r.camara_id, salidaId: r.salida_id, extGarron: r.ext_garron ?? null
  }));
}

export async function listSalidas(): Promise<FrigoSalida[]> {
  const rows = await allRows<{
    id: string; number: number; salida_date: string; kind: SalidaKind; customer_id: string | null; price_per_kg: number | string | null;
    total_kg: number | string; total: number | string; notes: string | null; voided_at: string | null; voided_reason: string | null;
    customers: { name: string } | null; dest: { name: string } | null; product_id: string | null;
  }>(
    "frigo_salidas",
    "id,number,salida_date,kind,customer_id,price_per_kg,total_kg,total,notes,voided_at,voided_reason,customers(name),dest:branches!frigo_salidas_dest_branch_id_fkey(name),product_id",
    "number"
  );
  // El nombre del producto va aparte (ver product-names.ts: embeber products(name) da 403).
  const names = await fetchProductNames(rows.map((r) => r.product_id));
  return rows.map((r) => ({
    id: r.id, number: r.number, salidaDate: r.salida_date, kind: r.kind, customerId: r.customer_id, customerName: r.customers?.name ?? null,
    destBranchName: r.dest?.name ?? null, productName: r.product_id ? names.get(r.product_id)?.name ?? null : null,
    pricePerKg: r.price_per_kg == null ? null : Number(r.price_per_kg), totalKg: Number(r.total_kg), total: Number(r.total),
    notes: r.notes, voidedAt: r.voided_at, voidedReason: r.voided_reason
  }));
}

/** Clientes activos para elegir en una venta (la deuda se ve en Clientes). */
export async function listActiveCustomers(): Promise<{ id: string; name: string }[]> {
  const { data, error } = await requireClient().from("customers").select("id,name").eq("active", true).order("name").limit(2000);
  if (error) throw toError(error);
  return (data ?? []) as { id: string; name: string }[];
}

export async function saveCamara(input: { id: string | null; number: number; name: string; capacity: number | null; active: boolean }) {
  const { error } = await requireClient().rpc("frigo_save_camara", {
    p_id: input.id, p_number: input.number, p_name: input.name, p_capacity: input.capacity, p_active: input.active
  });
  if (error) throw toError(error);
}

export async function createDt(input: {
  branchId: string; dtNumber: string; dtDate: string; producer: string; renspa: string; origin: string; category: string; heads: number; notes: string;
}) {
  const { data, error } = await requireClient().rpc("frigo_create_dt", {
    p_branch_id: input.branchId, p_dt_number: input.dtNumber, p_dt_date: input.dtDate, p_producer: input.producer, p_renspa: input.renspa,
    p_origin: input.origin, p_category: input.category, p_heads: input.heads, p_notes: input.notes
  });
  if (error) throw toError(error);
  return data as string;
}

export async function deleteDt(dtId: string) {
  const { error } = await requireClient().rpc("frigo_delete_dt", { p_dt_id: dtId });
  if (error) throw toError(error);
}

export async function slaughter(input: { dtId: string; tropa: number; date: string; medias: { kg: number; camaraId: string }[] }) {
  const { data, error } = await requireClient().rpc("frigo_slaughter", {
    p_dt_id: input.dtId, p_tropa: input.tropa, p_slaughter_date: input.date,
    p_medias: input.medias.map((m) => ({ kg: m.kg, camara_id: m.camaraId }))
  });
  if (error) throw toError(error);
  return data as { tropa: number; first_garron: number; last_garron: number; total_kg: number };
}

export async function moveMedias(mediaIds: string[], camaraId: string) {
  const { error } = await requireClient().rpc("frigo_move_medias", { p_media_ids: mediaIds, p_camara_id: camaraId });
  if (error) throw toError(error);
}

export async function createSalida(input: {
  branchId: string; date: string; kind: SalidaKind; customerId: string | null; destBranchId: string | null; productId: string | null;
  pricePerKg: number | null; mediaIds: string[]; notes: string;
}) {
  const { data, error } = await requireClient().rpc("frigo_create_salida", {
    p_branch_id: input.branchId, p_salida_date: input.date, p_kind: input.kind, p_customer_id: input.customerId,
    p_dest_branch_id: input.destBranchId, p_product_id: input.productId, p_price_per_kg: input.pricePerKg,
    p_media_ids: input.mediaIds, p_notes: input.notes
  });
  if (error) throw toError(error);
  return data as { id: string; number: number; medias: number; total_kg: number; total: number };
}

export async function voidSalida(salidaId: string, reason: string) {
  const { error } = await requireClient().rpc("frigo_void_salida", { p_salida_id: salidaId, p_reason: reason });
  if (error) throw toError(error);
}

/* ---------------- Compra en el gancho (migración 295) ---------------- */

/** Proveedores activos para elegir en una compra (la deuda se ve en Proveedores). */
export async function listActiveSuppliers(): Promise<{ id: string; name: string }[]> {
  const { data, error } = await requireClient().from("suppliers").select("id,name").eq("active", true).order("name").limit(2000);
  if (error) throw toError(error);
  return (data ?? []) as { id: string; name: string }[];
}

export async function buyMedias(input: {
  branchId: string; supplierId: string; date: string; invoiceNumber: string; category: string; pricePerKg: number; tax: number; freight: number;
  medias: { kg: number; camaraId: string; tropa: string; garron: string }[]; notes: string;
}) {
  const { data, error } = await requireClient().rpc("frigo_buy_medias", {
    p_branch_id: input.branchId, p_supplier_id: input.supplierId, p_purchase_date: input.date, p_invoice_number: input.invoiceNumber,
    p_category: input.category, p_price_per_kg: input.pricePerKg, p_tax_amount: input.tax, p_freight: input.freight,
    p_medias: input.medias.map((m) => ({ kg: m.kg, camara_id: m.camaraId, tropa: m.tropa.trim() || null, garron: m.garron.trim() || null })),
    p_notes: input.notes
  });
  if (error) {
    if (isMissing(error)) throw new Error("Falta actualizar la base (migración 295) para cargar compras en el gancho.");
    throw toError(error);
  }
  return data as { dt_id: string; purchase_id: string; medias: number; total_kg: number; total: number; first_number: number; last_number: number };
}

export async function voidCompra(dtId: string, reason: string) {
  const { error } = await requireClient().rpc("frigo_void_compra", { p_dt_id: dtId, p_reason: reason });
  if (error) throw toError(error);
}
