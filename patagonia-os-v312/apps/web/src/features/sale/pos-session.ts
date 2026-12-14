import type { PosShift } from "./pos-shift-service";
import { OfflineQueueStorageError, type PendingSale } from "./offline-queue";

export interface PosScope { companyId: string; branchId: string; registerNo: number }
export const posScopeKey = (scope: PosScope) => JSON.stringify([scope.companyId, scope.branchId, scope.registerNo]);

/** Solo memoria de esta sesión: no cambia el formato ni el guardado de la cola. */
export class PosSession {
  private values = new Map<string, unknown>();
  private listeners = new Set<() => void>();
  private revisions = new Map<string, number>();
  readonly scopes = new Map<string, PosScope>();
  private flight: Promise<void> | null = null;
  revision = 0;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.revision;
  notify() { this.revision++; this.listeners.forEach((listener) => listener()); }
  read<T>(key: string, initial: T): T {
    if (!this.values.has(key)) this.values.set(key, initial);
    return this.values.get(key) as T;
  }
  write<T>(key: string, value: T) { this.values.set(key, value); this.notify(); }
  shift(scope: PosScope): PosShift | null | undefined {
    this.scopes.set(posScopeKey(scope), scope);
    return this.read(`${posScopeKey(scope)}:shift`, undefined);
  }
  confirm(scope: PosScope, shift: PosShift | null) {
    const key = posScopeKey(scope);
    this.scopes.set(key, scope);
    this.revisions.set(key, (this.revisions.get(key) ?? 0) + 1);
    this.write(`${key}:shift`, shift);
  }
  async verify(scope: PosScope, fetchShift: () => Promise<PosShift | null>) {
    const key = posScopeKey(scope);
    this.shift(scope);
    const revision = this.revisions.get(key) ?? 0;
    const shift = await fetchShift(); // Un fallo nunca se convierte en una confirmación de cierre.
    if ((this.revisions.get(key) ?? 0) === revision) this.confirm(scope, shift);
  }
  singleFlight(task: () => Promise<void>): Promise<void> {
    if (this.flight) return this.flight;
    this.flight = Promise.resolve().then(task).finally(() => { this.flight = null; this.notify(); });
    this.notify();
    return this.flight;
  }
}

export interface PosSyncDependencies {
  queue(): PendingSale[] | Promise<PendingSale[]>;
  reset(onlyAuth: boolean): void | Promise<void>;
  open(scope: PosScope): Promise<PosShift | null>;
  origin(sale: PendingSale): Promise<PosScope>;
  upload(sale: PendingSale): Promise<string>;
  patch(id: string, patch: Partial<PendingSale>): void | Promise<void>;
  complete(sale: PendingSale, saleId: string): void | Promise<void>;
  markError(id: string, message: string): void | Promise<void>;
  retryable(error: unknown): boolean;
  closed(error: unknown): boolean;
  afterUpload(sale: PendingSale, saleId: string, originalShiftId?: string): void;
  authenticated(): Promise<boolean>;
}

/** Independiente de la pantalla y de la sucursal/caja que esté mirando el usuario. */
export function syncPosSession(session: PosSession, companyId: string, deps: PosSyncDependencies, manual = false) {
  return session.singleFlight(async () => {
    if (!await deps.authenticated()) return;
    // También se verifica sin ventas pendientes, para detectar cierres desde otra PC.
    for (const scope of session.scopes.values()) {
      if (scope.companyId !== companyId) continue;
      try { await session.verify(scope, () => deps.open(scope)); }
      catch (err) { if (deps.retryable(err)) return; }
    }
    await deps.reset(!manual);
    for (const sale of await deps.queue()) {
      if (!await deps.authenticated()) return;
      if (sale.status === "error" || (sale.companyId && sale.companyId !== companyId)) continue;
      try {
        // Las ventas viejas no tienen companyId: verificar su pertenencia antes de enviarlas.
        let origin = !sale.companyId ? await deps.origin(sale) : null;
        if (origin && origin.companyId !== companyId) continue;
        let saleId: string;
        let originalShiftId = sale.originalShiftId;
        try { saleId = await deps.upload(sale); }
        catch (err) {
          if (!deps.closed(err)) throw err;
          origin ??= await deps.origin(sale);
          if (origin.companyId !== companyId) continue;
          const open = await deps.open(origin);
          session.confirm(origin, open);
          if (!open) {
            await deps.patch(sale.localId, { note: "su turno ya se cerró; se sube sola apenas abras un turno nuevo en su caja de origen" });
            continue;
          }
          originalShiftId ??= sale.input.posShiftId;
          const input = { ...sale.input, posShiftId: open.id };
          await deps.patch(sale.localId, { input, originalShiftId });
          saleId = await deps.upload({ ...sale, input });
        }
        await deps.complete(sale, saleId);
        deps.afterUpload(sale, saleId, originalShiftId);
      } catch (err) {
        if (err instanceof OfflineQueueStorageError) throw err;
        if (deps.retryable(err)) break;
        await deps.markError(sale.localId, err instanceof Error ? err.message : "No se pudo subir esta venta.");
      }
    }
  });
}
