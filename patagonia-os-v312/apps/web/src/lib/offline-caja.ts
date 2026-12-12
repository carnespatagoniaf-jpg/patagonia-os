// Caja sin internet (Supermercado, etapa 5a). Se prende por PC ("Esta PC trabaja sin internet"): la app queda
// instalada (service worker, public/sw.js) y lo que la caja necesita para arrancar (perfil, sucursales, productos,
// rubros, cuentas, turno abierto) se guarda en esta PC cada vez que se lee bien. Si después no hay internet — aunque se
// recargue la página o se reinicie la PC — se usa lo guardado y la caja sigue vendiendo; las ventas esperan en la cola
// de siempre (features/sale/offline-queue.ts) y suben solas al volver la conexión.
// Apagado (lo normal, y siempre en las carnicerías): todo sigue como antes.

const FLAG_KEY = "patagonia-offline-caja";
const DB_NAME = "patagonia-offline";
const STORE = "snapshots";

export function isOfflineCaja(): boolean {
  try {
    return localStorage.getItem(FLAG_KEY) === "1";
  } catch {
    return false;
  }
}

/** ¿El error es de red (sin internet, servidor inalcanzable) y no una respuesta del servidor? */
export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const msg = String((err as { message?: string } | null)?.message ?? err ?? "");
  return /failed to fetch|networkerror|load failed|network request failed|fetch failed|err_internet_disconnected/i.test(msg);
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

export interface Snapshot<T> {
  savedAt: string;
  value: T;
}

export async function saveSnapshot<T>(key: string, value: T): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put({ savedAt: new Date().toISOString(), value } satisfies Snapshot<T>, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

export async function readSnapshot<T>(key: string): Promise<Snapshot<T> | null> {
  const db = await openDb();
  if (!db) return null;
  const out = await new Promise<Snapshot<T> | null>((resolve) => {
    const req = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as Snapshot<T> | undefined) ?? null);
    req.onerror = () => resolve(null);
  });
  db.close();
  return out;
}

export async function clearSnapshots(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

/**
 * Lee con `fetcher`; con la caja sin internet prendida, guarda lo leído y, si no hay red, devuelve lo último guardado.
 * Apagada, es exactamente `fetcher()`.
 */
export async function withOfflineCache<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  if (!isOfflineCaja()) return fetcher();
  try {
    const value = await fetcher();
    void saveSnapshot(key, value);
    return value;
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    const snap = await readSnapshot<T>(key);
    if (snap) return snap.value;
    throw err;
  }
}

/** Prende o apaga la caja sin internet en esta PC (registra o saca el service worker). */
export async function setOfflineCaja(on: boolean): Promise<void> {
  try {
    if (on) localStorage.setItem(FLAG_KEY, "1");
    else localStorage.removeItem(FLAG_KEY);
  } catch {
    // sin almacenamiento no se puede prender
  }
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  if (on) {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } else {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.unregister()));
    await clearSnapshots();
    if ("caches" in window) for (const k of await caches.keys()) if (k.startsWith("patagonia-")) await caches.delete(k);
  }
}

/** Al abrir la app: si la PC tiene la caja sin internet prendida, asegura el service worker. */
export function registerOfflineCajaIfEnabled(): void {
  if (!isOfflineCaja() || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined));
}

/** ¿El service worker ya controla esta página (la app abre sin internet)? */
export function offlineShellReady(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator && Boolean(navigator.serviceWorker.controller);
}
