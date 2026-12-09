// Lógica pura de la pantalla WhatsApp (migración 217). Sin imports de Supabase, así se prueba.
import type { Product } from "@patagonia/domain";
import { productPrice } from "../pricing/price-lists";

/** Meta acepta hasta 4096 letras por mensaje; se deja margen. */
export const MAX_MESSAGE = 4000;

const money = (n: number) =>
  new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 0, maximumFractionDigits: 2 })
    .format(n)
    .replace(/ /g, " ");

const UNIT_LABEL: Record<Product["unit"], string> = { kg: "el kg", unit: "c/u", box: "la caja" };

export interface PriceListCategory {
  id: string;
  name: string;
  sortOrder: number;
}

export interface PriceListOptions {
  businessName: string;
  /** Fecha que se muestra arriba, "29/11/2026". */
  dateLabel: string;
  /** Categorías elegidas; null = todas. "" = productos sin categoría. */
  categoryIds: Set<string> | null;
  /** Lista de precios del local (zona, migración 192), la misma que cobra Mostrador. */
  listId: string | null;
}

/** Productos que entran en la lista: activos (sin el dato = activo) y con precio. */
export function listableProducts(products: Product[]): Product[] {
  return products.filter((p) => p.active !== false && p.priceRetail > 0);
}

export interface PriceListSection {
  /** null = una sola sección sin categorías (no se muestra el título). */
  title: string | null;
  items: { name: string; price: number; unit: Product["unit"]; priceText: string; unitText: string }[];
}

/**
 * La lista de precios en secciones: una por categoría (en el orden de Stock, "Otros" al final), los productos por
 * nombre, al precio del local. La usan el texto de WhatsApp y el PDF. Sin costos ni stock.
 */
export function priceListSections(products: Product[], categories: PriceListCategory[], opts: Pick<PriceListOptions, "categoryIds" | "listId">): PriceListSection[] {
  const order = new Map(categories.map((c, i) => [c.id, { name: c.name, pos: c.sortOrder ?? i }]));
  const groups = new Map<string, Product[]>();
  for (const p of listableProducts(products)) {
    const key = p.categoryId && order.has(p.categoryId) ? p.categoryId : "";
    if (opts.categoryIds && !opts.categoryIds.has(key)) continue;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }
  const keys = [...groups.keys()].sort((a, b) => {
    if (a === "") return 1;
    if (b === "") return -1;
    return (order.get(a)!.pos - order.get(b)!.pos) || order.get(a)!.name.localeCompare(order.get(b)!.name, "es");
  });
  return keys.map((key) => ({
    title: keys.length > 1 || key !== "" ? (key === "" ? "Otros" : order.get(key)!.name) : null,
    items: groups
      .get(key)!
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, "es"))
      .map((p) => {
        const price = productPrice(p, opts.listId);
        return { name: p.name, price, unit: p.unit, priceText: money(price), unitText: UNIT_LABEL[p.unit] ?? "" };
      })
  }));
}

/** La lista de precios como texto de WhatsApp: título en negrita, un bloque por categoría. */
export function buildPriceList(products: Product[], categories: PriceListCategory[], opts: PriceListOptions): string {
  const lines: string[] = [`*Lista de precios · ${opts.businessName}*`, `_Precios del ${opts.dateLabel}_`];
  for (const section of priceListSections(products, categories, opts)) {
    lines.push("");
    if (section.title) lines.push(`*${section.title}*`);
    for (const it of section.items) lines.push(`${it.name}: ${it.priceText} ${it.unitText}`.trimEnd());
  }
  return lines.join("\n");
}

/** Nombre del PDF: "Lista de precios - Carnes Patagonia - 30-11-2026.pdf" (sin nombre: "Lista de precios - 30-11-2026.pdf"). */
export function priceListFileName(businessName: string, dateLabel: string): string {
  const safe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  return `${["Lista de precios", safe(businessName), safe(dateLabel.replace(/\//g, "-"))].filter(Boolean).join(" - ")}.pdf`;
}

/**
 * Parte un texto largo en mensajes de hasta `max` letras, siempre en un salto de línea (y si una línea sola es más
 * larga, la corta). Así una lista de 300 productos sale en varios mensajes seguidos.
 */
export function splitMessage(text: string, max = MAX_MESSAGE): string[] {
  const out: string[] = [];
  let current = "";
  for (const raw of text.split("\n")) {
    let line = raw;
    while (line.length > max) {
      if (current) {
        out.push(current);
        current = "";
      }
      out.push(line.slice(0, max));
      line = line.slice(max);
    }
    const next = current ? `${current}\n${line}` : line;
    if (next.length > max) {
      out.push(current);
      current = line;
    } else {
      current = next;
    }
  }
  if (current.trim()) out.push(current);
  return out.map((m) => m.replace(/^\n+|\n+$/g, "")).filter((m) => m.trim() !== "");
}

/** Horas que quedan para contestar sin plantilla (regla de las 24 h de Meta). null = ventana cerrada. */
export function windowHoursLeft(lastInboundAt: string | null, now: Date = new Date()): number | null {
  if (!lastInboundAt) return null;
  const left = 24 - (now.getTime() - new Date(lastInboundAt).getTime()) / 3_600_000;
  return left > 0 ? left : null;
}

export function windowLabel(lastInboundAt: string | null, now: Date = new Date()): string {
  const left = windowHoursLeft(lastInboundAt, now);
  if (left === null) return "Pasaron más de 24 h desde su último mensaje";
  if (left < 1) return `Quedan ${Math.max(1, Math.floor(left * 60))} min para contestar`;
  return `Quedan ${Math.floor(left)} h para contestar`;
}

/** "5491155551234" → "+54 9 11 5555-1234"; otro celular argentino → "+54 9 2994441111" partido al final; otros, +. */
export function formatPhone(waId: string): string {
  const d = waId.replace(/\D/g, "");
  if (/^54911\d{8}$/.test(d)) return `+54 9 11 ${d.slice(5, 9)}-${d.slice(9)}`;
  if (/^549\d{10}$/.test(d)) return `+54 9 ${d.slice(3, 9)}-${d.slice(9)}`;
  return d ? `+${d}` : waId;
}

/** Hora del mensaje: "10:42" si es de hoy, "28/11 10:42" si no. */
export function messageTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const hm = d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? hm : `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")} ${hm}`;
}

export const STATUS_LABEL: Record<string, string> = {
  queued: "Enviando…",
  sent: "Enviado",
  delivered: "Entregado",
  read: "Leído",
  failed: "No salió",
  received: ""
};

/** Contacto de la base: lo mínimo para mostrarlo y bajarlo. */
export interface ContactLike {
  waId: string;
  profileName: string | null;
  savedName: string | null;
  notes?: string | null;
}

/** Nombre para mostrar: el que le puso el local, el de su WhatsApp, o el teléfono. */
export function contactName(c: ContactLike): string {
  return c.savedName?.trim() || c.profileName?.trim() || formatPhone(c.waId);
}

const vcfEscape = (s: string) => s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/([,;])/g, "\\$1");

/** Archivo .vcf (vCard 3.0) para importar los contactos en el celular o en Google Contactos. */
export function contactsVcf(contacts: ContactLike[]): string {
  return contacts
    .map((c) => {
      const lines = ["BEGIN:VCARD", "VERSION:3.0", `FN:${vcfEscape(contactName(c))}`, `TEL;TYPE=CELL:+${c.waId.replace(/\D/g, "")}`];
      if (c.notes?.trim()) lines.push(`NOTE:${vcfEscape(c.notes.trim())}`);
      lines.push("END:VCARD");
      return lines.join("\r\n");
    })
    .join("\r\n");
}

/** Busca por nombre (el guardado o el de WhatsApp), notas o número. */
export function matchesContact(c: ContactLike, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const digits = q.replace(/\D/g, "");
  return [c.savedName, c.profileName, c.notes].some((s) => s?.toLowerCase().includes(q)) || (digits.length >= 3 && c.waId.includes(digits));
}

/** Contador de no leídos del menú: cada cuánto se vuelve a preguntar.
 *  - Empresa sin ningún chat (la mayoría de las que tienen la pantalla pero no conectaron WhatsApp): solo se fija
 *    cada 10 minutos si ya tiene alguno, sin tiempo real.
 *  - Con tiempo real conectado: los avisos traen los cambios; se pregunta cada 5 minutos solo por las dudas.
 *  - Sin tiempo real: cada 30 segundos (antes 5: con 20 cajas abiertas eran ~4 pedidos por segundo para un número). */
export const UNREAD_NO_CHATS_MS = 10 * 60_000;
export const UNREAD_LIVE_MS = 5 * 60_000;
export const UNREAD_POLL_MS = 30_000;
/** Varios mensajes seguidos (un audio + texto, una ráfaga) se juntan en una sola consulta. */
export const UNREAD_CHANGE_DEBOUNCE_MS = 1500;

export function unreadPollMs(hasChats: boolean, live: boolean): number {
  if (!hasChats) return UNREAD_NO_CHATS_MS;
  return live ? UNREAD_LIVE_MS : UNREAD_POLL_MS;
}
