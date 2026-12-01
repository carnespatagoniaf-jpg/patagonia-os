// Lógica pura del puente: qué es cada mensaje de WhatsApp Web y a quién pertenece. Sin red ni base, así se prueba.

export interface ParsedMessage {
  /** text, image, video, audio, voice, document, sticker, location, contacts, reaction */
  kind: string;
  /** El texto, o el epígrafe/nombre del archivo. */
  body: string;
  /** Lo que se ve en la lista de chats. */
  preview: string;
  /** Si trae un archivo para bajar, su tipo. */
  mediaMime: string | null;
  hasMedia: boolean;
}

const LABEL: Record<string, string> = {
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

/** Saca los envoltorios (mensajes temporales, "ver una vez", documentos con epígrafe, editados). */
export function unwrap(message: any): any {
  let m = message;
  for (let i = 0; i < 6 && m; i++) {
    const inner =
      m.ephemeralMessage?.message ??
      m.viewOnceMessage?.message ??
      m.viewOnceMessageV2?.message ??
      m.viewOnceMessageV2Extension?.message ??
      m.documentWithCaptionMessage?.message ??
      m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

const withLabel = (label: string, text: string) => (text ? `${label}: ${text}` : label);

/** Qué trae el mensaje. null = no es algo para mostrar (borrado, aviso del sistema, encuesta, etc.). */
export function parseMessage(message: any): ParsedMessage | null {
  const m = unwrap(message);
  if (!m) return null;
  const text = (s: unknown) => (typeof s === "string" ? s : "");
  if (m.conversation || m.extendedTextMessage) {
    const body = text(m.conversation) || text(m.extendedTextMessage?.text);
    return body ? { kind: "text", body, preview: body, mediaMime: null, hasMedia: false } : null;
  }
  const media: [string, string][] = [
    ["imageMessage", "image"],
    ["videoMessage", "video"],
    ["audioMessage", "audio"],
    ["documentMessage", "document"],
    ["stickerMessage", "sticker"]
  ];
  for (const [field, kindBase] of media) {
    const content = m[field];
    if (!content) continue;
    const kind = kindBase === "audio" && content.ptt ? "voice" : kindBase;
    const body = text(content.caption) || (kind === "document" ? text(content.fileName) : "");
    return { kind, body, preview: withLabel(LABEL[kind], body), mediaMime: text(content.mimetype) || null, hasMedia: true };
  }
  if (m.locationMessage || m.liveLocationMessage) {
    const loc = m.locationMessage ?? m.liveLocationMessage;
    const where = [text(loc.name), text(loc.address)].filter(Boolean).join(", ");
    return { kind: "location", body: where, preview: withLabel(LABEL.location, where), mediaMime: null, hasMedia: false };
  }
  if (m.contactMessage || m.contactsArrayMessage) {
    const name = text(m.contactMessage?.displayName) || text(m.contactsArrayMessage?.displayName);
    return { kind: "contacts", body: name, preview: withLabel(LABEL.contacts, name), mediaMime: null, hasMedia: false };
  }
  if (m.reactionMessage) {
    const emoji = text(m.reactionMessage.text);
    if (!emoji) return null; // sacó la reacción
    return { kind: "reaction", body: "", preview: `${LABEL.reaction} ${emoji}`, mediaMime: null, hasMedia: false };
  }
  if (m.buttonsResponseMessage || m.listResponseMessage || m.templateButtonReplyMessage) {
    const body =
      text(m.buttonsResponseMessage?.selectedDisplayText) ||
      text(m.listResponseMessage?.title) ||
      text(m.templateButtonReplyMessage?.selectedDisplayText);
    return body ? { kind: "text", body, preview: body, mediaMime: null, hasMedia: false } : null;
  }
  return null;
}

/** "5491155551234@s.whatsapp.net" o "5491155551234:12@s.whatsapp.net" → "5491155551234". */
export function jidDigits(jid: string | null | undefined): string {
  if (!jid) return "";
  return jid.split("@")[0].split(":")[0].replace(/\D/g, "");
}

/** Chats que el puente ignora: grupos, estados, canales, difusiones. */
export function ignoredJid(jid: string | null | undefined): boolean {
  if (!jid) return true;
  return !(jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid"));
}

/**
 * De quién es el chat: el teléfono (para la base de contactos) y el jid al que se contesta. WhatsApp a veces manda
 * el chat como @lid (un id que no es el teléfono) y el teléfono aparte en remoteJidAlt.
 */
export function chatIdentity(key: { remoteJid?: string | null; remoteJidAlt?: string | null }, pnForLid?: string | null): { waId: string; jid: string } | null {
  const jid = key.remoteJid ?? "";
  if (ignoredJid(jid)) return null;
  if (jid.endsWith("@s.whatsapp.net")) return { waId: jidDigits(jid), jid };
  const alt = key.remoteJidAlt && key.remoteJidAlt.endsWith("@s.whatsapp.net") ? key.remoteJidAlt : pnForLid ?? null;
  const waId = jidDigits(alt ?? jid);
  return waId ? { waId, jid } : null;
}

/** Jid al que se manda: el guardado del chat, o el teléfono. */
export function sendJid(waJid: string | null | undefined, waId: string): string {
  return waJid && !ignoredJid(waJid) ? waJid : `${waId.replace(/\D/g, "")}@s.whatsapp.net`;
}

/** Extensión para guardar el archivo según su tipo. */
export function extensionFor(mime: string | null): string {
  const base = (mime ?? "").split(";")[0].trim().toLowerCase();
  const known: Record<string, string> = {
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a",
    "audio/aac": "aac", "video/mp4": "mp4", "video/3gpp": "3gp", "application/pdf": "pdf"
  };
  return known[base] ?? "bin";
}

/** Segundos de WhatsApp (número o Long) → fecha ISO. */
export function timestampIso(ts: unknown): string {
  const n = typeof ts === "object" && ts !== null && "toNumber" in ts ? (ts as { toNumber(): number }).toNumber() : Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString();
}

export const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
