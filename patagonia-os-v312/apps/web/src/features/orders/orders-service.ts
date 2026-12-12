import { supabase } from "../../lib/supabase";
import type { CustomerOrder, OrderDraftItem, OrderStatus, OrderUnit } from "./orders-logic";
import { demoSeedOrders } from "./orders-demo";
import { fetchProductNames, type ProductNameUnit } from "../products/product-names";
import { toError } from "../../lib/supabase-error";

// Pedidos de clientes (migración 187). Se lee directo de las tablas (RLS: empresa + sucursal + pantalla 'pedidos')
// y se escribe solo por RPC (migración 175). Sin Supabase (modo demostración) se guarda en este navegador.

export interface OrderRow {
  id: string;
  branch_id: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  pickup_date: string;
  pickup_time: string | null;
  notes: string | null;
  total: number | string | null;
  deposit: number | string;
  status: OrderStatus;
  created_at: string;
  online_pay_status?: string | null;
  public_code?: string | null;
  delivery?: "retiro" | "envio" | null;
  delivery_address?: string | null;
  delivery_fee?: number | string | null;
  payment_method?: string | null;
  cash_with?: number | string | null;
  charged_total?: number | string | null;
  collect_amount?: number | string | null;
  delivery_trip_id?: string | null;
  delivery_result?: "entregado" | "no_estaba" | null;
  collected_method?: string | null;
  collected_amount?: number | string | null;
  delivered_at?: string | null;
  delivery_notified_trip_id?: string | null;
  pos_sale_id?: string | null;
  ready_notified_at?: string | null;
  customer_order_items: Array<{
    product_id: string;
    quantity: number | string;
    unit: OrderUnit;
    notes: string | null;
    position: number;
  }> | null;
}

/** Base sin la migración 187 (o sin la pantalla): la web sigue andando, sin pedidos. */
function missingTable(error: { code?: string } | null): boolean {
  return !!error && (error.code === "42P01" || error.code === "PGRST205" || error.code === "PGRST200");
}

const numOrNull = (v: number | string | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));

function fromRow(r: OrderRow, names: Map<string, ProductNameUnit>): CustomerOrder {
  return {
    id: r.id,
    branchId: r.branch_id,
    customerId: r.customer_id,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    pickupDate: r.pickup_date,
    pickupTime: r.pickup_time ? r.pickup_time.slice(0, 5) : null,
    notes: r.notes,
    total: r.total === null ? null : Number(r.total),
    deposit: Number(r.deposit ?? 0),
    status: r.status,
    createdAt: r.created_at,
    paidOnline: r.online_pay_status === "aprobado",
    publicCode: r.public_code ?? null,
    delivery: r.delivery ?? null,
    deliveryAddress: r.delivery_address ?? null,
    deliveryFee: numOrNull(r.delivery_fee),
    paymentMethod: r.payment_method ?? null,
    cashWith: numOrNull(r.cash_with),
    chargedTotal: numOrNull(r.charged_total),
    collectAmount: numOrNull(r.collect_amount),
    deliveryTripId: r.delivery_trip_id ?? null,
    deliveryResult: r.delivery_result ?? null,
    collectedMethod: r.collected_method ?? null,
    collectedAmount: numOrNull(r.collected_amount),
    deliveredAt: r.delivered_at ?? null,
    deliveryNotifiedTripId: r.delivery_notified_trip_id ?? null,
    posSaleId: r.pos_sale_id ?? null,
    readyNotifiedAt: r.ready_notified_at ?? null,
    items: [...(r.customer_order_items ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((i) => ({
        productId: i.product_id,
        productName: names.get(i.product_id)?.name ?? "Producto",
        quantity: Number(i.quantity),
        unit: i.unit,
        notes: i.notes
      }))
  };
}

const ITEMS = "customer_order_items(product_id,quantity,unit,notes,position)";
const BASE_COLUMNS =
  "id,branch_id,customer_id,customer_name,customer_phone,pickup_date,pickup_time,notes,total,deposit,status,created_at,online_pay_status,public_code,";
/** Delivery (278). Si la base todavía no tiene la 278 (42703), se lee sin estas columnas. */
const DELIVERY_COLUMNS =
  "delivery,delivery_address,delivery_fee,payment_method,cash_with,charged_total,collect_amount,delivery_trip_id,delivery_result," +
  "collected_method,collected_amount,delivered_at,delivery_notified_trip_id,pos_sale_id,ready_notified_at,";
let SELECT = BASE_COLUMNS + DELIVERY_COLUMNS + ITEMS;

/** Corre la consulta; si falta una columna de Delivery, la repite sin ellas (y no las vuelve a pedir). */
export async function withDeliveryFallback<T>(run: (select: string) => PromiseLike<{ data: T | null; error: { code?: string } | null }>) {
  let result = await run(SELECT);
  if (result.error?.code === "42703" && SELECT.includes("delivery_trip_id")) {
    SELECT = BASE_COLUMNS + ITEMS;
    result = await run(SELECT);
  }
  return result;
}

/** Los nombres van aparte (ver product-names.ts: embeber products(name) daba 403 y la lista no cargaba). */
export async function withNames(rows: OrderRow[]): Promise<CustomerOrder[]> {
  const names = await fetchProductNames(rows.flatMap((r) => (r.customer_order_items ?? []).map((i) => i.product_id)));
  return rows.map((r) => fromRow(r, names));
}

/** Pedidos entre dos días (inclusive). branchId null = todas las sucursales que la persona puede ver. */
export async function listOrders(branchId: string | null, from: string, to: string): Promise<CustomerOrder[]> {
  if (!supabase) return demoList().filter((o) => (!branchId || o.branchId === branchId) && o.pickupDate >= from && o.pickupDate <= to);
  const client = supabase;
  const { data, error } = await withDeliveryFallback((select) => {
    let query = client.from("customer_orders").select(select).gte("pickup_date", from).lte("pickup_date", to).order("pickup_date").limit(2000);
    if (branchId) query = query.eq("branch_id", branchId);
    return query;
  });
  if (missingTable(error)) return [];
  if (error) throw toError(error);
  return withNames((data ?? []) as unknown as OrderRow[]);
}

/** Pedidos abiertos (pendientes o listos) de días anteriores: los que se quedaron sin entregar. */
export async function listOverdueBefore(branchId: string | null, before: string): Promise<CustomerOrder[]> {
  if (!supabase) return demoList().filter((o) => (!branchId || o.branchId === branchId) && o.pickupDate < before && (o.status === "pendiente" || o.status === "listo"));
  const client = supabase;
  const { data, error } = await withDeliveryFallback((select) => {
    let query = client.from("customer_orders").select(select).lt("pickup_date", before).in("status", ["pendiente", "listo"]).order("pickup_date").limit(200);
    if (branchId) query = query.eq("branch_id", branchId);
    return query;
  });
  if (missingTable(error)) return [];
  if (error) throw toError(error);
  return withNames((data ?? []) as unknown as OrderRow[]);
}

export interface OrderInput {
  id: string | null;
  branchId: string;
  customerId: string | null;
  customerName: string;
  customerPhone: string;
  pickupDate: string;
  pickupTime: string;
  notes: string;
  total: number | null;
  deposit: number;
  items: OrderDraftItem[];
}

export async function saveOrder(input: OrderInput): Promise<string> {
  const items = input.items.filter((i) => i.quantity > 0);
  if (!supabase) return demoSave(input, items);
  const { data, error } = await supabase.rpc("save_customer_order", {
    p_id: input.id,
    p_branch_id: input.branchId,
    p_customer_id: input.customerId,
    p_customer_name: input.customerName,
    p_customer_phone: input.customerPhone,
    p_pickup_date: input.pickupDate,
    p_pickup_time: input.pickupTime || null,
    p_notes: input.notes,
    p_total: input.total,
    p_deposit: input.deposit,
    p_items: items.map((i) => ({ product_id: i.productId, quantity: i.quantity, notes: i.notes.trim() || null }))
  });
  if (error) throw toError(error);
  return String(data);
}

export async function setOrderStatus(id: string, status: OrderStatus): Promise<void> {
  if (!supabase) {
    demoWrite(demoList().map((o) => (o.id === id ? { ...o, status } : o)));
    return;
  }
  const { error } = await supabase.rpc("set_customer_order_status", { p_id: id, p_status: status });
  if (error) throw toError(error);
}

/** Cobrado en Mostrador (196): entregado + qué venta fue (null si la venta quedó en la cola sin conexión). */
export async function deliverOrder(id: string, posSaleId: string | null): Promise<void> {
  if (!supabase) {
    demoWrite(demoList().map((o) => (o.id === id ? { ...o, status: "entregado" as const } : o)));
    return;
  }
  const { error } = await supabase.rpc("deliver_customer_order", { p_id: id, p_pos_sale_id: posSaleId });
  if (error) throw toError(error);
}

// Modo demostración ---------------------------------------------------------

const DEMO_KEY = "patagonia-demo-orders";

export function demoList(): CustomerOrder[] {
  try {
    const raw = localStorage.getItem(DEMO_KEY);
    if (raw) return JSON.parse(raw) as CustomerOrder[];
    // Primera vez en este navegador: pedidos de ejemplo para ver la pantalla andando.
    const seed = demoSeedOrders();
    localStorage.setItem(DEMO_KEY, JSON.stringify(seed));
    return seed;
  } catch {
    return [];
  }
}

export function demoWrite(orders: CustomerOrder[]): void {
  try {
    localStorage.setItem(DEMO_KEY, JSON.stringify(orders));
  } catch {
    // sin localStorage no se guarda (solo demostración)
  }
}

function demoSave(input: OrderInput, items: OrderDraftItem[]): string {
  const orders = demoList();
  const id = input.id ?? `demo-${Date.now()}`;
  const previous = orders.find((o) => o.id === id);
  const order: CustomerOrder = {
    id,
    branchId: input.branchId,
    customerId: input.customerId,
    customerName: input.customerName.trim(),
    customerPhone: input.customerPhone.trim() || null,
    pickupDate: input.pickupDate,
    pickupTime: input.pickupTime || null,
    notes: input.notes.trim() || null,
    total: input.total,
    deposit: input.deposit,
    status: previous?.status ?? "pendiente",
    createdAt: previous?.createdAt ?? new Date().toISOString(),
    items: items.map((i) => ({ productId: i.productId, productName: i.productName, quantity: i.quantity, unit: i.unit, notes: i.notes.trim() || null }))
  };
  demoWrite(previous ? orders.map((o) => (o.id === id ? order : o)) : [...orders, order]);
  return id;
}
