import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Product } from "@patagonia/domain";
import { demoProducts } from "../../lib/demo-data";
import { isSupabaseConfigured } from "../../lib/supabase";
import { useAuth } from "../auth/AuthProvider";
import { can } from "../auth/permissions";
import { useActiveBranch } from "../branches/BranchProvider";
import { barcodeMap, type ProductBarcode } from "../products/barcode-scan";
import { listBarcodes } from "../products/barcodes-service";
import { resolveProductScan } from "../purchases/scan-resolve-product";
import { argentinaToday } from "../pricing/promo-engine";
import { quantityNumber } from "../sale/quantity";
import { formatMoney } from "../shifts/format";
import { daysLabel, daysUntil, lotDraftError, lotStatus, WASTE_REASON_LABEL, wasteByCategory, type WasteRow } from "./expiry-lots";
import { addProductLots, closeProductLot, getWasteReport, listOpenLots, type ProductLot } from "./expiries-service";
import { listProductsForBranch } from "./inventory-service";

// Vencimientos y mermas (Supermercado, fase 2, migración 261). Se carga cada lote con su fecha (al recibir o a mano);
// la lista muestra primero lo vencido y lo que vence pronto. Al sacarlo de la góndola: "Se vendió / retiró" (no toca
// stock) o "Decomisar" (descuenta el stock y queda como merma "vencido"). Abajo, la merma por rubro y motivo al costo.

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);
const qty = (n: number) => n.toLocaleString("es-AR", { maximumFractionDigits: 3 });
const fmtDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

interface Draft {
  key: string;
  productId: string;
  expiresOn: string;
  quantity: number;
  lot: string;
}

const STATUS_STYLE: Record<string, { background?: string; color?: string }> = {
  vencido: { background: "#fff1f1" },
  hoy: { background: "#fff6e5" },
  pronto: { background: "#fffbe8" },
  ok: {}
};

export function Expiries() {
  const { branchId } = useActiveBranch();
  const { profile } = useAuth();
  const canSeeWaste = can(profile, "reports.view");
  const today = argentinaToday().date;
  const [products, setProducts] = useState<Product[]>([]);
  const [barcodes, setBarcodes] = useState<ProductBarcode[]>([]);
  const [lots, setLots] = useState<ProductLot[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<"urgente" | "todos">("urgente");

  // Carga: producto elegido + fecha + cantidad + lote → a la lista; "Guardar" manda todo junto.
  const [scan, setScan] = useState("");
  const [choices, setChoices] = useState<Product[]>([]);
  const [productId, setProductId] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [qtyInput, setQtyInput] = useState("");
  const [lotInput, setLotInput] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const scanRef = useRef<HTMLInputElement>(null);

  const [from, setFrom] = useState(() => `${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [waste, setWaste] = useState<WasteRow[] | null>(null);
  const [wasteAll, setWasteAll] = useState(false);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const byCode = useMemo(() => barcodeMap(barcodes), [barcodes]);

  const reloadLots = useCallback(async () => {
    if (!branchId || !isSupabaseConfigured) return;
    setLots(await listOpenLots(branchId));
  }, [branchId]);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setProducts(demoProducts);
      return;
    }
    if (!branchId) return;
    void listProductsForBranch(branchId).then(setProducts).catch((err) => setMessage(errorText(err, "No se pudieron cargar los productos.")));
    void listBarcodes().then(setBarcodes).catch(() => undefined);
    void reloadLots().catch((err) => setMessage(errorText(err, "No se pudieron cargar los vencimientos.")));
  }, [branchId, reloadLots]);

  const loadWaste = useCallback(async () => {
    if (!canSeeWaste) return;
    if (!isSupabaseConfigured) {
      setWaste([]);
      return;
    }
    try {
      setWaste(await getWasteReport(from, to, wasteAll ? null : branchId ?? null));
    } catch (err) {
      setMessage(errorText(err, "No se pudo cargar la merma."));
    }
  }, [canSeeWaste, from, to, wasteAll, branchId]);

  useEffect(() => {
    void loadWaste();
  }, [loadWaste]);

  function pick(p: Product) {
    setProductId(p.id);
    setChoices([]);
    setScan(p.name);
  }

  function onScan() {
    const raw = scan.trim();
    if (!raw) return;
    const hit = resolveProductScan(raw, products, byCode);
    if (hit) {
      const p = productById.get(hit.productId);
      if (p) {
        pick(p);
        // La caja del proveedor (o "12*código") trae la cantidad.
        if (hit.quantity > 1 && !qtyInput) setQtyInput(String(hit.quantity));
        return;
      }
    }
    const words = raw.toLowerCase().split(/\s+/).filter(Boolean);
    const found = products.filter((p) => words.every((w) => p.name.toLowerCase().includes(w))).slice(0, 8);
    if (found.length === 1) pick(found[0]);
    else if (found.length === 0) setMessage("No encontré ese producto. Probá con otra parte del nombre o el código.");
    else setChoices(found);
  }

  function addDraft() {
    const d = { productId, expiresOn, quantity: quantityNumber(qtyInput) || 0 };
    const problem = lotDraftError(d, today);
    if (problem) return setMessage(problem);
    setDrafts((list) => [...list, { ...d, key: crypto.randomUUID(), lot: lotInput.trim() }]);
    setMessage("");
    setProductId("");
    setScan("");
    setQtyInput("");
    setLotInput("");
    // La fecha queda: suele ser la misma para varios productos del mismo remito.
    scanRef.current?.focus();
  }

  async function saveDrafts() {
    if (!branchId || drafts.length === 0) return;
    setBusy(true);
    try {
      const n = await addProductLots(branchId, drafts.map((d) => ({ productId: d.productId, expiresOn: d.expiresOn, quantity: d.quantity, lot: d.lot })));
      setDrafts([]);
      setMessage(`Listo: ${n} vencimiento${n === 1 ? "" : "s"} cargado${n === 1 ? "" : "s"}.`);
      await reloadLots();
    } catch (err) {
      setMessage(errorText(err, "No se pudieron guardar los vencimientos."));
    } finally {
      setBusy(false);
    }
  }

  async function close(lot: ProductLot, status: "vendido" | "decomisado") {
    const name = productById.get(lot.productId)?.name ?? "Producto";
    let quantity: number | undefined;
    if (status === "decomisado") {
      const answer = window.prompt(`¿Cuánto se tira de ${name}? (del lote quedaban ${qty(lot.quantity)}). Descuenta el stock y queda como merma.`, String(lot.quantity).replace(".", ","));
      if (answer === null) return;
      quantity = quantityNumber(answer) || 0;
      if (!(quantity > 0)) return setMessage("Poné cuánto se tira.");
    } else if (!window.confirm(`¿${name}${lot.lot ? ` (lote ${lot.lot})` : ""} ya no está en la góndola (se vendió o se retiró)? No toca el stock.`)) {
      return;
    }
    setBusy(true);
    try {
      await closeProductLot(lot.id, status, quantity);
      setMessage(status === "decomisado" ? `Decomisado: ${qty(quantity ?? lot.quantity)} de ${name}. Se descontó del stock.` : `Listo: ${name} sale de la lista.`);
      await reloadLots();
      if (status === "decomisado") await loadWaste();
    } catch (err) {
      setMessage(errorText(err, "No se pudo cerrar el lote."));
    } finally {
      setBusy(false);
    }
  }

  const counts = useMemo(() => {
    const c = { vencido: 0, hoy: 0, pronto: 0, ok: 0 };
    for (const l of lots) c[lotStatus(l.expiresOn, today)]++;
    return c;
  }, [lots, today]);
  const shown = filter === "urgente" ? lots.filter((l) => lotStatus(l.expiresOn, today) !== "ok") : lots;
  const grouped = waste ? wasteByCategory(waste) : [];
  const wasteTotal = grouped.reduce((t, g) => t + g.cost, 0);

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">STOCK</p>
          <h1>Vencimientos y mermas</h1>
          <p className="muted">Cargá la fecha de cada lote cuando entra la mercadería. Acá ves qué vence primero y, cuando lo sacás de la góndola, si se vendió o se tira.</p>
        </div>
      </header>
      {message && <div className="message">{message}</div>}
      {!isSupabaseConfigured && <div className="message warning">Modo demo: los vencimientos necesitan el servidor.</div>}

      <section className="panel">
        <div className="panel-title"><h2>Cargar vencimientos</h2></div>
        <div className="form-grid no-stack" style={{ alignItems: "end" }}>
          <label style={{ position: "relative" }}>
            Producto
            <input
              ref={scanRef}
              autoFocus
              value={scan}
              placeholder="Escaneá o escribí y Enter"
              onChange={(e) => { setScan(e.target.value); setProductId(""); setChoices([]); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onScan(); } }}
            />
            {choices.length > 0 && (
              <div className="pos-dropdown">
                {choices.map((p) => (
                  <button key={p.id} type="button" className="pos-dropdown-item" onClick={() => pick(p)}>
                    <span>{p.name}</span><span className="muted">{p.code}</span>
                  </button>
                ))}
              </div>
            )}
          </label>
          <label>Vence<input type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} /></label>
          <label>Cantidad<input inputMode="decimal" value={qtyInput} style={{ width: 90 }} onChange={(e) => setQtyInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addDraft()} /></label>
          <label>Lote (opcional)<input value={lotInput} maxLength={40} style={{ width: 110 }} onChange={(e) => setLotInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addDraft()} /></label>
          <button type="button" onClick={addDraft}>Agregar</button>
        </div>
        {productId && <p className="muted" style={{ margin: "8px 0 0" }}>Elegido: <strong>{productById.get(productId)?.name}</strong> · stock {qty(productById.get(productId)?.stock ?? 0)}</p>}
        {drafts.length > 0 && (
          <>
            <div className="table-scroll" style={{ marginTop: 12 }}>
              <table className="data-table">
                <thead><tr><th>Producto</th><th>Vence</th><th className="num">Cantidad</th><th>Lote</th><th></th></tr></thead>
                <tbody>
                  {drafts.map((d) => (
                    <tr key={d.key}>
                      <td>{productById.get(d.productId)?.name ?? "Producto"}</td>
                      <td>{fmtDate(d.expiresOn)} <span className="muted">({daysLabel(daysUntil(d.expiresOn, today))})</span></td>
                      <td className="num">{qty(d.quantity)}</td>
                      <td>{d.lot || "-"}</td>
                      <td><button type="button" className="link-button" onClick={() => setDrafts((l) => l.filter((x) => x.key !== d.key))}>Sacar</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="form-actions" style={{ marginTop: 12 }}>
              <button type="button" disabled={busy || !isSupabaseConfigured} onClick={() => void saveDrafts()}>{busy ? "Guardando…" : `Guardar ${drafts.length}`}</button>
            </div>
          </>
        )}
      </section>

      <section className="panel" style={{ marginTop: 18 }}>
        <div className="panel-title">
          <h2>Qué vence</h2>
          <div style={{ display: "flex", gap: 8 }}>
            <button className={filter === "urgente" ? "" : "secondary"} onClick={() => setFilter("urgente")}>Vencido y próximos 7 días</button>
            <button className={filter === "todos" ? "" : "secondary"} onClick={() => setFilter("todos")}>Todos ({lots.length})</button>
          </div>
        </div>
        <p className="muted" style={{ marginTop: 0 }}>
          <span className="num-negative">{counts.vencido} vencido{counts.vencido === 1 ? "" : "s"}</span> · {counts.hoy} vence{counts.hoy === 1 ? "" : "n"} hoy · {counts.pronto} en los próximos 7 días
        </p>
        {shown.length === 0 ? (
          <p className="muted">{lots.length === 0 ? "Todavía no hay vencimientos cargados." : "Nada vencido ni por vencer esta semana."}</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>Producto</th><th>Lote</th><th>Vence</th><th className="num">Cantidad</th><th></th></tr></thead>
              <tbody>
                {shown.map((l) => {
                  const status = lotStatus(l.expiresOn, today);
                  return (
                    <tr key={l.id} style={STATUS_STYLE[status]}>
                      <td>{productById.get(l.productId)?.name ?? "Producto"}</td>
                      <td>{l.lot ?? "-"}</td>
                      <td className={status === "vencido" ? "num-negative" : undefined}>{fmtDate(l.expiresOn)} <span className="muted">· {daysLabel(daysUntil(l.expiresOn, today))}</span></td>
                      <td className="num">{qty(l.quantity)}</td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <button type="button" className="secondary" disabled={busy} onClick={() => void close(l, "vendido")}>Se vendió / retiró</button>{" "}
                        <button type="button" className="secondary" disabled={busy} onClick={() => void close(l, "decomisado")}>Decomisar</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {canSeeWaste && (
        <section className="panel" style={{ marginTop: 18 }}>
          <div className="panel-title"><h2>Mermas por rubro</h2></div>
          <div className="form-grid no-stack" style={{ alignItems: "end" }}>
            <label>Desde<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label>Hasta<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={wasteAll} onChange={(e) => setWasteAll(e.target.checked)} style={{ width: "auto" }} /> Todas las sucursales</label>
          </div>
          <p className="muted" style={{ fontSize: 13 }}>Todo lo decomisado (vencido, mal estado, roto), también lo cargado desde la Caja, al costo de cada producto.</p>
          {waste === null ? (
            <p className="muted">Cargando…</p>
          ) : grouped.length === 0 ? (
            <p className="muted">No hubo mermas en esas fechas.</p>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead><tr><th>Rubro</th><th>Motivo</th><th className="num">Decomisos</th><th className="num">Al costo</th></tr></thead>
                <tbody>
                  {grouped.map((g) =>
                    g.reasons.map((r, i) => (
                      <tr key={`${g.category}-${r.reason}`}>
                        <td>{i === 0 ? <strong>{g.category}</strong> : ""}</td>
                        <td>{WASTE_REASON_LABEL[r.reason] ?? r.reason}</td>
                        <td className="num">{r.items}</td>
                        <td className="num">{formatMoney(r.cost)}{i === 0 && g.reasons.length > 1 && <span className="muted" style={{ display: "block", fontSize: 12 }}>rubro {formatMoney(g.cost)}</span>}</td>
                      </tr>
                    ))
                  )}
                  <tr><td colSpan={3}><strong>Total</strong></td><td className="num"><strong>{formatMoney(wasteTotal)}</strong></td></tr>
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
