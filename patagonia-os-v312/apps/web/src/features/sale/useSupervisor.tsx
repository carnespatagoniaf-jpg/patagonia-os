import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { isSupabaseConfigured } from "../../lib/supabase";
import { NO_SUPERVISOR_RULES, SUPERVISOR_ACTION_TITLE, supervisorPinError, type SupervisorAction, type SupervisorRules } from "./supervisor";
import { getSupervisorRules, verifySupervisorPin } from "./supervisor-service";
import { usePosSessionValue } from "./PosSessionProvider";

// Clave del supervisor en la caja (migración 261). `authorize` abre un cartel que pide la clave y resuelve true si el
// supervisor la puso bien (la base deja la autorización en la auditoría) o false si se canceló.

interface Pending {
  action: SupervisorAction;
  text: string;
  detail?: Record<string, unknown>;
  resolve: (ok: boolean) => void;
}

export function useSupervisor(enabled: boolean, sessionKey: string) {
  const [rules, setRules] = usePosSessionValue<SupervisorRules>(`${sessionKey}:supervisorRules`, NO_SUPERVISOR_RULES);
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;

  const reload = useCallback(async () => {
    if (!enabled || !isSupabaseConfigured) {
      setRules(NO_SUPERVISOR_RULES);
      return;
    }
    try { setRules(await getSupervisorRules()); }
    catch { /* Conservar las reglas confirmadas durante el corte. */ }
  }, [enabled, sessionKey]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const authorize = useCallback((action: SupervisorAction, text?: string, detail?: Record<string, unknown>): Promise<boolean> => {
    if (!isSupabaseConfigured) return Promise.resolve(true);
    // Un cartel por vez: si había otro abierto, ese queda cancelado.
    pendingRef.current?.resolve(false);
    return new Promise<boolean>((resolve) => setPending({ action, text: text ?? SUPERVISOR_ACTION_TITLE[action], detail, resolve }));
  }, []);

  const dialog: ReactNode = pending ? (
    <SupervisorPinDialog
      key={`${pending.action}-${pending.text}`}
      title={SUPERVISOR_ACTION_TITLE[pending.action]}
      text={pending.text}
      onCheck={(pin) => verifySupervisorPin(pin, pending.action, pending.detail)}
      onDone={(ok) => {
        pending.resolve(ok);
        setPending(null);
      }}
    />
  ) : null;

  return { rules, setRules, reload, authorize, dialog };
}

function SupervisorPinDialog({ title, text, onCheck, onDone }: {
  title: string;
  text: string;
  onCheck: (pin: string) => Promise<{ ok: boolean; locked?: boolean; reason?: string }>;
  onDone: (ok: boolean) => void;
}) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!pin.trim()) {
      setError("Poné la clave.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await onCheck(pin.trim());
      const problem = supervisorPinError(result);
      if (problem) {
        setPin("");
        setError(problem);
        return;
      }
      onDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo controlar la clave.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{ position: "fixed", inset: 0, zIndex: 1000, display: "grid", placeItems: "center", background: "rgba(24, 32, 43, .45)", padding: 16 }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onDone(false);
        }
      }}
    >
      <div className="panel" style={{ width: "min(380px, 100%)", display: "grid", gap: 10 }}>
        <p style={{ margin: 0, fontWeight: 700, fontSize: 18 }}>Clave del supervisor</p>
        <p style={{ margin: 0 }}>{text}</p>
        <input
          type="password"
          name="clave-supervisor"
          autoComplete="new-password"
          inputMode="numeric"
          maxLength={6}
          autoFocus
          placeholder="Clave"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            }
          }}
        />
        {error && <p className="num-negative" style={{ margin: 0 }}>{error}</p>}
        <div style={{ display: "flex", gap: 8 }}>
          <button disabled={busy} onClick={() => void submit()}>{busy ? "Controlando…" : "Autorizar"}</button>
          <button className="secondary" disabled={busy} onClick={() => onDone(false)}>Cancelar</button>
        </div>
      </div>
    </div>
  );
}
