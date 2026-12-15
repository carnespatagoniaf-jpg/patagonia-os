// Crea o da de baja a quien vende balanzas (migración 296: tabla scale_sellers). Lo llama el admin de plataforma
// desde el panel (pestaña Balanzas → Vendedoras). Crear: hace la cuenta con una contraseña temporal y la marca como
// vendedora; esa cuenta no tiene empresa y solo ve los presupuestos de balanzas. Baja: la saca de vendedoras y borra
// la cuenta (solo si no es de un cliente ni admin). Corre con la service role porque crear un login requiere el
// Admin API de Supabase.
//
// Deploy: `npx supabase functions deploy scale-seller --project-ref <ref>`.

import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type"
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

function randomTempPassword() {
  return `Pat${crypto.randomUUID().slice(0, 8)}!`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Método no permitido" }, 405);

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) throw new Error("Falta autenticación");
    const callerClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
    const { data: callerAuth, error: callerAuthErr } = await callerClient.auth.getUser();
    if (callerAuthErr || !callerAuth.user) throw new Error("Usuario no autenticado");

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const { data: isPlatformAdmin, error: adminCheckErr } = await admin
      .from("platform_admins").select("user_id").eq("user_id", callerAuth.user.id).maybeSingle();
    if (adminCheckErr || !isPlatformAdmin) throw new Error("No autorizado");

    const body = await req.json();
    const action = String(body.action ?? "create");

    if (action === "remove") {
      const userId = String(body.userId ?? "");
      if (!userId) throw new Error("Falta la vendedora");
      // Nunca se borra una cuenta que sea de un cliente o de un admin: solo se le saca lo de balanzas.
      const [{ data: profile }, { data: isAdmin }] = await Promise.all([
        admin.from("profiles").select("id").eq("id", userId).maybeSingle(),
        admin.from("platform_admins").select("user_id").eq("user_id", userId).maybeSingle()
      ]);
      const { error: delErr } = await admin.from("scale_sellers").delete().eq("user_id", userId);
      if (delErr) throw new Error(delErr.message);
      if (!profile && !isAdmin) await admin.auth.admin.deleteUser(userId);
      return jsonResponse({ ok: true });
    }

    if (action !== "create") throw new Error("Acción desconocida");
    const email = String(body.email ?? "").trim().toLowerCase();
    const fullName = String(body.fullName ?? "").trim();
    const phone = String(body.phone ?? "").trim();
    if (!fullName) throw new Error("Falta el nombre");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("El mail no es válido");

    const tempPassword = randomTempPassword();
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password: tempPassword,
      email_confirm: true,
      user_metadata: { full_name: fullName }
    });
    if (createErr || !created.user) {
      const msg = createErr?.message ?? "";
      if (/already|registered|exists/i.test(msg)) throw new Error("Ese mail ya tiene una cuenta en Patagonia. Usá otro mail para la vendedora.");
      throw new Error(msg || "No se pudo crear la cuenta");
    }

    const { error: insertErr } = await admin.from("scale_sellers").insert({ user_id: created.user.id, full_name: fullName, phone: phone || null, email });
    if (insertErr) {
      await admin.auth.admin.deleteUser(created.user.id);
      throw new Error(insertErr.message);
    }
    return jsonResponse({ userId: created.user.id, email, tempPassword });
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : "Error inesperado" }, 400);
  }
});
