// Puente de WhatsApp por QR (migración 218). Programa siempre prendido que mantiene abiertas las sesiones de WhatsApp
// Web de los locales que se conectaron por QR, y las une con la base de Patagonia OS:
//   * pedido de conexión (whatsapp_web_state 'pendiente') → abre la sesión y escribe el QR; escaneado → 'conectado'.
//   * mensaje que entra → whatsapp_receive (+ la foto o archivo al bucket whatsapp-media).
//   * mensaje contestado desde el celular → whatsapp_phone_sent.
//   * mensaje de la caja (status 'queued') → lo manda y lo marca enviado (o falló, con el motivo).
//   * 'baja' → cierra la sesión en WhatsApp y borra las claves.
// Solo hace conexiones de SALIDA (a WhatsApp y a Supabase): puede correr en cualquier PC o servidor.
//
// Auditoría del 02/12/2026 (C-05), para bajar cortes y riesgo de bloqueo:
//   * un solo puente a la vez: pide el turno en la base (whatsapp_bridge_claim, migración 277); si hay otro prendido
//     queda de reserva y lo toma solo si el principal se apaga o se cuelga.
//   * manda de a uno por número, con un respiro al azar y tope por minuto (pacing.ts).
//   * si se corta, espera cada vez más antes de reconectar (5 s, 10 s, 20 s... hasta 5 minutos).
//
// Variables: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. En una PC, en el archivo .env al lado de package.json; en un
// servidor (Railway), como variables del servicio.
// Uso: npm start. Ver LEEME.md.
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  generateMessageIDV2,
  makeCacheableSignalKeyStore,
  type WAMessage,
  type WASocket
} from "baileys";
import pino from "pino";
import { useDbAuthState } from "./auth-store";
import { MAX_MEDIA_BYTES, chatIdentity, extensionFor, jidDigits, parseMessage, sendJid, timestampIso } from "./parse";
import { LEASE_SECONDS, canSend, newPace, noteSend, reconnectDelayMs, type SendPace } from "./pacing";

try {
  process.loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch {
  // sin .env: las variables vienen del servidor
}

const SUPABASE_URL = process.env.SUPABASE_URL ?? "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error("Faltan SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY (archivo .env o variables del servidor)");
  process.exit(1);
}

const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
const logger = pino({ level: process.env.LOG_LEVEL ?? "warn" });
const log = (...args: unknown[]) =>
  console.log(new Date().toLocaleString("es-AR", { hour12: false, timeZone: "America/Argentina/Buenos_Aires" }), ...args);

interface Session {
  numberId: string;
  phoneNumberId: string;
  sock: WASocket;
  requestedAt: string;
  connected: boolean;
  qrCount: number;
  stopping: boolean;
}

const sessions = new Map<string, Session>();
/** Números que otro puente abrió (WhatsApp corta al anterior): no se reintenta hasta esa hora, para no pelearse. */
const pausedUntil = new Map<string, number>();
const REPLACED_PAUSE_MS = 60_000;
/** Ids de mensajes que mandó el puente, para no anotarlos de nuevo cuando WhatsApp los devuelve como "enviado desde acá". */
const sentByBridge = new Set<string>();
let version: [number, number, number] | undefined;
/** Nombre de este puente para el turno (BRIDGE_NAME si se quiere reconocerlo en la base, por ejemplo "railway"). */
const HOLDER = `${process.env.BRIDGE_NAME || hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
/** ¿Este puente tiene el turno? Solo el que lo tiene abre sesiones y manda. */
let leader = false;
/** Intentos seguidos de reconexión por número (vuelve a 0 al conectar). */
const reconnectAttempts = new Map<string, number>();
/** Ritmo de envío por número. */
const paces = new Map<string, SendPace>();

async function setState(numberId: string, patch: Record<string, unknown>) {
  const { error } = await db.from("whatsapp_web_state").update({ ...patch, updated_at: new Date().toISOString() }).eq("number_id", numberId);
  if (error) log("No se pudo guardar el estado", numberId, error.message);
}

async function saveMedia(session: Session, msg: WAMessage, ids: { company_id: string; chat_id: string; message_id: string }, mime: string | null) {
  try {
    const buffer = (await downloadMediaMessage(msg, "buffer", {}, { logger, reuploadRequest: session.sock.updateMediaMessage })) as Buffer;
    if (buffer.byteLength > MAX_MEDIA_BYTES) throw new Error("archivo de más de 16 MB");
    const type = (mime ?? "application/octet-stream").split(";")[0].trim();
    const path = `${ids.company_id}/${ids.chat_id}/${ids.message_id}.${extensionFor(mime)}`;
    const { error: upErr } = await db.storage.from("whatsapp-media").upload(path, buffer, { contentType: type, upsert: true });
    if (upErr) throw new Error(upErr.message);
    const { error } = await db.rpc("whatsapp_set_media", { p_message_id: ids.message_id, p_path: path, p_mime: mime });
    if (error) throw new Error(error.message);
  } catch (e) {
    log("No se pudo bajar el archivo", msg.key.id, e instanceof Error ? e.message : e);
  }
}

async function handleMessage(session: Session, msg: WAMessage) {
  if (!msg.message || !msg.key.id) return;
  const lid = msg.key.remoteJid?.endsWith("@lid") ? await session.sock.signalRepository.lidMapping.getPNForLID(msg.key.remoteJid).catch(() => null) : null;
  const who = chatIdentity(msg.key as any, lid);
  if (!who) return;
  const parsed = parseMessage(msg.message);
  if (!parsed) return;
  const at = timestampIso(msg.messageTimestamp);

  let result: any;
  if (msg.key.fromMe) {
    if (sentByBridge.has(msg.key.id)) return;
    const { data, error } = await db.rpc("whatsapp_phone_sent", {
      p_phone_number_id: session.phoneNumberId, p_wa_id: who.waId, p_wa_message_id: msg.key.id, p_kind: parsed.kind,
      p_body: parsed.body, p_preview: parsed.preview, p_media_id: null, p_media_mime: parsed.mediaMime, p_sent_at: at
    });
    if (error) return log("whatsapp_phone_sent", error.message);
    result = data;
  } else {
    const { data, error } = await db.rpc("whatsapp_receive", {
      p_phone_number_id: session.phoneNumberId, p_wa_id: who.waId, p_contact_name: msg.pushName ?? null, p_wa_message_id: msg.key.id,
      p_kind: parsed.kind, p_body: parsed.body, p_preview: parsed.preview, p_media_id: null, p_media_mime: parsed.mediaMime, p_sent_at: at
    });
    if (error) return log("whatsapp_receive", error.message);
    result = data;
    if (result?.ok && !result.duplicate) log("Entró un mensaje de", who.waId);
  }
  if (!result?.ok || result.duplicate || !result.chat_id) return;
  await db.from("whatsapp_chats").update({ wa_jid: who.jid }).eq("id", result.chat_id);
  if (parsed.hasMedia && result.message_id) await saveMedia(session, msg, result, parsed.mediaMime);
}

const STATUS_BY_ACK: Record<number, string> = { 2: "sent", 3: "delivered", 4: "read", 5: "read" };

async function startSession(numberId: string, phoneNumberId: string, requestedAt: string) {
  if (sessions.has(numberId)) return;
  version ??= (await fetchLatestBaileysVersion().catch(() => ({ version: undefined }))).version as [number, number, number] | undefined;
  const auth = await useDbAuthState(db, numberId);
  const sock = makeWASocket({
    version,
    logger,
    browser: Browsers.windows("Patagonia OS"),
    auth: { creds: auth.state.creds, keys: makeCacheableSignalKeyStore(auth.state.keys, logger) },
    // Sin historial completo, pero sin apagar la sincronización inicial: Baileys la necesita para saber qué teléfono
    // hay detrás de cada @lid (apagarla lo vuelve inestable). Los mensajes viejos no se cargan: llegan por
    // messaging-history.set, que el puente no escucha.
    syncFullHistory: false,
    markOnlineOnConnect: false
  });
  const session: Session = { numberId, phoneNumberId, sock, requestedAt, connected: false, qrCount: 0, stopping: false };
  sessions.set(numberId, session);
  log("Abriendo WhatsApp", numberId);

  sock.ev.on("creds.update", () => void auth.saveCreds().catch((e) => log("creds", e.message)));

  sock.ev.on("connection.update", async (u) => {
    if (u.qr) {
      session.qrCount++;
      await setState(numberId, { status: "qr", qr: u.qr, error: null });
      log("QR listo para escanear", numberId);
    }
    if (u.connection === "open") {
      session.connected = true;
      reconnectAttempts.delete(numberId);
      const phone = jidDigits(sock.user?.id);
      await setState(numberId, { status: "conectado", qr: null, phone, error: null });
      await db.from("whatsapp_numbers").update({ display_phone: phone ? `+${phone}` : "" }).eq("id", numberId);
      log("Conectado", numberId, phone);
    }
    if (u.connection === "close") {
      sessions.delete(numberId);
      if (session.stopping) return;
      const code = (u.lastDisconnect?.error as any)?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        // Lo desvincularon desde el celular: hay que volver a escanear.
        await auth.clear().catch(() => undefined);
        await setState(numberId, { status: "desconectado", qr: null, error: "Se desvinculó desde el celular. Volvé a conectar y escaneá el QR." });
        log("Desvinculado desde el celular", numberId);
      } else if (!session.connected && session.qrCount >= 5) {
        await setState(numberId, { status: "desconectado", qr: null, error: "No se escaneó el QR a tiempo. Tocá Conectar de nuevo." });
        log("QR vencido", numberId);
      } else if (code === DisconnectReason.connectionReplaced) {
        // Hay otro puente prendido con este mismo WhatsApp (por ejemplo, el de la PC y el del servidor).
        pausedUntil.set(numberId, Date.now() + REPLACED_PAUSE_MS);
        log("Otro puente abrió este WhatsApp (¿quedó prendido el de la PC?). Espero 1 minuto antes de volver a intentar.", numberId);
      } else {
        // Cada vez espera más (5 s, 10 s, 20 s... hasta 5 min): reconectar sin parar es lo que más se parece a un robot.
        const attempt = reconnectAttempts.get(numberId) ?? 0;
        reconnectAttempts.set(numberId, attempt + 1);
        const wait = reconnectDelayMs(attempt, Math.random());
        log("Se cortó la conexión, reconecto en", Math.round(wait / 1000), "s", numberId, code ?? "");
        setTimeout(() => {
          if (!leader) return;
          void startSession(numberId, phoneNumberId, requestedAt).catch((e) => log("reconectar", e.message));
        }, wait);
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify" && type !== "append") return;
    for (const msg of messages) await handleMessage(session, msg).catch((e) => log("mensaje", e instanceof Error ? e.message : e));
  });

  sock.ev.on("messages.update", async (updates) => {
    for (const { key, update } of updates) {
      const status = typeof update.status === "number" ? STATUS_BY_ACK[update.status] : undefined;
      if (!key.fromMe || !key.id || !status) continue;
      const { error } = await db.rpc("whatsapp_status", { p_wa_message_id: key.id, p_status: status, p_error: null });
      if (error) log("estado", error.message);
    }
  });
}

async function stopSession(numberId: string, logout: boolean) {
  const session = sessions.get(numberId);
  if (session) {
    session.stopping = true;
    try {
      if (logout) await session.sock.logout();
      else session.sock.end(undefined);
    } catch {
      // ya estaba cerrada
    }
    sessions.delete(numberId);
  }
  if (logout) {
    const { error } = await db.from("whatsapp_web_auth").delete().eq("number_id", numberId);
    if (error) log("borrar sesión", error.message);
    await setState(numberId, { status: "desconectado", qr: null, phone: null });
    log("Desconectado y borrado", numberId);
  }
}

/** Mira cada pocos segundos qué números hay que abrir, cerrar o volver a pedir. */
async function syncSessions() {
  const { data, error } = await db
    .from("whatsapp_web_state")
    .select("number_id,status,requested_at,whatsapp_numbers!inner(phone_number_id,active,provider)")
    .eq("whatsapp_numbers.provider", "web");
  if (error) return log("Leer conexiones", error.message);
  const now = new Date().toISOString();
  for (const row of data ?? []) {
    const n = (row as any).whatsapp_numbers;
    const running = sessions.get(row.number_id);
    if (row.status === "baja" || !n.active) {
      if (row.status === "baja") await stopSession(row.number_id, true);
      continue;
    }
    if (running && running.requestedAt !== row.requested_at && !running.connected) {
      // Pidieron conectar de nuevo mientras había un QR viejo: se empieza de cero.
      await stopSession(row.number_id, false);
    }
    if ((pausedUntil.get(row.number_id) ?? 0) > Date.now()) continue;
    if (!sessions.has(row.number_id) && (row.status === "pendiente" || row.status === "conectado" || row.status === "qr")) {
      await startSession(row.number_id, n.phone_number_id, row.requested_at).catch((e) => log("Abrir", row.number_id, e.message));
    }
  }
  const ids = [...sessions.keys()];
  if (ids.length) await db.from("whatsapp_web_state").update({ bridge_seen_at: now }).in("number_id", ids);
}

/** Manda lo que la caja dejó en cola. */
/** Qué se manda: texto, o el archivo del bucket (la lista de precios en PDF, migración 240). */
async function queuedContent(m: { body: string | null; kind: string; media_path: string | null; media_mime: string | null }) {
  if (!m.media_path) return { text: m.body ?? "" };
  const { data, error } = await db.storage.from("whatsapp-media").download(m.media_path);
  if (error || !data) throw new Error(`no se pudo leer el archivo: ${error?.message ?? "vacío"}`);
  const buffer = Buffer.from(await data.arrayBuffer());
  if (m.kind === "image") return { image: buffer, caption: m.body ?? undefined, mimetype: m.media_mime ?? "image/jpeg" };
  return { document: buffer, mimetype: m.media_mime ?? "application/pdf", fileName: m.body ?? "archivo.pdf" };
}

async function sendQueued() {
  const now = Date.now();
  // Solo los números que ya pueden mandar (respiro y tope por minuto); de a uno por número en cada vuelta.
  const open = [...sessions.values()].filter((s) => {
    if (!s.connected) return false;
    if (!paces.has(s.numberId)) paces.set(s.numberId, newPace());
    return canSend(paces.get(s.numberId)!, now);
  });
  if (!open.length) return;
  const sentThisRound = new Set<string>();
  const { data, error } = await db
    .from("whatsapp_messages")
    .select("id,body,kind,media_path,media_mime,chat_id,whatsapp_chats!inner(wa_id,wa_jid,number_id)")
    .eq("status", "queued")
    .in("whatsapp_chats.number_id", open.map((s) => s.numberId))
    .order("created_at")
    .limit(20);
  if (error) return log("Leer cola", error.message);
  for (const m of data ?? []) {
    const chat = (m as any).whatsapp_chats;
    const session = sessions.get(chat.number_id);
    if (!session?.connected || sentThisRound.has(session.numberId)) continue;
    sentThisRound.add(session.numberId);
    const id = generateMessageIDV2(session.sock.user?.id);
    sentByBridge.add(id);
    // Primero se anota el id (si WhatsApp lo devuelve como "enviado desde acá", ya está y no se duplica).
    const { data: claimed } = await db.from("whatsapp_messages").update({ wa_message_id: id }).eq("id", m.id).eq("status", "queued").select("id");
    if (!claimed?.length) continue;
    noteSend(paces.get(session.numberId)!, Date.now(), Math.random());
    try {
      await session.sock.sendMessage(sendJid(chat.wa_jid, chat.wa_id), await queuedContent(m), { messageId: id });
      await db.from("whatsapp_messages").update({ status: "sent" }).eq("id", m.id).eq("status", "queued");
      log("Mandado a", chat.wa_id);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      await db.from("whatsapp_messages").update({ status: "failed", error: `WhatsApp no lo mandó: ${why}`.slice(0, 300) }).eq("id", m.id);
      log("No se pudo mandar", chat.wa_id, why);
    }
    if (sentByBridge.size > 5000) sentByBridge.clear();
  }
}

let announcedStandby = false;

/** Pide (o renueva) el turno. Si lo pierde, cierra sus sesiones sin desvincularlas: las abre el otro puente. */
async function checkTurn(): Promise<boolean> {
  const { data, error } = await db.rpc("whatsapp_bridge_claim", { p_holder: HOLDER, p_seconds: LEASE_SECONDS });
  if (error?.code === "PGRST202") {
    // Base sin la migración 277: como antes, sin turno (un solo puente).
    if (!leader) log("La base no tiene el turno de puentes (migración 277): sigo como puente único.");
    leader = true;
    return true;
  }
  if (error) {
    // Sin base no se sabe: se sigue como estaba (si era el principal, sus sesiones siguen andando).
    log("No se pudo pedir el turno", error.message);
    return leader;
  }
  const got = data === true;
  if (got && !leader) log("Este puente tiene el turno: abre los WhatsApp.", HOLDER);
  if (!got && leader) log("Otro puente tomó el turno: este queda de reserva.", HOLDER);
  if (!got && !leader && sessions.size === 0 && !announcedStandby) {
    announcedStandby = true;
    log("Hay otro puente prendido: este queda de reserva y entra solo si el otro se apaga.", HOLDER);
  }
  leader = got;
  if (!leader) for (const id of [...sessions.keys()]) await stopSession(id, false);
  return leader;
}

let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    if (!(await checkTurn())) return;
    await syncSessions();
    await sendQueued();
  } catch (e) {
    log("Vuelta", e instanceof Error ? e.message : e);
  } finally {
    busy = false;
  }
}

log("Puente de WhatsApp prendido. Dejá esta ventana abierta.");
void tick();
setInterval(() => void tick(), 2500);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log("Cerrando (las sesiones quedan guardadas; al volver a prender se reconectan solas)");
    for (const s of sessions.values()) {
      s.stopping = true;
      s.sock.end(undefined);
    }
    // Suelta el turno para que el de reserva entre enseguida (sin esperar a que venza). Máximo 3 segundos.
    const release = db.rpc("whatsapp_bridge_release", { p_holder: HOLDER }).then(() => undefined, () => undefined);
    void Promise.race([release, new Promise((r) => setTimeout(r, 3000))]).finally(() => process.exit(0));
  });
}

// Un error suelto no tiene que tirar el puente; uno que deja el programa en mal estado sí (se vuelve a prender solo:
// PRENDER-WHATSAPP.bat en la PC, el reinicio automático en el servidor).
process.on("unhandledRejection", (e) => log("Error sin atender", e instanceof Error ? e.message : e));
process.on("uncaughtException", (e) => {
  log("Error grave, el puente se reinicia", e instanceof Error ? e.stack ?? e.message : e);
  process.exit(1);
});
