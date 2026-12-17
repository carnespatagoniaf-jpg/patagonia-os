import { useEffect, useRef, useState } from "react";
import { supabase } from "../../lib/supabase";

export type WhatsAppChange = { table: "whatsapp_chats" | "whatsapp_messages"; chatId: string | null };

let channelSeq = 0;

/** Avisos en tiempo real de WhatsApp (migración 273): llama a `onChange` cada vez que cambia un chat o un mensaje de la
 *  empresa, y una vez al conectarse (por si algo llegó mientras estaba desconectado). Devuelve si está conectado:
 *  mientras no lo esté, las pantallas siguen consultando seguido como antes. */
export function useWhatsAppLive(companyId: string | null | undefined, onChange: (change: WhatsAppChange | null) => void, enabled = true): boolean {
  const ref = useRef(onChange);
  ref.current = onChange;
  const [live, setLive] = useState(false);
  useEffect(() => {
    setLive(false);
    if (!enabled || !supabase || !companyId) return;
    const client = supabase;
    const filter = `company_id=eq.${companyId}`;
    const pick = (row: unknown, key: string) => {
      const value = row && typeof row === "object" ? (row as Record<string, unknown>)[key] : null;
      return typeof value === "string" ? value : null;
    };
    const channel = client
      .channel(`whatsapp-${companyId}-${++channelSeq}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "whatsapp_chats", filter }, (p) =>
        ref.current({ table: "whatsapp_chats", chatId: pick(p.new, "id") ?? pick(p.old, "id") })
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "whatsapp_messages", filter }, (p) =>
        ref.current({ table: "whatsapp_messages", chatId: pick(p.new, "chat_id") ?? pick(p.old, "chat_id") })
      )
      .subscribe((status) => {
        const ok = status === "SUBSCRIBED";
        setLive(ok);
        if (ok) ref.current(null);
      });
    return () => {
      setLive(false);
      void client.removeChannel(channel);
    };
  }, [companyId, enabled]);
  return live;
}
