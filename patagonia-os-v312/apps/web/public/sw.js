// Patagonia OS: caja sin internet (Supermercado, etapa 5a). Solo se registra en las PC que lo prendieron
// (src/lib/offline-caja.ts). Guarda la app (no los datos: esos van en IndexedDB) para que abra sin conexión:
//   * páginas (navegación): primero la red; sin red, la última copia de la app.
//   * /assets/* (con hash en el nombre, no cambian nunca): primero lo guardado.
//   * el resto de los archivos propios (íconos, manifest): lo guardado y se actualiza por detrás.
// Nunca guarda pedidos a otros dominios (Supabase, ARCA, Sentry): esos van siempre a la red.
// Cambia en cada publicación (vite.config.ts reemplaza __SW_BUILD__ por la fecha del build): así el navegador
// instala el sw nuevo y "activate" borra las copias viejas (/assets/* de versiones anteriores). Auditoría 02/12, A-01.
const VERSION = "patagonia-shell-__SW_BUILD__";
const SHELL = "/";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll([SHELL, "/manifest.webmanifest"]).catch(() => undefined)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("patagonia-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // version.json se consulta cada 5 min con ?t=... y sw.js lo maneja el navegador: nunca se guardan
  // (antes cada consulta dejaba una copia nueva que no se borraba nunca).
  if (url.pathname === "/version.json" || url.pathname === "/sw.js") return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(SHELL, copy));
          }
          return res;
        })
        .catch(() => caches.match(SHELL).then((r) => r || Response.error()))
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(VERSION).then((c) => c.put(req, copy));
            }
            return res;
          })
      )
    );
    return;
  }

  // Con parámetros (?algo=...) no se guarda: cada combinación sería una copia distinta para siempre.
  if (url.search) return;

  event.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => hit || Response.error());
      return hit || net;
    })
  );
});
