import { useEffect, useState } from "react";
import { fetchPilotSnapshot, pilotCacheKey, PILOT_CHANGED, readPilotCache, type PilotRead } from "./pilot-service";

export type PilotScope = { company: string; branch: string; user: string };

export function useScalePilot(scope: PilotScope | null): PilotRead {
  const key = scope && pilotCacheKey(scope.company, scope.branch, scope.user);
  const branch = scope?.branch;
  const [state, setState] = useState<{ key: string; read: PilotRead } | null>(null);
  useEffect(() => {
    if (!key || !branch) return;
    let alive = true;
    let seq = 0;
    function refresh() {
      const attempt = ++seq;
      void fetchPilotSnapshot(branch!).then((snapshot) => {
        if (!alive || attempt !== seq) return;
        try { localStorage.setItem(key!, JSON.stringify(snapshot)); } catch { /* la caja puede operar online */ }
        setState({ key: key!, read: { kind: "online", snapshot } });
      }).catch(() => {
        if (!alive || attempt !== seq) return;
        const snapshot = readPilotCache(key!, localStorage);
        setState({ key: key!, read: snapshot ? { kind: "cached", snapshot } : { kind: "unavailable" } });
      });
    }
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    const changed = (event: StorageEvent) => {
      if (event.key !== key) return;
      const snapshot = readPilotCache(key, localStorage);
      if (snapshot) setState({ key, read: { kind: "cached", snapshot } });
    };
    const disconnected = () => {
      ++seq;
      const snapshot = readPilotCache(key, localStorage);
      setState({ key, read: snapshot ? { kind: "cached", snapshot } : { kind: "unavailable" } });
    };
    if (navigator.onLine) refresh(); else disconnected();
    window.addEventListener("online", refresh);
    window.addEventListener("offline", disconnected);
    window.addEventListener("storage", changed);
    window.addEventListener(PILOT_CHANGED, refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      alive = false;
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", disconnected);
      window.removeEventListener("storage", changed);
      window.removeEventListener(PILOT_CHANGED, refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [key, branch]);
  if (key && state?.key === key) return state.read;
  return { kind: "loading" };
}
