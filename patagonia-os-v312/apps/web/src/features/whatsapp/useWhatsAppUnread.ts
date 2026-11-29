import { useEffect, useState } from "react";
import { unreadTotal } from "./whatsapp-service";

const EVERY_MS = 20000;

/** Mensajes de WhatsApp sin leer (migración 217), para el número del menú. Cada 20 s con la pestaña a la vista. */
export function useWhatsAppUnread(enabled: boolean): number {
  const [count, setCount] = useState(0);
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
    const id = window.setInterval(load, EVERY_MS);
    document.addEventListener("visibilitychange", load);
    window.addEventListener("patagonia-whatsapp-read", load);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("patagonia-whatsapp-read", load);
    };
  }, [enabled]);
  return count;
}
