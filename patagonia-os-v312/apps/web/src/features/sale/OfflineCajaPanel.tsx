import { useEffect, useState } from "react";
import { isOfflineCaja, offlineShellReady, readCachedSnapshot, setOfflineCaja } from "../../lib/offline-caja";

// Caja sin internet (Supermercado, etapa 5a): prenderla en esta PC y ver qué quedó guardado.

export function OfflineCajaPanel({ branchId, pendingSales }: { branchId: string; pendingSales: number }) {
  const [on, setOn] = useState(isOfflineCaja());
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<{ at: string; products: number } | null>(null);
  const [ready, setReady] = useState(offlineShellReady());
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);

  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  useEffect(() => {
    if (!on) return setSaved(null);
    void readCachedSnapshot<unknown[]>(`products:${branchId}:active`).then((s) => setSaved(s ? { at: s.savedAt, products: Array.isArray(s.value) ? s.value.length : 0 } : null));
    const t = setInterval(() => setReady(offlineShellReady()), 2000);
    return () => clearInterval(t);
  }, [on, branchId]);

  async function toggle() {
    const next = !on;
    if (next && !window.confirm("Esta PC va a guardar la app y los datos de la caja para seguir vendiendo sin internet (también si se recarga o se reinicia). Hacelo solo en las PC de caja. ¿Prender?")) return;
    if (!next && pendingSales > 0 && !window.confirm(`Hay ${pendingSales} ventas esperando para subir. Si apagás, siguen en la cola, pero sin internet la caja ya no abre. ¿Apagar igual?`)) return;
    setBusy(true);
    try {
      await setOfflineCaja(next);
      setOn(next);
      if (next) window.location.reload();
    } finally {
      setBusy(false);
    }
  }

  const when = saved ? new Date(saved.at).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : null;

  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13 }} className="muted">
      <label style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
        <input type="checkbox" checked={on} disabled={busy} onChange={() => void toggle()} />
        Esta PC trabaja sin internet
      </label>
      {on && (
        <span title="Lo que la caja tiene guardado para vender sin conexión">
          {!online ? "· SIN INTERNET: vendiendo con lo guardado" : ready ? "· lista" : "· preparando (recargá una vez)"}
          {saved ? ` · ${saved.products} productos guardados ${when}` : ""}
          {pendingSales > 0 ? ` · ${pendingSales} ventas por subir` : ""}
        </span>
      )}
    </div>
  );
}
