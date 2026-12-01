import { useEffect, useMemo, useRef, useState } from "react";
import type { Product } from "@patagonia/domain";
import { useAuth } from "../auth/AuthProvider";
import { listBarcodes } from "../products/barcodes-service";
import type { ProductBarcode } from "../products/barcode-scan";
import { barcodesToSearch } from "./product-photos";
import { findOffImage, listProductImages, setProductImages, uploadProductImage } from "./product-photos-service";

// Fotos de los productos (migración 268): buscarlas solas por código de barras en Open Food Facts (base pública y libre,
// a un ritmo de ~90 por minuto como pide ese sitio) o subirlas a mano. Solo los productos de la tienda online.

const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

export function ProductPhotosPanel({ products, online }: { products: Product[]; online: ReadonlySet<string> }) {
  const { profile } = useAuth();
  const [images, setImages] = useState<Map<string, string>>(new Map());
  const [barcodes, setBarcodes] = useState<ProductBarcode[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number; found: number } | null>(null);
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const stopRef = useRef<AbortController | null>(null);

  useEffect(() => {
    void listProductImages().then(setImages).catch(() => undefined);
    void listBarcodes().then(setBarcodes).catch(() => undefined);
  }, []);
  useEffect(() => () => stopRef.current?.abort(), []);

  const inStore = useMemo(() => products.filter((p) => online.has(p.id)), [products, online]);
  const withPhoto = inStore.filter((p) => images.has(p.id)).length;
  const pending = useMemo(() => barcodesToSearch(barcodes, new Set(images.keys()), online), [barcodes, images, online]);

  async function autoSearch() {
    if (pending.length === 0) return;
    const ctrl = new AbortController();
    stopRef.current = ctrl;
    setMessage("");
    let found = 0;
    let toSave: Array<{ productId: string; url: string }> = [];
    const flush = async () => {
      if (toSave.length === 0) return;
      const batch = toSave;
      toSave = [];
      await setProductImages(batch);
      setImages((m) => {
        const next = new Map(m);
        for (const x of batch) next.set(x.productId, x.url);
        return next;
      });
    };
    setProgress({ done: 0, total: pending.length, found: 0 });
    try {
      for (let i = 0; i < pending.length; i++) {
        if (ctrl.signal.aborted) break;
        const item = pending[i];
        const started = Date.now();
        try {
          const url = await findOffImage(item.barcode, ctrl.signal);
          if (url) {
            found++;
            toSave.push({ productId: item.productId, url });
          }
        } catch (err) {
          if (ctrl.signal.aborted) break;
          // Un error de la red o del sitio no frena todo: se sigue con el próximo.
          console.warn("Open Food Facts", item.barcode, err);
        }
        setProgress({ done: i + 1, total: pending.length, found });
        if (toSave.length >= 25) await flush();
        // ~90 por minuto (Open Food Facts pide no pasar de 100).
        const left = 680 - (Date.now() - started);
        if (left > 0) await wait(left);
      }
      await flush();
      setMessage(ctrl.signal.aborted ? `Frenado: se encontraron ${found} fotos.` : `Listo: se encontraron ${found} fotos de ${pending.length} productos. Los que no aparecen, subilos a mano.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudieron guardar las fotos.");
    } finally {
      stopRef.current = null;
      setProgress(null);
    }
  }

  async function upload(p: Product, file: File | undefined) {
    if (!file || !profile?.company_id) return;
    setBusyId(p.id);
    setMessage("");
    try {
      const url = await uploadProductImage(profile.company_id, p.id, file);
      setImages((m) => new Map(m).set(p.id, url));
      setMessage(`Foto de ${p.name} cargada.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo subir la foto.");
    } finally {
      setBusyId(null);
    }
  }

  async function remove(p: Product) {
    setBusyId(p.id);
    try {
      await setProductImages([{ productId: p.id, url: null }]);
      setImages((m) => {
        const next = new Map(m);
        next.delete(p.id);
        return next;
      });
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo sacar la foto.");
    } finally {
      setBusyId(null);
    }
  }

  const words = plain(search).split(/\s+/).filter(Boolean);
  const shown = words.length > 0
    ? inStore.filter((p) => words.every((w) => plain(`${p.name} ${p.code}`).includes(w))).slice(0, 30)
    : inStore.filter((p) => !images.has(p.id)).slice(0, 12);

  return (
    <section className="panel" style={{ marginTop: 18 }}>
      <div className="panel-title"><h2>Fotos de los productos</h2><span className="muted">{withPhoto} de {inStore.length} con foto</span></div>
      <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
        Con fotos la tienda vende más. Buscalas solas por código de barras (de Open Food Facts, una base pública de productos: la tienda lo menciona) o subí la tuya.
      </p>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        {progress ? (
          <>
            <div style={{ flex: "1 1 240px", maxWidth: 420 }}>
              <div style={{ height: 8, borderRadius: 999, background: "#eef0f3", overflow: "hidden" }}>
                <div style={{ height: "100%", width: `${(progress.done / Math.max(1, progress.total)) * 100}%`, background: "#13834a", transition: "width .3s" }} />
              </div>
              <small className="muted">Buscando {progress.done} de {progress.total} · {progress.found} encontradas. Podés seguir usando el sistema en otra pestaña.</small>
            </div>
            <button className="secondary" onClick={() => stopRef.current?.abort()}>Frenar</button>
          </>
        ) : (
          <button disabled={pending.length === 0} onClick={() => void autoSearch()}>
            {pending.length === 0 ? "No hay códigos para buscar" : `Buscar fotos solas (${pending.length} productos con código de barras)`}
          </button>
        )}
      </div>
      {message && <p style={{ margin: "10px 0 0" }}>{message}</p>}

      <div style={{ marginTop: 14 }}>
        <input placeholder="Buscar un producto para ponerle foto" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 420 }} />
        {!search && shown.length > 0 && <p className="muted" style={{ fontSize: 12, margin: "6px 0 0" }}>Algunos de la tienda que todavía no tienen foto:</p>}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 10, marginTop: 10 }}>
          {shown.map((p) => {
            const img = images.get(p.id);
            return (
              <div key={p.id} className="panel" style={{ padding: 8, display: "grid", gap: 6 }}>
                <div style={{ aspectRatio: "1 / 1", borderRadius: 8, background: "#f4f5f7", display: "grid", placeItems: "center", overflow: "hidden" }}>
                  {img ? <img src={img} alt="" style={{ width: "100%", height: "100%", objectFit: "contain", background: "#fff" }} /> : <span className="muted" style={{ fontSize: 12 }}>Sin foto</span>}
                </div>
                <span style={{ fontSize: 12.5, lineHeight: 1.3 }}>{p.name}</span>
                <label className="secondary" style={{ textAlign: "center", fontSize: 13, cursor: "pointer", border: "1px solid #d6dce5", borderRadius: 8, padding: "6px 4px" }}>
                  {busyId === p.id ? "Subiendo…" : img ? "Cambiar foto" : "Subir foto"}
                  <input type="file" accept="image/*" capture="environment" style={{ display: "none" }} disabled={busyId !== null}
                    onChange={(e) => { void upload(p, e.target.files?.[0]); e.target.value = ""; }} />
                </label>
                {img && <button type="button" className="link-button" disabled={busyId !== null} onClick={() => void remove(p)}>Sacar foto</button>}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
