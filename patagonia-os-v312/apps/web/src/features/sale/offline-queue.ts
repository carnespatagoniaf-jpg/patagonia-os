import type { CreatePosSaleInput } from "./sale-service";

/**
 * Ventas de Mostrador que no se pudieron mandar al servidor por falta de
 * conexión -- quedan guardadas acá (IndexedDB, compartido entre pestañas) tal cual
 * se hubieran mandado, y se reintentan solas apenas vuelve internet. Nunca
 * se descartan solas: si al reintentar el servidor las rechaza por un
 * motivo real (no de red), quedan marcadas como error para que alguien las
 * revise a mano en vez de perderse en silencio.
 */
export interface PendingSale {
  localId: string;
  createdAt: string;
  input: CreatePosSaleInput;
  /** input.fiscalIntent es opcional: las ventas anteriores a la migración no lo tienen. */
  status: "pending" | "error";
  errorMessage?: string;
  /** Empresa del usuario que la cobró -- si en esta PC después entra
   * alguien de otra empresa, la venta no se le manda con esa sesión. Las
   * guardadas antes de este campo no lo tienen. */
  companyId?: string;
  /** Total cobrado, para mostrarlo en el aviso (las viejas no lo tienen). */
  total?: number;
  /** Aviso no-error (p. ej. "esperando que se abra un turno"). */
  note?: string;
  /** Turno donde se cobró, si se subió a otro porque ese ya estaba cerrado (migración 184). */
  originalShiftId?: string;
  /** Supermercado: pidió Remito X sin conexión; el número se saca al subirla (migración 259). */
  remito?: { name: string; doc: string };
  /** Supermercado: promociones aplicadas, se guardan al subirla (migración 260). */
  promos?: Array<{ promotionId: string; amount: number }>;
}

const QUEUE_KEY = "patagonia-pos-offline-queue";

const DB_NAME = "patagonia-pos-sales";
const SALES = "pending-sales";
const IMPORTED = "imported-sales";
const SYNCED = "synced-sales";
const changes = new EventTarget();
let channel: BroadcastChannel | undefined;
let connection: Promise<IDBDatabase> | undefined;

function changeChannel() {
  channel ??= new BroadcastChannel(DB_NAME);
  return channel;
}

export function subscribePendingSales(refresh: () => void) {
  const broadcast = changeChannel();
  changes.addEventListener("change", refresh);
  broadcast.addEventListener("message", refresh);
  return () => {
    changes.removeEventListener("change", refresh);
    broadcast.removeEventListener("message", refresh);
  };
}

function notifyChange() {
  changes.dispatchEvent(new Event("change"));
  changeChannel().postMessage("change");
}

function openDatabase(): Promise<IDBDatabase> {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SALES)) db.createObjectStore(SALES, { keyPath: "localId" });
      if (!db.objectStoreNames.contains(IMPORTED)) db.createObjectStore(IMPORTED);
      if (!db.objectStoreNames.contains(SYNCED)) db.createObjectStore(SYNCED);
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      db.onclose = () => { connection = undefined; };
      resolve(db);
    };
  }).catch(error => { connection = undefined; throw error; });
  return connection;
}

function completed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Operación de almacenamiento cancelada."));
  });
}

async function database() {
  const db = await openDatabase();
  const raw = localStorage.getItem(QUEUE_KEY);
  if (raw === null) return db;
  const legacy = JSON.parse(raw) as PendingSale[];
  if (!Array.isArray(legacy) || legacy.some(sale => typeof sale?.localId !== "string")) throw new Error("La cola anterior no es válida.");
  const tx = db.transaction([SALES, IMPORTED], "readwrite", { durability: "strict" });
  const done = completed(tx);
  const markers = tx.objectStore(IMPORTED);
  const sales = tx.objectStore(SALES);
  let changed = false;
  for (const sale of legacy) {
    const imported = markers.get(sale.localId);
    imported.onsuccess = () => {
      if (imported.result) return;
      sales.put(sale);
      markers.put(true, sale.localId);
      changed = true;
    };
  }
  await done;
  // La marca persiste aunque una venta ya se haya sincronizado o falle la limpieza.
  try {
    if (localStorage.getItem(QUEUE_KEY) === raw) localStorage.removeItem(QUEUE_KEY);
  } catch {
    // Si no se puede limpiar, el próximo intento encontrará las marcas.
  }
  if (changed) notifyChange();
  return db;
}

export async function getPendingSales(): Promise<PendingSale[]> {
  const db = await database();
  const tx = db.transaction(SALES, "readonly");
  const request = tx.objectStore(SALES).getAll();
  await completed(tx);
  return (request.result as PendingSale[]).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

async function writeSale(write: (store: IDBObjectStore) => void) {
  try {
    const db = await database();
    const tx = db.transaction(SALES, "readwrite", { durability: "strict" });
    const done = completed(tx);
    try { write(tx.objectStore(SALES)); }
    catch (error) { tx.abort(); await done.catch(() => undefined); throw error; }
    await done;
  } catch (error) {
    throw new OfflineQueueStorageError(error);
  }
  notifyChange();
}

export async function withPendingSalesSync(task: () => Promise<void>): Promise<void> {
  // El navegador libera el bloqueo si se cierra la pestaña. La venta sigue en
  // IndexedDB hasta confirmar el envío y se reintenta con la misma clave.
  await navigator.locks.request(DB_NAME, task);
}

export class OfflineQueueStorageError extends Error {
  constructor(cause?: unknown) {
    super("No se pudo guardar la venta. El carrito y los datos de cobro siguen abiertos. Tocá Cobrar de nuevo para registrar la venta.", { cause });
    this.name = "OfflineQueueStorageError";
  }
}

export async function addPendingSale(input: CreatePosSaleInput, extra: Pick<PendingSale, "companyId" | "total" | "remito" | "promos"> = {}): Promise<PendingSale> {
  const sale: PendingSale = {
    localId: input.idempotencyKey,
    createdAt: new Date().toISOString(),
    input,
    status: "pending",
    ...extra
  };
  await writeSale(store => { store.put(sale); });
  return sale;
}

export function removePendingSale(localId: string) {
  return writeSale(store => { store.delete(localId); });
}

/** Confirma el envío localmente de forma atómica: una venta no puede salir de
 * la cola sin dejar una marca que permita actualizar el comprobante en otras pestañas. */
export async function confirmPendingSaleSynced(localId: string, idempotencyKey: string, saleId: string) {
  try {
    const db = await database();
    const tx = db.transaction([SALES, SYNCED], "readwrite", { durability: "strict" });
    const done = completed(tx);
    tx.objectStore(SALES).delete(localId);
    tx.objectStore(SYNCED).put({ saleId, syncedAt: new Date().toISOString() }, idempotencyKey);
    await done;
  } catch (error) {
    throw new OfflineQueueStorageError(error);
  }
  notifyChange();
}

export async function isPendingSaleSynced(idempotencyKey: string): Promise<boolean> {
  const db = await database();
  const tx = db.transaction(SYNCED, "readonly");
  const request = tx.objectStore(SYNCED).get(idempotencyKey);
  await completed(tx);
  return request.result !== undefined;
}

export function markPendingSaleError(localId: string, message: string) {
  return updatePendingSale(localId, { status: "error", errorMessage: message, note: undefined });
}

export function updatePendingSale(localId: string, patch: Partial<Omit<PendingSale, "localId">>) {
  return writeSale(store => {
    const request = store.get(localId);
    request.onsuccess = () => {
      if (request.result) store.put({ ...request.result, ...patch });
    };
  });
}

/** El turno donde se cobró ya no está abierto (lo cerraron, quizás desde
 * otra PC, antes de que la venta llegara). No es un error de la venta: se
 * sube al turno abierto de esa sucursal. */
export function isShiftClosedError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { message } = err as { message?: unknown };
  return typeof message === "string" && /no hay un turno de mostrador abierto/i.test(message);
}

/**
 * Distingue "no hay internet / se cortó la conexión" de un rechazo real
 * del servidor (permisos, turno cerrado, datos inválidos, etc.) -- solo lo
 * primero tiene que hacer que la venta quede guardada para reintentar en
 * vez de mostrar un error. Cada RPC sensible de este proyecto rechaza con
 * `RAISE EXCEPTION` en Postgres, que siempre llega como un PostgrestError
 * con `code` (ver el patrón de RPCs en CLAUDE.md) -- una falla de red en
 * cambio nunca tiene `code`, así que alcanza como diferenciador acá.
 */
export function isNetworkError(err: unknown): boolean {
  if (err instanceof OfflineQueueStorageError) return false;
  if (typeof err !== "object" || err === null) return false;
  return !("code" in err && (err as { code?: unknown }).code);
}

/**
 * Rechazo por sesión vencida o todavía no renovada, no por la venta en sí.
 * Caso real (2026-09-30, Carnicería la esquina): el equipo estuvo sin
 * internet, la sesión venció mientras tanto y al volver la conexión el
 * reintento salió como "anon" antes de que se renovara el token -- el
 * servidor contestó 401 "permission denied for function create_pos_sale" y
 * la venta quedó marcada como error para siempre, trabando el cierre del
 * turno. Esto se reintenta igual que una falla de red.
 */
const AUTH_CODES = new Set(["42501", "PGRST301", "PGRST302", "PGRST303"]);
const AUTH_MESSAGE = /jwt|permission denied for function|no autenticado|not authenticated/i;

export function isAuthError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { code, message } = err as { code?: unknown; message?: unknown };
  return (typeof code === "string" && AUTH_CODES.has(code)) || (typeof message === "string" && AUTH_MESSAGE.test(message));
}

/** Se puede volver a intentar más tarde sin que nadie toque nada. */
export function isRetryableError(err: unknown): boolean {
  return isNetworkError(err) || isAuthError(err);
}

/** Vuelve a "pendiente" las ventas con error, para reintentarlas. Seguro:
 * cada una lleva su clave de idempotencia, el servidor nunca la duplica. */
export function resetPendingSaleErrors(onlyAuth = false) {
  return writeSale(store => {
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const sale = cursor.value as PendingSale;
      if (sale.status === "error" && (!onlyAuth || AUTH_MESSAGE.test(sale.errorMessage ?? ""))) {
        cursor.update({ ...sale, status: "pending", errorMessage: undefined });
      }
      cursor.continue();
    };
  });
}
