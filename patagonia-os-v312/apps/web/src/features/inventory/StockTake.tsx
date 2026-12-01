import { useEffect, useMemo, useRef, useState } from "react";
import type { Product } from "@patagonia/domain";
import { demoProducts } from "../../lib/demo-data";
import { isSupabaseConfigured } from "../../lib/supabase";
import { useActiveBranch } from "../branches/BranchProvider";
import { barcodeMap, type ProductBarcode } from "../products/barcode-scan";
import { listBarcodes } from "../products/barcodes-service";
import { adjustStockCounts } from "../purchases/purchase-orders-service";
import { resolveProductScan } from "../purchases/scan-resolve-product";
import { quantityNumber } from "../sale/quantity";
import { formatMoney } from "../shifts/format";
import { listProductsForBranch } from "./inventory-service";
import { stockTakeDiff } from "./stock-take";

// Inventario con lector (migración 256, Sistema Supermercado): se escanea góndola por góndola y cada escaneo suma uno
// (o lo que trae la caja, o "12*código"). Se ven las diferencias con el sistema y se ajusta todo junto. Lo que no se
// escaneó no se toca. El conteo queda guardado en esta PC hasta ajustarlo.

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);
const qty = (n: number) => n.toLocaleString("es-AR", { maximumFractionDigits: 3 });
const DRAFT = (branchId: string) => `patagonia-stock-take-${branchId}`;

function loadDraft(branchId: string): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(DRAFT(branchId)) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
}
function saveDraft(branchId: string, counts: Record<string, number>) {
  try {
    if (Object.keys(counts).length === 0) localStorage.removeItem(DRAFT(branchId));
    else localStorage.setItem(DRAFT(branchId), JSON.stringify(counts));
  } catch {
    // sin almacenamiento: el conteo vive mientras la pantalla esté abierta
  }
}

export function StockTake() {
  const { branchId } = useActiveBranch();
  const [products, setProducts] = useState<Product[]>([]);
  const [barcodes, setBarcodes] = useState<ProductBarcode[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>(() => (branchId ? loadDraft(branchId) : {}));
  const [scan, setScan] = useState("");
  const [reason, setReason] = useState("Inventario");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [onlyDiff, setOnlyDiff] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!branchId) return;
    setCounts(loadDraft(branchId));
    void (isSupabaseConfigured ? listProductsForBranch(branchId) : Promise.resolve(demoProducts)).then(setProducts).catch((err) => setMessage(errorText(err, "No se pudieron cargar los productos.")));
    void listBarcodes().then(setBarcodes).catch(() => undefined);
  }, [branchId]);
  useEffect(() => {
    if (branchId) saveDraft(branchId, counts);
  }, [branchId, counts]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const byCode = useMemo(() => barcodeMap(barcodes), [barcodes]);
  const rows = stockTakeDiff(counts, products);
  const shown = (onlyDiff ? rows.filter((r) => r.diff !== 0) : rows).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const totalValue = rows.reduce((t, r) => t + r.value, 0);

  function onScan() {
    const hit = resolveProductScan(scan, products, byCode);
    setScan("");
    if (!hit) return setMessage("Ese código no es de ningún producto. Cargalo en Precios → Códigos de barras.");
    const p = productById.get(hit.productId);
    setCounts((c) => ({ ...c, [hit.productId]: Math.round(((c[hit.productId] ?? 0) + hit.quantity) * 1000) / 1000 }));
    setMessage(`${p?.name ?? "Producto"}: ${qty((counts[hit.productId] ?? 0) + hit.quantity)} contados.`);
    scanRef.current?.focus();
  }

  async function apply() {
    if (!branchId || rows.length === 0) return;
    if (!reason.trim()) return setMessage("Escribí el motivo (por ejemplo, Inventario mensual).");
    if (!window.confirm(`Se ajusta el stock de ${rows.filter((r) => r.diff !== 0).length} productos a lo contado (diferencia ${formatMoney(totalValue)} al costo). Lo que no se contó no se toca. ¿Seguir?`)) return;
    setBusy(true);
    try {
      const r = await adjustStockCounts(branchId, rows.map((x) => ({ productId: x.productId, counted: x.counted })), reason.trim());
      setCounts({});
      setProducts(await listProductsForBranch(branchId));
      setMessage(`Listo: ${r.counted} productos contados, ${r.changed} con el stock corregido. Queda en Auditoría y en Reportes → Resultado (ajustes).`);
    } catch (err) {
      setMessage(errorText(err, "No se pudo ajustar."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">STOCK</p>
          <h1>Inventario con lector</h1>
          <p className="muted">Escaneá góndola por góndola: cada escaneo suma uno (o lo que trae la caja). Al final ajustás todo junto. Lo que no escaneás no se toca.</p>
        </div>
      </header>
      {message && <div className="message">{message}</div>}

      <section className="panel">
        <div className="form-grid no-stack" style={{ alignItems: "end" }}>
          <label>Escaneá<input ref={scanRef} autoFocus inputMode="numeric" value={scan} placeholder="Código o 12*código y Enter" onChange={(e) => setScan(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onScan()} /></label>
          <label>Motivo<input value={reason} maxLength={150} onChange={(e) => setReason(e.target.value)} /></label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} /> Solo con diferencia</label>
        </div>
        {rows.length === 0 ? (
          <p className="muted" style={{ marginTop: 12 }}>Todavía no se contó nada.</p>
        ) : (
          <>
            <div className="table-scroll" style={{ marginTop: 12 }}>
              <table className="data-table">
                <thead><tr><th>Producto</th><th className="num">Sistema</th><th className="num">Contado</th><th className="num">Diferencia</th><th className="num">Al costo</th><th></th></tr></thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.productId} style={{ background: r.diff < 0 ? "#fff1f1" : r.diff > 0 ? "#f1fff4" : undefined }}>
                      <td>{productById.get(r.productId)?.name ?? "Producto"}</td>
                      <td className="num">{qty(r.system)}</td>
                      <td className="num">
                        <input inputMode="decimal" style={{ width: 80 }} value={String(r.counted).replace(".", ",")}
                          onChange={(e) => setCounts((c) => ({ ...c, [r.productId]: quantityNumber(e.target.value) || 0 }))} />
                      </td>
                      <td className="num">{r.diff > 0 ? "+" : ""}{qty(r.diff)}</td>
                      <td className="num">{formatMoney(r.value)}</td>
                      <td><button type="button" className="link-button" onClick={() => setCounts((c) => { const n = { ...c }; delete n[r.productId]; return n; })}>Sacar</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="form-actions" style={{ marginTop: 12 }}>
              <button type="button" disabled={busy || !isSupabaseConfigured} onClick={() => void apply()}>{busy ? "Ajustando…" : `Ajustar ${rows.length} productos`}</button>
              <button type="button" className="secondary" onClick={() => window.confirm("¿Borrar todo lo contado?") && setCounts({})}>Empezar de nuevo</button>
              <span className="muted">Diferencia total al costo: <strong>{formatMoney(totalValue)}</strong></span>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
