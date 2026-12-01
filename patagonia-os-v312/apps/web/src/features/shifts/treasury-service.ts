import type { PaymentMethod, TreasuryAccount } from "@patagonia/domain";
import { withOfflineCache } from "../../lib/offline-caja";
import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";

interface TreasuryAccountRow {
  id: string;
  name: string;
  payment_method: PaymentMethod | null;
  initial_balance: number;
  active: boolean;
  branch_id: string | null;
  branches: { name: string } | null;
  is_safe?: boolean | null;
  cheque_role?: "portfolio" | "payable" | null;
}

function mapAccount(row: TreasuryAccountRow): TreasuryAccount {
  return {
    id: row.id,
    name: row.name,
    paymentMethod: row.payment_method ?? undefined,
    initialBalance: Number(row.initial_balance),
    active: row.active,
    branchId: row.branch_id ?? undefined,
    branchName: row.branches?.name ?? undefined,
    isSafe: row.is_safe === true,
    chequeRole: row.cheque_role ?? undefined
  };
}

/** `branchId` filtra a las cuentas compartidas (branch_id null) más las de
 * esa sucursal puntual -- así cada sucursal ve las suyas y las que se
 * reparten entre todas, no las de otro local. Sin `branchId` (Tesorería,
 * dueño/admin) trae todas. Nunca trae las cuentas de cheques (150): esas
 * solo se mueven desde Cheques, y sus saldos salen en listAllTreasuryAccounts. */
export async function listTreasuryAccounts(branchId?: string): Promise<TreasuryAccount[]> {
  return withOfflineCache(`accounts:${branchId ?? "all"}`, async () => {
    if (!supabase) return [];

    let query = supabase
      .from("treasury_accounts")
      .select("id,name,payment_method,initial_balance,active,branch_id,is_safe,cheque_role,branches(name)")
      .eq("active", true)
      .is("cheque_role", null)
      .order("name");
    if (branchId) query = query.or(`branch_id.is.null,branch_id.eq.${branchId}`);

    const { data, error } = await query;

    if (error) throw toError(error);
    return ((data ?? []) as unknown as TreasuryAccountRow[]).map(mapAccount);
  });
}

/** Incluye cuentas inactivas — se usa solo para el listado de Saldos en Tesorería (activar/desactivar), no para los selectores de cobro/ajuste/transferencia. */
export async function listAllTreasuryAccounts(): Promise<TreasuryAccount[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("treasury_accounts")
    .select("id,name,payment_method,initial_balance,active,branch_id,is_safe,cheque_role,branches(name)")
    .order("name");

  if (error) throw toError(error);
  return ((data ?? []) as unknown as TreasuryAccountRow[]).map(mapAccount);
}

export interface CreateTreasuryAccountInput {
  name: string;
  paymentMethod?: PaymentMethod;
  initialBalance: number;
  /** Sucursal dueña de la cuenta, o undefined para una cuenta compartida por todas. */
  branchId?: string;
}

export async function createTreasuryAccount(input: CreateTreasuryAccountInput): Promise<TreasuryAccount> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("create_treasury_account", {
    p_name: input.name,
    p_payment_method: input.paymentMethod ?? null,
    p_initial_balance: input.initialBalance,
    p_branch_id: input.branchId ?? null
  });

  if (error) throw toError(error);
  return {
    id: data.id,
    name: data.name,
    paymentMethod: input.paymentMethod,
    initialBalance: input.initialBalance,
    active: true,
    branchId: input.branchId
  };
}

export async function setTreasuryAccountBranch(accountId: string, branchId: string | null): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("set_treasury_account_branch", { p_account_id: accountId, p_branch_id: branchId });
  if (error) throw toError(error);
}

export interface TreasuryAccountBalance {
  accountId: string;
  name: string;
  initialBalance: number;
  balance: number;
}

export async function listTreasuryBalances(): Promise<TreasuryAccountBalance[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("treasury_balance")
    .select("account_id,name,initial_balance,balance")
    .order("name");

  if (error) throw toError(error);
  return (data ?? []).map((row) => ({
    accountId: row.account_id,
    name: row.name,
    initialBalance: Number(row.initial_balance),
    balance: Number(row.balance)
  }));
}

export async function setTreasuryAccountActive(accountId: string, active: boolean): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("set_treasury_account_active", { p_account_id: accountId, p_active: active });
  if (error) throw toError(error);
}

export interface AdjustTreasuryAccountInput {
  accountId: string;
  branchId: string;
  amount: number;
  direction: "in" | "out";
  reason: string;
  posShiftId?: string;
}

export async function adjustTreasuryAccount(input: AdjustTreasuryAccountInput): Promise<{ id: string; balance: number }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("adjust_treasury_account", {
    p_account_id: input.accountId,
    p_branch_id: input.branchId,
    p_amount: input.amount,
    p_direction: input.direction,
    p_reason: input.reason,
    p_pos_shift_id: input.posShiftId ?? null
  });

  if (error) throw toError(error);
  return { id: data.id, balance: Number(data.balance) };
}

export interface TransferTreasuryFundsInput {
  branchId: string;
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  reason?: string;
}

export async function transferTreasuryFunds(input: TransferTreasuryFundsInput): Promise<{ transferId: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("transfer_treasury_funds", {
    p_branch_id: input.branchId,
    p_from_account_id: input.fromAccountId,
    p_to_account_id: input.toAccountId,
    p_amount: input.amount,
    p_reason: input.reason ?? null
  });

  if (error) throw toError(error);
  return { transferId: data.transfer_id };
}

export interface TreasuryMovementRow {
  id: string;
  accountName: string;
  direction: "in" | "out";
  amount: number;
  movementType: string;
  category: string | null;
  occurredOn: string;
  notes: string | null;
}

interface TreasuryMovementQueryRow {
  id: string;
  direction: "in" | "out";
  amount: number;
  movement_type: string;
  category: string | null;
  occurred_on: string;
  notes: string | null;
  treasury_accounts: { name: string } | null;
}

export interface ListTreasuryMovementsOptions {
  from?: string;
  to?: string;
  accountId?: string;
  limit?: number;
}

export async function listTreasuryMovements(options: ListTreasuryMovementsOptions = {}): Promise<TreasuryMovementRow[]> {
  if (!supabase) return [];

  let query = supabase
    .from("treasury_movements")
    .select("id,direction,amount,movement_type,category,occurred_on,notes,treasury_accounts(name)")
    .order("occurred_on", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(options.limit ?? 30);

  if (options.from) query = query.gte("occurred_on", options.from);
  if (options.to) query = query.lte("occurred_on", options.to);
  if (options.accountId) query = query.eq("account_id", options.accountId);

  const { data, error } = await query;

  if (error) throw toError(error);
  return ((data ?? []) as unknown as TreasuryMovementQueryRow[]).map((row) => ({
    id: row.id,
    accountName: row.treasury_accounts?.name ?? "-",
    direction: row.direction,
    amount: Number(row.amount),
    movementType: row.movement_type,
    category: row.category,
    occurredOn: row.occurred_on,
    notes: row.notes
  }));
}

export type TreasuryExpenseCategory = "mantenimiento" | "servicios" | "impuestos" | "insumos" | "otro";

export interface RegisterTreasuryExpenseInput {
  branchId: string;
  accountId: string;
  amount: number;
  category: TreasuryExpenseCategory;
  description: string;
  expenseDate: string;
}

export async function registerTreasuryExpense(input: RegisterTreasuryExpenseInput): Promise<{ id: string; balance: number }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("register_treasury_expense", {
    p_branch_id: input.branchId,
    p_account_id: input.accountId,
    p_amount: input.amount,
    p_category: input.category,
    p_description: input.description,
    p_expense_date: input.expenseDate
  });

  if (error) throw toError(error);
  return { id: data.id, balance: Number(data.balance) };
}

export async function deleteTreasuryExpense(movementId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("delete_treasury_expense", { p_movement_id: movementId });
  if (error) throw toError(error);
}
