import { useRef, useState } from "react";
import { BENCH_GRAMS, createBenchScale, setBenchEnabled } from "./engine/standard-barcode-bench";
import type { EngineProduct } from "./engine/types";

export function StandardBarcodeBench({ products, branchId }: { products: EngineProduct[]; branchId: string | null }) {
  const devices = useRef<ReturnType<typeof makeDevices> | null>(null);
  const running = useRef(false);
  const [status, setStatus] = useState("");
  const [label, setLabel] = useState("");
  const weighed = products.filter(p => p.active !== false && p.unit === "kg");
  // La demo puede contener artículos con código alfanumérico que no se mandan a balanza.
  const catalog = weighed.filter(p => /^\d+$/.test(p.code));
  const sample = catalog.find(p => Number.isFinite(p.priceRetail) && p.priceRetail > 0 && Number(p.code) > 0);

  async function run() {
    if (running.current || !sample) return;
    running.current = true;
    setLabel("");
    try {
      setBenchEnabled(branchId, false);
      const scales = devices.current ??= makeDevices();
      const codes = catalog.map(p => p.code);
      const results = await Promise.all(scales.map(s => s.connect(codes)));
      if (results.some(r => r.status !== "configured" && r.status !== "already_configured")) {
        setStatus("No se habilitó el lector: " + results.map(r => r.status).join(", "));
        return;
      }
      const labels = scales.map(s => s.print(Number(sample.code), BENCH_GRAMS));
      if (!labels[0] || labels[0] !== labels[1] || products.some(p => p.active !== false && p.code === labels[0])) {
        setStatus("Los equipos no entregaron el mismo código utilizable.");
        return;
      }
      setBenchEnabled(branchId, true);
      setLabel(labels[0]);
      setStatus(`${sample.name}: 0,215 kg. Escrituras acumuladas por equipo: ${scales.map(s => s.writes()).join(" y ")}.`);
    } catch {
      setStatus("No se pudo preparar la prueba local. No se configuró ninguna balanza física.");
    } finally {
      running.current = false;
    }
  }

  return (
    <section aria-label="Ensayo de formato único">
      <h3>Formato único 2-5-5 (simulación)</h3>
      <p>Solo en demo. Conecta dos equipos simulados, relee su formato y genera una etiqueta para probar en Mostrador.</p>
      <button type="button" onClick={() => void run()} disabled={!sample}>Conectar balanzas simuladas</button>
      {!sample && <p>La demo necesita un producto activo por kilo con precio y código numérico.</p>}
      <p role="status">{status}</p>
      {label && <output aria-label="Código común simulado">{label}</output>}
    </section>
  );
}

function makeDevices() {
  return [createBenchScale("Kretz"), createBenchScale("Systel")] as const;
}