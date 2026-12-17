import { useState } from "react";
import type { EngineProduct, ScaleCatalogEntry } from "./engine/types";
import { verifiedUnitDivisor, verifyTemplates, type SampleKind } from "./sale/pilot-decode";
import { publishPilot, togglePilot, type PilotItem, type PilotRow, type PilotSettings } from "./sale/pilot-service";
import { parseTemplate, readFields } from "./sale/label-template";
import { quantityFromAmount } from "./sale/profile";
import { useScalePilot, type PilotScope } from "./sale/use-scale-pilot";

const kinds: SampleKind[] = ["weighed", "unit", "total"];
const labels = { weighed: "Artículo por peso", unit: "Artículo por unidad", total: "TOTAL" };
const empty = { barcode: "", plu: "", quantity: "", amount: "", articles: "", scaleNumber: "" };
const asNumber = (raw: string) => Number(raw.trim().replace(",", "."));

function suggested(row: PilotRow, kind: SampleKind): string[] {
  if (row.pilot?.[kind]) return [row.pilot[kind]!];
  if (row[kind]) return [row[kind]!];
  if (row.family === "systel") return kind === "total"
    ? ["22AAIIIIIIII", "22BBIIIIIIII"] : [kind === "weighed" ? "20PPPPCCCCCC" : "21PPPPCCCCCC"];
  const aura = /aura/i.test(row.model ?? "");
  if (kind === "total") return aura ? ["00000IIIIIII", "0000IIIIIIII", "22998IIIIIII", "2099998IIIII", "209998IIIIII", "20998IIIIIII", "2999998IIIII", "299998IIIIII", "29998IIIIIII"] : [];
  const prefix = kind === "weighed" ? "20" : "21";
  return aura
    ? (kind === "weighed" ? ["22PPPIIIIIII", "20PPPPCCCCII", "20PPPPCCCCCC", "20PPPIIIIIII", "20PPPPPIIIII", "20PPPPIIIIII", "2PPPPPPCCCCC"] : ["22PPPIIIIIII", "21PPPPCCCCCC", "20PPPIIIIIII"])
    : [`${prefix}PPPPCCCCCC`, `${prefix}PPPPCCCCII`, `${prefix}PPPPPIIIII`, `${prefix}PPPIIIIIII`, "2PPPPPPCCCCC"];
}

export function ScaleTicketPilot({ scope, products, detected }: {
  scope: PilotScope;
  products: EngineProduct[];
  detected: { key: string; catalog: ScaleCatalogEntry[]; formats?: { weighed: string | null; unit: string | null; total: string | null } | null } | null;
}) {
  const read = useScalePilot(scope);
  const snapshot = "snapshot" in read ? read.snapshot : null;
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const row = snapshot?.profiles.find((r) => r.key === editing);
  async function toggle() {
    if (!snapshot) return;
    const enabled = !snapshot.enabled;
    if (!window.confirm(enabled ? "¿Activar la lectura piloto solo en esta sucursal? Las balanzas sin un perfil publicado siguen usando el lector anterior." : "¿Volver al lector anterior en esta sucursal? Los perfiles se conservan.")) return;
    setBusy(true);
    setMessage("");
    try { await togglePilot(scope.branch, enabled); setEditing(null); }
    catch (err) { setMessage(err instanceof Error ? err.message : "No se pudo cambiar el piloto."); }
    finally { setBusy(false); }
  }
  return (
    <section className="my-scale-body" aria-label="Piloto de lectura de tickets">
      <strong>Lectura de tickets por balanza</strong>
      {!snapshot ? <p>{read.kind === "loading" ? "Cargando configuración…" : "Sin acceso a los perfiles de esta sucursal."}</p>
        : <>
          <p>{snapshot.enabled ? "Piloto activo en esta sucursal." : "Piloto desactivado en esta sucursal."}</p>
          <button type="button" className="secondary" disabled={busy || read.kind !== "online"}
            onClick={() => void toggle()}>{snapshot.enabled ? "Desactivar piloto" : "Activar piloto"}</button>
        </>}
      {read.kind === "cached" && <p>Mostrando la última copia de esta sucursal. Para publicar cambios, recuperá la conexión.</p>}
      {snapshot?.enabled && (snapshot.profiles.length ? <ul>
        {snapshot.profiles.map((r) => <li key={r.key}>
          {r.name} · {r.pilot ? `Verificada · revisión ${r.pilot.revision}` : "Pendiente de verificar"}
          {" "}<button type="button" className="secondary" disabled={read.kind !== "online"}
            onClick={() => setEditing(r.key)}>Configurar tickets</button>
        </li>)}
      </ul> : <p>No hay balanzas activas registradas en esta sucursal.</p>)}
      {row && read.kind === "online" && <PilotEditor key={`${scope.branch}:${row.key}:${row.pilot?.revision ?? 0}`}
        row={row} products={products} detected={detected?.key === row.key ? detected : null}
        branch={scope.branch} finish={(m) => { setMessage(m); setEditing(null); }} />}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

function PilotEditor({ row, products, detected, branch, finish }: {
  row: PilotRow; products: EngineProduct[]; branch: string;
  detected: Parameters<typeof ScaleTicketPilot>[0]["detected"]; finish: (message: string) => void;
}) {
  const [formats, setFormats] = useState(() => Object.fromEntries(kinds.map((k) => [k, detected?.formats?.[k] && !row.pilot?.[k]
    ? detected.formats[k] : suggested(row, k).join(" ")])) as Record<SampleKind, string>);
  const [samples, setSamples] = useState<PilotSettings["samples"]>(row.pilot?.samples ?? {});
  const decimals = row.pilot?.decimals ?? (row.family === "kretz" ? 2 : row.decimals);
  const [decimalsByKind, setDecimalsByKind] = useState(row.pilot?.amountDecimalsByKind ?? {});
  const [mode, setMode] = useState<PilotSettings["totalMode"]>(row.pilot?.totalMode ?? (row.family === "kretz" ? "charge" : "items"));
  const [kind, setKind] = useState<SampleKind>("weighed");
  const [sample, setSample] = useState(empty);
  const [items, setItems] = useState<PilotItem[]>(() => {
    const saved = new Map(row.items.map((i) => [i.code, i]));
    for (const entry of detected?.catalog ?? []) if (!saved.has(entry.number)) saved.set(entry.number, {
      code: entry.number, name: entry.name, saleType: entry.byWeight ? "P" : "U",
      prices: [entry.price], eanType: null, eanConfig: null, kind: "none", productId: null,
    });
    return [...saved.values()].sort((a, b) => a.code - b.code);
  });
  const [newPlu, setNewPlu] = useState("");
  const [productId, setProductId] = useState("");
  const [price, setPrice] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const activeProducts = products.filter((p) => p.active !== false);
  const matching = (k: SampleKind, input = samples[k] ?? []) =>
    verifyTemplates(k, formats[k].toUpperCase().trim().split(/[\s,;]+/).filter(Boolean), input, decimalsByKind[k] ?? decimals);

  function addSample() {
    const barcode = sample.barcode.trim();
    const qty = sample.quantity.trim() ? asNumber(sample.quantity) : undefined;
    const amount = sample.amount.trim() ? asNumber(sample.amount) : undefined;
    const plu = sample.plu.trim() ? asNumber(sample.plu) : undefined;
    if (!/^\d{13}$/.test(barcode) ||
      (kind !== "total" && (!Number.isInteger(plu) || !(plu! > 0) || !(qty && qty > 0))) ||
      !(amount && amount > 0)) {
      setMessage("Copiá el código de 13 dígitos y los valores impresos que pide la muestra."); return;
    }
    const current = samples[kind] ?? [];
    if (current.some((s) => s.barcode === barcode)) { setMessage("Usá otra etiqueta con un código distinto."); return; }
    if (current.length === 12) { setMessage("Ya hay 12 muestras. Borrá las muestras de este tipo para empezar de nuevo."); return; }
    const articles = sample.articles.trim() ? asNumber(sample.articles) : undefined;
    const scaleNumber = sample.scaleNumber.trim() ? asNumber(sample.scaleNumber) : undefined;
    if ((articles !== undefined && !(Number.isInteger(articles) && articles > 0)) ||
      (scaleNumber !== undefined && !(Number.isInteger(scaleNumber) && scaleNumber >= 0))) {
      setMessage("Ingresá números enteros para artículos y número de balanza."); return;
    }
    const next = [...current, { barcode, plu, quantity: qty, amount, articles, scaleNumber }];
    const found = matching(kind, next);
    if (!found.length) { setMessage("La muestra no coincide con los formatos y valores ingresados. Revisalos o ingresá el formato informado por la balanza."); return; }
    setSamples({ ...samples, [kind]: next });
    setSample(empty);
    setMessage(found.length === 1 ? `Formato verificado: ${found[0]}.` : "Coincide con varios formatos. Escaneá otra etiqueta con un PLU, peso o importe distinto.");
  }

  function addLink() {
    const code = asNumber(newPlu);
    const p = activeProducts.find((x) => x.id === productId);
    const existing = items.find((i) => i.code === code);
    const scalePrice = price.trim() ? asNumber(price) : existing?.prices[0];
    if (!p || !Number.isInteger(code) || code < 1 || code > 999999 || !(scalePrice && scalePrice > 0)) {
      setMessage("Elegí un producto y completá el PLU y el precio que marca la balanza."); return;
    }
    if (existing && (existing.saleType === "U") === (p.unit === "kg")) {
      setMessage("Ese producto no tiene la misma unidad que el PLU de la balanza."); return;
    }
    const item: PilotItem = { code, name: existing?.name ?? p.name, saleType: existing?.saleType ?? (p.unit === "kg" ? "P" : "U"),
      prices: price.trim() ? [scalePrice, ...(existing?.prices.slice(1) ?? [])] : existing?.prices ?? [scalePrice], eanType: existing?.eanType ?? null, eanConfig: existing?.eanConfig ?? null,
      kind: "product", productId: p.id };
    setItems((current) => [...current.filter((i) => i.code !== code), item].sort((a, b) => a.code - b.code));
    setNewPlu(""); setProductId(""); setPrice(""); setMessage("");
  }

  async function save() {
    const checks = kinds.map((k) => matching(k));
    if (checks.some((c, i) => (samples[kinds[i]]?.length ?? 0) > 0 && c.length !== 1) || !checks.some((c) => c.length === 1)) {
      setMessage("Verificá un único formato para cada tipo que vayas a usar. Si hay empate, cargá otra muestra."); return;
    }
    const [weighed, unit, total] = checks.map((c) => c[0] ?? null);
    const unitDivisor = verifiedUnitDivisor(unit, samples.unit ?? []) ?? undefined;
    if (parseTemplate(unit)?.fields.C && !unitDivisor) {
      setMessage("Las muestras no coinciden en cómo codifica las unidades. Revisá la cantidad impresa o volvé a tomar las muestras de unitarios."); return;
    }
    if (weighed && !items.some((i) => i.kind === "product" && i.saleType !== "U") ||
        unit && !items.some((i) => i.kind === "product" && i.saleType === "U")) {
      setMessage("Vinculá al menos un PLU de cada tipo de artículo que verificaste."); return;
    }
    for (const k of ["weighed", "unit"] as const) {
      const format = parseTemplate(k === "weighed" ? weighed : unit);
      if (!format || format.fields.C || !format.fields.I) continue;
      for (const label of samples[k] ?? []) {
        const item = items.find((i) => i.code === label.plu && i.kind === "product");
        const amount = (readFields(label.barcode, format)?.I ?? 0) / 10 ** (decimalsByKind[k] ?? decimals);
        const derived = item ? quantityFromAmount(item, amount) : null;
        if (derived === null || label.quantity === undefined || Math.abs(derived - label.quantity) > (k === "weighed" ? .0010001 : 0)) {
          setMessage(`El código del PLU ${label.plu} solo trae importe. Vinculalo con el precio que usa la balanza y verificá que coincida con la cantidad del papel.`); return;
        }
      }
    }
    setBusy(true); setMessage("");
    try {
      await publishPilot(branch, row.key, row.pilot?.revision ?? 0, { weighed, unit, total, decimals, amountDecimalsByKind: decimalsByKind, unitDivisor, totalMode: mode, samples }, items);
      finish(`Perfil de ${row.name} publicado para esta sucursal.`);
    } catch (err) { setMessage(err instanceof Error ? err.message : "No se pudo publicar el perfil."); }
    finally { setBusy(false); }
  }

  return (
    <div>
      <h3>{row.name}: verificar cómo imprime</h3>
      <p>Usá las etiquetas que ya salen de esta balanza. No se modifica nada en el equipo.</p>
      <label>Tipo de código <select value={kind} onChange={(e) => { setKind(e.target.value as SampleKind); setSample(empty); }}>
        {kinds.map((k) => <option key={k} value={k}>{labels[k]}</option>)}
      </select></label>
      <label>Formatos posibles <input value={formats[kind]} onChange={(e) => setFormats({ ...formats, [kind]: e.target.value })} /></label>
      <p className="muted">Separá por espacios. P: PLU, C: cantidad, I: importe, A: artículos, B: número de balanza.</p>
      <label>Decimales de importe en el código <select value={decimalsByKind[kind] ?? decimals} onChange={(e) => setDecimalsByKind({ ...decimalsByKind, [kind]: Number(e.target.value) })}>
        {[0, 1, 2].map((d) => <option key={d}>{d}</option>)}
      </select></label>
      <label>Código escaneado <input inputMode="numeric" value={sample.barcode}
        onChange={(e) => setSample({ ...sample, barcode: e.target.value })}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addSample(); } }} /></label>
      {kind !== "total" && <>
        <label>PLU de la balanza <input inputMode="numeric" value={sample.plu} onChange={(e) => setSample({ ...sample, plu: e.target.value })} /></label>
        <label>{kind === "weighed" ? "Kilos impresos" : "Unidades impresas"} <input inputMode="decimal" value={sample.quantity} onChange={(e) => setSample({ ...sample, quantity: e.target.value })} /></label>
      </>}
      {kind === "total" && <label>Cantidad de artículos (si figura) <input inputMode="numeric" value={sample.articles} onChange={(e) => setSample({ ...sample, articles: e.target.value })} /></label>}
      <label>Número de balanza (si figura) <input inputMode="numeric" value={sample.scaleNumber} onChange={(e) => setSample({ ...sample, scaleNumber: e.target.value })} /></label>
      <label>Importe impreso <input inputMode="decimal" value={sample.amount} onChange={(e) => setSample({ ...sample, amount: e.target.value })} /></label>
      <button type="button" className="secondary" onClick={addSample}>Verificar muestra</button>
      {!!samples[kind]?.length && <button type="button" className="secondary" onClick={() => setSamples({ ...samples, [kind]: [] })}>Borrar muestras de este tipo</button>}
      <ul>{kinds.map((k) => <li key={k}>{labels[k]}: {samples[k]?.length ?? 0} muestras · {matching(k).join(" / ") || "sin verificar"}</li>)}</ul>
      <label>Al escanear el TOTAL <select value={mode} onChange={(e) => setMode(e.target.value as PilotSettings["totalMode"])}>
        <option value="items">Informar: se cobran los artículos por separado</option>
        <option value="charge">Cargar el importe sin descontar stock</option>
      </select></label>
      <h4>Vínculos por PLU para esta balanza</h4>
      <label>PLU <input inputMode="numeric" value={newPlu} onChange={(e) => setNewPlu(e.target.value)} /></label>
      <label>Producto de Patagonia <select value={productId} onChange={(e) => setProductId(e.target.value)}>
        <option value="">Elegí un producto</option>{activeProducts.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
      </select></label>
      <label>Precio en la balanza <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
      <button type="button" className="secondary" onClick={addLink}>Preparar vínculo</button>
      <details><summary>PLUs de la balanza ({items.length})</summary>
        <ul>{items.map((i) => <li key={i.code}>{i.code} · {i.name} → {activeProducts.find((p) => p.id === i.productId)?.name ?? (i.kind === "libre" ? "venta libre" : "sin vínculo")}
          {" "}{i.productId && <button type="button" className="secondary" onClick={() => setItems((old) => old.map((it) => it.code === i.code ? { ...it, kind: "none", productId: null } : it))}>Quitar vínculo</button>}
        </li>)}</ul>
      </details>
      <button type="button" className="my-scale-primary" disabled={busy} onClick={() => void save()}>Publicar perfil y vínculos</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => finish("")}>Cerrar sin guardar</button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
