import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Product } from "@patagonia/domain";
import { demoProducts } from "../../lib/demo-data";
import { isSupabaseConfigured } from "../../lib/supabase";
import { useActiveBranch } from "../branches/BranchProvider";
import { listProductsForBranch } from "../inventory/inventory-service";
import { quantityNumber } from "../sale/quantity";
import { ProductSearch, type PickableProduct } from "../transfers/ProductSearch";
import { barcodeMap, barcodeProblem, normalizeBarcode, type ProductBarcode } from "./barcode-scan";
import { listBarcodes, removeBarcode, setBarcode } from "./barcodes-service";

// Códigos de barras (migración 252, Sistema Supermercado): un producto puede tener varios (la unidad, el pack, la caja
// del proveedor). Se cargan escaneando: la pistola escribe el código y Enter; si no es de nadie, se elige el producto.

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);
const isTaken = (err: unknown) => (err as { hint?: string } | null)?.hint === "barcode_taken";

export function ProductBarcodes() {
  const { branchId } = useActiveBranch();
  const [products, setProducts] = useState<Product[]>([]);
  const [barcodes, setBarcodes] = useState<ProductBarcode[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [units, setUnits] = useState("1");
  const [filter, setFilter] = useState("");
  const scanRef = useRef<HTMLInputElement>(null);

  const reload = useCallback(async () => setBarcodes(await listBarcodes()), []);

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([isSupabaseConfigured ? listProductsForBranch(branchId) : Promise.resolve(demoProducts), listBarcodes()])
      .then(([p, b]) => {
        if (cancelled) return;
        setProducts(p.filter((x) => x.active !== false));
        setBarcodes(b);
      })
      .catch((err) => !cancelled && setMessage(errorText(err, "No se pudieron cargar los códigos.")))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [branchId]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const byCode = useMemo(() => barcodeMap(barcodes), [barcodes]);
  const pickable: PickableProduct[] = useMemo(() => products.map((p) => ({ id: p.id, name: p.name, code: p.code, unit: p.unit, stock: null })), [products]);
  const withCodes = useMemo(() => {
    const byProduct = new Map<string, ProductBarcode[]>();
    for (const b of barcodes) byProduct.set(b.productId, [...(byProduct.get(b.productId) ?? []), b]);
    const q = filter.trim().toLowerCase();
    return [...byProduct.entries()]
      .map(([productId, list]) => ({ product: productById.get(productId), list }))
      .filter((r) => !q || (r.product?.name ?? "").toLowerCase().includes(q) || r.list.some((b) => b.barcode.includes(q)))
      .sort((a, b) => (a.product?.name ?? "").localeCompare(b.product?.name ?? ""));
  }, [barcodes, productById, filter]);
  const withoutCodes = products.filter((p) => !barcodes.some((b) => b.productId === p.id)).length;

  function onScan() {
    const code = normalizeBarcode(scan);
    setScan("");
    if (!code) return;
    const hit = byCode.get(code);
    if (hit) {
      setMessage(`${code} ya es de ${productById.get(hit.productId)?.name ?? "un producto"}${hit.units !== 1 ? ` (${hit.units} unidades)` : ""}.`);
      scanRef.current?.focus();
      return;
    }
    const own = products.find((p) => p.code === code);
    if (own) {
      setMessage(`${code} es el código interno de ${own.name}: ya se lee en la caja.`);
      scanRef.current?.focus();
      return;
    }
    const problem = barcodeProblem(code);
    setMessage(problem && !/^\d{6,14}$/.test(code) ? problem : problem ? `${problem} Elegí el producto si es correcto.` : `Código nuevo: ${code}. ¿De qué producto es?`);
    if (/^\d{6,14}$/.test(code)) {
      setPending(code);
      setUnits("1");
    }
  }

  async function assign(product: PickableProduct, move = false) {
    if (!pending) return;
    const n = quantityNumber(units);
    if (!(n > 0)) return setMessage("Las unidades tienen que ser 1 o más (12 si es la caja de 12).");
    setBusy(true);
    try {
      await setBarcode({ productId: product.id, barcode: pending, units: n, move });
      await reload();
      setMessage(`Listo: ${pending} → ${product.name}${n !== 1 ? ` (${n} unidades)` : ""}. Escaneá el siguiente.`);
      setPending(null);
    } catch (err) {
      if (isTaken(err) && window.confirm(`${errorText(err, "")}. ¿Pasarlo a ${product.name}?`)) {
        setBusy(false);
        return assign(product, true);
      }
      setMessage(errorText(err, "No se pudo guardar el código."));
    } finally {
      setBusy(false);
      scanRef.current?.focus();
    }
  }

  async function remove(b: ProductBarcode) {
    if (!window.confirm(`¿Sacar el código ${b.barcode} de ${productById.get(b.productId)?.name ?? "este producto"}?`)) return;
    try {
      await removeBarcode(b.barcode);
      await reload();
      setMessage(`Código ${b.barcode} sacado.`);
    } catch (err) {
      setMessage(errorText(err, "No se pudo sacar."));
    }
  }

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">PRODUCTOS</p>
          <h1>Códigos de barras</h1>
          <p className="muted">Escaneá el código del paquete y elegí el producto. Un producto puede tener varios: la unidad, el pack o la caja del proveedor (con las unidades que trae).</p>
        </div>
      </header>
      {message && <div className="message">{message}</div>}
      {loading && <p className="muted">Cargando…</p>}

      {!loading && (
        <>
          <section className="panel">
            <div className="panel-title"><h2>Cargar escaneando</h2><span>{barcodes.length} códigos · {withoutCodes} productos sin código</span></div>
            <input
              ref={scanRef}
              autoFocus
              inputMode="numeric"
              placeholder="Escaneá el código de barras y Enter"
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && onScan()}
              style={{ width: "100%", maxWidth: 360 }}
            />
            {pending && (
              <div style={{ marginTop: 12 }}>
                <div className="form-grid no-stack" style={{ alignItems: "end", marginBottom: 8 }}>
                  <label>Código<input value={pending} readOnly /></label>
                  <label>Unidades que trae<input inputMode="numeric" value={units} onChange={(e) => setUnits(e.target.value)} /></label>
                  <div className="form-actions"><button type="button" className="secondary" onClick={() => setPending(null)}>Cancelar</button></div>
                </div>
                {busy ? <p className="muted">Guardando…</p> : <ProductSearch products={pickable} placeholder="¿De qué producto es? Buscá por nombre o código" exclude={new Set()} onPick={(p) => void assign(p)} />}
              </div>
            )}
          </section>

          <section className="panel" style={{ marginTop: 18 }}>
            <div className="panel-title"><h2>Productos con código</h2><span>{withCodes.length}</span></div>
            <input placeholder="Buscar producto o código…" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ marginBottom: 12, width: "100%", maxWidth: 320 }} />
            {withCodes.length === 0 ? (
              <p className="muted">Todavía no hay códigos cargados. También se pueden subir en Importar → Productos.</p>
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead><tr><th>Producto</th><th>Código interno</th><th>Códigos de barras</th></tr></thead>
                  <tbody>
                    {withCodes.slice(0, 300).map(({ product, list }) => (
                      <tr key={list[0].productId}>
                        <td>{product?.name ?? "Producto inactivo"}</td>
                        <td>{product?.code ?? ""}</td>
                        <td>
                          {list.map((b) => (
                            <span key={b.barcode} className="badge" style={{ marginRight: 6, marginBottom: 4, display: "inline-flex", gap: 6, alignItems: "center" }}>
                              {b.barcode}{b.units !== 1 ? ` · x${b.units}` : ""}
                              <button type="button" className="link-button" aria-label={`Sacar ${b.barcode}`} onClick={() => void remove(b)}>×</button>
                            </span>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {withCodes.length > 300 && <p className="muted">Se muestran 300 de {withCodes.length}: buscá para encontrar el resto.</p>}
          </section>
        </>
      )}
    </div>
  );
}
