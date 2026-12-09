import { useEffect, useState } from "react";
import { parseAmount } from "../../lib/money";
import { formatMoney } from "../shifts/format";
import { IIBB_OFF, getIibbPerceptionSettings, saveIibbPerceptionSettings, type IibbPerceptionSettings } from "./invoicing-service";

// Facturas → "Percepción de Ingresos Brutos" (migración 293). Para el negocio Responsable Inscripto que es agente de
// percepción: en las facturas A y B de Clientes (cuenta corriente) a clientes con CUIT se suma la percepción sobre el
// neto sin IVA. La alícuota de cada cliente (la del padrón) se carga en su ficha; sin cargar, va la general.

export const IIBB_JURISDICTIONS = [
  "Buenos Aires - ARBA",
  "CABA - AGIP",
  "Córdoba",
  "Santa Fe",
  "Mendoza",
  "Entre Ríos",
  "Tucumán",
  "Neuquén",
  "Río Negro",
  "Chubut",
  "La Pampa",
  "Salta",
  "Misiones",
  "Corrientes",
  "San Juan",
  "San Luis",
  "Santa Cruz",
  "Tierra del Fuego",
  "Jujuy",
  "Chaco",
  "Formosa",
  "Santiago del Estero",
  "Catamarca",
  "La Rioja"
];

export function IibbPerceptionPanel({ canEdit }: { canEdit: boolean }) {
  const [saved, setSaved] = useState<IibbPerceptionSettings>(IIBB_OFF);
  const [enabled, setEnabled] = useState(false);
  const [jurisdiction, setJurisdiction] = useState("");
  const [rate, setRate] = useState("");
  const [minBase, setMinBase] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  function show(s: IibbPerceptionSettings) {
    setSaved(s);
    setEnabled(s.enabled);
    setJurisdiction(s.jurisdiction);
    setRate(s.defaultRate ? String(s.defaultRate).replace(".", ",") : "");
    setMinBase(s.minBase ? String(s.minBase).replace(".", ",") : "");
  }

  useEffect(() => {
    void getIibbPerceptionSettings().then(show);
  }, []);

  async function save() {
    setMessage("");
    const r = rate.trim() ? parseAmount(rate) : 0;
    const m = minBase.trim() ? parseAmount(minBase) : 0;
    if (!Number.isFinite(r) || r < 0 || r > 20) return setMessage("La alícuota tiene que ser un número entre 0 y 20.");
    if (!Number.isFinite(m) || m < 0) return setMessage("La base mínima tiene que ser un número.");
    if (enabled && !jurisdiction) return setMessage("Elegí la jurisdicción.");
    setBusy(true);
    try {
      const next = { enabled, jurisdiction, defaultRate: r, minBase: m };
      await saveIibbPerceptionSettings(next);
      show(next);
      setMessage(enabled ? "Guardado. Las próximas facturas A y B de Clientes llevan la percepción." : "Guardado. Las facturas salen sin percepción.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" style={{ marginBottom: 18 }}>
      <div className="panel-title">
        <h2>Percepción de Ingresos Brutos</h2>
        <span className={saved.enabled ? "badge ok" : "badge"}>{saved.enabled ? "Activa" : "Apagada"}</span>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        Si sos agente de percepción, se suma en las facturas A y B de <b>Clientes</b> (cuenta corriente) a clientes con CUIT, sobre el neto sin IVA.
        Va en la factura que se manda a ARCA y queda como un renglón aparte en la cuenta del cliente. La alícuota de cada cliente (la del padrón)
        se carga en su ficha; si no tiene, va la general. Mostrador no cambia.
      </p>
      <div className="form-grid">
        <label className="muted">
          ¿Sos agente de percepción?
          <select value={enabled ? "1" : "0"} disabled={!canEdit} onChange={(e) => setEnabled(e.target.value === "1")}>
            <option value="0">No</option>
            <option value="1">Sí, percibir en las facturas</option>
          </select>
        </label>
        <label className="muted">
          Jurisdicción
          <select value={jurisdiction} disabled={!canEdit} onChange={(e) => setJurisdiction(e.target.value)}>
            <option value="">Elegí…</option>
            {IIBB_JURISDICTIONS.map((j) => (
              <option key={j} value={j}>{j}</option>
            ))}
            {jurisdiction && !IIBB_JURISDICTIONS.includes(jurisdiction) && <option value={jurisdiction}>{jurisdiction}</option>}
          </select>
        </label>
        <label className="muted" title="La que va a los clientes que no tienen una propia en su ficha">
          Alícuota general (%)
          <input inputMode="decimal" placeholder="Ej. 3" disabled={!canEdit} value={rate} onChange={(e) => setRate(e.target.value)} />
        </label>
        <label className="muted" title="Si el neto de la factura es menor, no se percibe. 0 = siempre">
          Desde un neto de ($)
          <input inputMode="decimal" placeholder="0 = siempre" disabled={!canEdit} value={minBase} onChange={(e) => setMinBase(e.target.value)} />
        </label>
      </div>
      {saved.enabled && saved.defaultRate > 0 && (
        <p className="muted" style={{ marginBottom: 0 }}>
          Ejemplo: una factura con neto de {formatMoney(100000)} lleva {formatMoney(Math.round(100000 * saved.defaultRate) / 100)} de percepción.
        </p>
      )}
      {canEdit && (
        <div className="form-actions">
          <button disabled={busy} onClick={() => void save()}>{busy ? "Guardando…" : "Guardar"}</button>
        </div>
      )}
      {message && <p className="muted">{message}</p>}
    </section>
  );
}
