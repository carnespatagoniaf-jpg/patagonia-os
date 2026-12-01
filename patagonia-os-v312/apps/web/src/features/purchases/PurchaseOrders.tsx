import { useCallback, useEffect, useMemo, useState } from "react";
import type { Product } from "@patagonia/domain";
import { parseAmount } from "../../lib/money";
import { useActiveBranch } from "../branches/BranchProvider";
import { listProductsForBranch } from "../inventory/inventory-service";
import { barcodeMap, type ProductBarcode } from "../products/barcode-scan";
import { listBarcodes } from "../products/barcodes-service";
import { productsBySupplier } from "../pricing/promotions-service";
import { listSalesByProduct } from "../sale/pos-shift-service";
import { quantityNumber } from "../sale/quantity";
import { formatMoney, localDateIso } from "../shifts/format";
import { ProductSearch, type PickableProduct } from "../transfers/ProductSearch";
import { STATUS_LABELS, getSupplierOrdering, listPurchaseOrders, purchaseSuggestion, receivePurchaseOrder, savePurchaseOrder, setSupplierOrdering, voidPurchaseOrder, type PurchaseOrder, type SupplierOrdering } from "./purchase-orders-service";
import { resolveProductScan } from "./scan-resolve-product";
import { coverDaysFor, orderText, orderTotal, receiptDiff, suggestFine, suggestOrder, suggestionReason } from "./suggested-order";
import { useSuppliers } from "./useSuppliers";

// Órdenes de compra (migración 256, Sistema Supermercado): armarlas a mano o con el pedido sugerido, mandarlas al
// proveedor y recibirlas escaneando. Lo recibido entra como una compra de siempre (stock y deuda con el proveedor).

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);
const qty = (n: number) => n.toLocaleString("es-AR", { maximumFractionDigits: 3 });
const daysAgo = (n: number) => localDateIso(new Date(Date.now() - n * 86_400_000));

interface DraftLine { productId: string; quantity: string; unitPrice: string }

export function PurchaseOrders() {
  const { branchId, branches } = useActiveBranch();
  const { suppliers } = useSuppliers();
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [barcodes, setBarcodes] = useState<ProductBarcode[]>([]);
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState<{ id: string | null; supplierId: string; expectedOn: string; notes: string; lines: DraftLine[] } | null>(null);
  const [receiving, setReceiving] = useState<PurchaseOrder | null>(null);
  const [filter, setFilter] = useState<"activas" | "todas">("activas");

  const reload = useCallback(async () => setOrders(await listPurchaseOrders()), []);
  useEffect(() => {
    void reload().catch((err) => setMessage(errorText(err, "No se pudieron cargar las órdenes.")));
    void listBarcodes().then(setBarcodes).catch(() => undefined);
  }, [reload]);
  useEffect(() => {
    if (branchId) void listProductsForBranch(branchId).then(setProducts).catch(() => undefined);
  }, [branchId]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const supplierName = (id: string) => suppliers.find((s) => s.id === id)?.name ?? "Proveedor";
  const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? "Sucursal";
  const shown = orders.filter((o) => filter === "todas" || o.status === "abierta" || o.status === "parcial");

  async function copyText(o: PurchaseOrder) {
    const text = orderText(
      { number: o.number, supplierName: supplierName(o.supplierId), branchName: branchName(o.branchId), expectedOn: o.expectedOn, notes: o.notes },
      o.items.map((i) => ({ name: productById.get(i.productId)?.name ?? "Producto", code: productById.get(i.productId)?.code ?? "", quantity: i.quantity }))
    );
    try {
      await navigator.clipboard.writeText(text);
      setMessage(`Orden N.º ${o.number} copiada: pegala en WhatsApp o en un mail al proveedor.`);
    } catch {
      window.prompt("Copiá la orden:", text);
    }
  }

  async function voidOrder(o: PurchaseOrder) {
    const reason = window.prompt(`¿Por qué se anula la orden N.º ${o.number}?`);
    if (!reason?.trim()) return;
    try {
      await voidPurchaseOrder(o.id, reason.trim());
      await reload();
    } catch (err) {
      setMessage(errorText(err, "No se pudo anular."));
    }
  }

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">COMPRAS</p>
          <h1>Órdenes de compra</h1>
          <p className="muted">Armala a mano o con el pedido sugerido (lo que se vende, el stock y el mínimo), mandásela al proveedor y recibila escaneando.</p>
        </div>
        {!editing && !receiving && <button onClick={() => setEditing({ id: null, supplierId: "", expectedOn: "", notes: "", lines: [] })}>+ Nueva orden</button>}
      </header>
      {message && <div className="message">{message}</div>}

      {editing && branchId && (
        <OrderEditor
          draft={editing}
          branchId={branchId}
          products={products}
          suppliers={suppliers}
          barcodes={barcodes}
          onCancel={() => setEditing(null)}
          onSaved={async (text) => {
            setEditing(null);
            setMessage(text);
            await reload();
          }}
        />
      )}
      {receiving && (
        <ReceivePanel
          order={receiving}
          products={products}
          barcodes={barcodes}
          supplierName={supplierName(receiving.supplierId)}
          onCancel={() => setReceiving(null)}
          onDone={async (text) => {
            setReceiving(null);
            setMessage(text);
            await reload();
          }}
        />
      )}

      <section className="panel" style={{ marginTop: editing || receiving ? 18 : 0 }}>
        <div className="panel-title">
          <h2>Órdenes</h2>
          <select value={filter} onChange={(e) => setFilter(e.target.value as "activas" | "todas")}>
            <option value="activas">Abiertas y con una parte recibida</option>
            <option value="todas">Todas</option>
          </select>
        </div>
        {shown.length === 0 ? (
          <p className="muted">No hay órdenes así.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>N.º</th><th>Proveedor</th><th>Sucursal</th><th>Para el</th><th className="num">Productos</th><th className="num">Total</th><th>Estado</th><th></th></tr></thead>
              <tbody>
                {shown.map((o) => (
                  <tr key={o.id} style={{ opacity: o.status === "anulada" ? 0.55 : 1 }}>
                    <td>{o.number}</td>
                    <td>{supplierName(o.supplierId)}</td>
                    <td>{branchName(o.branchId)}</td>
                    <td>{o.expectedOn ? o.expectedOn.split("-").reverse().join("/") : "—"}</td>
                    <td className="num">{o.items.length}</td>
                    <td className="num">{formatMoney(orderTotal(o.items))}</td>
                    <td>{STATUS_LABELS[o.status]}</td>
                    <td>
                      <span className="row-actions">
                        {(o.status === "abierta" || o.status === "parcial") && <button type="button" onClick={() => setReceiving(o)}>Recibir</button>}
                        <button type="button" className="secondary" onClick={() => void copyText(o)}>Copiar</button>
                        {o.status === "abierta" && (
                          <button type="button" className="secondary" onClick={() => setEditing({
                            id: o.id, supplierId: o.supplierId, expectedOn: o.expectedOn ?? "", notes: o.notes ?? "",
                            lines: o.items.map((i) => ({ productId: i.productId, quantity: String(i.quantity), unitPrice: String(i.unitPrice) }))
                          })}>Editar</button>
                        )}
                        {(o.status === "abierta" || o.status === "parcial") && <button type="button" className="secondary" onClick={() => void voidOrder(o)}>Anular</button>}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function OrderEditor({ draft, branchId, products, suppliers, barcodes, onCancel, onSaved }: {
  draft: { id: string | null; supplierId: string; expectedOn: string; notes: string; lines: DraftLine[] };
  branchId: string;
  products: Product[];
  suppliers: Array<{ id: string; name: string }>;
  barcodes: ProductBarcode[];
  onCancel: () => void;
  onSaved: (text: string) => Promise<void>;
}) {
  const [supplierId, setSupplierId] = useState(draft.supplierId);
  const [expectedOn, setExpectedOn] = useState(draft.expectedOn);
  const [notes, setNotes] = useState(draft.notes);
  const [lines, setLines] = useState<DraftLine[]>(draft.lines);
  const [coverDays, setCoverDays] = useState("15");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  // Compras finas (migración 263): cada cuántos días se le pide al proveedor y cuánto tarda; el porqué de cada sugerido.
  const [ordering, setOrdering] = useState<SupplierOrdering | null>(null);
  const [everyInput, setEveryInput] = useState("");
  const [leadInput, setLeadInput] = useState("");
  const [reasons, setReasons] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    setOrdering(null);
    if (!supplierId) return;
    let cancelled = false;
    void getSupplierOrdering(supplierId).then((o) => {
      if (cancelled) return;
      setOrdering(o);
      setEveryInput(o?.orderEveryDays ? String(o.orderEveryDays) : "");
      setLeadInput(o?.leadDays !== null && o?.leadDays !== undefined ? String(o.leadDays) : "");
      if (o) setCoverDays(String(coverDaysFor(o)));
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [supplierId]);

  async function saveOrdering() {
    if (!supplierId) return;
    const every = everyInput.trim() ? Math.round(quantityNumber(everyInput)) : null;
    const lead = leadInput.trim() ? Math.round(quantityNumber(leadInput)) : null;
    if (every !== null && (every < 1 || every > 90)) return setProblem("Cada cuántos días: de 1 a 90.");
    if (lead !== null && (lead < 0 || lead > 60)) return setProblem("Días de entrega: de 0 a 60.");
    setBusy(true);
    setProblem("");
    try {
      const next = { orderEveryDays: every, leadDays: lead };
      await setSupplierOrdering(supplierId, next);
      setOrdering(next);
      setCoverDays(String(coverDaysFor(next)));
    } catch (err) {
      setProblem(errorText(err, "No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  }
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const pickable: PickableProduct[] = useMemo(() => products.map((p) => ({ id: p.id, name: p.name, code: p.code, unit: p.unit, stock: p.stock })), [products]);
  const total = orderTotal(lines.map((l) => ({ quantity: quantityNumber(l.quantity) || 0, unitPrice: parseAmount(l.unitPrice) || 0 })));

  async function suggest() {
    if (!supplierId) return setProblem("Elegí el proveedor primero.");
    setBusy(true);
    setProblem("");
    try {
      const cover = Math.max(1, Math.round(quantityNumber(coverDays) || 15));
      const packsFromBarcodes = new Map<string, number>();
      for (const b of barcodes) if (b.units > 1) packsFromBarcodes.set(b.productId, Math.max(packsFromBarcodes.get(b.productId) ?? 1, b.units));
      // Compras finas (263): en la base, con lo ya pedido y el último precio de este proveedor.
      const rows = await purchaseSuggestion(branchId, supplierId, 28);
      if (rows) {
        const fine = suggestFine(rows, productById, { salesDays: 28, coverDays: cover, barcodePacks: packsFromBarcodes });
        if (fine.length === 0) setProblem(rows.length === 0 ? "Este proveedor todavía no tiene productos: sumalos a mano y quedan para la próxima." : "Con lo que hay en stock y lo ya pedido no hace falta pedirle nada.");
        setReasons(new Map(fine.map((f) => [f.productId, suggestionReason(f)])));
        setLines((current) => {
          const kept = current.filter((l) => !fine.some((s) => s.productId === l.productId));
          return [...kept, ...fine.map((s) => ({ productId: s.productId, quantity: String(s.quantity), unitPrice: String(s.unitPrice) }))];
        });
        return;
      }
      const ids = await productsBySupplier(supplierId);
      const sales = await listSalesByProduct(branchId, daysAgo(30), localDateIso());
      const sold = new Map(sales.filter((s) => s.productId).map((s) => [s.productId as string, s.quantity]));
      const packs = new Map<string, number>();
      for (const b of barcodes) if (b.units > 1) packs.set(b.productId, Math.max(packs.get(b.productId) ?? 1, b.units));
      const suggestions = suggestOrder(
        products.filter((p) => ids.has(p.id) && p.active !== false).map((p) => ({ id: p.id, name: p.name, unit: p.unit, stock: p.stock, minStock: p.minStock, cost: p.cost })),
        sold,
        { salesDays: 30, coverDays: Math.max(1, Math.round(quantityNumber(coverDays) || 15)), packUnits: packs }
      );
      if (suggestions.length === 0) setProblem(ids.size === 0 ? "A este proveedor todavía no se le compró nada: sumá los productos a mano." : "Con lo que hay en stock no hace falta pedirle nada.");
      setLines((current) => {
        const kept = current.filter((l) => !suggestions.some((s) => s.productId === l.productId));
        return [...kept, ...suggestions.map((s) => ({ productId: s.productId, quantity: String(s.quantity), unitPrice: String(s.unitPrice) }))];
      });
    } catch (err) {
      setProblem(errorText(err, "No se pudo calcular el pedido sugerido."));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!supplierId) return setProblem("Elegí el proveedor.");
    const items = lines.map((l) => ({ productId: l.productId, quantity: quantityNumber(l.quantity), unitPrice: parseAmount(l.unitPrice) || 0 })).filter((i) => i.quantity > 0);
    if (items.length === 0) return setProblem("La orden no tiene productos.");
    setBusy(true);
    setProblem("");
    try {
      const r = await savePurchaseOrder({ id: draft.id, branchId, supplierId, expectedOn: expectedOn || null, notes, items });
      await onSaved(`Orden N.º ${r.number} guardada. Con "Copiar" se la mandás al proveedor.`);
    } catch (err) {
      setProblem(errorText(err, "No se pudo guardar la orden."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-title"><h2>{draft.id ? "Editar orden" : "Nueva orden de compra"}</h2><span>{formatMoney(total)}</span></div>
      <div className="form-grid no-stack" style={{ alignItems: "end" }}>
        <label>
          Proveedor
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">Elegí…</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label>Para el (opcional)<input type="date" value={expectedOn} onChange={(e) => setExpectedOn(e.target.value)} /></label>
        <label>Nota (opcional)<input value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} /></label>
        <label>Cubrir (días)<input inputMode="numeric" value={coverDays} onChange={(e) => setCoverDays(e.target.value)} /></label>
        <div className="form-actions"><button type="button" className="secondary" disabled={busy} onClick={() => void suggest()}>{busy ? "Calculando…" : "Pedido sugerido"}</button></div>
      </div>
      {supplierId && ordering !== null && (
        <div className="form-grid no-stack" style={{ alignItems: "end", marginTop: 8 }}>
          <label>Le pedís cada (días)<input inputMode="numeric" placeholder="Ej. 7" value={everyInput} onChange={(e) => setEveryInput(e.target.value)} /></label>
          <label>Tarda en entregar (días)<input inputMode="numeric" placeholder="Ej. 2" value={leadInput} onChange={(e) => setLeadInput(e.target.value)} /></label>
          <div className="form-actions">
            {(String(ordering.orderEveryDays ?? "") !== everyInput.trim() || String(ordering.leadDays ?? "") !== leadInput.trim()) && (
              <button type="button" className="secondary" disabled={busy} onClick={() => void saveOrdering()}>Guardar del proveedor</button>
            )}
          </div>
        </div>
      )}
      <p className="muted" style={{ fontSize: 13 }}>
        {ordering !== null
          ? "Pedido sugerido: con la venta de las últimas 4 semanas (pesando más la última), cubre los días elegidos (lo que tarda en entregar + hasta el próximo pedido) o el stock mínimo. Descuenta lo ya pedido que no llegó y usa el último precio de este proveedor. Redondea al bulto."
          : "Pedido sugerido: con la venta de los últimos 30 días, cubre los días elegidos (o el stock mínimo), redondeado a la caja del proveedor si su código de barras tiene unidades."}
      </p>

      <div style={{ marginTop: 8 }}>
        <ProductSearch products={pickable} placeholder="Sumar un producto: buscá por nombre o código" exclude={new Set(lines.map((l) => l.productId))}
          onPick={(p) => setLines([...lines, { productId: p.id, quantity: "1", unitPrice: String(productById.get(p.id)?.cost ?? 0) }])} />
      </div>
      {lines.length > 0 && (
        <div className="table-scroll" style={{ marginTop: 10 }}>
          <table className="data-table">
            <thead><tr><th>Producto</th><th className="num">Stock</th><th className="num">Mínimo</th><th className="num">Pedir</th><th className="num">Precio</th><th className="num">Subtotal</th><th></th></tr></thead>
            <tbody>
              {lines.map((l, idx) => {
                const p = productById.get(l.productId);
                return (
                  <tr key={l.productId}>
                    <td>{p?.name ?? "Producto"}{reasons.get(l.productId) && <small className="muted" style={{ display: "block" }}>{reasons.get(l.productId)}</small>}</td>
                    <td className="num">{p ? qty(p.stock) : "—"}</td>
                    <td className="num">{p ? qty(p.minStock) : "—"}</td>
                    <td className="num"><input inputMode="decimal" style={{ width: 80 }} value={l.quantity} onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))} /></td>
                    <td className="num"><input inputMode="decimal" style={{ width: 100 }} value={l.unitPrice} onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, unitPrice: e.target.value } : x)))} /></td>
                    <td className="num">{formatMoney((quantityNumber(l.quantity) || 0) * (parseAmount(l.unitPrice) || 0))}</td>
                    <td><button type="button" className="link-button" onClick={() => setLines(lines.filter((_, i) => i !== idx))}>Sacar</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {problem && <div className="message warning" style={{ marginTop: 10 }}>{problem}</div>}
      <div className="form-actions" style={{ marginTop: 12 }}>
        <button type="button" disabled={busy} onClick={() => void save()}>Guardar orden</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancelar</button>
      </div>
    </section>
  );
}

function ReceivePanel({ order, products, barcodes, supplierName, onCancel, onDone }: {
  order: PurchaseOrder;
  products: Product[];
  barcodes: ProductBarcode[];
  supplierName: string;
  onCancel: () => void;
  onDone: (text: string) => Promise<void>;
}) {
  const [arriving, setArriving] = useState<Map<string, number>>(new Map());
  const [scan, setScan] = useState("");
  const [invoice, setInvoice] = useState("");
  const [date, setDate] = useState(localDateIso());
  const [close, setClose] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const byCode = useMemo(() => barcodeMap(barcodes), [barcodes]);
  const rows = receiptDiff(order.items.map((i) => ({ productId: i.productId, quantity: i.quantity, received: i.received })), arriving);
  const missingCount = rows.filter((r) => r.missing > 0).length;

  function add(productId: string, q: number) {
    setArriving((m) => new Map(m).set(productId, Math.round(((m.get(productId) ?? 0) + q) * 1000) / 1000));
  }
  function onScan() {
    const hit = resolveProductScan(scan, products, byCode);
    setScan("");
    if (!hit) return setProblem("Ese código no es de ningún producto. Cargalo en Precios → Códigos de barras o sumalo a mano.");
    setProblem("");
    add(hit.productId, hit.quantity);
  }

  async function confirm() {
    const items = [...arriving.entries()].filter(([, q]) => q > 0).map(([productId, quantity]) => ({ productId, quantity }));
    if (items.length === 0) return setProblem("Escaneá o cargá lo que llegó.");
    setBusy(true);
    setProblem("");
    try {
      const r = await receivePurchaseOrder({ id: order.id, items, date, invoiceNumber: invoice, close });
      await onDone(`Orden N.º ${order.number}: se cargó la compra por ${formatMoney(r.total)} (stock y deuda con ${supplierName}). Quedó ${r.status === "recibida" ? "recibida" : "con una parte recibida"}.`);
    } catch (err) {
      setProblem(errorText(err, "No se pudo recibir."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-title"><h2>Recibir orden N.º {order.number} · {supplierName}</h2></div>
      <div className="form-grid no-stack" style={{ alignItems: "end" }}>
        <label>Escaneá lo que llegó<input autoFocus inputMode="numeric" value={scan} placeholder="Código o 12*código y Enter" onChange={(e) => setScan(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onScan()} /></label>
        <label>Factura o remito (opcional)<input value={invoice} onChange={(e) => setInvoice(e.target.value)} /></label>
        <label>Fecha<input type="date" value={date} onChange={(e) => setDate(e.target.value || localDateIso())} /></label>
      </div>
      <div className="table-scroll" style={{ marginTop: 10 }}>
        <table className="data-table">
          <thead><tr><th>Producto</th><th className="num">Pedido</th><th className="num">Ya llegó</th><th className="num">Llega ahora</th><th className="num">Falta</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.productId} style={{ background: r.extra ? "#fff8e1" : r.missing > 0 && r.arriving > 0 ? "#fff1f1" : undefined }}>
                <td>{productById.get(r.productId)?.name ?? "Producto"}{r.extra ? " · no estaba en la orden" : ""}</td>
                <td className="num">{r.extra ? "—" : qty(r.ordered)}</td>
                <td className="num">{r.received ? qty(r.received) : "—"}</td>
                <td className="num">
                  <input inputMode="decimal" style={{ width: 80 }} value={r.arriving ? String(r.arriving).replace(".", ",") : ""}
                    onChange={(e) => setArriving((m) => new Map(m).set(r.productId, quantityNumber(e.target.value) || 0))} />
                </td>
                <td className="num">{r.missing ? qty(r.missing) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
        <input type="checkbox" checked={close} onChange={(e) => setClose(e.target.checked)} />
        Dar la orden por recibida aunque falte algo{missingCount > 0 ? ` (faltan ${missingCount} productos)` : ""}
      </label>
      {problem && <div className="message warning" style={{ marginTop: 10 }}>{problem}</div>}
      <div className="form-actions" style={{ marginTop: 12 }}>
        <button type="button" disabled={busy} onClick={() => void confirm()}>{busy ? "Cargando…" : "Cargar lo recibido"}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancelar</button>
        <span className="muted">Entra como una compra: suma stock y deuda con el proveedor, al precio de la orden.</span>
      </div>
    </section>
  );
}
