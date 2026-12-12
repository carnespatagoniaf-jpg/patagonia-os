import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Product } from "@patagonia/domain";
import { useAuth } from "../auth/AuthProvider";
import { useActiveBranch } from "../branches/BranchProvider";
import { isSupabaseConfigured } from "../../lib/supabase";
import { demoProducts } from "../../lib/demo-data";
import { listProductsForBranch } from "../inventory/inventory-service";
import { listProductCategories, type ProductCategory } from "../inventory/product-categories-service";
import { getBranchZone } from "../pricing/price-lists-service";
import { STATUS_LABEL, buildPriceList, formatPhone, listableProducts, messageTime, priceListFileName, priceListSections, splitMessage, windowHoursLeft, windowLabel } from "./whatsapp-logic";
import { blobToBase64, buildPriceListPdf } from "./price-list-pdf";
import { listChats, listMessages, markRead, mediaUrl, sendDocument, sendMessage, type WaChat, type WaMessage } from "./whatsapp-service";
import { WhatsAppConnection } from "./WhatsAppConnection";
import { WhatsAppContacts } from "./WhatsAppContacts";
import { useWhatsAppLive } from "./useWhatsAppLive";
import { can, canAccessPage } from "../auth/permissions";
import { goToPage } from "../../lib/navigate";
import { saveOrderFromChat } from "../orders/order-from-chat";

// WhatsApp en la caja (migración 217, pantalla a pedido 'whatsapp'): los mensajes que le mandan al WhatsApp del local,
// contestarlos y mandar la lista de precios. Desde la 273 la base avisa en tiempo real cuando llega o cambia algo y
// la pantalla vuelve a leer en ese momento; la consulta periódica queda de respaldo (cada 10 s), y si el aviso en
// tiempo real no conecta se sigue consultando cada 2 s como antes.

// Cada 2 s sin tiempo real (antes 6 y 4): el dueño pidió que los mensajes aparezcan más rápido (30/11/2026).
const POLL_FAST_MS = 2000;
const POLL_LIVE_MS = 10000;
const NAME_KEY = "patagonia-whatsapp-lista-nombre";
const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);
const chatTitle = (c: WaChat) => c.contactName || formatPhone(c.waId);

/** Corre `fn` cada `ms` mientras la pestaña está a la vista, y enseguida al volver a ella. Si la consulta anterior
 *  todavía no volvió (internet lenta), se saltea esa vuelta para no apilar consultas. */
function useVisiblePolling(fn: () => Promise<unknown> | void, ms: number, enabled = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    let busy = false;
    const tick = () => {
      if (busy || document.visibilityState !== "visible") return;
      const result = ref.current();
      if (result instanceof Promise) {
        busy = true;
        void result.finally(() => (busy = false));
      }
    };
    const id = window.setInterval(tick, ms);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [ms, enabled]);
}

/** Alto del panel de chats para que entre en la ventana con la caja de respuesta a la vista (en la notebook de la caja
 *  quedaba abajo y había que bajar la página). Lo usa el CSS como --wa-fit, solo en pantallas anchas. */
function useFitToWindow(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const fit = () => {
      const top = el.getBoundingClientRect().top + window.scrollY;
      el.style.setProperty("--wa-fit", `${Math.max(380, Math.round(window.innerHeight - top - 20))}px`);
    };
    fit();
    window.addEventListener("resize", fit);
    // Si cambia lo de arriba (la barra de conexión, un aviso que aparece o se va), cambia dónde empieza el panel.
    const parent = el.parentElement;
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    const watchSiblings = () => {
      resize?.disconnect();
      if (parent) for (const child of Array.from(parent.children)) if (child !== el) resize?.observe(child);
      fit();
    };
    const mutation = parent && typeof MutationObserver !== "undefined" ? new MutationObserver(watchSiblings) : null;
    if (parent) mutation?.observe(parent, { childList: true });
    watchSiblings();
    return () => {
      window.removeEventListener("resize", fit);
      resize?.disconnect();
      mutation?.disconnect();
    };
  }, [ref, active]);
}

export function WhatsApp() {
  const { profile } = useAuth();
  // Pedido nuevo con el nombre y el celular del chat (Pedidos: cajero y encargado).
  const canCreateOrder = canAccessPage(profile, "orders") && can(profile, "orders.manage");
  const { branchId, activeBranch } = useActiveBranch();
  const [chats, setChats] = useState<WaChat[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<WaMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showList, setShowList] = useState(false);
  const [tab, setTab] = useState<"chats" | "contacts">("chats");
  const layoutRef = useRef<HTMLElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  // Si la persona subió a leer mensajes viejos, no la bajamos de golpe cuando llega uno nuevo.
  const stickToBottom = useRef(true);

  const reloadChats = useCallback(async () => {
    try {
      setChats(await listChats());
      setLoaded(true);
    } catch (err) {
      setError(errorText(err, "No se pudieron leer los chats"));
    }
  }, []);

  const reloadMessages = useCallback(async (chatId: string) => {
    try {
      const list = await listMessages(chatId);
      setMessages((prev) => (prev.length === list.length && prev.every((m, i) => m.id === list[i].id && m.status === list[i].status) ? prev : list));
    } catch (err) {
      setError(errorText(err, "No se pudieron leer los mensajes"));
    }
  }, []);

  useEffect(() => {
    void reloadChats();
  }, [reloadChats]);
  // Los avisos llegan de a varios (el mensaje y su chat): se juntan en una sola lectura.
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const pending = useRef<{ timer: number | null; chats: boolean; messages: boolean }>({ timer: null, chats: false, messages: false });
  const live = useWhatsAppLive(profile?.company_id, (change) => {
    const open = selectedRef.current;
    const p = pending.current;
    if (!change || change.table === "whatsapp_chats") p.chats = true;
    if (open && (!change || change.chatId === open)) p.messages = true;
    if (p.timer !== null) return;
    p.timer = window.setTimeout(() => {
      p.timer = null;
      if (p.chats) void reloadChats();
      if (p.messages && selectedRef.current) void reloadMessages(selectedRef.current);
      p.chats = p.messages = false;
    }, 250);
  });
  useEffect(() => () => {
    if (pending.current.timer !== null) window.clearTimeout(pending.current.timer);
  }, []);
  const pollMs = live ? POLL_LIVE_MS : POLL_FAST_MS;
  useVisiblePolling(() => reloadChats(), pollMs);
  useVisiblePolling(() => (selectedId ? reloadMessages(selectedId) : undefined), pollMs, Boolean(selectedId));

  const selected = chats.find((c) => c.id === selectedId) ?? null;

  // Al abrir un chat (o si le entra un mensaje nuevo mientras está abierto) queda leído.
  useEffect(() => {
    if (!selected || selected.unread === 0) return;
    void markRead(selected.id)
      .then(() => setChats((prev) => prev.map((c) => (c.id === selected.id ? { ...c, unread: 0 } : c))))
      .then(() => window.dispatchEvent(new Event("patagonia-whatsapp-read")))
      .catch(() => undefined);
  }, [selected]);

  useEffect(() => {
    if (!selectedId) return;
    setMessages([]);
    setDraft("");
    setShowList(false);
    void reloadMessages(selectedId);
  }, [selectedId, reloadMessages]);

  // Solo se mueve la lista de mensajes, nunca la página (antes scrollIntoView bajaba toda la página y la caja de
  // respuesta quedaba fuera de la vista).
  useEffect(() => {
    const el = messagesRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    stickToBottom.current = true;
    // Al abrir un chat, si la caja de respuesta quedó abajo de la ventana (pantalla chica), la página se acomoda una
    // sola vez para que se vea entera. Después, los mensajes nuevos no mueven la página.
    const el = layoutRef.current;
    if (!selectedId || !el) return;
    const below = el.getBoundingClientRect().bottom - window.innerHeight;
    if (below > 0) window.scrollBy({ top: below + 12, behavior: "smooth" });
  }, [selectedId]);

  // Las fotos y videos terminan de cargar después y estiran la lista: si estaba abajo de todo, sigue abajo.
  useEffect(() => {
    const el = messagesRef.current;
    if (!el) return;
    const onLoad = () => {
      if (stickToBottom.current) el.scrollTop = el.scrollHeight;
    };
    el.addEventListener("load", onLoad, true);
    el.addEventListener("loadedmetadata", onLoad, true);
    return () => {
      el.removeEventListener("load", onLoad, true);
      el.removeEventListener("loadedmetadata", onLoad, true);
    };
  }, [selectedId]);

  useFitToWindow(layoutRef, tab === "chats");

  const visibleChats = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return chats;
    return chats.filter((c) => chatTitle(c).toLowerCase().includes(q) || c.waId.includes(q.replace(/\D/g, "") || "~"));
  }, [chats, search]);

  // Conectado por QR (migración 218): no existe la regla de 24 h de Meta.
  const windowOpen = selected ? selected.provider === "web" || windowHoursLeft(selected.lastInboundAt) !== null : false;
  const parts = useMemo(() => splitMessage(draft), [draft]);

  async function send() {
    if (!selected) return;
    const text = draft.trim();
    if (!text) {
      setError("Escribí un mensaje primero");
      return;
    }
    setSending(true);
    setError(null);
    try {
      for (const part of splitMessage(text)) await sendMessage(selected.id, part);
      setDraft("");
      setShowList(false);
    } catch (err) {
      setError(errorText(err, "No se pudo mandar"));
    } finally {
      setSending(false);
      void reloadMessages(selected.id);
      void reloadChats();
    }
  }

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">VENTAS</p>
          <h1>WhatsApp</h1>
          <p className="muted">Los mensajes que le mandan al WhatsApp del local. Contestá desde acá o mandá la lista de precios.</p>
          <div className="ws-seg">
            <button className={tab === "chats" ? "active" : ""} onClick={() => setTab("chats")}>Chats</button>
            <button className={tab === "contacts" ? "active" : ""} onClick={() => setTab("contacts")}>Contactos</button>
          </div>
        </div>
      </header>

      {error && <div className="message warning">{error}</div>}

      {tab === "contacts" && (
        <WhatsAppContacts
          onOpenChat={(contactId) => {
            const chat = chats.find((c) => c.contactId === contactId);
            if (chat) setSelectedId(chat.id);
            setTab("chats");
            void reloadChats();
          }}
        />
      )}

      {tab === "chats" && <WhatsAppConnection onConnected={() => void reloadChats()} />}

      {tab === "chats" && (
      <section className="panel wa-layout" ref={layoutRef}>
        <aside className="wa-chats">
          <input placeholder="Buscar por nombre o teléfono" value={search} onChange={(e) => setSearch(e.target.value)} />
          {loaded && chats.length === 0 && (
            <p className="muted wa-empty">
              Todavía no llegó ningún mensaje. Cuando un cliente le escriba al WhatsApp del local, aparece acá.
            </p>
          )}
          <ul>
            {visibleChats.map((c) => (
              <li key={c.id}>
                <button className={`wa-chat${c.id === selectedId ? " active" : ""}`} onClick={() => setSelectedId(c.id)}>
                  <span className="wa-chat-top">
                    <strong>{chatTitle(c)}</strong>
                    <span className="wa-time">{messageTime(c.lastMessageAt)}</span>
                  </span>
                  <span className="wa-chat-bottom">
                    <span className="wa-preview">{c.lastPreview}</span>
                    {c.unread > 0 && <span className="nav-count">{c.unread}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <div className="wa-conversation">
          {!selected ? (
            <p className="muted wa-empty">Elegí un chat de la izquierda.</p>
          ) : (
            <>
              <div className="wa-head">
                <div>
                  <strong>{chatTitle(selected)}</strong>
                  <span className="cell-sub">{formatPhone(selected.waId)}</span>
                </div>
                {selected.provider !== "web" && <span className={`badge ${windowOpen ? "ok" : "warn"}`}>{windowLabel(selected.lastInboundAt)}</span>}
                {canCreateOrder && (
                  <button
                    className="secondary"
                    style={{ marginLeft: "auto" }}
                    onClick={() => {
                      try {
                        saveOrderFromChat({ name: selected.contactName ?? "", phone: formatPhone(selected.waId) });
                      } catch {
                        return;
                      }
                      goToPage("orders");
                    }}
                  >
                    Crear pedido
                  </button>
                )}
              </div>

              <div
                className="wa-messages"
                ref={messagesRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
                }}
              >
                {messages.map((m) => (
                  <div key={m.id} className={`wa-bubble ${m.direction}${m.status === "failed" ? " failed" : ""}`}>
                    {m.kind !== "text" && m.kind !== "button" && m.kind !== "interactive" && m.kind !== "location" && m.kind !== "reaction" && m.kind !== "contacts" && (
                      <MessageMedia message={m} />
                    )}
                    {m.body && <div className="wa-body">{m.body}</div>}
                    <div className="wa-meta">
                      {messageTime(m.createdAt)}
                      {m.direction === "out" && STATUS_LABEL[m.status] ? ` · ${STATUS_LABEL[m.status]}` : ""}
                    </div>
                    {m.status === "failed" && m.error && <div className="wa-error">{m.error}</div>}
                  </div>
                ))}
              </div>

              {showList && (
                <PriceListBuilder
                  branchId={branchId}
                  branchName={activeBranch?.name ?? null}
                  companyId={profile?.company_id ?? ""}
                  chatId={selected.id}
                  canSendPdf={selected.provider === "web"}
                  onSent={() => {
                    setShowList(false);
                    void reloadMessages(selected.id);
                    void reloadChats();
                  }}
                  onUse={(text) => {
                    setDraft(text);
                    setShowList(false);
                  }}
                  onClose={() => setShowList(false)}
                />
              )}

              {windowOpen ? (
                <div className="wa-compose">
                  <textarea
                    rows={draft.includes("\n") ? 6 : 2}
                    placeholder="Escribí una respuesta"
                    value={draft}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      setError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !draft.includes("\n")) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                  />
                  <div className="row-actions">
                    {!showList && (
                      <button className="secondary" onClick={() => setShowList(true)}>
                        Lista de precios
                      </button>
                    )}
                    <button onClick={() => void send()} disabled={sending}>
                      {sending ? "Mandando…" : parts.length > 1 ? `Mandar (${parts.length} mensajes)` : "Mandar"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="message warning wa-closed">
                  Pasaron más de 24 horas desde el último mensaje de este cliente. WhatsApp no deja escribirle primero: cuando te
                  vuelva a escribir, le contestás desde acá.
                </div>
              )}
            </>
          )}
        </div>
      </section>
      )}
    </>
  );
}

const MEDIA_LABEL: Record<string, string> = { image: "una foto", sticker: "un sticker", video: "un video", audio: "un audio", voice: "un audio", document: "un archivo" };

/** Foto, sticker, audio, video o archivo del mensaje. Mientras se baja de WhatsApp (o si no se pudo), lo avisa. */
function MessageMedia({ message }: { message: WaMessage }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!message.mediaPath) return;
    let cancelled = false;
    mediaUrl(message.mediaPath)
      .then((u) => !cancelled && setUrl(u))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [message.mediaPath]);

  const label = MEDIA_LABEL[message.kind] ?? "un archivo";
  if (!message.mediaPath || failed) {
    const recent = Date.now() - new Date(message.createdAt).getTime() < 2 * 60_000;
    return <div className="wa-media-missing">{recent && !failed ? `Bajando ${label}…` : `Mandó ${label} (no se pudo traer: miralo en el celular)`}</div>;
  }
  if (!url) return <div className="wa-media-missing">Cargando {label}…</div>;
  if (message.kind === "image" || message.kind === "sticker") {
    return (
      <a href={url} target="_blank" rel="noreferrer">
        <img className={message.kind === "sticker" ? "wa-sticker" : "wa-photo"} src={url} alt={`Foto que mandó el cliente`} />
      </a>
    );
  }
  if (message.kind === "audio" || message.kind === "voice") return <audio controls src={url} className="wa-audio" />;
  if (message.kind === "video") return <video controls src={url} className="wa-photo" />;
  return (
    <a href={url} target="_blank" rel="noreferrer">
      {message.mediaMime === "application/pdf" ? "Abrir PDF" : `Abrir ${label}`}
    </a>
  );
}

// Lista de precios en PDF (diseño "blanca con tu marca", elegido por el dueño el 30/11/2026). Como texto queda de
// respaldo (y para la conexión de Meta, que todavía no manda archivos).
function PriceListBuilder({ branchId, branchName, companyId, chatId, canSendPdf, onSent, onUse, onClose }: {
  branchId: string | null;
  branchName: string | null;
  companyId: string;
  chatId: string;
  canSendPdf: boolean;
  onSent(): void;
  onUse(text: string): void;
  onClose(): void;
}) {
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [zone, setZone] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [name, setName] = useState(() => localStorage.getItem(`${NAME_KEY}-${companyId}`) ?? "");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"ver" | "mandar" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        if (!isSupabaseConfigured) {
          setProducts(demoProducts);
          return;
        }
        if (!branchId) return;
        const [p, c, z] = await Promise.all([listProductsForBranch(branchId), listProductCategories(), getBranchZone(branchId).catch(() => null)]);
        if (cancelled) return;
        setProducts(p);
        setCategories(c);
        setZone(z);
      } catch (err) {
        if (!cancelled) setError(errorText(err, "No se pudieron leer los productos"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [branchId]);

  const available = useMemo(() => {
    const listable = listableProducts(products);
    const known = new Set(categories.map((c) => c.id));
    const used = new Set(listable.map((p) => (p.categoryId && known.has(p.categoryId) ? p.categoryId : "")));
    const list = categories.filter((c) => used.has(c.id)).map((c) => ({ id: c.id, name: c.name, count: listable.filter((p) => p.categoryId === c.id).length }));
    if (used.has("")) list.push({ id: "", name: "Sin categoría", count: listable.filter((p) => !p.categoryId || !known.has(p.categoryId)).length });
    return list;
  }, [products, categories]);

  const dateLabel = new Date().toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", year: "numeric" });
  const text = useMemo(
    () => buildPriceList(products, categories, { businessName: name.trim() || "nuestro local", dateLabel, categoryIds: chosen, listId: zone }),
    [products, categories, name, dateLabel, chosen, zone]
  );
  const total = available.filter((c) => !chosen || chosen.has(c.id)).reduce((n, c) => n + c.count, 0);
  const businessName = name.trim() || "Lista de precios";

  async function makePdf() {
    return buildPriceListPdf({ businessName, dateLabel, branchName, sections: priceListSections(products, categories, { categoryIds: chosen, listId: zone }) });
  }

  async function viewPdf() {
    setBusy("ver");
    setError(null);
    try {
      const url = URL.createObjectURL(await makePdf());
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setError(errorText(err, "No se pudo armar el PDF"));
    } finally {
      setBusy(null);
    }
  }

  async function sendPdf() {
    setBusy("mandar");
    setError(null);
    try {
      await sendDocument(chatId, await blobToBase64(await makePdf()), priceListFileName(name, dateLabel));
      onSent();
    } catch (err) {
      setError(errorText(err, "No se pudo mandar el PDF"));
    } finally {
      setBusy(null);
    }
  }

  function toggle(id: string) {
    const next = new Set(chosen ?? available.map((c) => c.id));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChosen(next.size === available.length ? null : next);
  }

  return (
    <div className="wa-pricelist form-box">
      <div className="row-actions" style={{ justifyContent: "space-between" }}>
        <strong>Lista de precios</strong>
        <button className="secondary" onClick={onClose}>Cerrar</button>
      </div>
      {error && <div className="message warning">{error}</div>}
      {loading && isSupabaseConfigured ? (
        <p className="muted">Cargando productos…</p>
      ) : (
        <>
          <label>
            Nombre del negocio (va arriba en el PDF)
            <input
              placeholder="Carnes Patagonia"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                localStorage.setItem(`${NAME_KEY}-${companyId}`, e.target.value);
              }}
            />
          </label>
          {available.length > 1 && (
            <div className="wa-cats">
              {available.map((c) => (
                <label key={c.id || "sin"} className="wa-cat">
                  <input type="checkbox" checked={!chosen || chosen.has(c.id)} onChange={() => toggle(c.id)} />
                  {c.name} ({c.count})
                </label>
              ))}
            </div>
          )}
          <p className="muted" style={{ margin: 0 }}>
            {total} productos con los precios de hoy{zone ? " de este local" : ""}{branchName ? ` (${branchName})` : ""}. Sale como un PDF con tu nombre arriba
            y una franja por categoría.
          </p>
          <div className="form-actions">
            <button className="link-button" onClick={() => onUse(text)} disabled={total === 0}>Mandar como texto</button>
            <button className="secondary" onClick={() => void viewPdf()} disabled={total === 0 || busy !== null}>
              {busy === "ver" ? "Armando…" : "Ver PDF"}
            </button>
            {canSendPdf && (
              <button onClick={() => void sendPdf()} disabled={total === 0 || busy !== null}>
                {busy === "mandar" ? "Mandando…" : "Mandar PDF"}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
