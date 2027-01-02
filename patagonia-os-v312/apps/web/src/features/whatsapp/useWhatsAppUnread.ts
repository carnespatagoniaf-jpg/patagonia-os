import { useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { hasAnyChat, unreadTotal } from "./whatsapp-service";
import { UNREAD_CHANGE_DEBOUNCE_MS, unreadPollMs } from "./whatsapp-logic";
import { useWhatsAppLive } from "./useWhatsAppLive";

/** Mensajes de WhatsApp sin leer (migración 217), para el número del menú, con la pestaña a la vista.
 *
 *  Lo tiene cada caja de cada empresa con la pantalla WhatsApp, aunque nunca lo haya conectado. Para no cargar el
 *  servidor (09/12/2026: era uno de los pedidos más repetidos), primero se fija si la empresa tiene algún chat: si no
 *  tiene, no se conecta al tiempo real y solo vuelve a fijarse cada 10 minutos. Con chats, el tiempo real (migración
 *  273) avisa los cambios —juntados de a ráfagas— y la consulta de respaldo es lenta (ver unreadPollMs). */
export function useWhatsAppUnread(enabled: boolean): number {
  const { profile } = useAuth();
  const [count, setCount] = useState(0);
  const [hasChats, setHasChats] = useState(false);
  const [tick, setTick] = useState(0);
  const debounce = useRef<number | undefined>(undefined);
  const live = useWhatsAppLive(profile?.company_id, (change) => {
    if (change && change.table !== "whatsapp_chats") return;
    window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(() => setTick((n) => n + 1), change ? UNREAD_CHANGE_DEBOUNCE_MS : 0);
  }, enabled && hasChats);

  useEffect(() => () => window.clearTimeout(debounce.current), []);

  useEffect(() => {
    if (!enabled) {
      setCount(0);
      setHasChats(false);
      return;
    }
    let cancelled = false;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      if (!hasChats) {
        void hasAnyChat()
          .then((yes) => !cancelled && yes && setHasChats(true))
          .catch(() => undefined);
        return;
      }
      void unreadTotal()
        .then((n) => !cancelled && setCount(n))
        .catch(() => undefined);
    };
    load();
    const id = window.setInterval(load, unreadPollMs(hasChats, live));
    document.addEventListener("visibilitychange", load);
    window.addEventListener("patagonia-whatsapp-read", load);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("patagonia-whatsapp-read", load);
    };
  }, [enabled, hasChats, live, tick]);
  return count;
}
