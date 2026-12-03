import { useEffect, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { unreadTotal } from "./whatsapp-service";
import { useWhatsAppLive } from "./useWhatsAppLive";

// Sin tiempo real, cada 5 s; con tiempo real (migración 273) se lee al cambiar un chat y cada 30 s de respaldo.
const POLL_FAST_MS = 5000;
const POLL_LIVE_MS = 30000;

/** Mensajes de WhatsApp sin leer (migración 217), para el número del menú, con la pestaña a la vista. */
export function useWhatsAppUnread(enabled: boolean): number {
  const { profile } = useAuth();
  const [count, setCount] = useState(0);
  const [tick, setTick] = useState(0);
  const live = useWhatsAppLive(profile?.company_id, (change) => {
    if (!change || change.table === "whatsapp_chats") setTick((n) => n + 1);
  }, enabled);
  useEffect(() => {
    if (!enabled) {
      setCount(0);
      return;
    }
    let cancelled = false;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      void unreadTotal()
        .then((n) => !cancelled && setCount(n))
        .catch(() => undefined);
    };
    load();
    const id = window.setInterval(load, live ? POLL_LIVE_MS : POLL_FAST_MS);
    document.addEventListener("visibilitychange", load);
    window.addEventListener("patagonia-whatsapp-read", load);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("patagonia-whatsapp-read", load);
    };
  }, [enabled, live, tick]);
  return count;
}
