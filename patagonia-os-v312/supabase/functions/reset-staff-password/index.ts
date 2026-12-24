// Desplegar por separado: supabase functions deploy reset-staff-password
// La service role key permanece únicamente en esta Edge Function.
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleResetStaffPassword, type Profile } from "./handler.ts";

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
