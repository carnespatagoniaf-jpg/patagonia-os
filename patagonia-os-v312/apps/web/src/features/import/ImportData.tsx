import { useEffect, useMemo, useState } from "react";
import { useActiveBranch } from "../branches/BranchProvider";
import { useAuth } from "../auth/AuthProvider";
import { FIAMBRERIA_PRODUCTS_TEMPLATE } from "../products/fiambreria";
import { can, isFiambreria, isSupermercado } from "../auth/permissions";
import { listBarcodes } from "../products/barcodes-service";
import { downloadCsv, toCsv } from "../../lib/csv";
import { isSupabaseConfigured } from "../../lib/supabase";
import { listProductsForBranch, setProductsVatRate } from "../inventory/inventory-service";
import { listSuppliers } from "../purchases/suppliers-service";
import { listCustomers } from "../customers/customers-service";
import { importCustomers, importProducts, importSuppliers, type ImportCounts } from "./import-service";
import { chunks, IMPORT_CHUNK } from "./import-chunks";
import { buildPriceListTable, type ReadPriceItem } from "./price-list-photo";
import { readPriceListFile } from "./price-list-reader-service";
import {
  mapBarcodesToCodes,
  FIELD_LABELS,
  TEMPLATES,
  buildCustomerRows,
  buildProductRows,
  buildSupplierRows,
  convertScaleExport,
  decodeFileBytes,
  mapColumns,
  parseDelimited,
  summarize,
  type Cell,
  type ImportKind,
  type ImportRow,
  type ProductPayload,
  type RowStatus,
  type Table
} from "./import-parse";

const KIND_LABELS: Record<ImportKind, string> = { products: "Productos", suppliers: "Proveedores", customers: "Clientes" };
const STATUS_LABELS: Record<RowStatus, string> = { new: "Nuevo", update: "Actualiza", skip: "Ya existe", error: "Error" };
const PREVIEW_LIMIT = 300;

export function ImportData() {
  const { branchId, activeBranch } = useActiveBranch();
  const { profile } = useAuth();
  const [barcodeToCode, setBarcodeToCode] = useState<Map<string, string>>(new Map());
  /** Productos propios de cada local (migración 244): lo importado queda solo para el local activo. */
  const perBranchProducts = Boolean(profile?.features?.includes("productos_por_local"));
  const [kind, setKind] = useState<ImportKind>("products");
  const [table, setTable] = useState<Table | null>(null);
  const [fileName, setFileName] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [updateExisting, setUpdateExisting] = useState(false);
  const [existing, setExisting] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ counts: ImportCounts; kind: ImportKind } | null>(null);
  /** Si el archivo vino de un programa de balanza (sin encabezados), cuál. */
  const [scaleSource, setScaleSource] = useState<string | null>(null);
  /** Importaciones grandes (se mandan en tandas): cuántas filas van. */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /** Lo que avisó la lectura de la foto de la lista de precios (si los datos vinieron de ahí). */
  const [photoNotes, setPhotoNotes] = useState<string[] | null>(null);
  const [photoProgress, setPhotoProgress] = useState("");

  async function loadExisting(target: ImportKind) {
    if (!isSupabaseConfigured) return setExisting(new Set());
    try {
      if (target === "products") {
        if (!branchId) return;
        const list = await listProductsForBranch(branchId, true);
        setExisting(new Set(list.map((p) => p.code.toLowerCase())));
        // Supermercado (255): la lista del proveedor suele venir con el código de barras: se traduce al código interno.
        if (isSupermercado(profile)) {
          const codeById = new Map(list.map((p) => [p.id, p.code]));
          const barcodes = await listBarcodes().catch(() => []);
          setBarcodeToCode(new Map(barcodes.filter((b) => codeById.has(b.productId)).map((b) => [b.barcode, codeById.get(b.productId) as string])));
        }
      } else if (target === "suppliers") {
        setExisting(new Set((await listSuppliers(true)).map((s) => s.name.trim().toLowerCase())));
      } else {
        setExisting(new Set((await listCustomers(true)).map((c) => c.name.trim().toLowerCase())));
      }
    } catch {
      setExisting(new Set());
    }
  }

  useEffect(() => {
    void loadExisting(kind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, branchId]);

  function reset(nextKind?: ImportKind) {
    setTable(null);
    setScaleSource(null);
    setPhotoNotes(null);
    setFileName("");
    setPasteText("");
    setError("");
    setResult(null);
    if (nextKind) setKind(nextKind);
  }

  function downloadTemplate() {
    const t = TEMPLATES[kind];
    // Sistema Fiambrería (250): la plantilla de productos viene con fiambres, quesos y almacén.
    const fiambreria = kind === "products" && isFiambreria(profile);
    downloadCsv(fiambreria ? "plantilla-productos-fiambreria.csv" : `plantilla-${kind}.csv`, toCsv(t.headers, fiambreria ? FIAMBRERIA_PRODUCTS_TEMPLATE : t.rows));
  }

  async function handleFile(file: File) {
    setError("");
    setResult(null);
    try {
      let data: Table;
      if (/\.xlsx$/i.test(file.name)) {
        const { readSheet } = await import("read-excel-file/browser");
        data = (await readSheet(file)) as Cell[][];
      } else if (/\.xls$/i.test(file.name)) {
        throw new Error('Ese es un Excel viejo (.xls). Abrilo en Excel y guardalo como "Libro de Excel (.xlsx)" o como "CSV" y subilo de nuevo.');
      } else {
        data = parseDelimited(decodeFileBytes(await file.arrayBuffer()));
      }
      const scale = kind === "products" ? convertScaleExport(data) : null;
      if (scale) data = scale.table;
      setScaleSource(scale?.source ?? null);
      setPhotoNotes(null);
      if (data.length < 2) throw new Error("El archivo no tiene filas de datos (tiene que haber una fila de encabezados y al menos una fila más).");
      setFileName(file.name);
      setTable(data);
    } catch (err) {
      setTable(null);
      setError(err instanceof Error ? err.message : "No se pudo leer el archivo.");
    }
  }

  /** Fotos (o PDF) de la lista de precios: la misma vista previa que un Excel. */
  async function handlePhotos(files: File[]) {
    if (files.length === 0 || photoProgress) return;
    setError("");
    setResult(null);
    setTable(null);
    setScaleSource(null);
    setPhotoNotes(null);
    try {
      if (!branchId) throw new Error("Elegí una sucursal primero.");
      const items: ReadPriceItem[] = [];
      const notes: string[] = [];
      const prefix = (i: number) => (files.length > 1 ? `Foto ${i + 1}: ` : "");
      for (const [i, file] of files.entries()) {
        setPhotoProgress(files.length > 1 ? `Leyendo la foto ${i + 1} de ${files.length}…` : "Leyendo la foto…");
        const list = await readPriceListFile(file);
        items.push(...list.items);
        notes.push(...list.warnings.map((w) => prefix(i) + w));
        if (list.items.length === 0 && list.warnings.length === 0) notes.push(`${prefix(i)}no se encontraron productos con precio.`);
      }
      if (items.length === 0) throw new Error(["No se encontraron productos con precio en la foto.", ...notes].join(" "));
      const current = (await listProductsForBranch(branchId, true)).map((p) => ({ code: p.code, name: p.name }));
      const built = buildPriceListTable(items, current);
      if (built.duplicates > 0) notes.push(`${built.duplicates} repetido(s) entre las fotos: quedó el primero.`);
      if (built.matchedExisting > 0) {
        notes.push(`${built.matchedExisting} ya estaba(n) cargado(s) con el mismo nombre: se les actualiza el precio.`);
        setUpdateExisting(true);
      }
      setPhotoNotes(notes);
      setFileName(files.length > 1 ? `${files.length} fotos de la lista de precios` : "foto de la lista de precios");
      setTable(built.table);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo leer la foto.");
    } finally {
      setPhotoProgress("");
    }
  }

  function handlePaste() {
    setError("");
    setResult(null);
    let data: Table = parseDelimited(pasteText);
    const scale = kind === "products" ? convertScaleExport(data) : null;
    if (scale) data = scale.table;
    setScaleSource(scale?.source ?? null);
    setPhotoNotes(null);
    if (data.length < 2) {
      setTable(null);
      setError("Pegá la fila de encabezados y al menos una fila de datos, copiadas desde Excel.");
      return;
    }
    setFileName("datos pegados");
    setTable(data);
  }

  const mapping = useMemo(() => (table ? mapColumns(kind, table[0]) : null), [table, kind]);

  const barcodeMapping = useMemo(
    () => (table && mapping && kind === "products" ? mapBarcodesToCodes(table, mapping, barcodeToCode, existing) : null),
    [table, mapping, kind, barcodeToCode, existing]
  );
  const rows = useMemo((): ImportRow<unknown>[] => {
    if (!table || !mapping || mapping.missingRequired.length > 0) return [];
    if (kind === "products") return buildProductRows(barcodeMapping?.table ?? table, mapping, existing, updateExisting);
    if (kind === "suppliers") return buildSupplierRows(table, mapping, existing);
    return buildCustomerRows(table, mapping, existing);
  }, [table, mapping, kind, existing, updateExisting, barcodeMapping]);

  const summary = summarize(rows);
  const sendable = rows.filter((r) => r.status === "new" || r.status === "update");

  async function handleImport() {
    if (busy || sendable.length === 0) return;
    if (!window.confirm(`Vas a importar ${sendable.length} ${KIND_LABELS[kind].toLowerCase()}${summary.errors > 0 ? ` (las ${summary.errors} filas con error no se importan)` : ""}. Queda registrado en Auditoría. ¿Seguir?`)) return;
    setBusy(true);
    setError("");
    try {
      const payloads = sendable.map((r) => r.payload);
      const onProgress = (done: number, total: number) => setProgress(total > IMPORT_CHUNK ? { done, total } : null);
      let counts: ImportCounts;
      if (kind === "products") {
        if (!branchId) throw new Error("Elegí una sucursal primero.");
        counts = await importProducts(branchId, payloads as never, updateExisting, onProgress);
        // IVA por producto (columna "IVA", opcional): se pone por código, una llamada por alícuota.
        const byRate = new Map<number, string[]>();
        for (const p of payloads as ProductPayload[]) {
          if (p.vat_rate === null) continue;
          byRate.set(p.vat_rate, [...(byRate.get(p.vat_rate) ?? []), p.code]);
        }
        for (const [rate, codes] of byRate) {
          for (const part of chunks(codes, 5000)) await setProductsVatRate({ codes: part, rate, branchId: perBranchProducts ? branchId : null });
        }
      } else if (kind === "suppliers") {
        counts = await importSuppliers(payloads as never, onProgress);
      } else {
        if (!branchId) throw new Error("Elegí una sucursal primero.");
        counts = await importCustomers(branchId, payloads as never, onProgress);
      }
      setResult({ counts, kind });
      setTable(null);
      setFileName("");
      setPasteText("");
      await loadExisting(kind);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo importar.");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">IMPORTAR</p>
          <h1>Importar desde Excel</h1>
          <p className="muted">Cargá muchos productos, proveedores o clientes de una sola vez, sin tipearlos uno por uno.</p>
        </div>
      </header>

      <section className="panel">
        <div className="import-tabs">
          {(Object.keys(KIND_LABELS) as ImportKind[]).filter((k) => k !== "customers" || can(profile, "customers.manage")).map((k) => (
            <button key={k} className={k === kind ? "" : "secondary"} onClick={() => reset(k)}>{KIND_LABELS[k]}</button>
          ))}
        </div>

        {kind === "products" && (
          <div className="import-photo">
            <p style={{ margin: "0 0 6px" }}>
              <strong>¿No tenés Excel?</strong> Sacale una foto a la lista de precios (impresa, escrita a mano o la pizarra) y el sistema arma los productos solo.
              Si son varias hojas, elegí todas las fotos juntas.
            </p>
            <label className="import-file">
              <input
                type="file"
                accept="image/*,application/pdf"
                multiple
                disabled={Boolean(photoProgress)}
                onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ""; void handlePhotos(f); }}
              />
            </label>
            {photoProgress && <p className="muted" style={{ margin: "6px 0 0" }}>{photoProgress} (tarda unos segundos por foto)</p>}
            <p className="muted" style={{ margin: "8px 0 0", fontSize: 13 }}>
              ¿Ya los tenés cargados en la balanza (Kretz o Systel)? Conectala en <strong>Stock → Mis balanzas</strong> y tocá <strong>Traer productos a Patagonia</strong>: entran con el mismo número, nombre y precio.
            </p>
          </div>
        )}

        <ol className="import-steps">
          <li>
            <strong>Bajá la plantilla</strong> y completala con tus datos (o usá tu propio archivo: reconocemos columnas como Código, Nombre, Precio, Costo, Stock, Categoría).
            <div style={{ marginTop: 6 }}><button className="secondary" onClick={downloadTemplate}>Descargar plantilla de {KIND_LABELS[kind].toLowerCase()}</button></div>
          </li>
          <li>
            <strong>Subí el archivo</strong> (Excel <code>.xlsx</code> o <code>.csv</code>) o <strong>pegá</strong> las filas copiadas desde Excel.
            <div className="import-inputs">
              <label className="import-file">
                <input type="file" accept=".xlsx,.xls,.csv,.txt" onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleFile(f); e.target.value = ""; }} />
              </label>
              <textarea
                placeholder="…o pegá acá los datos copiados desde Excel (con la fila de encabezados)"
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                rows={3}
              />
              <div><button className="secondary" disabled={!pasteText.trim()} onClick={handlePaste}>Leer datos pegados</button></div>
            </div>
          </li>
          <li><strong>Revisá la vista previa</strong> y tocá Importar. Nada se guarda hasta ese momento.</li>
        </ol>

        {error && <p className="message warning">{error}</p>}
        {result && (
          <p className="message">
            Listo. {KIND_LABELS[result.kind]}: {result.counts.created} creados
            {result.kind === "products" ? `, ${result.counts.updated} actualizados` : ""}, {result.counts.skipped} ya existían y se saltearon
            {result.kind === "products" && result.counts.stockAdjusted > 0 ? `; stock inicial cargado en ${result.counts.stockAdjusted}` : ""}
            {result.counts.barcodes ? `; códigos de barras: ${result.counts.barcodes.added} nuevos${result.counts.barcodes.taken ? `, ${result.counts.barcodes.taken} ya eran de otro producto (no se tocaron)` : ""}${result.counts.barcodes.invalid ? `, ${result.counts.barcodes.invalid} no se pudieron cargar` : ""}` : ""}.
          </p>
        )}
      </section>

      {table && mapping && (
        <section className="panel" style={{ marginTop: 18 }}>
          <div className="panel-title">
            <h2>Vista previa · {fileName}</h2>
            <button className="secondary" onClick={() => reset()}>Empezar de nuevo</button>
          </div>

          {photoNotes && (
            <div className="message" style={{ margin: "0 0 8px" }}>
              <strong>Leído de la foto.</strong> Revisá los precios y si cada producto va por kg o por unidad antes de importar; después se pueden cambiar en Stock.
              {photoNotes.length > 0 && <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{photoNotes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
            </div>
          )}
          {scaleSource && (
            <p className="message" style={{ margin: "0 0 8px" }}>
              Archivo del {scaleSource}: se tomaron la sección (como categoría), el código PLU, el nombre, el precio y si va por peso o por unidad.
            </p>
          )}
          <p style={{ margin: "0 0 6px", fontSize: 14 }}>
            <strong>Columnas reconocidas:</strong>{" "}
            {Object.keys(mapping.columns).map((f) => FIELD_LABELS[f]).join(", ") || "ninguna"}
            {mapping.ignored.length > 0 && <span className="muted"> · Se ignoran: {mapping.ignored.join(", ")}</span>}
          </p>

          {mapping.missingRequired.length > 0 ? (
            <p className="message warning">
              Falta la columna {mapping.missingRequired.map((f) => `"${FIELD_LABELS[f]}"`).join(" y ")}. Agregala en la primera fila del archivo (podés usar la plantilla) y volvelo a subir.
            </p>
          ) : (
            <>
              {kind === "products" && perBranchProducts && (
                <p className="muted" style={{ margin: "6px 0", fontSize: 13 }}>
                  Los productos nuevos quedan solo para <strong>{activeBranch?.name ?? "este local"}</strong>. Los otros locales tienen su propia lista, aunque usen los mismos códigos.
                </p>
              )}
              {kind === "products" && (
                <label className="price-tools-check" style={{ margin: "6px 0" }}>
                  <input type="checkbox" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} />
                  Actualizar los productos que ya existen (nombre, costo, precio, mínimo y categoría; nunca la unidad)
                </label>
              )}
              {kind === "products" && mapping.columns.stock !== undefined && (
                <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>
                  La columna Stock deja el stock de cada producto en ese valor, en la sucursal activa.
                </p>
              )}

              <div className="import-summary">
                {barcodeMapping && barcodeMapping.mapped > 0 && <span className="import-chip import-update">{barcodeMapping.mapped} por código de barras</span>}
                <span className="import-chip import-new">{summary.created} nuevos</span>
                {kind === "products" && <span className="import-chip import-update">{summary.updated} se actualizan</span>}
                <span className="import-chip import-skip">{summary.skipped} ya existen</span>
                <span className="import-chip import-error">{summary.errors} con error</span>
              </div>

              <div className="import-preview">
                <table className="data-table">
                  <thead>
                    <tr><th>Fila</th><th>Dato</th>{kind === "products" && <th>Precio</th>}<th>Estado</th><th>Detalle</th></tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, PREVIEW_LIMIT).map((r) => (
                      <tr key={r.row}>
                        <td>{r.row}</td>
                        <td>{r.label}</td>
                        {kind === "products" && <td>{productPriceText(r.payload as ProductPayload | undefined)}</td>}
                        <td><span className={`import-chip import-${r.status}`}>{STATUS_LABELS[r.status]}</span></td>
                        <td className="muted" style={{ fontSize: 12 }}>{[...r.errors, ...r.warnings].join(" · ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length > PREVIEW_LIMIT && <p className="muted" style={{ padding: 8 }}>Mostrando las primeras {PREVIEW_LIMIT} de {rows.length} filas (se importan todas).</p>}
              </div>

              {summary.errors > 0 && <p className="muted" style={{ fontSize: 13 }}>Las filas con error no se importan. Corregilas en el archivo y subilo de nuevo cuando quieras.</p>}

              <button className="price-tools-apply" disabled={busy || sendable.length === 0} onClick={() => void handleImport()}>
                {busy ? (progress ? `Importando ${progress.done.toLocaleString("es-AR")} de ${progress.total.toLocaleString("es-AR")}…` : "Importando…") : sendable.length > 0 ? `Importar ${sendable.length} ${KIND_LABELS[kind].toLowerCase()}` : "No hay filas para importar"}
              </button>
            </>
          )}
        </section>
      )}
    </>
  );
}

/** "$12.500 / kg" para la vista previa de productos. */
function productPriceText(p: ProductPayload | undefined): string {
  if (!p || p.price_retail === null) return "";
  const unit = p.unit === "kg" ? "kg" : p.unit === "box" ? "caja" : "unidad";
  return `$${p.price_retail.toLocaleString("es-AR", { maximumFractionDigits: 2 })} / ${unit}`;
}
