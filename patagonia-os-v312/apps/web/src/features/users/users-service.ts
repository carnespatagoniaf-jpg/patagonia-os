import { supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";

export type StaffRole = "owner" | "admin" | "manager" | "cashier" | "production" | "readonly" | "accountant";

export interface CompanyUser {
  id: string;
  fullName: string;
  role: StaffRole;
  branchId: string | null;
  branchName: string | null;
  active: boolean;
  deniedPermissions: string[];
  /** Titular de la cuenta (companies.owner_profile_id, 300): nadie más que él mismo lo edita, desactiva ni borra. */
  isAccountHolder?: boolean;
}

/** Titulares de las empresas de estos usuarios. Sin la 300 aplicada (o si falla) devuelve vacío: la pantalla sigue igual. */
async function listAccountHolders(companyIds: string[]): Promise<Set<string>> {
  if (!supabase || companyIds.length === 0) return new Set();
  const { data, error } = await supabase.from("companies").select("owner_profile_id").in("id", companyIds);
  if (error) return new Set();
  return new Set((data ?? []).map((row) => row.owner_profile_id as string | null).filter((id): id is string => !!id));
}

export async function listCompanyUsers(): Promise<CompanyUser[]> {
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("profiles")
    // Hay dos caminos de profiles a branches (branch_id y la tabla profile_branches
    // de la migración 191): sin nombrar la FK, PostgREST contesta 300 y la lista
    // de Usuarios quedaba vacía para todos (arreglado 09/11).
    .select("id,company_id,full_name,role,active,branch_id,denied_permissions,branches!profiles_branch_id_fkey(name)")
    .order("full_name");
  if (error) throw toError(error);

  const holders = await listAccountHolders([...new Set((data ?? []).map((row) => row.company_id as string).filter(Boolean))]);

  return (data ?? []).map((row) => {
    const branch = row.branches as unknown as { name: string } | { name: string }[] | null;
    const branchName = Array.isArray(branch) ? (branch[0]?.name ?? null) : (branch?.name ?? null);
    return {
      id: row.id,
      fullName: row.full_name,
      role: row.role,
      branchId: row.branch_id,
      branchName,
      active: row.active,
      deniedPermissions: row.denied_permissions ?? [],
      isAccountHolder: holders.has(row.id)
    };
  });
}

export interface CreateStaffUserInput {
  email: string;
  fullName: string;
  role: StaffRole;
  branchId: string;
  password: string;
}

export interface CreateStaffUserResult {
  id: string;
  email: string;
}

export async function createStaffUser(input: CreateStaffUserInput): Promise<CreateStaffUserResult> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.functions.invoke("create-staff-user", { body: input });
  if (error) {
    let message = error.message;
    const context = (error as { context?: Response }).context;
    if (context) {
      try {
        const body = await context.json();
        if (body?.error) message = body.error;
      } catch {
        // keep default message
      }
    }
    throw new Error(message);
  }
  if (!data || (data as { error?: string }).error) {
    throw new Error((data as { error?: string })?.error ?? "No se pudo crear el usuario.");
  }
  return data as CreateStaffUserResult;
}

export interface ResetStaffPasswordResult {
  usedChosenPassword: boolean;
  auditLogged: boolean;
  warning?: string;
  actualPassword?: string;
}

export async function resetStaffPassword(userId: string, password: string): Promise<ResetStaffPasswordResult> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.functions.invoke("reset-staff-password", { body: { userId, password } });
  if (error) {
    const context = (error as { context?: Response }).context;
    if (context instanceof Response && context.status === 404) {
      throw new Error("La función para cambiar contraseñas todavía no está disponible en Supabase. Avisá a soporte para que la despliegue.");
    }
    if (error.name === "FunctionsFetchError") {
      throw new Error("No se pudo contactar la función de contraseñas. Verificá la conexión y que la función esté desplegada en este proyecto.");
    }
    let message = error.message;
    if (context) {
      try {
        const body = await context.json();
        if (typeof body?.error === "string") message = body.error;
      } catch {
        // Se conserva el error de la llamada.
      }
    }
    throw new Error(message);
  }
  if (typeof data?.auditLogged === "boolean" && data?.ok === true) {
    return { usedChosenPassword: true, auditLogged: data.auditLogged, warning: data.warning };
  }
  // Durante el despliegue puede seguir activa la versión anterior, que genera
  // una clave distinta. No se descarta: Auth ya la cambió y hay que entregarla.
  if (typeof data?.auditLogged === "boolean" && typeof data?.tempPassword === "string" && data.tempPassword) {
    return { usedChosenPassword: false, auditLogged: data.auditLogged, warning: data.warning, actualPassword: data.tempPassword };
  }
  throw new Error("No se pudo confirmar el cambio de contraseña. Verificá el acceso antes de reintentar.");
}

export interface UpdateStaffUserInput {
  id: string;
  fullName: string;
  role: StaffRole;
  branchId: string;
  active: boolean;
  deniedPermissions: string[];
}

export async function updateStaffUser(input: UpdateStaffUserInput): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { error } = await supabase.rpc("update_staff_user", {
    p_profile_id: input.id,
    p_full_name: input.fullName,
    p_role: input.role,
    p_branch_id: input.branchId,
    p_active: input.active,
    p_denied_permissions: input.deniedPermissions
  });
  if (error) throw toError(error);
}

/** Borra el usuario de verdad (login + perfil) en vez de solo marcarlo
 * inactivo -- solo funciona si nunca tuvo actividad real (ventas, compras,
 * turnos, etc.), porque esas tablas referencian su login y Postgres
 * rechaza el borrado solo si hay algo enganchado. Por eso es una Edge
 * Function (necesita el Admin API para borrar de auth.users), igual que
 * createStaffUser. */
export async function deleteStaffUser(id: string): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");

  const { data, error } = await supabase.functions.invoke("delete-staff-user", { body: { id } });
  if (error) {
    let message = error.message;
    const context = (error as { context?: Response }).context;
    if (context) {
      try {
        const body = await context.json();
        if (body?.error) message = body.error;
      } catch {
        // keep default message
      }
    }
    throw new Error(message);
  }
  if (!data || (data as { error?: string }).error) {
    throw new Error((data as { error?: string })?.error ?? "No se pudo eliminar el usuario.");
  }
}

/** Locales a cargo además del principal (plan Empresa, migración 191): usuario → locales. Sin la migración, vacío. */
export async function listProfileBranches(): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!supabase) return out;
  const { data, error } = await supabase.from("profile_branches").select("profile_id,branch_id");
  if (error) return out;
  for (const r of (data ?? []) as Array<{ profile_id: string; branch_id: string }>) out.set(r.profile_id, [...(out.get(r.profile_id) ?? []), r.branch_id]);
  return out;
}

export async function setProfileBranches(profileId: string, branchIds: string[]): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("set_profile_branches", { p_profile_id: profileId, p_branch_ids: branchIds });
  if (error) throw toError(error);
}
