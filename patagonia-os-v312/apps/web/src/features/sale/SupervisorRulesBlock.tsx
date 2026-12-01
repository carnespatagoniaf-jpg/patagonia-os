import { useEffect, useState } from "react";
import { parseAmount } from "../../lib/money";
import type { SupervisorRules } from "./supervisor";
import { saveSupervisorRules } from "./supervisor-service";

// Supermercado, fase 2 (migración 261): qué pide la clave del supervisor en la caja. La clave es el "PIN para anular
// ventas" de este mismo panel; para cambiar las reglas hay que ponerla (si no, una cajera con el usuario del dueño las
// apagaría).

export function SupervisorRulesBlock({ rules, hasPin, onSaved, onMessage }: {
  rules: SupervisorRules;
  /** ¿Hay PIN para anular cargado? Sin PIN no se puede prender nada. */
  hasPin: boolean | null;
  onSaved: (rules: SupervisorRules) => void;
  onMessage: (m: string) => void;
}) {
  const [draft, setDraft] = useState(rules);
  const [pctInput, setPctInput] = useState(rules.discountPct === null ? "" : String(rules.discountPct).replace(".", ","));
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setDraft(rules);
    setPctInput(rules.discountPct === null ? "" : String(rules.discountPct).replace(".", ","));
  }, [rules]);

  const discountOn = pctInput.trim() !== "";
  const changed =
    draft.removeLine !== rules.removeLine ||
    draft.cancelTicket !== rules.cancelTicket ||
    draft.strictBlindClose !== rules.strictBlindClose ||
    (discountOn ? parseAmount(pctInput) : null) !== rules.discountPct;

  async function save() {
    setError("");
    let pct: number | null = null;
    if (discountOn) {
      pct = parseAmount(pctInput);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        setError("El % de descuento va de 0 a 100 (vacío = no pide clave).");
        return;
      }
    }
    if (hasPin && !pin.trim()) {
      setError("Poné la clave del supervisor para guardar.");
      return;
    }
    const next: SupervisorRules = { ...draft, discountPct: pct };
    setBusy(true);
    try {
      const result = await saveSupervisorRules(pin.trim(), next);
      if (!result.ok) {
        setPin("");
        setError(result.error ?? "No se pudo guardar.");
        return;
      }
      setPin("");
      onSaved(next);
      onMessage("Listo: controles del supervisor guardados.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  const check = (key: "removeLine" | "cancelTicket" | "strictBlindClose", label: string, help: string) => (
    <label style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
      <input type="checkbox" checked={draft[key]} disabled={busy || hasPin === false} onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })} style={{ width: "auto", marginTop: 3 }} />
      <span>
        <strong>{label}</strong>
        <span className="muted" style={{ display: "block", fontSize: 13 }}>{help}</span>
      </span>
    </label>
  );

  return (
    <div className="panel" style={{ padding: 12, marginBottom: 14, display: "grid", gap: 10 }}>
      <p style={{ margin: 0, fontWeight: 700 }}>Clave del supervisor en la caja</p>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        Es el mismo "PIN para anular ventas" de abajo. Cada vez que se usa queda anotado quién, cuándo y para qué.
      </p>
      {hasPin === false && <p className="num-negative" style={{ margin: 0, fontSize: 13 }}>Primero poné el PIN para anular ventas (abajo).</p>}
      {check("removeLine", "Quitar un producto del ticket", "Sacar un renglón (×, Supr) o bajarle la cantidad.")}
      {check("cancelTicket", "Cancelar el ticket entero", "El botón \"Cancelar ticket\" y F12.")}
      <label style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <strong>Descuento a mano desde</strong>
        <input type="text" inputMode="decimal" placeholder="—" value={pctInput} disabled={busy || hasPin === false} onChange={(e) => setPctInput(e.target.value)} style={{ width: 70 }} />
        <span>% del ticket</span>
        <span className="muted" style={{ fontSize: 13, flexBasis: "100%" }}>Vacío = nunca pide. Las promociones y los puntos no cuentan.</span>
      </label>
      {check("strictBlindClose", "Caja a ciegas estricta", "Al cerrar, nadie ve si faltó o sobró (ni con el usuario del dueño) sin la clave. Este panel también la pide para abrirse.")}
      {changed && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {hasPin && (
            <input type="password" name="clave-supervisor-reglas" autoComplete="new-password" inputMode="numeric" maxLength={6} placeholder="Clave" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} style={{ width: 100 }} />
          )}
          <button disabled={busy} onClick={() => void save()}>{busy ? "Guardando…" : "Guardar"}</button>
          <button className="secondary" disabled={busy} onClick={() => { setDraft(rules); setPctInput(rules.discountPct === null ? "" : String(rules.discountPct).replace(".", ",")); setError(""); }}>Deshacer</button>
        </div>
      )}
      {error && <p className="num-negative" style={{ margin: 0 }}>{error}</p>}
    </div>
  );
}
