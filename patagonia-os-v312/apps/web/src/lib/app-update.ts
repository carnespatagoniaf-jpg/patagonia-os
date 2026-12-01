import { useEffect } from "react";

const CHECK_EVERY_MS = 5 * 60_000;
const PAGE_AFTER_UPDATE_KEY = "patagonia-page-after-update";

/**
 * Actualización silenciosa (01/12/2026). Antes había un cartel "Hay una versión nueva… tocá Actualizar"
 * (auditoría 29/10: una PC con la pestaña abierta desde días antes daba errores), pero con varias publicaciones
 * por día salía todo el tiempo y no se podía cerrar. Ahora no se muestra nada: cada 5 minutos (y al volver a la
 * pestaña) se mira /version.json, y si hay otra versión la web se recarga sola la próxima vez que la persona
 * cambia de pantalla desde el menú. Nunca en medio de una pantalla: en Mostrador puede haber una venta a medio cargar.
 */
let updatePending = false;

export function isUpdatePending(): boolean {
  return updatePending && navigator.onLine;
}

/** Recarga la web abriendo directamente la pantalla a la que la persona quería ir. */
export function reloadIntoPage(page: string): void {
  try {
    sessionStorage.setItem(PAGE_AFTER_UPDATE_KEY, page);
  } catch {
    // Sin sessionStorage: se recarga igual y abre la pantalla de inicio.
  }
  window.location.reload();
}

/** La pantalla guardada por reloadIntoPage, una sola vez. */
export function takePageAfterUpdate(): string | null {
  try {
    const page = sessionStorage.getItem(PAGE_AFTER_UPDATE_KEY);
    if (page) sessionStorage.removeItem(PAGE_AFTER_UPDATE_KEY);
    return page;
  } catch {
    return null;
  }
}

export function useUpdateCheck(): void {
  useEffect(() => {
    const current = typeof __APP_BUILD__ === "string" ? __APP_BUILD__ : null;
    if (!current || import.meta.env.DEV) return;
    let cancelled = false;
    async function check() {
      if (!navigator.onLine || updatePending) return;
      try {
        const res = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { build?: string };
        if (!cancelled && data.build && data.build !== current) updatePending = true;
      } catch {
        // Sin conexión o sin version.json: se sigue con la versión que está abierta.
      }
    }
    const timer = window.setInterval(() => void check(), CHECK_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    void check();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
}
