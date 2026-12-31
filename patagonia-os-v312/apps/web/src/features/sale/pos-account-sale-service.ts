import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { fetchAllPages } from "../../lib/paginate";

export interface PosAccountCustomer { id: string; branchId: string; number: number | null; name: string; phone: string | null }

export async function listPosAccountCustomers(branchId: string): Promise<PosAccountCustomer[]> {
  if (!supabase) return [];
  const { data, error } = await fetchAllPages<{ id: string; branch_id: string; number: number | null; name: string; phone: string | null }>((from, to) =>
    supabase!.rpc("list_pos_account_customers", { p_branch_id: branchId }).range(from, to)
  );
  if (error) throw toError(error);
  return (data ?? []).map((row) => ({ id: row.id, branchId: row.branch_id, number: row.number, name: row.name, phone: row.phone }));
}

export interface PosAccountSaleInput {
  customerId: string;
  branchId: string;
  posShiftId: string;
  items: Array<{ productId?: string; description?: string; quantity: number; unitPrice: number; discountAmount: number;
    source?: "scale" | "scale_total"; scaleTickets?: number; scaleAmount?: number; chargedAmount?: number; listDiscount?: number;
    scaleTicket?: string; scaleCode?: number | null }>;
  adjustment: number;
  total: number;
  idempotencyKey: string;
}

export async function createPosAccountSale(input: PosAccountSaleInput): Promise<{ id: string; amount: number; repeated: boolean }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("create_pos_account_sale", {
    p_customer_id: input.customerId,
    p_branch_id: input.branchId,
    p_pos_shift_id: input.posShiftId,
    p_items: input.items.map((item) => ({
      ...(item.productId ? { product_id: item.productId } : { description: item.description }),
      quantity: item.quantity,
      unit_price: item.unitPrice,
      discount_amount: item.discountAmount,
      ...(item.source ? { source: item.source, scale_tickets: item.scaleTickets ?? 1 } : {}),
      ...(item.scaleAmount !== undefined && item.scaleTicket ? { scale_amount: item.scaleAmount, charged_amount: item.chargedAmount, scale_ticket: item.scaleTicket } : {}),
      ...(item.listDiscount !== undefined ? { list_discount: item.listDiscount } : {}),
      ...(item.scaleCode !== undefined ? { scale_code: item.scaleCode } : {})
    })),
    p_adjustment: input.adjustment,
    p_total: input.total,
    p_idempotency_key: input.idempotencyKey
  });
  if (error) throw toError(error);
  return { id: data.id, amount: Number(data.amount), repeated: Boolean(data.repeated) };
}

/** Se muestran aparte de las ventas cobradas del turno. No son movimientos de caja. */
export async function listPosAccountSales(shiftId: string): Promise<{ count: number; total: number }> {
  if (!supabase) return { count: 0, total: 0 };
  const { data, error } = await supabase.from("customer_charges").select("amount").eq("pos_shift_id", shiftId);
  if (error) throw toError(error);
  return { count: data.length, total: data.reduce((sum, row) => sum + Number(row.amount), 0) };
}
