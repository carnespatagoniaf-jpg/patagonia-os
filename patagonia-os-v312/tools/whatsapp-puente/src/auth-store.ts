// Sesión de WhatsApp Web guardada en la base (whatsapp_web_auth, migración 218), no en archivos: así el puente puede
// reiniciarse o mudarse de PC sin volver a escanear el QR. Mismo formato que useMultiFileAuthState de Baileys.
import type { SupabaseClient } from "@supabase/supabase-js";
import { BufferJSON, initAuthCreds, proto, type AuthenticationState, type SignalDataTypeMap } from "baileys";

export async function useDbAuthState(db: SupabaseClient, numberId: string): Promise<{ state: AuthenticationState; saveCreds(): Promise<void>; clear(): Promise<void> }> {
  const read = async (key: string): Promise<any> => {
    const { data, error } = await db.from("whatsapp_web_auth").select("value").eq("number_id", numberId).eq("key", key).maybeSingle();
    if (error) throw new Error(`leer sesión: ${error.message}`);
    return data ? JSON.parse(data.value, BufferJSON.reviver) : null;
  };
  const writeMany = async (rows: { key: string; value: unknown }[]) => {
    if (!rows.length) return;
    const payload = rows.map((r) => ({ number_id: numberId, key: r.key, value: JSON.stringify(r.value, BufferJSON.replacer), updated_at: new Date().toISOString() }));
    const { error } = await db.from("whatsapp_web_auth").upsert(payload, { onConflict: "number_id,key" });
    if (error) throw new Error(`guardar sesión: ${error.message}`);
  };
  const removeMany = async (keys: string[]) => {
    if (!keys.length) return;
    const { error } = await db.from("whatsapp_web_auth").delete().eq("number_id", numberId).in("key", keys);
    if (error) throw new Error(`borrar sesión: ${error.message}`);
  };

  const creds = (await read("creds")) ?? initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const out: { [id: string]: SignalDataTypeMap[T] } = {};
          if (!ids.length) return out;
          const keys = ids.map((id) => `${type}-${id}`);
          const { data, error } = await db.from("whatsapp_web_auth").select("key,value").eq("number_id", numberId).in("key", keys);
          if (error) throw new Error(`leer claves: ${error.message}`);
          const byKey = new Map((data ?? []).map((r) => [r.key as string, r.value as string]));
          for (const id of ids) {
            const raw = byKey.get(`${type}-${id}`);
            if (!raw) continue;
            let value = JSON.parse(raw, BufferJSON.reviver);
            if (type === "app-state-sync-key" && value) value = proto.Message.AppStateSyncKeyData.fromObject(value);
            out[id] = value;
          }
          return out;
        },
        set: async (data: any) => {
          const upserts: { key: string; value: unknown }[] = [];
          const deletes: string[] = [];
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const key = `${category}-${id}`;
              if (value) upserts.push({ key, value });
              else deletes.push(key);
            }
          }
          await writeMany(upserts);
          await removeMany(deletes);
        }
      }
    },
    saveCreds: () => writeMany([{ key: "creds", value: creds }]),
    clear: async () => {
      const { error } = await db.from("whatsapp_web_auth").delete().eq("number_id", numberId);
      if (error) throw new Error(`borrar sesión: ${error.message}`);
    }
  };
}
