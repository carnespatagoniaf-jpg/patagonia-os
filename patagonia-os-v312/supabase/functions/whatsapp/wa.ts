// Lógica pura de la Edge Function `whatsapp` (migración 217): leer lo que manda Meta y revisar su firma.
// Sin imports de Deno ni de Supabase, así se prueba desde apps/web (whatsapp-server.test.ts).

export interface IncomingMessage {
  phoneNumberId: string;
  waId: string;
  name: string | null;
  id: string;
  kind: string;
  /** El texto, o el epígrafe/nombre del archivo de una foto, video o documento. */
  body: string;
  /** Lo que se ve en la lista de chats ("Mandó una foto: este corte"). */
  preview: string;
  /** Id del archivo en Meta (foto, audio, video, documento, sticker), para bajarlo. */
  mediaId: string | null;
  mediaMime: string | null;
  at: string;
}

const MEDIA_KINDS = new Set(["image", "video", "audio", "voice", "document", "sticker"]);

/** Texto que se guarda en el mensaje: el texto, o el epígrafe del archivo (la foto se ve aparte). */
export function messageBody(m: Record<string, any>): string {
  const kind = String(m?.type ?? "");
  if (MEDIA_KINDS.has(kind)) return String(m?.[kind]?.caption ?? (kind === "document" ? m?.document?.filename ?? "" : ""));
  return messageText(m);
}

/** Archivo que trae el mensaje, si trae. */
export function mediaOf(m: Record<string, any>): { id: string; mime: string | null } | null {
  const kind = String(m?.type ?? "");
  const id = MEDIA_KINDS.has(kind) ? m?.[kind]?.id : null;
  return id ? { id: String(id), mime: m?.[kind]?.mime_type ? String(m[kind].mime_type) : null } : null;
}

/** Extensión para guardar el archivo según su tipo. */
export function extensionFor(mime: string | null): string {
  const base = (mime ?? "").split(";")[0].trim().toLowerCase();
  const known: Record<string, string> = {
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a",
    "audio/aac": "aac", "audio/amr": "amr", "video/mp4": "mp4", "video/3gpp": "3gp", "application/pdf": "pdf"
  };
  return known[base] ?? "bin";
}

/** Meta deja guardar hasta 16 MB por archivo en el bucket (igual que el límite del bucket). */
export const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

export interface StatusUpdate {
  id: string;
  status: string;
  error: string | null;
}

const KIND_LABEL: Record<string, string> = {
  image: "Mandó una foto",
  video: "Mandó un video",
  audio: "Mandó un audio",
  voice: "Mandó un audio",
  document: "Mandó un archivo",
  sticker: "Mandó un sticker",
  location: "Mandó una ubicación",
  contacts: "Mandó un contacto",
  reaction: "Reaccionó a un mensaje"
};

/** Texto que se guarda para un mensaje. Lo que no es texto queda descripto (se ve en el celular). */
export function messageText(m: Record<string, any>): string {
  const kind = String(m?.type ?? "");
  if (kind === "text") return String(m.text?.body ?? "");
  if (kind === "button") return String(m.button?.text ?? "");
  if (kind === "interactive") return String(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "");
  if (kind === "reaction") return `${KIND_LABEL.reaction} ${m.reaction?.emoji ?? ""}`.trim();
  if (kind === "location") {
    const name = [m.location?.name, m.location?.address].filter(Boolean).join(", ");
    return name ? `${KIND_LABEL.location}: ${name}` : KIND_LABEL.location;
  }
  const label = KIND_LABEL[kind] ?? "Mandó algo que el sistema no muestra";
  const caption = m?.[kind]?.caption ?? m?.[kind]?.filename;
  return caption ? `${label}: ${caption}` : label;
}

/** Meta manda los segundos desde 1970 como texto. */
function toIso(seconds: unknown): string {
  const n = Number(seconds);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString();
}

/** Mensajes que entran y estados de los mandados, del cuerpo del webhook de WhatsApp Cloud. */
export function parseWebhook(payload: unknown): { messages: IncomingMessage[]; statuses: StatusUpdate[] } {
  const messages: IncomingMessage[] = [];
  const statuses: StatusUpdate[] = [];
  const p = payload as Record<string, any>;
  if (!p || p.object !== "whatsapp_business_account" || !Array.isArray(p.entry)) return { messages, statuses };
  for (const entry of p.entry) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      if (change?.field !== "messages") continue;
      const value = change.value ?? {};
      const phoneNumberId = String(value.metadata?.phone_number_id ?? "");
      if (!phoneNumberId) continue;
      const names = new Map<string, string>();
      for (const c of Array.isArray(value.contacts) ? value.contacts : []) {
        if (c?.wa_id && c?.profile?.name) names.set(String(c.wa_id), String(c.profile.name));
      }
      for (const m of Array.isArray(value.messages) ? value.messages : []) {
        if (!m?.id || !m?.from) continue;
        const waId = String(m.from);
        const media = mediaOf(m);
        messages.push({
          phoneNumberId,
          waId,
          name: names.get(waId) ?? null,
          id: String(m.id),
          kind: String(m.type ?? "text"),
          body: messageBody(m),
          preview: messageText(m),
          mediaId: media?.id ?? null,
          mediaMime: media?.mime ?? null,
          at: toIso(m.timestamp)
        });
      }
      for (const s of Array.isArray(value.statuses) ? value.statuses : []) {
        if (!s?.id || !s?.status) continue;
        const err = Array.isArray(s.errors) && s.errors[0] ? s.errors[0] : null;
        statuses.push({
          id: String(s.id),
          status: String(s.status),
          error: err ? errorText(Number(err.code), String(err.error_data?.details ?? err.title ?? err.message ?? "")) : null
        });
      }
    }
  }
  return { messages, statuses };
}

/** Errores de Meta en castellano, para que la cajera entienda qué pasó. */
export function errorText(code: number, detail: string): string {
  if (code === 131047) return "Pasaron más de 24 horas desde el último mensaje del cliente: WhatsApp no deja escribirle primero.";
  if (code === 131026) return "No se pudo entregar: el número no tiene WhatsApp o no acepta mensajes.";
  if (code === 131056) return "Demasiados mensajes seguidos a este cliente. Esperá un rato.";
  if (code === 190) return "El permiso de WhatsApp venció. Avisale a Patagonia.";
  return detail ? `WhatsApp no lo mandó: ${detail}` : "WhatsApp no lo mandó.";
}

/** Error que devuelve la API al mandar, en castellano. */
export function sendErrorText(status: number, body: string): string {
  try {
    const e = JSON.parse(body)?.error;
    if (e) return errorText(Number(e.code), String(e.error_data?.details ?? e.message ?? ""));
  } catch {
    // queda el genérico
  }
  return `WhatsApp no lo mandó (error ${status}).`;
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Firma X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(cuerpo crudo, secreto de la app de Meta). */
export async function validSignature(rawBody: string, header: string | null, appSecret: string): Promise<boolean> {
  if (!header || !appSecret || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = toHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const got = header.slice(7).toLowerCase();
  if (got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/** Meta acepta hasta 4096 caracteres por mensaje de texto. */
export const MAX_TEXT = 4096;
