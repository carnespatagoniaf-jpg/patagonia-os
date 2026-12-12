import { useEffect, useRef, useState } from "react";
import type { Product } from "@patagonia/domain";
import { CheckCircle2, TriangleAlert } from "lucide-react";
import { useAuth } from "../auth/AuthProvider";
import { useScaleLabelProfiles } from "./useScaleLabelProfiles";
import { hasScaleFlag, SCALE_FLAG } from "./scale-flags";
import { DEFAULT_SCALE_CONFIG, type ScaleConfig } from "../sale/scale-barcode";
import { cachedScaleConfig, scaleConfigLoaded } from "../sale/scale-config-cache";
import { getBranchScaleConfig, saveBranchScaleConfig } from "../sale/scale-config-service";
import { loadSystelLabelTemplates, templatesFromSetups, type SystelLabelTemplates } from "../sale/systel-label-format";
import { noteLabelRead } from "./label-read";
import { labelTestResult, type LabelTestChoice, type LabelTestResult } from "./label-test";
import { loadScaleSetups, type ScaleSetup } from "./sale/scale-sale-service";

interface Formats {
  config: ScaleConfig;
  /** La sucursal tiene un formato guardado (no el de fábrica). */
  calibrated: boolean;
  setups: ScaleSetup[];
  systelTemplates: SystelLabelTemplates[];
}

/**
 * Último paso de la instalación, en la misma pantalla de la balanza (antes decía "escaneala en Mostrador" y los
 * clientes no sabían dónde). Lee el código como Mostrador, no cobra ni toca stock, y si se lee bien marca el paso 5.
 */
export function LabelTestBox({ products, branchId, onDone }: { products: Product[]; branchId: string; onDone: () => void }) {
  const { profile } = useAuth();
  const labelProfiles = useScaleLabelProfiles(branchId, Boolean(profile?.features?.includes("balanzas_v2")));
  const pilot = hasScaleFlag(SCALE_FLAG.systelPilot, profile?.features);
  const [formats, setFormats] = useState<Formats | null>(null);
  const [code, setCode] = useState("");
  const [result, setResult] = useState<LabelTestResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    const cached = cachedScaleConfig(branchId);
    void Promise.all([
      getBranchScaleConfig(branchId)
        .then((c) => {
          const st = scaleConfigLoaded(branchId, c);
          return { config: st.config, calibrated: st.calibrated };
        })
        .catch(() => ({ config: cached?.config ?? DEFAULT_SCALE_CONFIG, calibrated: cached?.calibrated ?? true })),
      loadScaleSetups(branchId).catch(() => [] as ScaleSetup[])
    ]).then(([{ config, calibrated }, setups]) => {
      if (!alive) return;
      const fromDb = pilot ? templatesFromSetups(setups) : [];
      const local = pilot && fromDb.length === 0 ? loadSystelLabelTemplates() : null;
      setFormats({ config, calibrated, setups, systelTemplates: fromDb.length > 0 ? fromDb : local ? [local] : [] });
    });
    return () => {
      alive = false;
    };
  }, [branchId, pilot]);

  // Una lectura correcta se CONFIRMA contra el papel (11/12/2026): "leída" no prueba que sea la correcta (Don Roque: el
  // formato de fábrica leía 3,315 kg de Cuadril donde el papel decía 1,300 kg $33.150).
  const [choices, setChoices] = useState<LabelTestChoice[] | null>(null);
  const [saving, setSaving] = useState(false);

  function test() {
    if (!formats) return;
    const r = labelTestResult(code, { products, ...formats, labelProfiles });
    setResult(r);
    setChoices(r && !r.ok && r.choices ? r.choices : null);
    setCode("");
    // Lecturas de una balanza registrada (no del formato de la sucursal): se dan por buenas como antes.
    if (r?.ok && r.alternatives === undefined) {
      noteLabelRead(branchId, r.detail.split(". ")[0]);
      onDone();
    }
    inputRef.current?.focus();
  }

  function confirmRead() {
    if (!result?.ok) return;
    noteLabelRead(branchId, result.detail.split(". ")[0]);
    setResult({ ok: true, title: "Listo: Mostrador lee bien las etiquetas de esta balanza", detail: "Ya podés vender escaneando las etiquetas." });
    onDone();
  }

  function rejectRead() {
    if (!result?.ok) return;
    const alts = result.alternatives ?? [];
    if (alts.length > 0) {
      setChoices(alts);
      setResult({ ok: false, title: "Elegí lo que dice el papel de la etiqueta", detail: "Tocá la opción que coincide con el producto, los kilos y el importe impresos: ese formato queda guardado para esta sucursal." });
    } else {
      setResult({ ok: false, title: "No se encontró otra forma de leer la etiqueta", detail: "No se guardó nada. Avisale a soporte de Patagonia con una foto de la etiqueta." });
    }
  }

  async function pickChoice(c: LabelTestChoice) {
    if (!formats || saving) return;
    setSaving(true);
    try {
      await saveBranchScaleConfig(branchId, c.learn);
      scaleConfigLoaded(branchId, c.learn);
      setFormats({ ...formats, config: c.learn, calibrated: true });
      setChoices(null);
      noteLabelRead(branchId, c.title);
      setResult({ ok: true, title: "Formato guardado", detail: `${c.title}. Mostrador ya lee así las etiquetas de esta sucursal.` });
      onDone();
    } catch {
      setResult({ ok: false, title: "No se pudo guardar el formato", detail: "Revisá la conexión y probá de nuevo con la misma etiqueta." });
    } finally {
      setSaving(false);
      inputRef.current?.focus();
    }
  }

  return (
    <div className="my-scale-label-test">
      <strong>Último paso: probá una etiqueta acá</strong>
      <ol className="muted">
        <li>Pesá algo en la balanza y que imprima la etiqueta (como en una venta).</li>
        <li>Hacé clic en el cuadro de abajo.</li>
        <li>Pasá el lector por el código de barras de la etiqueta. Sin lector: escribí los números de abajo de las barras y apretá Enter.</li>
      </ol>
      <p className="muted">Es solo una prueba: no se cobra nada ni se toca el stock.</p>
      <form
        className="my-scale-actions"
        onSubmit={(e) => {
          e.preventDefault();
          test();
        }}
      >
        <input
          ref={inputRef}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode="numeric"
          autoComplete="off"
          placeholder={formats ? "Código de la etiqueta" : "Cargando…"}
          disabled={!formats}
          aria-label="Código de barras de la etiqueta"
        />
        <button type="submit" className="secondary" disabled={!formats || !code.trim()}>Probar</button>
      </form>
      {result && (
        <div className={`my-scale-label-result ${result.ok ? "ok" : "bad"}`}>
          {result.ok ? <CheckCircle2 size={18} /> : <TriangleAlert size={18} />}
          <div>
            <strong>{result.title}</strong>
            <span>{result.detail}</span>
            {result.ok && result.alternatives !== undefined && (
              <div className="my-scale-actions">
                <button type="button" className="secondary" onClick={confirmRead}>Sí, es lo mismo</button>
                <button type="button" className="secondary" onClick={rejectRead}>No coincide</button>
              </div>
            )}
          </div>
        </div>
      )}
      {choices && choices.length > 0 && (
        <div role="group" aria-label="Elegí lo que dice el papel" style={{ display: "grid", gap: 8 }}>
          {choices.map((c, i) => (
            <button key={i} type="button" className="secondary" style={{ textAlign: "left" }} disabled={saving} onClick={() => void pickChoice(c)}>
              <b>{c.title}</b>
              {c.detail && (
                <>
                  <br />
                  <span className="muted">{c.detail}</span>
                </>
              )}
            </button>
          ))}
          <span className="muted">Si ninguna coincide, no toques nada y avisale a soporte con una foto de la etiqueta.</span>
        </div>
      )}
    </div>
  );
}
