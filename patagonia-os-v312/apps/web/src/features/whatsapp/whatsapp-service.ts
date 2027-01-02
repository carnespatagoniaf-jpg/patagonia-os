import { isSupabaseConfigured, supabase } from "../../lib/supabase";
import { toError } from "../../lib/supabase-error";

// WhatsApp en la caja (migración 217, pantalla a pedido 'whatsapp'). Se lee directo de las tablas (RLS: empresa +
// pantalla prendida + número del local) y se escribe solo por RPC o por la Edge Function `whatsapp` (mandar).
// Sin la migración, la web sigue andando: listas vacías.

export interface WaChat {
  id: string;
  contactId: string;
  waId: string;
  /** Nombre que le puso el local, o el de su WhatsApp. */
  contactName: string | null;
  lastMessageAt: string;
  lastInboundAt: string | null;
  lastPreview: string | null;
  unread: number;
  /** 'meta' (API oficial, regla de 24 h) o 'web' (conectado por QR, migración 218). */
  provider: "meta" | "web";
}

/** WhatsApp conectado por QR (migración 218). */
export interface WaWebConnection {
  numberId: string;
  branchId: string | null;
  branchName: string | null;
  active: boolean;
  status: "pendiente" | "qr" | "conectado" | "desconectado" | "baja";
  qr: string | null;
  phone: string | null;
  error: string | null;
  updatedAt: string | null;
  bridgeSeenAt: string | null;
  canManage: boolean;
}

export interface WaMessage {
  id: string;
  direction: "in" | "out";
  kind: string;
  body: string;
  mediaPath: string | null;
  mediaMime: string | null;
  status: "queued" | "received" | "sent" | "delivered" | "read" | "failed";
  error: string | null;
  createdAt: string;
}

export interface WaContact {
  id: string;
  waId: string;
  profileName: string | null;
  savedName: string | null;
  notes: string | null;
  customerId: string | null;
  firstMessageAt: string;
  lastMessageAt: string;
  messagesIn: number;
}

export const MEDIA_BUCKET = "whatsapp-media";

const missingTable = (error: { code?: string } | null) => !!error && (error.code === "42P01" || error.code === "PGRST205");

// Modo demostración (sin base): chats de ejemplo en este navegador, para probar la pantalla y grabar los videos.
const DEMO_KEY = "patagonia-demo-whatsapp-3";
interface DemoState {
  chats: WaChat[];
  messages: Record<string, WaMessage[]>;
  contacts: WaContact[];
  web?: WaWebConnection[];
}
const DEMO_PHOTO =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="220"><rect width="320" height="220" fill="#b5463c"/><ellipse cx="160" cy="110" rx="120" ry="70" fill="#d9776b"/><path d="M60 110 Q160 40 260 110" stroke="#f4e3d7" stroke-width="10" fill="none"/><text x="160" y="205" font-family="sans-serif" font-size="16" fill="#fff" text-anchor="middle">foto de ejemplo</text></svg>'
  );
function demoSeed(): DemoState {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const contact = (id: string, waId: string, name: string, min: number, n: number, saved: string | null = null): WaContact => ({
    id, waId, profileName: name, savedName: saved, notes: null, customerId: null, firstMessageAt: ago(min + 60 * 24 * 20), lastMessageAt: ago(min), messagesIn: n
  });
  const msg = (id: string, direction: "in" | "out", body: string, min: number, extra: Partial<WaMessage> = {}): WaMessage => ({
    id, direction, kind: "text", body, mediaPath: null, mediaMime: null, status: direction === "in" ? "received" : "read", error: null, createdAt: ago(min), ...extra
  });
  return {
    contacts: [
      contact("c1", "5491155551234", "Marta Gómez", 3, 6),
      contact("c2", "5492994441111", "Jorge", 40, 2),
      contact("c3", "5491166667777", "El Fogón", 60 * 30, 14, "Restaurante El Fogón")
    ],
    chats: [
      { id: "demo-1", provider: "web", contactId: "c1", waId: "5491155551234", contactName: "Marta Gómez", lastMessageAt: ago(3), lastInboundAt: ago(3), lastPreview: "Mandó una foto: ¿tenés este corte?", unread: 2 },
      { id: "demo-2", provider: "web", contactId: "c2", waId: "5492994441111", contactName: "Jorge", lastMessageAt: ago(40), lastInboundAt: ago(40), lastPreview: "Pasame los precios porfa", unread: 1 },
      { id: "demo-3", provider: "meta", contactId: "c3", waId: "5491166667777", contactName: "Restaurante El Fogón", lastMessageAt: ago(60 * 30), lastInboundAt: ago(60 * 30), lastPreview: "Gracias, mañana paso", unread: 0 }
    ],
    messages: {
      "demo-1": [
        msg("m1", "in", "Hola! ¿Tenés vacío hoy? ¿A cuánto está?", 5),
        msg("m1b", "in", "¿tenés este corte?", 3, { kind: "image", mediaPath: DEMO_PHOTO, mediaMime: "image/svg+xml" })
      ],
      "demo-2": [msg("m2", "in", "Pasame los precios porfa", 40)],
      "demo-3": [
        msg("m3", "in", "¿Me separás 5 kg de asado para mañana?", 60 * 31),
        msg("m4", "out", "Sí, te lo separo. ¡Gracias!", 60 * 30.5),
        msg("m5", "in", "Gracias, mañana paso", 60 * 30)
      ]
    }
  };
}
function demoRead(): DemoState {
  try {
    const raw = localStorage.getItem(DEMO_KEY);
    return raw ? (JSON.parse(raw) as DemoState) : demoSeed();
  } catch {
    return demoSeed();
  }
}
function demoWrite(state: DemoState) {
  try {
    localStorage.setItem(DEMO_KEY, JSON.stringify(state));
  } catch {
    // sin almacenamiento
  }
}

function client() {
  if (!supabase) throw new Error("Sin conexión con la base");
  return supabase;
}

const contactLabel = (c: { saved_name?: string | null; profile_name?: string | null } | null | undefined) => c?.saved_name || c?.profile_name || null;

/** Chats que la persona puede ver, el más nuevo primero. */
export async function listChats(): Promise<WaChat[]> {
  if (!isSupabaseConfigured) {
    const s = demoRead();
    const byId = new Map(s.contacts.map((c) => [c.id, c]));
    return s.chats
      .map((ch) => ({ ...ch, contactName: byId.get(ch.contactId)?.savedName || byId.get(ch.contactId)?.profileName || null }))
      .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
  }
  const { data, error } = await client()
    .from("whatsapp_chats")
    .select("id,contact_id,wa_id,last_message_at,last_inbound_at,last_preview,unread,whatsapp_contacts(saved_name,profile_name),whatsapp_numbers(provider)")
    .order("last_message_at", { ascending: false })
    .limit(200);
  if (missingTable(error)) return [];
  if (error) throw toError(error);
  return (data ?? []).map((r: any) => ({
    id: r.id,
    contactId: r.contact_id,
    waId: r.wa_id,
    contactName: contactLabel(r.whatsapp_contacts),
    lastMessageAt: r.last_message_at,
    lastInboundAt: r.last_inbound_at,
    lastPreview: r.last_preview,
    unread: Number(r.unread ?? 0),
    provider: r.whatsapp_numbers?.provider === "web" ? "web" : "meta"
  }));
}

/** Los últimos 200 mensajes del chat, en orden. */
export async function listMessages(chatId: string): Promise<WaMessage[]> {
  if (!isSupabaseConfigured) return demoRead().messages[chatId] ?? [];
  const { data, error } = await client()
    .from("whatsapp_messages")
    .select("id,direction,kind,body,media_path,media_mime,status,error,created_at")
    .eq("chat_id", chatId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (missingTable(error)) return [];
  if (error) throw toError(error);
  return (data ?? [])
    .map((r: any) => ({
      id: r.id,
      direction: r.direction,
      kind: r.kind ?? "text",
      body: r.body ?? "",
      mediaPath: r.media_path,
      mediaMime: r.media_mime,
      status: r.status,
      error: r.error,
      createdAt: r.created_at
    }))
    .reverse();
}

/** Link para ver una foto o archivo (vale 1 hora). */
export async function mediaUrl(path: string): Promise<string> {
  if (!isSupabaseConfigured || path.startsWith("data:")) return path;
  const { data, error } = await client().storage.from(MEDIA_BUCKET).createSignedUrl(path, 3600);
  if (error || !data?.signedUrl) throw new Error("No se pudo abrir el archivo");
  return data.signedUrl;
}

export async function markRead(chatId: string): Promise<void> {
  if (!isSupabaseConfigured) {
    const s = demoRead();
    s.chats = s.chats.map((c) => (c.id === chatId ? { ...c, unread: 0 } : c));
    demoWrite(s);
    return;
  }
  const { error } = await client().rpc("whatsapp_mark_read", { p_chat_id: chatId });
  if (error) throw toError(error);
}

/** Si la empresa tiene al menos un chat de WhatsApp. Sin chats no hace falta preguntar por los no leídos. */
export async function hasAnyChat(): Promise<boolean> {
  if (!isSupabaseConfigured) return demoRead().chats.length > 0;
  const { data, error } = await client().from("whatsapp_chats").select("id").limit(1);
  if (missingTable(error)) return false;
  if (error) throw toError(error);
  return (data ?? []).length > 0;
}

/** Total sin leer, para el número del menú. */
export async function unreadTotal(): Promise<number> {
  if (!isSupabaseConfigured) return demoRead().chats.reduce((n, c) => n + c.unread, 0);
  const { data, error } = await client().from("whatsapp_chats").select("unread").gt("unread", 0).limit(500);
  if (missingTable(error)) return 0;
  if (error) throw toError(error);
  return (data ?? []).reduce((n: number, r: any) => n + Number(r.unread ?? 0), 0);
}

/** Manda un mensaje de texto (la Edge Function revisa permiso, local y la ventana de 24 h). */
export async function sendMessage(chatId: string, text: string): Promise<void> {
  if (!isSupabaseConfigured) {
    const s = demoRead();
    const now = new Date().toISOString();
    s.messages[chatId] = [
      ...(s.messages[chatId] ?? []),
      { id: `d${Date.now()}`, direction: "out", kind: "text", body: text, mediaPath: null, mediaMime: null, status: "sent", error: null, createdAt: now }
    ];
    s.chats = s.chats.map((c) => (c.id === chatId ? { ...c, lastMessageAt: now, lastPreview: text.slice(0, 120), unread: 0 } : c));
    demoWrite(s);
    return;
  }
  const { error } = await client().functions.invoke("whatsapp", { body: { action: "send", chat_id: chatId, text } });
  if (error) {
    let message = error.message;
    const context = (error as { context?: Response }).context;
    if (context) {
      try {
        const body = await context.json();
        if (body?.error) message = body.error;
      } catch {
        // queda el mensaje de siempre
      }
    }
    throw new Error(message);
  }
}

// --- WhatsApp por QR (migración 218) ---

/** Estado de los WhatsApp conectados por QR. El QR solo viene para quien puede conectar. */
export async function webStatus(): Promise<WaWebConnection[]> {
  if (!isSupabaseConfigured) return demoRead().web ?? [];
  const { data, error } = await client().rpc("whatsapp_web_status");
  if (error && (error.code === "PGRST202" || error.code === "42883")) return [];
  if (error) throw toError(error);
  return (data ?? []).map((r: any) => ({
    numberId: r.number_id,
    branchId: r.branch_id,
    branchName: r.branch_name,
    active: r.active,
    status: r.status,
    qr: r.qr,
    phone: r.phone,
    error: r.error,
    updatedAt: r.updated_at,
    bridgeSeenAt: r.bridge_seen_at,
    canManage: Boolean(r.can_manage)
  }));
}

/** Pide conectar por QR (o volver a pedirlo). branchId null = lo ven todos los locales. */
export async function webConnect(branchId: string | null): Promise<void> {
  if (!isSupabaseConfigured) {
    // Demo: el QR aparece enseguida y a los 8 segundos queda conectado, como si se hubiera escaneado.
    const s = demoRead();
    const now = new Date().toISOString();
    s.web = [{ numberId: "demo-web", branchId, branchName: null, active: true, status: "qr", qr: "2@DEMO-PATAGONIA-WHATSAPP-QR", phone: null, error: null, updatedAt: now, bridgeSeenAt: now, canManage: true }];
    demoWrite(s);
    setTimeout(() => {
      const later = demoRead();
      later.web = (later.web ?? []).map((w) => ({ ...w, status: "conectado", qr: null, phone: "5491160232677", bridgeSeenAt: new Date().toISOString() }));
      demoWrite(later);
    }, 8000);
    return;
  }
  const { error } = await client().rpc("whatsapp_web_connect", { p_branch_id: branchId });
  if (error) throw toError(error);
}

export async function webDisconnect(numberId: string): Promise<void> {
  if (!isSupabaseConfigured) {
    const s = demoRead();
    s.web = [];
    demoWrite(s);
    return;
  }
  const { error } = await client().rpc("whatsapp_web_disconnect", { p_number_id: numberId });
  if (error) throw toError(error);
}

/** Manda un PDF (la lista de precios, migración 240). Solo con la conexión por QR. */
export async function sendDocument(chatId: string, fileBase64: string, fileName: string): Promise<void> {
  if (!isSupabaseConfigured) {
    const s = demoRead();
    const now = new Date().toISOString();
    s.messages[chatId] = [
      ...(s.messages[chatId] ?? []),
      { id: `d${Date.now()}`, direction: "out", kind: "document", body: fileName, mediaPath: `data:application/pdf;base64,${fileBase64}`, mediaMime: "application/pdf", status: "sent", error: null, createdAt: now }
    ];
    s.chats = s.chats.map((c) => (c.id === chatId ? { ...c, lastMessageAt: now, lastPreview: fileName.replace(/\.pdf$/i, " (PDF)"), unread: 0 } : c));
    demoWrite(s);
    return;
  }
  const { error } = await client().functions.invoke("whatsapp", { body: { action: "send_document", chat_id: chatId, file_base64: fileBase64, file_name: fileName } });
  if (error) {
    let message = error.message;
    const context = (error as { context?: Response }).context;
    if (context) {
      try {
        const body = await context.json();
        if (body?.error) message = body.error;
      } catch {
        // queda el mensaje de siempre
      }
    }
    throw new Error(message);
  }
}

/** La base de contactos: todos los que escribieron a un número que la persona ve. */
export async function listContacts(): Promise<WaContact[]> {
  if (!isSupabaseConfigured) return demoRead().contacts;
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await client()
      .from("whatsapp_contacts")
      .select("id,wa_id,profile_name,saved_name,notes,customer_id,first_message_at,last_message_at,messages_in")
      .order("last_message_at", { ascending: false })
      .order("id")
      .range(from, from + 999);
    if (missingTable(error)) return [];
    if (error) throw toError(error);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return rows.map((r) => ({
    id: r.id,
    waId: r.wa_id,
    profileName: r.profile_name,
    savedName: r.saved_name,
    notes: r.notes,
    customerId: r.customer_id,
    firstMessageAt: r.first_message_at,
    lastMessageAt: r.last_message_at,
    messagesIn: Number(r.messages_in ?? 0)
  }));
}

export async function saveContact(input: { id: string; name: string; notes: string; customerId: string | null }): Promise<void> {
  if (!isSupabaseConfigured) {
    const s = demoRead();
    s.contacts = s.contacts.map((c) =>
      c.id === input.id ? { ...c, savedName: input.name.trim() || null, notes: input.notes.trim() || null, customerId: input.customerId } : c
    );
    demoWrite(s);
    return;
  }
  const { error } = await client().rpc("whatsapp_save_contact", {
    p_contact_id: input.id,
    p_name: input.name,
    p_notes: input.notes,
    p_customer_id: input.customerId
  });
  if (error) throw toError(error);
}
