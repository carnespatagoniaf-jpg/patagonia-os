import { useState } from "react";
import { checkUniqueLabel } from "./unique-format-check";

/**
 * Formato único (companies.features balanza_formato_unico): cómo ponerlo a mano en una Cuora Neo (no se puede desde la
 * PC: su archivo de productos ignora el formato) y la prueba de etiqueta para cualquier balanza.
 */
export function UniqueFormatCheck({ showNeoSteps = true }: { showNeoSteps?: boolean }) {
  const [scanned, setScanned] = useState("");
  const [plu, setPlu] = useState("");
  const [kilos, setKilos] = useState("");
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  return (
    <section aria-label="Formato de etiqueta de Patagonia" style={{ marginTop: 16 }}>
      <h3>Formato de etiqueta de Patagonia</h3>
      <p className="muted" style={{ fontSize: 13 }}>
        Todas las balanzas imprimen la etiqueta de cada producto igual: <b>25</b> + N.º de producto (5 cifras) + gramos (5 cifras).
        Al pasar los productos, Patagonia se lo pone solo a la Systel Cuora Max y a la Cuora 2.
      </p>
      {showNeoSteps && (
        <details>
          <summary>Systel Cuora Neo: ponerlo a mano (una sola vez)</summary>
          <ol style={{ fontSize: 13 }}>
            <li>Tocá la tecla de menú, elegí el usuario, escribí la contraseña y tocá <b>Aceptar</b>.</li>
            <li>Entrá a <b>Configuración</b> (abajo a la derecha) y tocá <b>Códigos de Barra</b>.</li>
            <li>En <b>Tipo</b> elegí <b>Pesable</b>.</li>
            <li>Armá los campos A, B y C: <b>números fijos "25"</b> (2 cifras), <b>Código de PLU</b> (5 cifras) y <b>Cantidad</b> (5 cifras). En <b>Resultado</b> tiene que verse 2 5 P P P P P C C C C C.</li>
            <li>Tocá <b>Guardar</b> y después hacé la prueba de abajo.</li>
          </ol>
        </details>
      )}
      <p style={{ fontSize: 13, marginBottom: 4 }}><b>Prueba de etiqueta:</b> pesá algo, imprimí la etiqueta, escaneala y escribí lo que dice el papel.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input aria-label="Código escaneado" placeholder="Escaneá la etiqueta" value={scanned} onChange={(e) => { setScanned(e.target.value); setResult(null); }} />
        <input aria-label="N.º de producto impreso" placeholder="N.º de producto" inputMode="numeric" style={{ width: 130 }} value={plu} onChange={(e) => { setPlu(e.target.value); setResult(null); }} />
        <input aria-label="Kilos impresos" placeholder="Kilos (ej. 0,215)" inputMode="decimal" style={{ width: 130 }} value={kilos} onChange={(e) => { setKilos(e.target.value); setResult(null); }} />
        <button type="button" className="secondary" onClick={() => setResult(checkUniqueLabel(scanned, plu, kilos))}>Comprobar</button>
      </div>
      {result && <p role="status" style={{ color: result.ok ? "var(--ok, #157347)" : "var(--danger, #b42318)", fontSize: 13 }}>{result.message}</p>}
    </section>
  );
}
