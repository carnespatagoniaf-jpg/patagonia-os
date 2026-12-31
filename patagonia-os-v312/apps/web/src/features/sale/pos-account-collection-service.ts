import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";
import { fetchAllPages } from "../../lib/paginate";

export interface PosCollectionCustomer {
  id: string;
  number: number | null;
  name: string;
  phone: string | null;
  balance: number;
}

export async function listPosCollectionCustomers(branchId: string): Promise<PosCollectionCustomer[]> {
  if (!supabase) throw new Error("Se necesita conexión para cobrar a cuenta.");
  const { data, error } = await fetchAllPages<{ id: string; number: number | null; name: string; phone: string | null; balance: number }>((from, to) =>
    supabase!.rpc("list_pos_collection_customers", { p_branch_id: branchId }).range(from, to)
  );
  if (error) throw toError(error);
  return (data ?? []).map((row) => ({ ...row, balance: Number(row.balance) }));
}

export async function registerPosCustomerCollection(input: {
  requestId: string;
  customerId: string;
  branchId: string;
  shiftId: string;
  accountId: string;
  amount: number;
  notes?: string;
}): Promise<{ id: string; balance: number; repeated: boolean }> {
  if (!supabase) throw new Error("Se necesita conexión para cobrar a cuenta.");
  const { data, error } = await supabase.rpc("register_pos_customer_collection", {
    p_request_id: input.requestId,
    p_customer_id: input.customerId,
    p_branch_id: input.branchId,
    p_pos_shift_id: input.shiftId,
    p_account_id: input.accountId,
    p_amount: input.amount,
    p_notes: input.notes ?? null
  });
  if (error) throw toError(error);
  return { id: data.id, balance: Number(data.balance), repeated: Boolean(data.repeated) };
}

export interface PosCustomerCollection {
  id: string;
  customerName: string;
  accountName: string;
  amount: number;
  paymentMethod: string;
}

export async function listPosCustomerCollections(shiftId: string): Promise<PosCustomerCollection[]> {
  if (!supabase) return [];
  const { data, error } = await fetchAllPages<{ id: string; customer_name: string; account_name: string; amount: number; payment_method: string }>((from, to) =>
    supabase!.rpc("list_pos_customer_collections", { p_pos_shift_id: shiftId }).range(from, to)
  );
  if (error) throw toError(error);
  return (data ?? []).map((row) => ({ id: row.id, customerName: row.customer_name,
    accountName: row.account_name, amount: Number(row.amount), paymentMethod: row.payment_method }));
}
