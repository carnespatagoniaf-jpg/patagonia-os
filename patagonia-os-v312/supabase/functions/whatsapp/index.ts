// WhatsApp en la caja (migración 217).
//
// La llaman:
// * Meta (sin sesión):
//   - GET con hub.mode=subscribe: verificación del webhook (hub.verify_token = secreto WHATSAPP_VERIFY_TOKEN).
//   - POST con X-Hub-Signature-256: mensajes que entran y estados de los mandados. Se revisa la firma con el secreto
//     de la app (WHATSAPP_APP_SECRET); sin firma válida no se guarda nada.
// * La web, con la sesión de la persona: { "action": "send", "chat_id", "text" }. whatsapp_prepare_send (con esa
//   sesión) dice si puede, a quién y desde qué número; se manda por Meta y se anota con whatsapp_record_sent.
//
// Secretos (Edge Functions → Secrets): WHATSAPP_TOKEN (token permanente del usuario del sistema de Meta, el mismo del
// resumen diario), WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN. Opcional: WHATSAPP_API_VERSION (v23.0).
// Deploy con --no-verify-jwt (Meta llama sin sesión; la sesión de la web se revisa acá adentro).

import { createClient } from "npm:@supabase/supabase-js@2";
import { MAX_MEDIA_BYTES, MAX_TEXT, extensionFor, parseWebhook, sendErrorText, validSignature } from "./wa.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const WA_TOKEN = (Deno.env.get("WHATSAPP_TOKEN") ?? "").trim();
const APP_SECRET = (Deno.env.get("WHATSAPP_APP_SECRET") ?? "").trim();
const VERIFY_TOKEN = (Deno.env.get("WHATSAPP_VERIFY_TOKEN") ?? "").trim();
const API_VERSION = (Deno.env.get("WHATSAPP_API_VERSION") ?? "v23.0").trim();

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

/**
 * Baja de Meta el archivo de un mensaje (foto, audio, video, documento) y lo guarda en el bucket privado
 * whatsapp-media como <empresa>/<chat>/<mensaje>.<ext>. Si falla, el mensaje queda con su texto ("Mandó una foto") y
 * la web avisa que se mire en el celular.
 */
async function saveMedia(admin: ReturnType<typeof createClient>, mediaId: string, mime: string | null, ids: { company_id: string; chat_id: string; message_id: string }) {
  try {
    const metaRes = await fetch(`https://graph.facebook.com/${API_VERSION}/${mediaId}`, {
      headers: { Authorization: `Bearer ${WA_TOKEN}` },
      signal: AbortSignal.timeout(15000)
    });
    if (!metaRes.ok) throw new Error(`media ${metaRes.status}`);
    const info = await metaRes.json() as { url?: string; mime_type?: string; file_size?: number };
    if (!info.url) throw new Error("media sin url");
    if (Number(info.file_size ?? 0) > MAX_MEDIA_BYTES) throw new Error("archivo muy grande");
    const fileRes = await fetch(info.url, { headers: { Authorization: `Bearer ${WA_TOKEN}` }, signal: AbortSignal.timeout(30000) });
    if (!fileRes.ok) throw new Error(`descarga ${fileRes.status}`);
    const bytes = new Uint8Array(await fileRes.arrayBuffer());
    if (bytes.byteLength > MAX_MEDIA_BYTES) throw new Error("archivo muy grande");
    const type = info.mime_type ?? mime ?? "application/octet-stream";
    const path = `${ids.company_id}/${ids.chat_id}/${ids.message_id}.${extensionFor(type)}`;
    const { error: upErr } = await admin.storage.from("whatsapp-media").upload(path, bytes, { contentType: type.split(";")[0], upsert: true });
    if (upErr) throw new Error(upErr.message);
    const { error } = await admin.rpc("whatsapp_set_media", { p_message_id: ids.message_id, p_path: path, p_mime: type });
    if (error) throw new Error(error.message);
  } catch (e) {
    console.error("whatsapp media", mediaId, e instanceof Error ? e.message : e);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

async function fromMeta(req: Request): Promise<Response> {
  const raw = await req.text();
  if (!APP_SECRET || !(await validSignature(raw, req.headers.get("x-hub-signature-256"), APP_SECRET))) {
    return new Response("firma inválida", { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("ok");
  }
  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  const { messages, statuses } = parseWebhook(payload);
  const downloads: Promise<void>[] = [];
  for (const m of messages) {
    const { data, error } = await admin.rpc("whatsapp_receive", {
      p_phone_number_id: m.phoneNumberId,
      p_wa_id: m.waId,
      p_contact_name: m.name,
      p_wa_message_id: m.id,
      p_kind: m.kind,
      p_body: m.body,
      p_preview: m.preview,
      p_media_id: m.mediaId,
      p_media_mime: m.mediaMime,
      p_sent_at: m.at
    });
    if (error) console.error("whatsapp_receive", error.message);
    else if (data && data.ok === false) console.warn("whatsapp_receive", data.reason, m.phoneNumberId);
    else if (data?.message_id && m.mediaId && WA_TOKEN) downloads.push(saveMedia(admin, m.mediaId, m.mediaMime, data));
  }
  // Los archivos se bajan después de contestarle a Meta (que espera respuesta rápida).
  if (downloads.length) {
    const all = Promise.all(downloads);
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(all);
    else await all;
  }
  for (const s of statuses) {
    const { error } = await admin.rpc("whatsapp_status", { p_wa_message_id: s.id, p_status: s.status, p_error: s.error });
    if (error) console.error("whatsapp_status", error.message);
  }
  // Siempre 200 si la firma estaba bien: si no, Meta reintenta lo mismo durante días.
  return new Response("ok");
}

/** PDF de hasta 5 MB (la lista de precios, migración 240). Solo con la conexión por QR: lo manda el puente. */
const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

async function sendDocument(authHeader: string, body: { chat_id?: string; file_base64?: string; file_name?: string }): Promise<Response> {
  const fileName = String(body.file_name ?? "archivo.pdf").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 120) || "archivo.pdf";
  if (!fileName.toLowerCase().endsWith(".pdf")) return json({ error: "Solo se pueden mandar PDF" }, 400);
  let bytes: Uint8Array;
  try {
    const bin = atob(String(body.file_base64 ?? ""));
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch {
    return json({ error: "Archivo inválido" }, 400);
  }
  if (bytes.byteLength < 5 || new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") return json({ error: "Archivo inválido" }, 400);
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) return json({ error: "El PDF es muy grande (máximo 5 MB)." }, 400);

  const caller = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
  const { data: prep, error: prepErr } = await caller.rpc("whatsapp_prepare_send", { p_chat_id: body.chat_id });
  if (prepErr || !prep) return json({ error: prepErr?.message ?? "No se pudo preparar el envío" }, 403);
  if (prep.provider !== "web") return json({ error: "Los archivos por ahora salen solo con el WhatsApp conectado por QR." }, 400);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  const path = `${prep.company_id}/${prep.chat_id}/out-${crypto.randomUUID()}.pdf`;
  const { error: upErr } = await admin.storage.from("whatsapp-media").upload(path, bytes, { contentType: "application/pdf", upsert: false });
  if (upErr) return json({ error: "No se pudo guardar el PDF. Probá de nuevo." }, 500);
  const { data: messageId, error } = await admin.rpc("whatsapp_queue_media", {
    p_chat_id: prep.chat_id,
    p_user_id: prep.user_id,
    p_kind: "document",
    p_path: path,
    p_mime: "application/pdf",
    p_body: fileName,
    p_preview: fileName.replace(/\.pdf$/i, " (PDF)")
  });
  if (error) {
    await admin.storage.from("whatsapp-media").remove([path]);
    return json({ error: "No se pudo mandar. Probá de nuevo." }, 500);
  }
  return json({ ok: true, queued: true, message_id: messageId });
}

async function sendFromApp(req: Request): Promise<Response> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Falta iniciar sesión" }, 401);
  let body: { action?: string; chat_id?: string; text?: string; file_base64?: string; file_name?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Pedido inválido" }, 400);
  }
  if (body.action === "send_document") return sendDocument(authHeader, body);
  if (body.action !== "send") return json({ error: "Acción inválida" }, 400);
  const text = String(body.text ?? "").trim();
  if (!text) return json({ error: "Escribí un mensaje" }, 400);
  if (text.length > MAX_TEXT) return json({ error: `El mensaje es muy largo (máximo ${MAX_TEXT} letras). Mandalo en partes.` }, 400);
  const caller = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
  const { data: prep, error: prepErr } = await caller.rpc("whatsapp_prepare_send", { p_chat_id: body.chat_id });
  if (prepErr || !prep) return json({ error: prepErr?.message ?? "No se pudo preparar el envío" }, 403);

  // WhatsApp conectado por QR (migración 218): queda en cola y lo manda el puente.
  if (prep.provider === "web") {
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
    const { data: messageId, error } = await admin.rpc("whatsapp_queue_send", { p_chat_id: prep.chat_id, p_user_id: prep.user_id, p_body: text });
    if (error) return json({ error: "No se pudo mandar. Probá de nuevo." }, 500);
    return json({ ok: true, queued: true, message_id: messageId });
  }

  if (!WA_TOKEN) return json({ error: "WhatsApp todavía no está conectado. Avisale a Patagonia." }, 503);
  if (!prep.window_open) {
    return json({ error: "Pasaron más de 24 horas desde el último mensaje del cliente: WhatsApp no deja escribirle primero. Cuando te vuelva a escribir, le contestás." }, 409);
  }

  const res = await fetch(`https://graph.facebook.com/${API_VERSION}/${prep.phone_number_id}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${WA_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: prep.to, type: "text", text: { body: text, preview_url: false } }),
    signal: AbortSignal.timeout(20000)
  }).catch((e) => e as Error);

  let ok = false;
  let waId: string | null = null;
  let errorText: string | null = null;
  if (res instanceof Error) {
    errorText = "No se pudo hablar con WhatsApp. Probá de nuevo.";
  } else {
    const raw = await res.text();
    if (res.ok) {
      ok = true;
      try {
        waId = JSON.parse(raw)?.messages?.[0]?.id ?? null;
      } catch {
        waId = null;
      }
    } else {
      errorText = sendErrorText(res.status, raw);
      console.error("meta send", res.status, raw.slice(0, 300));
    }
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  const { data: messageId, error: recErr } = await admin.rpc("whatsapp_record_sent", {
    p_chat_id: prep.chat_id,
    p_user_id: prep.user_id,
    p_wa_message_id: waId,
    p_body: text,
    p_ok: ok,
    p_error: errorText
  });
  if (recErr) console.error("whatsapp_record_sent", recErr.message);
  return ok ? json({ ok: true, message_id: messageId }) : json({ error: errorText }, 502);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method === "GET") {
    const url = new URL(req.url);
    const ok = url.searchParams.get("hub.mode") === "subscribe" && VERIFY_TOKEN !== "" && url.searchParams.get("hub.verify_token") === VERIFY_TOKEN;
    return ok ? new Response(url.searchParams.get("hub.challenge") ?? "") : new Response("no", { status: 403 });
  }
  if (req.method !== "POST") return new Response("ok");
  if (req.headers.get("x-hub-signature-256")) return fromMeta(req);
  return sendFromApp(req);
});
