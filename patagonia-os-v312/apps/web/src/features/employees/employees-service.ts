import type { Employee, PayrollAdjustment, PayrollAdjustmentType, PayrollLiquidation, PayrollLiquidationPayment, SalaryPeriod, ShiftOutflow } from "@patagonia/domain";
import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";

interface EmployeeRow {
  id: string;
  branch_id: string;
  full_name: string;
  base_salary: number;
  salary_period: SalaryPeriod;
  recurring_bonus_amount: number;
  recurring_bonus_reason: string | null;
  active: boolean;
}

function mapEmployee(row: EmployeeRow): Employee {
  return {
    id: row.id,
    branchId: row.branch_id,
    fullName: row.full_name,
    baseSalary: Number(row.base_salary),
    salaryPeriod: row.salary_period,
    recurringBonusAmount: Number(row.recurring_bonus_amount ?? 0),
    recurringBonusReason: row.recurring_bonus_reason ?? undefined,
    active: row.active
  };
}

export async function listEmployees(includeInactive = false): Promise<Employee[]> {
  if (!supabase) return [];

  let query = supabase
    .from("employees")
    .select("id,branch_id,full_name,base_salary,salary_period,recurring_bonus_amount,recurring_bonus_reason,active")
    .order("full_name");
  if (!includeInactive) query = query.eq("active", true);

  const { data, error } = await query;
  if (error) throw toError(error);
  return (data ?? []).map(mapEmployee);
}

export interface CreateEmployeeInput {
  branchId: string;
  fullName: string;
  baseSalary: number;
  salaryPeriod: SalaryPeriod;
  recurringBonusAmount: number;
  recurringBonusReason?: string;
}

export async function createEmployee(input: CreateEmployeeInput): Promise<{ id: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("create_employee", {
    p_branch_id: input.branchId,
    p_full_name: input.fullName,
    p_base_salary: input.baseSalary,
    p_salary_period: input.salaryPeriod,
    p_recurring_bonus_amount: input.recurringBonusAmount,
    p_recurring_bonus_reason: input.recurringBonusReason ?? null
  });

  if (error) throw toError(error);
  return { id: data.id };
}

export interface UpdateEmployeeInput {
  id: string;
  fullName: string;
  baseSalary: number;
  salaryPeriod: SalaryPeriod;
  recurringBonusAmount: number;
  recurringBonusReason?: string;
  active: boolean;
}

export async function updateEmployee(input: UpdateEmployeeInput): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("update_employee", {
    p_employee_id: input.id,
    p_full_name: input.fullName,
    p_base_salary: input.baseSalary,
    p_recurring_bonus_amount: input.recurringBonusAmount,
    p_recurring_bonus_reason: input.recurringBonusReason ?? null,
    p_active: input.active,
    p_salary_period: input.salaryPeriod
  });

  if (error) throw toError(error);
}

interface PayrollAdjustmentRow {
  id: string;
  employee_id: string;
  adjustment_date: string;
  type: PayrollAdjustmentType;
  amount: number;
  reason: string;
  payroll_liquidation_id: string | null;
}

function mapAdjustment(row: PayrollAdjustmentRow): PayrollAdjustment {
  return {
    id: row.id,
    employeeId: row.employee_id,
    adjustmentDate: row.adjustment_date,
    type: row.type,
    amount: Number(row.amount),
    reason: row.reason,
    liquidated: row.payroll_liquidation_id != null
  };
}

export async function listPayrollAdjustments(employeeId: string): Promise<PayrollAdjustment[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("payroll_adjustments")
    .select("id,employee_id,adjustment_date,type,amount,reason,payroll_liquidation_id")
    .eq("employee_id", employeeId)
    .order("adjustment_date", { ascending: false });

  if (error) throw toError(error);
  return (data ?? []).map(mapAdjustment);
}

export interface CreatePayrollAdjustmentInput {
  employeeId: string;
  adjustmentDate: string;
  type: PayrollAdjustmentType;
  amount: number;
  reason: string;
}

export async function createPayrollAdjustment(input: CreatePayrollAdjustmentInput): Promise<{ id: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("create_payroll_adjustment", {
    p_employee_id: input.employeeId,
    p_adjustment_date: input.adjustmentDate,
    p_type: input.type,
    p_amount: input.amount,
    p_reason: input.reason
  });

  if (error) throw toError(error);
  return { id: data.id };
}

export async function deletePayrollAdjustment(adjustmentId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("delete_payroll_adjustment", { p_adjustment_id: adjustmentId });
  if (error) throw toError(error);
}

interface VoucherQueryRow {
  id: string;
  shift_id: string;
  account_id: string;
  type: ShiftOutflow["type"];
  amount: number;
  detail: string;
  employee_id: string | null;
  supplier_id: string | null;
  payroll_liquidation_id: string | null;
  created_at: string;
  shift_registers: { shift_date: string; shift: "morning" | "afternoon" } | null;
}

export interface EmployeeVoucher {
  id: string;
  amount: number;
  type: ShiftOutflow["type"];
  detail: string;
  shiftDate: string;
  shift: "morning" | "afternoon" | "mostrador" | "empleados";
  liquidated: boolean;
}

interface PosShiftOutflowRow {
  id: string;
  pos_shift_id: string | null;
  outflow_date: string;
  type: ShiftOutflow["type"];
  amount: number;
  detail: string;
  payroll_liquidation_id: string | null;
}

/** Los vales se pueden cargar desde Turnos (shift_outflows) o desde
 * Mostrador (pos_shift_outflows, 066_employee_vale_from_pos_shift.sql) --
 * acá se combinan las dos fuentes para el listado del empleado. */
export async function listEmployeeVouchers(employeeId: string): Promise<EmployeeVoucher[]> {
  if (!supabase) return [];

  const [turnoResult, mostradorResult] = await Promise.all([
    supabase
      .from("shift_outflows")
      .select("id,shift_id,account_id,type,amount,detail,employee_id,supplier_id,payroll_liquidation_id,created_at,shift_registers(shift_date,shift)")
      .eq("employee_id", employeeId)
      .order("created_at", { ascending: false }),
    supabase
      .from("pos_shift_outflows")
      .select("id,pos_shift_id,outflow_date,type,amount,detail,payroll_liquidation_id")
      .eq("employee_id", employeeId)
      .order("outflow_date", { ascending: false })
  ]);

  if (turnoResult.error) throw turnoResult.error;
  if (mostradorResult.error) throw mostradorResult.error;

  const turnoVouchers: EmployeeVoucher[] = ((turnoResult.data ?? []) as unknown as VoucherQueryRow[]).map((row) => ({
    id: row.id,
    amount: Number(row.amount),
    type: row.type,
    detail: row.detail,
    shiftDate: row.shift_registers?.shift_date ?? "-",
    shift: row.shift_registers?.shift ?? "morning",
    liquidated: row.payroll_liquidation_id !== null
  }));

  const mostradorVouchers: EmployeeVoucher[] = ((mostradorResult.data ?? []) as PosShiftOutflowRow[]).map((row) => ({
    id: row.id,
    amount: Number(row.amount),
    type: row.type,
    detail: row.detail,
    shiftDate: row.outflow_date,
    shift: row.pos_shift_id === null ? "empleados" : "mostrador",
    liquidated: row.payroll_liquidation_id !== null
  }));

  return [...turnoVouchers, ...mostradorVouchers].sort((a, b) => b.shiftDate.localeCompare(a.shiftDate));
}

export interface RegisterEmployeeAdvanceInput {
  employeeId: string;
  accountId: string;
  advanceDate: string;
  amount: number;
  requestId: string;
  detail?: string;
}

/** Registra el adelanto en Tesorería y como vale para la próxima liquidación. */
export async function registerEmployeeAdvance(input: RegisterEmployeeAdvanceInput): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("register_employee_advance", {
    p_employee_id: input.employeeId,
    p_account_id: input.accountId,
    p_advance_date: input.advanceDate,
    p_amount: input.amount,
    p_request_id: input.requestId,
    p_detail: input.detail ?? null
  });
  if (error) throw toError(error);
}

export async function deleteEmployeeAdvance(advanceId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("delete_employee_advance", { p_advance_id: advanceId });
  if (error) throw toError(error);
}

export interface RegisterEmployeeValeInput {
  employeeId: string;
  posShiftId: string;
  accountId: string;
  amount: number;
  detail?: string;
}

/** Vale de adelanto en efectivo a un empleado, cargado desde la caja de
 * Mostrador -- se descuenta de su próxima liquidación de sueldo igual que
 * un vale de Turnos. */
export async function registerEmployeeValeFromPosShift(input: RegisterEmployeeValeInput): Promise<{ id: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("register_employee_vale_from_pos_shift", {
    p_employee_id: input.employeeId,
    p_pos_shift_id: input.posShiftId,
    p_account_id: input.accountId,
    p_amount: input.amount,
    p_detail: input.detail ?? null
  });

  if (error) throw toError(error);
  return { id: data.id };
}

/** Vale de mercadería desde Mostrador (migración 215): baja stock, no toca la caja y se descuenta del sueldo. */
export async function registerEmployeeMerchandiseVale(input: {
  posShiftId: string;
  employeeId: string;
  items: { product_id: string; quantity: number; price_list_id?: string }[];
  pin?: string;
  detail?: string;
}): Promise<{ id: string; amount: number; lines: number; discountPct: number; employee: string }> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("register_employee_merchandise_vale", {
    p_pos_shift_id: input.posShiftId,
    p_employee_id: input.employeeId,
    p_items: input.items,
    p_pin: input.pin?.trim() || null,
    p_detail: input.detail?.trim() || null
  });
  if (error) throw toError(error);
  const r = data as { id: string; amount: number | string; lines: number; discount_pct: number | string; employee: string };
  return { id: r.id, amount: Number(r.amount), lines: r.lines, discountPct: Number(r.discount_pct), employee: r.employee };
}

/** Descuento para empleados en los vales de mercadería (companies.employee_discount_pct, migración 215). 0 sin la migración. */
export async function getEmployeeDiscount(companyId: string): Promise<number> {
  if (!supabase) return 0;
  const { data, error } = await supabase.from("companies").select("employee_discount_pct").eq("id", companyId).maybeSingle();
  if (error) return 0;
  return Number((data as { employee_discount_pct?: number | string } | null)?.employee_discount_pct ?? 0);
}

export async function setEmployeeDiscount(pct: number): Promise<number> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("set_employee_discount", { p_pct: pct });
  if (error) throw toError(error);
  return Number(data);
}

export interface PosShiftVale {
  id: string;
  employeeName: string;
  amount: number;
  detail: string;
  liquidated: boolean;
  createdAt: string;
}

interface PosShiftOutflowRowWithEmployee {
  id: string;
  amount: number;
  detail: string;
  payroll_liquidation_id: string | null;
  created_at: string;
  employees: { full_name: string } | null;
}

/** Vales de empleados cargados desde ESTE turno de Mostrador -- para poder
 * listarlos y borrar uno mal cargado mientras el turno sigue abierto. */
export async function listPosShiftVales(posShiftId: string): Promise<PosShiftVale[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("pos_shift_outflows")
    .select("id,amount,detail,payroll_liquidation_id,created_at,employees(full_name)")
    .eq("pos_shift_id", posShiftId)
    .order("created_at");

  if (error) throw toError(error);
  return ((data ?? []) as unknown as PosShiftOutflowRowWithEmployee[]).map((row) => ({
    id: row.id,
    employeeName: row.employees?.full_name ?? "-",
    amount: Number(row.amount),
    detail: row.detail,
    liquidated: row.payroll_liquidation_id !== null,
    createdAt: row.created_at
  }));
}

/** Borra un vale de Mostrador. Con PIN de autorización cargado lo exige (migración 153). */
export async function deletePosShiftOutflow(id: string, authPin: string | null = null): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("delete_pos_shift_outflow", { p_id: id, p_auth_pin: authPin });
  if (error) throw toError(error);
  const result = (data ?? {}) as { ok?: boolean; error?: string };
  if (result.ok === false) throw new Error(result.error ?? "No se pudo borrar.");
}

interface PayrollLiquidationPaymentRow {
  id: string;
  account_id: string;
  amount: number;
  treasury_accounts: { name: string } | { name: string }[] | null;
}

function mapLiquidationPayment(row: PayrollLiquidationPaymentRow): PayrollLiquidationPayment {
  const account = Array.isArray(row.treasury_accounts) ? row.treasury_accounts[0] : row.treasury_accounts;
  return {
    id: row.id,
    accountId: row.account_id,
    accountName: account?.name,
    amount: Number(row.amount)
  };
}

interface PayrollLiquidationRow {
  id: string;
  employee_id: string;
  branch_id: string;
  period_start: string;
  period_end: string;
  base_salary: number;
  adjustments_total: number;
  vouchers_total: number;
  net_amount: number;
  hours_worked: number | null;
  account_id: string | null;
  treasury_accounts: { name: string } | { name: string }[] | null;
  payroll_liquidation_payments: PayrollLiquidationPaymentRow[] | null;
  created_at: string;
}

function mapLiquidation(row: PayrollLiquidationRow): PayrollLiquidation {
  const account = Array.isArray(row.treasury_accounts) ? row.treasury_accounts[0] : row.treasury_accounts;
  return {
    id: row.id,
    employeeId: row.employee_id,
    branchId: row.branch_id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    baseSalary: Number(row.base_salary),
    adjustmentsTotal: Number(row.adjustments_total),
    vouchersTotal: Number(row.vouchers_total),
    netAmount: Number(row.net_amount),
    hoursWorked: row.hours_worked == null ? undefined : Number(row.hours_worked),
    accountId: row.account_id ?? undefined,
    accountName: account?.name,
    payments: (row.payroll_liquidation_payments ?? []).map(mapLiquidationPayment),
    createdAt: row.created_at
  };
}

export async function listPayrollLiquidations(employeeId: string): Promise<PayrollLiquidation[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("payroll_liquidations")
    .select(
      "id,employee_id,branch_id,period_start,period_end,base_salary,adjustments_total,vouchers_total,net_amount,hours_worked,account_id,treasury_accounts(name),created_at,payroll_liquidation_payments(id,account_id,amount,treasury_accounts(name))"
    )
    .eq("employee_id", employeeId)
    .order("period_start", { ascending: false });

  if (error) throw toError(error);
  return ((data ?? []) as unknown as PayrollLiquidationRow[]).map(mapLiquidation);
}

export interface ClosePayrollLiquidationPaymentInput {
  accountId: string;
  amount: number;
}

export interface ClosePayrollLiquidationInput {
  branchId: string;
  employeeId: string;
  periodStart: string;
  periodEnd: string;
  payments: ClosePayrollLiquidationPaymentInput[];
  /** Horas trabajadas: solo para empleados por hora. */
  hours?: number;
}

export async function closePayrollLiquidation(input: ClosePayrollLiquidationInput): Promise<PayrollLiquidation> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.rpc("close_payroll_liquidation", {
    p_branch_id: input.branchId,
    p_employee_id: input.employeeId,
    p_period_start: input.periodStart,
    p_period_end: input.periodEnd,
    p_payments: input.payments.map((p) => ({ account_id: p.accountId, amount: p.amount })),
    p_hours: input.hours ?? null
  });

  if (error) throw toError(error);
  return {
    id: data.id,
    employeeId: input.employeeId,
    branchId: input.branchId,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    baseSalary: Number(data.base_salary),
    adjustmentsTotal: Number(data.adjustments_total),
    vouchersTotal: Number(data.vouchers_total),
    netAmount: Number(data.net_amount),
    hoursWorked: data.hours_worked == null ? undefined : Number(data.hours_worked),
    payments: input.payments.map((p, i) => ({ id: `pending-${i}`, accountId: p.accountId, amount: p.amount })),
    createdAt: new Date().toISOString()
  };
}

export async function deletePayrollLiquidation(liquidationId: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("delete_payroll_liquidation", { p_liquidation_id: liquidationId });
  if (error) throw toError(error);
}

export interface PayrollLiquidationLineItem {
  date: string;
  label: string;
  amount: number;
  kind: "bonus" | "deduction" | "voucher";
}

export async function listPayrollLiquidationDetail(liquidationId: string): Promise<PayrollLiquidationLineItem[]> {
  if (!supabase) return [];

  const [adjResult, voucherResult, mostradorVoucherResult] = await Promise.all([
    supabase
      .from("payroll_adjustments")
      .select("adjustment_date,type,amount,reason")
      .eq("payroll_liquidation_id", liquidationId),
    supabase
      .from("shift_outflows")
      .select("amount,type,detail,shift_registers(shift_date)")
      .eq("payroll_liquidation_id", liquidationId),
    supabase
      .from("pos_shift_outflows")
      .select("outflow_date,amount,type,detail")
      .eq("payroll_liquidation_id", liquidationId)
  ]);

  if (adjResult.error) throw adjResult.error;
  if (voucherResult.error) throw voucherResult.error;
  if (mostradorVoucherResult.error) throw mostradorVoucherResult.error;

  const adjustmentItems: PayrollLiquidationLineItem[] = (adjResult.data ?? []).map((row) => ({
    date: row.adjustment_date as string,
    label: row.reason as string,
    amount: Number(row.amount),
    kind: row.type as "bonus" | "deduction"
  }));

  const voucherItems: PayrollLiquidationLineItem[] = ((voucherResult.data ?? []) as unknown as Array<{
    amount: number;
    type: ShiftOutflow["type"];
    detail: string;
    shift_registers: { shift_date: string } | { shift_date: string }[] | null;
  }>).map((row) => {
    const shift = Array.isArray(row.shift_registers) ? row.shift_registers[0] : row.shift_registers;
    return {
      date: shift?.shift_date ?? "-",
      label: row.detail,
      amount: Number(row.amount),
      kind: "voucher"
    };
  });

  const mostradorVoucherItems: PayrollLiquidationLineItem[] = ((mostradorVoucherResult.data ?? []) as Array<{
    outflow_date: string;
    amount: number;
    type: ShiftOutflow["type"];
    detail: string;
  }>).map((row) => ({
    date: row.outflow_date,
    label: row.detail,
    amount: Number(row.amount),
    kind: "voucher"
  }));

  return [...adjustmentItems, ...voucherItems, ...mostradorVoucherItems].sort((a, b) => a.date.localeCompare(b.date));
}
