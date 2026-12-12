import { useCallback, useEffect, useMemo, useState } from "react";
import type { Product } from "@patagonia/domain";
import { demoProducts } from "../../lib/demo-data";
import { isSupabaseConfigured } from "../../lib/supabase";
import { useActiveBranch } from "../branches/BranchProvider";
import { listProductsForBranch } from "../inventory/inventory-service";
import { quantityNumber } from "../sale/quantity";
import { formatMoney } from "../shifts/format";
import { ProductSearch, type PickableProduct } from "../transfers/ProductSearch";
import { pieceYield, summarizePieces, type FiambrePiece } from "./pieces-logic";
import { closePiece, listPieces, openPiece, voidPiece } from "./pieces-service";

// Piezas (migración 251, Sistema Fiambrería): se abre una horma o una bondiola pesándola entera y, al terminarla, se
// pesa lo que se tira. La merma descuenta el stock (decomiso) y deja el rendimiento de cada producto.

const kg = (n: number) => `${n.toLocaleString("es-AR", { maximumFractionDigits: 3 })} kg`;
const pct = (r: number) => `${(r * 100).toLocaleString("es-AR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
const day = (iso: string) => new Date(iso).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit" });
const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);

export function FiambrePieces() {
  const { branchId } = useActiveBranch();
  const [products, setProducts] = useState<Product[]>([]);
  const [pieces, setPieces] = useState<FiambrePiece[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Product | null>(null);
  const [initial, setInitial] = useState("");
  const [closing, setClosing] = useState<FiambrePiece | null>(null);
  const [waste, setWaste] = useState("");

  const reload = useCallback(async () => {
    if (!branchId) return;
    setPieces(await listPieces(branchId));
  }, [branchId]);

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    setLoading(true);
    Promise.all([isSupabaseConfigured ? listProductsForBranch(branchId) : Promise.resolve(demoProducts), listPieces(branchId)])
      .then(([p, list]) => {
        if (cancelled) return;
        setProducts(p.filter((x) => x.active !== false && x.unit === "kg"));
        setPieces(list);
      })
      .catch((err) => !cancelled && setMessage(errorText(err, "No se pudieron cargar las piezas.")))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [branchId]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const pickable: PickableProduct[] = useMemo(() => products.map((p) => ({ id: p.id, name: p.name, code: p.code, unit: p.unit, stock: p.stock })), [products]);
  const open = pieces.filter((p) => p.status === "abierta");
  const finished = pieces.filter((p) => p.status === "terminada");
  const summary = useMemo(() => summarizePieces(pieces).filter((s) => s.finished > 0), [pieces]);
  const name = (id: string) => productById.get(id)?.name ?? "Producto";

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setMessage("");
    try {
      await fn();
      await reload();
      setMessage(done);
    } catch (err) {
      setMessage(errorText(err, "No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  }

  function doOpen() {
    if (!branchId || !picked) return;
    const n = quantityNumber(initial);
    if (!(n > 0)) return setMessage("Poné lo que pesa la pieza entera.");
    void run(async () => {
      await openPiece({ branchId, productId: picked.id, initialKg: n, unitCost: picked.cost, notes: "" });
      setPicked(null);
      setInitial("");
    }, `Pieza abierta: ${picked.name}, ${kg(n)}.`);
  }

  function doClose() {
    if (!closing) return;
    const n = waste.trim() ? quantityNumber(waste) : 0;
    if (!(n >= 0) || n > closing.initialKg) return setMessage(`La merma va de 0 a ${kg(closing.initialKg)}.`);
    const r = (closing.initialKg - n) / closing.initialKg;
    void run(async () => {
      await closePiece(closing.id, n, "");
      setClosing(null);
      setWaste("");
    }, `Pieza terminada: ${name(closing.productId)} rindió ${pct(r)}${n > 0 ? ` (${kg(n)} de merma, ya descontada del stock)` : ""}.`);
  }

  function doVoid(p: FiambrePiece) {
    const reason = window.prompt(`¿Por qué se anula la pieza de ${name(p.productId)}? (no toca el stock)`);
    if (!reason?.trim()) return;
    void run(() => voidPiece(p.id, reason.trim()), "Pieza anulada.");
  }

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">STOCK</p>
          <h1>Piezas</h1>
          <p className="muted">Pesá la horma o la bondiola entera al abrirla y lo que se tira al terminarla: así sabés cuánto rinde cada producto y cuánto te cuesta de verdad el kilo que vendés.</p>
        </div>
      </header>
      {message && <div className="message">{message}</div>}
      {loading && <p className="muted">Cargando…</p>}

      {!loading && (
        <>
          <section className="panel">
            <div className="panel-title"><h2>Abrir una pieza</h2></div>
            {picked ? (
              <div className="form-grid no-stack" style={{ alignItems: "end" }}>
                <label>Producto<input value={picked.name} readOnly /></label>
                <label>Pesa entera (kg)<input inputMode="decimal" value={initial} autoFocus placeholder="4,2" onChange={(e) => setInitial(e.target.value)} onKeyDown={(e) => e.key === "Enter" && doOpen()} /></label>
                <div className="form-actions">
                  <button type="button" disabled={busy} onClick={doOpen}>Abrir</button>
                  <button type="button" className="secondary" onClick={() => setPicked(null)}>Cambiar</button>
                </div>
              </div>
            ) : (
              <ProductSearch products={pickable} placeholder="¿Qué pieza abrís? Buscá el queso o el fiambre" exclude={new Set()} onPick={(p) => setPicked(productById.get(p.id) ?? null)} />
            )}
          </section>

          <section className="panel" style={{ marginTop: 18 }}>
            <div className="panel-title"><h2>Abiertas</h2><span>{open.length}</span></div>
            {open.length === 0 ? (
              <p className="muted">No hay piezas abiertas en este local.</p>
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead><tr><th>Producto</th><th>Abierta</th><th className="num">Pesaba</th><th></th></tr></thead>
                  <tbody>
                    {open.map((p) => (
                      <tr key={p.id}>
                        <td>{name(p.productId)}</td>
                        <td>{day(p.openedAt)}</td>
                        <td className="num">{kg(p.initialKg)}</td>
                        <td>
                          <span className="row-actions">
                            <button type="button" onClick={() => { setClosing(p); setWaste(""); }}>Terminar</button>
                            <button type="button" className="secondary" onClick={() => doVoid(p)}>Anular</button>
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {closing && (
              <div className="form-grid no-stack" style={{ alignItems: "end", marginTop: 12 }}>
                <label>
                  Merma de {name(closing.productId)} (kg que se tiran: cáscara, puntas)
                  <input inputMode="decimal" value={waste} autoFocus placeholder="0,3" onChange={(e) => setWaste(e.target.value)} onKeyDown={(e) => e.key === "Enter" && doClose()} />
                </label>
                <div className="form-actions">
                  <button type="button" disabled={busy} onClick={doClose}>Terminar pieza</button>
                  <button type="button" className="secondary" onClick={() => setClosing(null)}>No</button>
                </div>
              </div>
            )}
          </section>

          <section className="panel" style={{ marginTop: 18 }}>
            <div className="panel-title"><h2>Rendimiento por producto</h2></div>
            {summary.length === 0 ? (
              <p className="muted">Cuando termines la primera pieza vas a ver acá cuánto rinde cada producto.</p>
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead><tr><th>Producto</th><th className="num">Piezas</th><th className="num">Kilos</th><th className="num">Merma</th><th className="num">Rinde</th><th className="num">Costo kg</th><th className="num">Costo real kg</th></tr></thead>
                  <tbody>
                    {summary.map((s) => (
                      <tr key={s.productId}>
                        <td>{name(s.productId)}</td>
                        <td className="num">{s.finished}</td>
                        <td className="num">{kg(s.initialKg)}</td>
                        <td className="num">{kg(s.wasteKg)}</td>
                        <td className="num">{s.yieldRatio !== null ? pct(s.yieldRatio) : "—"}</td>
                        <td className="num">{s.lastCost ? formatMoney(s.lastCost) : "—"}</td>
                        <td className="num"><strong>{s.realCostPerKg ? formatMoney(s.realCostPerKg) : "—"}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="muted" style={{ fontSize: 13 }}>Costo real = costo del kilo / rendimiento: lo que de verdad te cuesta cada kilo que vendés. La merma queda en Reportes → Merma.</p>
          </section>

          {finished.length > 0 && (
            <details style={{ marginTop: 18 }}>
              <summary>Piezas terminadas ({finished.length})</summary>
              <div className="table-scroll">
                <table className="data-table">
                  <thead><tr><th>Producto</th><th>Abierta</th><th>Terminada</th><th className="num">Pesaba</th><th className="num">Merma</th><th className="num">Rinde</th></tr></thead>
                  <tbody>
                    {finished.map((p) => {
                      const r = pieceYield(p);
                      return (
                        <tr key={p.id}>
                          <td>{name(p.productId)}</td>
                          <td>{day(p.openedAt)}</td>
                          <td>{p.closedAt ? day(p.closedAt) : ""}</td>
                          <td className="num">{kg(p.initialKg)}</td>
                          <td className="num">{kg(p.wasteKg ?? 0)}</td>
                          <td className="num">{r !== null ? pct(r) : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}
