import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode, type SetStateAction } from "react";
import * as Sentry from "@sentry/react";
import { supabase, isSupabaseConfigured } from "../../lib/supabase";
import { useAuth } from "../auth/AuthProvider";
import { can } from "../auth/permissions";
import { getConfirmedOpenPosShift, getPosShiftOrigin } from "./pos-shift-service";
import { createPosSale, noteOfflineSaleMoved } from "./sale-service";
import { subscribePendingSales, withPendingSalesSync, getPendingSales, resetPendingSaleErrors, isRetryableError, isShiftClosedError, updatePendingSale, confirmPendingSaleSynced, isPendingSaleSynced, markPendingSaleError } from "./offline-queue";
import { issueRemitoX } from "./remito-x-service";
import { recordSalePromotions } from "../pricing/promotions-service";
import { PosSession, syncPosSession } from "./pos-session";
import { loadStoredReceipt, saveStoredReceipt, reconcileReceiptFromSync, syncReceipt, type ReceiptState } from "./sale-model";

const Context = createContext<{ session: PosSession; sync: (manual?: boolean) => Promise<void> } | null>(null);

export function PosSessionProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  const [session] = useState(() => new PosSession());
  const enabled = isSupabaseConfigured && can(profile, "pos.sell");
  const companyId = profile?.company_id;
  const sync = (manual = false) => {
    if (!enabled || !companyId) return Promise.resolve();
    return withPendingSalesSync(() => syncPosSession(session, companyId, {
      queue: getPendingSales, reset: resetPendingSaleErrors,
      open: (scope) => getConfirmedOpenPosShift(scope.branchId, scope.registerNo),
      origin: (sale) => getPosShiftOrigin(sale.originalShiftId ?? sale.input.posShiftId, sale.input.branchId, companyId),
      upload: async (sale) => (await createPosSale(sale.input)).saleId,
      patch: updatePendingSale,
      complete: (sale, saleId) => confirmPendingSaleSynced(sale.localId, sale.input.idempotencyKey, saleId),
      markError: async (id, message) => {
        await markPendingSaleError(id, message);
        Sentry.captureMessage(`Venta offline rechazada por el servidor: ${message}`, { level: "error", extra: { localId: id } });
      },
      retryable: isRetryableError, closed: isShiftClosedError,
      authenticated: async () => (await supabase?.auth.getSession())?.data.session?.user.id === profile?.id,
      afterUpload: (sale, saleId, originalShiftId) => {
        const receipt = session.read<ReceiptState | null>("receipt", loadStoredReceipt());
        const syncedReceipt = syncReceipt(receipt, sale.input.idempotencyKey);
        if (syncedReceipt !== receipt) {
          saveStoredReceipt(syncedReceipt);
          session.write("receipt", syncedReceipt);
        }
        if (originalShiftId) void noteOfflineSaleMoved(saleId, originalShiftId, sale.createdAt).catch(() => undefined);
        if (sale.promos?.length) void recordSalePromotions(saleId, sale.promos).catch(() => undefined);
        if (sale.remito) void issueRemitoX(saleId, sale.remito.name, sale.remito.doc).then((number) => {
          session.write("notice", `Se subió una venta hecha sin conexión: su Remito X es el N° ${String(number).padStart(8, "0")}. Se reimprime en Caja → Remitos X.`);
        }).catch(() => undefined);
      }
    }, manual)).catch((err) => {
      Sentry.captureException(err);
    });
  };
  useEffect(() => {
    if (!enabled || !companyId) return;
    const reconnect = () => { void sync(); };
    const refreshReceipt = () => {
      void reconcileReceiptFromSync(
        () => session.read<ReceiptState | null>("receipt", loadStoredReceipt()),
        isPendingSaleSynced,
        (updated) => {
          saveStoredReceipt(updated);
          session.write("receipt", updated);
        }
      ).catch(() => undefined);
    };
    let hasPending = true;
    const refresh = () => {
      void getPendingSales().then(sales => { hasPending = sales.length > 0; }).catch(() => { hasPending = true; });
      refreshReceipt();
    };
    const unsubscribe = subscribePendingSales(refresh);
    const unsubscribeSession = session.subscribe(refreshReceipt);
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    refresh();
    const beforeUnload = (event: BeforeUnloadEvent) => { if (hasPending) event.preventDefault(); };
    window.addEventListener("online", reconnect);
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    const interval = setInterval(reconnect, 30000);
    reconnect();
    return () => {
      window.removeEventListener("online", reconnect);
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(interval);
      unsubscribe();
      unsubscribeSession();
    };
    // El proveedor pertenece a un único usuario/empresa (key en App).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, enabled, companyId]);
  return <Context.Provider value={{ session, sync }}>{children}</Context.Provider>;
}

export function usePosSession() {
  const context = useContext(Context);
  if (!context) throw new Error("Falta PosSessionProvider");
  const revision = useSyncExternalStore(context.session.subscribe, context.session.snapshot);
  return { ...context, revision };
}

/** Datos ya cargados: disponibles en el primer render al volver, sin almacenamiento ni red. */
export function usePosSessionValue<T>(key: string, initial: T): [T, (next: SetStateAction<T>) => void] {
  const { session } = usePosSession();
  return [session.read(key, initial), (next) => {
    const previous = session.read(key, initial);
    session.write(key, typeof next === "function" ? (next as (value: T) => T)(previous) : next);
  }];
}
