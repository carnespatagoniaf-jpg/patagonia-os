import type { Customer, CustomerBalance, CustomerCharge, CustomerPayment } from "@patagonia/domain";
import { fetchProductNames } from "../products/product-names";
import { supabase } from "../../lib/supabase";
import { fetchAllPages } from "../../lib/paginate";
import { toError } from "../../lib/supabase-error";

interface CustomerRow {
  id: string;
  branch_id: string;
  number: number | null;
  name: string;
  phone: string | null;
  address?: string | null;
  notes: string | null;
  locality: string | null;
  province: string | null;
  payment_term_days: number | null;
  active: boolean;
  price_list_id?: string | null;
}

function mapCustomer(row: CustomerRow): Customer {
  return {
    id: row.id,
    branchId: row.branch_id,
    number: row.number ?? undefined,
    name: row.name,
    phone: row.phone ?? undefined,
    address: row.address ?? undefined,
    notes: row.notes ?? undefined,
    locality: row.locality ?? undefined,
    province: row.province ?? undefined,
    paymentTermDays: row.payment_term_days ?? undefined,
    active: row.active,
    priceListId: row.price_list_id ?? undefined
  };
}

export async function listCustomers(includeInactive = false): Promise<Customer[]> {
  if (!supabase) return [];

  const BASE = "id,branch_id,number,name,phone,notes,locality,province,payment_term_days,active";
  // Por páginas: con más de 1000 clientes la lista se cortaba sin avisar (auditoría 29/10/2026).
  const run = (columns: string) =>
    fetchAllPages<unknown>((from, to) => {
      let query = supabase!.from("customers").select(columns).order("name").order("id");
      if (!includeInactive) query = query.eq("active", true);
      return query.range(from, to);
    });
  let { data, error } = await run(`${BASE},price_list_id,address`);
  if (error && (error.code === "42703" || error.code === "PGRST204")) ({ data, error } = await run(`${BASE},price_list_id`));
  // Antes de la migración 167 la columna no existe: se lee como siempre.
  if (error && (error.code === "42703" || error.code === "PGRST204")) ({ data, error } = await run(BASE));
  if (error) throw toError(error);
  return ((data ?? []) as unknown as CustomerRow[]).map(mapCustomer);
}

export interface CreateCustomerInput {
  branchId: string;
  name: string;
  phone?: string;
  address?: string;
  notes?: string;
  locality?: string;
  province?: string;
}

export async function createCustomer(input: CreateCustomerInput): Promise<{ id: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc(input.address !== undefined ? "create_butcher_customer" : "create_customer", {
    p_branch_id: input.branchId,
    p_name: input.name,
    p_phone: input.phone ?? null,
    p_notes: input.notes ?? null,
    p_locality: input.locality ?? null,
    p_province: input.province ?? null,
    ...(input.address !== undefined ? { p_address: input.address } : {})
  });

  if (error) throw toError(error);
  return { id: data.id };
}

export interface UpdateCustomerInput {
  id: string;
  name: string;
  number?: number;
  phone?: string;
  address?: string;
  notes?: string;
  locality?: string;
  province?: string;
  paymentTermDays?: number;
  active: boolean;
}

export async function updateCustomer(input: UpdateCustomerInput): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc(input.address !== undefined ? "update_butcher_customer" : "update_customer", {
    p_customer_id: input.id,
    p_name: input.name,
    p_phone: input.phone ?? null,
    p_notes: input.notes ?? null,
    p_payment_term_days: input.paymentTermDays ?? null,
    p_active: input.active,
    p_locality: input.locality ?? null,
    p_province: input.province ?? null,
    ...(input.address !== undefined ? { p_address: input.address, p_number: input.number ?? null } : {})
  });

  if (error) throw toError(error);
}

interface CustomerChargeRow {
  id: string;
  customer_id: string;
  delivery_address?: string | null;
  charge_date: string;
  amount: number;
  reason: string;
  created_at: string;
}

function mapCharge(row: CustomerChargeRow): CustomerCharge {
  return { id: row.id, customerId: row.customer_id, deliveryAddress: row.delivery_address ?? undefined, chargeDate: row.charge_date, amount: Number(row.amount), reason: row.reason, createdAt: row.created_at };
}

export async function listCustomerCharges(customerId: string): Promise<CustomerCharge[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("customer_charges")
    .select("id,customer_id,charge_date,amount,reason,created_at,delivery_address")
    .eq("customer_id", customerId)
    .order("charge_date", { ascending: false });

  if (error) throw toError(error);
  return (data ?? []).map(mapCharge);
}

export interface CustomerChargeRangeEntry {
  date: string;
  amount: number;
}

/** Para sumar las entregas a cuenta corriente dentro de "Ventas" (Dashboard,
 * Rentabilidad) -- customer_charges no tiene branch_id propio, se filtra
 * por la sucursal del cliente. */
export async function listCustomerChargesInRange(branchId: string, fromDate: string, toDate: string): Promise<CustomerChargeRangeEntry[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("customer_charges")
    .select("charge_date,amount,customers!inner(branch_id)")
    .eq("customers.branch_id", branchId)
    .gte("charge_date", fromDate)
    .lte("charge_date", toDate);

  if (error) throw toError(error);
  return ((data ?? []) as unknown as { charge_date: string; amount: number }[]).map((row) => ({
    date: row.charge_date,
    amount: Number(row.amount)
  }));
}

export interface CreateCustomerChargeInput {
  customerId: string;
  chargeDate: string;
  amount: number;
  reason: string;
}

export async function createCustomerCharge(input: CreateCustomerChargeInput): Promise<{ id: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("create_customer_charge", {
    p_customer_id: input.customerId,
    p_charge_date: input.chargeDate,
    p_amount: input.amount,
    p_reason: input.reason
  });

  if (error) throw toError(error);
  return { id: data.id };
}

export interface UpdateCustomerChargeInput {
  id: string;
  chargeDate: string;
  amount: number;
  reason: string;
}

export async function updateCustomerCharge(input: UpdateCustomerChargeInput): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("update_customer_charge", {
    p_charge_id: input.id,
    p_charge_date: input.chargeDate,
    p_amount: input.amount,
    p_reason: input.reason
  });
  if (error) throw toError(error);
}

export async function deleteCustomerCharge(id: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("delete_customer_charge", { p_charge_id: id });
  if (error) throw toError(error);
}

export interface CreateCustomerChargeItemInput {
  productId?: string;
  description?: string;
  unitPrice?: number;
  quantity: number;
}

export interface CreateCustomerChargeWithItemsInput {
  customerId: string;
  deliveryAddress?: string;
  branchId: string;
  chargeDate: string;
  items: CreateCustomerChargeItemInput[];
  reason?: string;
  /** Descuento (negativo) o recargo (positivo) sobre el total, migración 145. Solo empresas con 'ventas_detalle'. */
  adjustment?: number;
}

/** A diferencia de createCustomerCharge (monto + texto libre, no toca
 * stock -- pensado para lo que no es mercadería real), esto es una
 * entrega de productos reales: descuenta stock igual que una venta de
 * Mostrador, y guarda el detalle por producto para poder imprimir un
 * remito de verdad. */
export async function createCustomerChargeWithItems(input: CreateCustomerChargeWithItemsInput): Promise<{ id: string; amount: number; deliveryAddress?: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc(input.deliveryAddress !== undefined ? "create_butcher_charge_with_items" : "create_customer_charge_with_items", {
    p_customer_id: input.customerId,
    p_branch_id: input.branchId,
    p_charge_date: input.chargeDate,
    p_items: input.items.map((item) =>
      item.productId
        ? { product_id: item.productId, quantity: item.quantity, ...(input.deliveryAddress !== undefined ? { unit_price: item.unitPrice } : {}) }
        : { description: item.description, unit_price: item.unitPrice, quantity: item.quantity }
    ),
    p_reason: input.reason ?? null,
    ...(input.adjustment ? { p_adjustment: input.adjustment } : {}),
    ...(input.deliveryAddress !== undefined ? { p_delivery_address: input.deliveryAddress } : {})
  });

  if (error) throw toError(error);
  return { id: data.id, amount: Number(data.amount), deliveryAddress: data.delivery_address ?? undefined };
}

export interface CustomerChargeItem {
  id: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

interface CustomerChargeItemRow {
  id: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

export async function getCustomerChargeItems(chargeId: string): Promise<CustomerChargeItem[]> {
  if (!supabase) return [];

  const { data, error } = await supabase.rpc("get_customer_charge_items", { p_charge_id: chargeId });
  if (error) throw toError(error);
  return ((data ?? []) as CustomerChargeItemRow[]).map((row) => ({
    id: row.id,
    productName: row.product_name,
    quantity: Number(row.quantity),
    unitPrice: Number(row.unit_price),
    lineTotal: Number(row.line_total)
  }));
}

/** Renglones de varias ventas a la vez, para mostrar cantidad y precio en el
 * Detalle de cuenta corriente y el PDF (pedido de Martínez, 'ventas_detalle').
 * La tabla ya filtra por empresa con RLS. */
export interface ChargeItemDetail {
  chargeId: string;
  productId: string | null;
  name: string;
  quantity: number;
  unit?: string;
  unitPrice: number;
  lineTotal: number;
}

export async function listChargeItemsForCharges(chargeIds: string[]): Promise<ChargeItemDetail[]> {
  if (!supabase || chargeIds.length === 0) return [];
  const result: ChargeItemDetail[] = [];
  // De a 100 ids, para no pasarse del largo de la URL.
  for (let i = 0; i < chargeIds.length; i += 100) {
    const { data, error } = await supabase
      .from("customer_charge_items")
      .select("charge_id,product_id,description,quantity,unit_price,line_total,created_at")
      .in("charge_id", chargeIds.slice(i, i + 100))
      .order("created_at");
    if (error) throw toError(error);
    // Los nombres van aparte (ver product-names.ts: embeber products(name,unit) da 403).
    type Row = { charge_id: string; product_id: string | null; description: string | null; quantity: number; unit_price: number; line_total: number };
    const rows = (data ?? []) as unknown as Row[];
    const names = await fetchProductNames(rows.map((r) => r.product_id));
    for (const row of rows) {
      const product = row.product_id ? names.get(row.product_id) : undefined;
      result.push({
        chargeId: row.charge_id,
        productId: row.product_id,
        name: product?.name ?? row.description ?? "Producto",
        quantity: Number(row.quantity),
        unit: product?.unit,
        unitPrice: Number(row.unit_price),
        lineTotal: Number(row.line_total)
      });
    }
  }
  return result;
}

interface CustomerPaymentRow {
  id: string;
  customer_id: string;
  payment_date: string;
  amount: number;
  account_id: string;
  notes: string | null;
  created_at: string;
  treasury_accounts: { name: string } | null;
}

function mapPayment(row: CustomerPaymentRow): CustomerPayment {
  return {
    id: row.id,
    customerId: row.customer_id,
    paymentDate: row.payment_date,
    amount: Number(row.amount),
    accountId: row.account_id,
    accountName: row.treasury_accounts?.name,
    notes: row.notes ?? undefined,
    createdAt: row.created_at
  };
}

export async function listCustomerPayments(customerId: string): Promise<CustomerPayment[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("customer_payments")
    .select("id,customer_id,payment_date,amount,account_id,notes,created_at,treasury_accounts(name)")
    .eq("customer_id", customerId)
    .order("payment_date", { ascending: false });

  if (error) throw toError(error);
  return ((data ?? []) as unknown as CustomerPaymentRow[]).map(mapPayment);
}

export interface CustomerPaymentRangeEntry {
  date: string;
  accountId: string;
  amount: number;
}

/** Cobros de clientes por fecha y sucursal (Inicio: "Cobrado hoy" y gráfico de
 * 7 días, separado de "Vendido" para no contar dos veces las ventas a cuenta). */
export async function listCustomerPaymentsInRange(branchId: string, fromDate: string, toDate: string): Promise<CustomerPaymentRangeEntry[]> {
  if (!supabase) return [];

  const { data, error } = await fetchAllPages<{ payment_date: string; account_id: string; amount: number }>((from, to) =>
    supabase!
      .from("customer_payments")
      .select("payment_date,account_id,amount")
      .eq("branch_id", branchId)
      .gte("payment_date", fromDate)
      .lte("payment_date", toDate)
      .order("id")
      .range(from, to)
  );

  if (error) throw toError(error);
  return (data ?? []).map((row) => ({
    date: row.payment_date,
    accountId: row.account_id,
    amount: Number(row.amount)
  }));
}

export interface RegisterCustomerPaymentInput {
  customerId: string;
  branchId: string;
  paymentDate: string;
  amount: number;
  accountId: string;
  notes?: string;
}

export async function registerCustomerPayment(input: RegisterCustomerPaymentInput): Promise<{ id: string; balance: number }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("register_customer_payment", {
    p_customer_id: input.customerId,
    p_branch_id: input.branchId,
    p_payment_date: input.paymentDate,
    p_amount: input.amount,
    p_account_id: input.accountId,
    p_notes: input.notes ?? null
  });

  if (error) throw toError(error);
  return { id: data.id, balance: Number(data.balance) };
}

export interface UpdateCustomerPaymentInput {
  id: string;
  paymentDate: string;
  amount: number;
  accountId: string;
  notes?: string;
}

export async function updateCustomerPayment(input: UpdateCustomerPaymentInput): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("update_customer_payment", {
    p_payment_id: input.id,
    p_payment_date: input.paymentDate,
    p_amount: input.amount,
    p_account_id: input.accountId,
    p_notes: input.notes ?? null
  });
  if (error) throw toError(error);
}

export async function deleteCustomerPayment(id: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("delete_customer_payment", { p_payment_id: id });
  if (error) throw toError(error);
}

export async function getCustomerBalance(customerId: string): Promise<CustomerBalance | null> {
  if (!supabase) return null;

  const { data, error } = await supabase
    .from("customer_balance")
    .select("customer_id,total_charged,total_paid,balance,last_activity_date")
    .eq("customer_id", customerId)
    .maybeSingle();

  if (error) throw toError(error);
  if (!data) return null;
  return {
    customerId: data.customer_id,
    totalCharged: Number(data.total_charged),
    totalPaid: Number(data.total_paid),
    balance: Number(data.balance),
    lastActivityDate: data.last_activity_date ?? undefined
  };
}

export async function listCustomersWithBalance(includeInactive = false): Promise<(Customer & { balance: number; lastActivityDate?: string })[]> {
  if (!supabase) return [];

  const [customers, { data: balanceRows, error }] = await Promise.all([
    listCustomers(includeInactive),
    fetchAllPages<{ customer_id: string; balance: number; last_activity_date: string | null }>((from, to) =>
      supabase!.from("customer_balance").select("customer_id,balance,last_activity_date").order("customer_id").range(from, to)
    )
  ]);
  if (error) throw toError(error);

  const balanceByCustomer = new Map((balanceRows ?? []).map((row) => [row.customer_id, { balance: Number(row.balance), lastActivityDate: row.last_activity_date ?? undefined }]));
  return customers.map((customer) => ({ ...customer, ...(balanceByCustomer.get(customer.id) ?? { balance: 0, lastActivityDate: undefined }) }));
}

/** "Eliminar cliente" (migración 140): sin ventas ni pagos se borra; con historia queda dado de baja. */
export async function deleteCustomer(customerId: string): Promise<"deleted" | "deactivated"> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("delete_customer", { p_customer_id: customerId });
  if (error) throw toError(error);
  return data as "deleted" | "deactivated";
}
