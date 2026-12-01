import { useCallback, useEffect, useState } from "react";
import { parseAmount } from "../../lib/money";
import { decodeFileBytes } from "../import/import-parse";
import { readPadron, type PadronRow } from "./iibb-padron";
import { importPadron, listAgentSettings, listCustomerCuits, listCustomerRates, saveAgentSetting, type AgentSetting, type CustomerRate, type IibbRegime } from "./iibb-service";

// Ingresos Brutos (Supermercado, etapa 6a, migración 257): en qué provincias la empresa es agente, el padrón de cada
// una (solo los clientes) y la alícuota de cada cliente. Todavía NO cambia ninguna factura: las reglas las confirma el
// contador (docs/SUPERMERCADO.md, "Etapa 6").

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);
const PROVINCES = ["Buenos Aires (ARBA)", "Ciudad de Buenos Aires (AGIP)", "Córdoba", "Santa Fe", "Mendoza", "Neuquén", "Río Negro", "Chubut", "Santa Cruz", "Tierra del Fuego", "Entre Ríos", "La Pampa", "Tucumán", "Salta", "Otra"];
const day = (iso: string) => iso.split("-").reverse().join("/");

export function IibbPadrones() {
  const [settings, setSettings] = useState<AgentSetting[]>([]);
  const [rates, setRates] = useState<CustomerRate[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<AgentSetting>({ jurisdiction: PROVINCES[0], regime: "percepcion", active: false, minBase: 0, baseKind: "neto", defaultRate: null, notes: "" });
  const [padron, setPadron] = useState<{ jurisdiction: string; regime: IibbRegime; rows: PadronRow[]; read: number; skipped: number; fileName: string } | null>(null);
  const [padronJurisdiction, setPadronJurisdiction] = useState(PROVINCES[0]);

  const reload = useCallback(async () => {
    const [s, r] = await Promise.all([listAgentSettings(), listCustomerRates()]);
    setSettings(s);
    setRates(r);
  }, []);
  useEffect(() => {
    void reload().catch((err) => setMessage(errorText(err, "No se pudo cargar.")));
  }, [reload]);

  async function saveSetting() {
    setBusy(true);
    try {
      await saveAgentSetting(form);
      await reload();
      setMessage(`${form.jurisdiction}: guardado.`);
    } catch (err) {
      setMessage(errorText(err, "No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  }

  async function readFile(file: File) {
    setBusy(true);
    setMessage("Leyendo el padrón (puede tardar: son millones de renglones)…");
    try {
      const cuits = await listCustomerCuits();
      if (cuits.size === 0) {
        setMessage("Ningún cliente tiene CUIT cargado: cargalo en Clientes antes de leer el padrón.");
        return;
      }
      const text = decodeFileBytes(await file.arrayBuffer());
      const r = readPadron(text, cuits);
      setPadron({ jurisdiction: padronJurisdiction, regime: "percepcion", fileName: file.name, ...r });
      setMessage(r.read === 0 ? "No se reconoció ningún renglón: mandá el archivo a soporte." : "");
    } catch (err) {
      setMessage(errorText(err, "No se pudo leer el archivo."));
    } finally {
      setBusy(false);
    }
  }

  async function loadPadron() {
    if (!padron) return;
    setBusy(true);
    try {
      const n = await importPadron(padron.jurisdiction, padron.regime, padron.rows);
      setPadron(null);
      await reload();
      setMessage(`Padrón de ${padron.jurisdiction} cargado: ${n} clientes con alícuota.`);
    } catch (err) {
      setMessage(errorText(err, "No se pudo cargar el padrón."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">IMPUESTOS</p>
          <h1>Ingresos Brutos: padrones</h1>
          <p className="muted">Dónde la empresa es agente de percepción, el padrón de cada provincia y la alícuota de cada cliente. Todavía no cambia ninguna factura: las reglas las confirma tu contador.</p>
        </div>
      </header>
      {message && <div className="message">{message}</div>}

      <section className="panel">
        <div className="panel-title"><h2>Provincias donde es agente</h2></div>
        <div className="form-grid no-stack" style={{ alignItems: "end" }}>
          <label>Provincia<select value={form.jurisdiction} onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })}>{PROVINCES.map((p) => <option key={p}>{p}</option>)}</select></label>
          <label>Régimen<select value={form.regime} onChange={(e) => setForm({ ...form, regime: e.target.value as IibbRegime })}><option value="percepcion">Percepción</option><option value="retencion">Retención</option></select></label>
          <label>Base<select value={form.baseKind} onChange={(e) => setForm({ ...form, baseKind: e.target.value as "neto" | "total" })}><option value="neto">Neto (sin IVA)</option><option value="total">Total</option></select></label>
          <label>Mínimo de la base<input inputMode="decimal" value={form.minBase ? String(form.minBase) : ""} placeholder="0" onChange={(e) => setForm({ ...form, minBase: parseAmount(e.target.value) || 0 })} /></label>
          <label>Alícuota si no está en el padrón (opcional)<input inputMode="decimal" value={form.defaultRate === null ? "" : String(form.defaultRate).replace(".", ",")} onChange={(e) => setForm({ ...form, defaultRate: e.target.value.trim() ? Number(e.target.value.replace(",", ".")) : null })} /></label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Es agente</label>
          <div className="form-actions"><button type="button" disabled={busy} onClick={() => void saveSetting()}>Guardar</button></div>
        </div>
        {settings.length > 0 && (
          <div className="table-scroll" style={{ marginTop: 10 }}>
            <table className="data-table">
              <thead><tr><th>Provincia</th><th>Régimen</th><th>Agente</th><th>Base</th><th className="num">Mínimo</th><th className="num">Alícuota por defecto</th></tr></thead>
              <tbody>
                {settings.map((s) => (
                  <tr key={`${s.jurisdiction}-${s.regime}`} style={{ cursor: "pointer" }} onClick={() => setForm({ ...s, notes: s.notes ?? "" })}>
                    <td>{s.jurisdiction}</td><td>{s.regime === "percepcion" ? "Percepción" : "Retención"}</td><td>{s.active ? "Sí" : "No"}</td>
                    <td>{s.baseKind === "neto" ? "Neto" : "Total"}</td><td className="num">{s.minBase}</td><td className="num">{s.defaultRate ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" style={{ marginTop: 18 }}>
        <div className="panel-title"><h2>Cargar el padrón del mes</h2></div>
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Bajalo de la página de la provincia (ARBA, AGIP, etc.) y subilo acá entero: se guardan solo los CUIT de tus clientes.</p>
        <div className="form-grid no-stack" style={{ alignItems: "end" }}>
          <label>Provincia<select value={padronJurisdiction} onChange={(e) => setPadronJurisdiction(e.target.value)}>{PROVINCES.map((p) => <option key={p}>{p}</option>)}</select></label>
          <label>Archivo del padrón<input type="file" accept=".txt,.csv" disabled={busy} onChange={(e) => e.target.files?.[0] && void readFile(e.target.files[0])} /></label>
        </div>
        {padron && (
          <div style={{ marginTop: 10 }}>
            <p>
              {padron.fileName}: se leyeron {padron.read.toLocaleString("es-AR")} renglones{padron.skipped ? ` (${padron.skipped.toLocaleString("es-AR")} no se entendieron)` : ""}; <strong>{padron.rows.length} son clientes tuyos</strong>.
            </p>
            {padron.rows.length > 0 && (
              <div className="table-scroll" style={{ maxHeight: 220, overflowY: "auto" }}>
                <table className="data-table">
                  <thead><tr><th>CUIT</th><th className="num">Alícuota</th><th>Desde</th><th>Hasta</th></tr></thead>
                  <tbody>{padron.rows.slice(0, 50).map((r) => <tr key={r.cuit}><td>{r.cuit}</td><td className="num">{String(r.rate).replace(".", ",")} %</td><td>{day(r.validFrom)}</td><td>{day(r.validTo)}</td></tr>)}</tbody>
                </table>
              </div>
            )}
            <div className="form-actions" style={{ marginTop: 10 }}>
              <button type="button" disabled={busy || padron.rows.length === 0} onClick={() => void loadPadron()}>Cargar {padron.rows.length} alícuotas</button>
              <button type="button" className="secondary" onClick={() => setPadron(null)}>Cancelar</button>
              <span className="muted">Revisá que CUIT, alícuota y fechas se vean bien antes de cargar.</span>
            </div>
          </div>
        )}
      </section>

      <section className="panel" style={{ marginTop: 18 }}>
        <div className="panel-title"><h2>Clientes con alícuota hoy</h2><span>{rates.length}</span></div>
        {rates.length === 0 ? (
          <p className="muted">Ningún cliente con CUIT aparece en un padrón vigente.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>Cliente</th><th>CUIT</th><th>Provincia</th><th className="num">Alícuota</th><th>Vence</th></tr></thead>
              <tbody>{rates.map((r) => <tr key={`${r.customerId}-${r.jurisdiction}-${r.regime}`}><td>{r.customerName}</td><td>{r.cuit}</td><td>{r.jurisdiction}</td><td className="num">{String(r.rate).replace(".", ",")} %</td><td>{day(r.validTo)}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
