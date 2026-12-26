// Versión de un archivo para pegar en Supabase Dashboard (staging).
// Fuente: supabase/functions/reset-staff-password/{handler,index}.ts
import { createClient } from "npm:@supabase/supabase-js@2";

export interface Profile {
  id: string;
  company_id: string;
  role: string;
  active: boolean;
  full_name: string;
}

export interface Dependencies {
  getCaller(authorization: string): Promise<string | null>;
  getProfile(id: string): Promise<Profile | null>;
  getAccountHolder(companyId: string): Promise<string | null>;
  updatePassword(id: string, password: string): Promise<boolean>;
  audit(actorId: string, target: Profile): Promise<boolean>;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type"
};

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

function generatedPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}!aA1`;
}

export async function handleResetStaffPassword(req: Request, deps: Dependencies): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return respond({ error: "Método no permitido." }, 405);

  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return respond({ error: "Iniciá sesión para continuar." }, 401);

  let actorId: string | null;
  try {
    actorId = await deps.getCaller(authorization);
  } catch {
    return respond({ error: "No se pudo verificar la sesión. Intentá de nuevo." }, 503);
  }
  if (!actorId) return respond({ error: "Sesión inválida. Volvé a ingresar." }, 401);

  let actor: Profile | null;
  try {
    actor = await deps.getProfile(actorId);
  } catch {
    return respond({ error: "No se pudo verificar tu perfil. Intentá de nuevo." }, 503);
  }
  if (!actor?.active || !actor.company_id || !["owner", "admin"].includes(actor.role)) {
    return respond({ error: "No tenés permiso para cambiar contraseñas." }, 403);
  }

  let userId: unknown;
  let password: unknown;
  try {
    ({ userId, password } = await req.json());
  } catch {
    return respond({ error: "Solicitud inválida." }, 400);
  }
  if (typeof userId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
    return respond({ error: "Usuario inválido." }, 400);
  }
  // Compatibilidad mientras la web anterior siga publicada: esa versión no
  // envía password y espera recibir una clave generada. Solo para ese caso.
  const legacyRequest = password === undefined;
  if (!legacyRequest && (typeof password !== "string" || password.length < 12 || password.length > 128 ||
    !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password) || !/[^A-Za-z0-9]/.test(password))) {
    return respond({ error: "La contraseña debe tener entre 12 y 128 caracteres, con mayúscula, minúscula, número y símbolo." }, 400);
  }

  let target: Profile | null;
  try {
    target = await deps.getProfile(userId);
  } catch {
    return respond({ error: "No se pudo verificar al usuario. Intentá de nuevo." }, 503);
  }
  if (!target || target.company_id !== actor.company_id) return respond({ error: "Usuario no encontrado." }, 404);
  if (!target.active) return respond({ error: "El usuario está inactivo." }, 409);
  if (actor.role === "admin" && target.role === "owner") {
    return respond({ error: "Un administrador no puede cambiar la contraseña del dueño." }, 403);
  }
  try {
    const holderId = await deps.getAccountHolder(actor.company_id);
    if (holderId === target.id && target.id !== actorId) {
      return respond({ error: "Solo el titular de la cuenta puede cambiar su contraseña desde Usuarios." }, 403);
    }
  } catch {
    return respond({ error: "No se pudo verificar al titular de la cuenta. Intentá de nuevo." }, 503);
  }

  const effectivePassword = legacyRequest ? generatedPassword() : password as string;
  try {
    if (!await deps.updatePassword(target.id, effectivePassword)) {
      return respond({ error: "No se pudo cambiar la contraseña en Auth. Intentá de nuevo." }, 502);
    }
  } catch {
    return respond({ error: "No se pudo confirmar el cambio en Auth. Verificá el acceso antes de reintentar." }, 502);
  }

  // Auth y Postgres no comparten transacción. El cliente nuevo ya conoce la
  // clave elegida; solo la web anterior necesita recibir la clave generada.
  let auditLogged = false;
  try {
    auditLogged = await deps.audit(actorId, target);
  } catch {
    // El cambio en Auth ya se completó; no se revierte ni se oculta.
  }
  return respond({
    ...(legacyRequest ? { tempPassword: effectivePassword } : { ok: true }),
    auditLogged,
    ...(!auditLogged ? { warning: "La contraseña cambió, pero falló el registro de auditoría. Entregá esta clave y avisá a soporte; no repitas el cambio." } : {})
  });
}

const url = Deno.env.get("SUPABASE_URL")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(url, serviceRoleKey);

Deno.serve((req) => handleResetStaffPassword(req, {
  async getCaller(authorization) {
    const client = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data, error } = await client.auth.getUser();
    if (error) return null;
    return data.user?.id ?? null;
  },
  async getProfile(id) {
    const { data, error } = await admin.from("profiles")
      .select("id,company_id,role,active,full_name")
      .eq("id", id).maybeSingle();
    if (error) throw error;
    return data as Profile | null;
  },
  async getAccountHolder(companyId) {
    const { data, error } = await admin.from("companies")
      .select("owner_profile_id").eq("id", companyId).maybeSingle();
    if (error || !data) throw error ?? new Error("Empresa inexistente");
    return data.owner_profile_id as string | null;
  },
  async updatePassword(id, password) {
    const { error } = await admin.auth.admin.updateUserById(id, { password });
    return !error;
  },
  async audit(actorId, target) {
    const { error } = await admin.from("audit_log").insert({
      company_id: target.company_id,
      user_id: actorId,
      action: "user.password_reset_by_company_admin",
      entity_type: "profile",
      entity_id: target.id,
      new_data: { target_user_id: target.id, target_full_name: target.full_name }
    });
    return !error;
  }
}));
