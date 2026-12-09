import { useState } from "react";
import {
  DEFAULT_BASCULA,
  connectBascula,
  isBasculaSupported,
  readBascula,
  saveBasculaConfig,
  type BasculaConfig,
  type BasculaRequest
} from "./bascula";

// Configuración de la báscula de esta PC (Clientes → venta a cuenta → "Báscula"). Se elige el cable, la velocidad y
// si hay que pedirle el peso; "Probar" muestra lo que manda, para ajustar sin adivinar.

export function BasculaSettings({ config, onChange, onClose }: { config: BasculaConfig | null; onChange: (c: BasculaConfig | null) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<BasculaConfig>(config ?? DEFAULT_BASCULA);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  if (!isBasculaSupported()) {
    return (
      <div className="pos-manual-card">
        <span className="muted">Para leer la báscula por cable hace falta Chrome o Edge en una computadora.</span>
        <button className="secondary" onClick={onClose}>Cerrar</button>
      </div>
    );
  }

  async function connect() {
    setBusy(true);
    setMessage("");
    try {
      const next = await connectBascula(draft);
      setDraft(next);
      onChange(next);
      setMessage("Cable elegido. Subí algo a la báscula y tocá Probar.");
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "NotFoundError")) setMessage(err instanceof Error ? err.message : "No se pudo conectar.");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setMessage("Leyendo…");
    try {
      saveBasculaConfig(draft);
      onChange(draft);
      const { reading, raw } = await readBascula(draft);
      if (reading) {
        setMessage(`Lee ${reading.weightKg.toLocaleString("es-AR")} kg${reading.stable === false ? " (todavía se mueve)" : ""}. Llegó: ${reading.line}`);
      } else {
        setMessage(raw ? `Llegó “${raw}” pero no encuentro un peso: probá otra velocidad o paridad.` : "No llegó nada: revisá el cable, la velocidad, o probá con “Pedir el peso con P”.");
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo leer.");
    } finally {
      setBusy(false);
    }
  }

  function set<K extends keyof BasculaConfig>(key: K, value: BasculaConfig[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  return (
    <div className="pos-manual-card" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
      <strong>Báscula por cable (esta computadora)</strong>
      <div className="ws-form-row">
        <button className="secondary" disabled={busy} onClick={() => void connect()}>{config ? "Cambiar cable" : "Conectar báscula"}</button>
        <label className="ws-field">
          Velocidad
          <select value={draft.baudRate} onChange={(e) => set("baudRate", Number(e.target.value))}>
            {[1200, 2400, 4800, 9600, 19200, 38400].map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
        </label>
        <label className="ws-field">
          Datos
          <select value={`${draft.dataBits}${draft.parity[0].toUpperCase()}${draft.stopBits}`} onChange={(e) => {
            const v = e.target.value;
            setDraft((d) => ({ ...d, dataBits: Number(v[0]) as 7 | 8, parity: v[1] === "N" ? "none" : v[1] === "E" ? "even" : "odd", stopBits: Number(v[2]) as 1 | 2 }));
          }}>
            <option value="8N1">8N1 (lo común)</option>
            <option value="8N2">8N2</option>
            <option value="7E1">7E1</option>
            <option value="7O1">7O1</option>
            <option value="8E1">8E1</option>
          </select>
        </label>
        <label className="ws-field">
          Peso
          <select value={draft.request} onChange={(e) => set("request", e.target.value as BasculaRequest)}>
            <option value="">Lo manda solo (continuo)</option>
            <option value="P">Pedir el peso con P</option>
            <option value="W">Pedir el peso con W</option>
            <option value="S">Pedir el peso con S</option>
            <option value="ENQ">Pedir el peso con ENQ</option>
          </select>
        </label>
        <button disabled={busy || !config} onClick={() => void test()}>Probar</button>
        <button className="secondary" onClick={onClose}>Listo</button>
        {config && (
          <button className="secondary" onClick={() => { saveBasculaConfig(null); onChange(null); onClose(); }}>Quitar</button>
        )}
      </div>
      {message && <span className="muted" style={{ fontSize: 13 }}>{message}</span>}
    </div>
  );
}
