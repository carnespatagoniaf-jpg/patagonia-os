import { useCallback, useEffect, useMemo, useState } from "react";
import type { Product } from "@patagonia/domain";
import { demoProducts } from "../../lib/demo-data";
import { parseAmount } from "../../lib/money";
import { isSupabaseConfigured } from "../../lib/supabase";
import { useActiveBranch } from "../branches/BranchProvider";
import { listProductsForBranch } from "../inventory/inventory-service";
import { listProductCategories, type ProductCategory } from "../inventory/product-categories-service";
import { quantityNumber } from "../sale/quantity";
import { formatMoney } from "../shifts/format";
import { useTreasury } from "../shifts/useTreasury";
import { ProductSearch, type PickableProduct } from "../transfers/ProductSearch";
import { KIND_LABELS, argentinaToday, promoShortLabel, promotionApplies, type Promotion, type PromotionKind } from "./promo-engine";
import { listPromotions, promotionsReport, savePromotion, setPromotionActive, type PromotionUse } from "./promotions-service";

// Promociones (migración 255, Sistema Supermercado): 2x1, segunda al 50 %, precio por cantidad, % de descuento y % con
// un medio de pago. La caja las aplica sola (features/pricing/promotions.ts).

const DAYS = [["1", "Lun"], ["2", "Mar"], ["3", "Mié"], ["4", "Jue"], ["5", "Vie"], ["6", "Sáb"], ["7", "Dom"]] as const;
const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);

const empty = (): Promotion => ({
  id: "", name: "", kind: "nxm", n: 2, m: 1, pct: null, minQty: null, price: null, cap: null, accountId: null,
  productIds: [], categoryIds: [], branchIds: [], weekdays: [], startsOn: null, endsOn: null, active: true
});

export function Promotions() {
  const { branchId, branches } = useActiveBranch();
  const { accounts } = useTreasury();
  const [list, setList] = useState<Promotion[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [editing, setEditing] = useState<Promotion | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // Uso de cada promoción en los últimos 30 días (migración 260): ventas y cuánto se descontó.
  const [usage, setUsage] = useState<PromotionUse[]>([]);
  useEffect(() => {
    const d = (n: number) => new Date(Date.now() - n * 86400000).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
    void promotionsReport(d(29), d(0)).then(setUsage).catch(() => undefined);
  }, []);

  const reload = useCallback(async () => setList(await listPromotions()), []);
  useEffect(() => {
    void reload().catch((err) => setMessage(errorText(err, "No se pudieron cargar las promociones.")));
    void listProductCategories().then(setCategories).catch(() => undefined);
  }, [reload]);
  useEffect(() => {
    if (!branchId) return;
    void (isSupabaseConfigured ? listProductsForBranch(branchId) : Promise.resolve(demoProducts)).then(setProducts).catch(() => undefined);
  }, [branchId]);

  const productName = useMemo(() => new Map(products.map((p) => [p.id, p.name])), [products]);
  const categoryName = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const today = argentinaToday();
  const accountName = (id: string | null) => accounts.find((a) => a.id === id)?.name ?? "";

  function scopeText(p: Promotion): string {
    const parts = [...p.categoryIds.map((id) => categoryName.get(id) ?? "rubro"), ...p.productIds.map((id) => productName.get(id) ?? "producto")];
    if (p.kind === "payment_pct") return `todo el ticket pagando con ${accountName(p.accountId) || "esa cuenta"}${p.cap ? `, tope ${formatMoney(p.cap)}` : ""}`;
    return parts.length === 0 ? "todos los productos" : parts.slice(0, 4).join(", ") + (parts.length > 4 ? ` y ${parts.length - 4} más` : "");
  }
  function whenText(p: Promotion): string {
    const days = p.weekdays.length === 0 ? "todos los días" : p.weekdays.map((d) => DAYS[d - 1][1]).join(", ");
    const range = p.startsOn || p.endsOn ? ` · ${p.startsOn ?? "…"} a ${p.endsOn ?? "…"}` : "";
    const where = p.branchIds.length === 0 ? "" : ` · ${p.branchIds.map((id) => branches.find((b) => b.id === id)?.name ?? "sucursal").join(", ")}`;
    return days + range + where;
  }

  async function toggle(p: Promotion) {
    try {
      await setPromotionActive(p.id, !p.active);
      await reload();
    } catch (err) {
      setMessage(errorText(err, "No se pudo cambiar."));
    }
  }

  async function save(p: Promotion) {
    setBusy(true);
    setMessage("");
    try {
      await savePromotion(p);
      await reload();
      setEditing(null);
      setMessage(`Promoción "${p.name}" guardada. Las cajas la toman al recargar Mostrador.`);
    } catch (err) {
      setMessage(errorText(err, "No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">PRODUCTOS</p>
          <h1>Promociones</h1>
          <p className="muted">2x1, segunda al 50 %, precio por cantidad, % de descuento o % pagando con un banco. La caja las aplica sola.</p>
        </div>
        {!editing && <button onClick={() => setEditing(empty())}>+ Nueva promoción</button>}
      </header>
      {message && <div className="message">{message}</div>}

      {editing && (
        <PromotionForm
          value={editing}
          products={products}
          categories={categories}
          branches={branches}
          accounts={accounts.filter((a) => !a.isSafe)}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(p) => void save(p)}
        />
      )}

      <section className="panel" style={{ marginTop: editing ? 18 : 0 }}>
        <div className="panel-title"><h2>Promociones</h2><span>{list.filter((p) => promotionApplies(p, today.date, today.isoDay, branchId)).length} valen hoy acá</span></div>
        {list.length === 0 ? (
          <p className="muted">Todavía no hay promociones.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>Promoción</th><th>Qué</th><th>En qué</th><th>Cuándo</th><th>Hoy</th><th></th></tr></thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id} style={{ opacity: p.active ? 1 : 0.55 }}>
                    <td><strong>{p.name}</strong></td>
                    <td>{promoShortLabel(p, formatMoney)}</td>
                    <td>{scopeText(p)}</td>
                    <td>{whenText(p)}</td>
                    <td>{promotionApplies(p, today.date, today.isoDay, branchId) ? "Vale" : p.active ? "—" : "Apagada"}</td>
                    <td>
                      <span className="row-actions">
                        <button type="button" className="secondary" onClick={() => setEditing(p)}>Editar</button>
                        <button type="button" className="secondary" onClick={() => void toggle(p)}>{p.active ? "Apagar" : "Prender"}</button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" style={{ marginTop: 18 }}>
        <div className="panel-title"><h2>Cuánto se usaron</h2><span>últimos 30 días</span></div>
        {usage.length === 0 ? (
          <p className="muted">Todavía no hay ventas con promociones (se cuentan desde que la caja las registra).</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead><tr><th>Promoción</th><th className="num">Ventas</th><th className="num">Descontado</th><th className="num">Total de esas ventas</th><th className="num">Descuento promedio</th></tr></thead>
              <tbody>
                {usage.map((u) => (
                  <tr key={u.promotionId}>
                    <td>{u.name}</td><td className="num">{u.sales.toLocaleString("es-AR")}</td><td className="num">{formatMoney(u.discount)}</td>
                    <td className="num">{formatMoney(u.salesTotal)}</td><td className="num">{formatMoney(u.sales ? Math.round(u.discount / u.sales) : 0)}</td>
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

function PromotionForm({ value, products, categories, branches, accounts, busy, onCancel, onSave }: {
  value: Promotion;
  products: Product[];
  categories: ProductCategory[];
  branches: Array<{ id: string; name: string }>;
  accounts: Array<{ id: string; name: string }>;
  busy: boolean;
  onCancel: () => void;
  onSave: (p: Promotion) => void;
}) {
  const [p, setP] = useState<Promotion>(value);
  const [problem, setProblem] = useState("");
  const set = (patch: Partial<Promotion>) => setP((x) => ({ ...x, ...patch }));
  const pickable: PickableProduct[] = useMemo(() => products.map((x) => ({ id: x.id, name: x.name, code: x.code, unit: x.unit, stock: null })), [products]);
  const numText = (n: number | null) => (n === null ? "" : String(n).replace(".", ","));
  const toggleIn = (arr: string[], id: string) => (arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]);

  function submit() {
    const name = p.name.trim();
    if (!name) return setProblem("Ponele un nombre (lo ve la cajera en el ticket).");
    if (p.kind === "nxm" && !(p.n && p.m && p.m < p.n)) return setProblem("En 'lleva N, paga M', M tiene que ser menor que N (2x1, 3x2).");
    if ((p.kind === "nth_pct" || p.kind === "pct" || p.kind === "payment_pct") && !(p.pct && p.pct > 0 && p.pct <= 100)) return setProblem("El % va de 1 a 100.");
    if (p.kind === "nth_pct" && !(p.n && p.n >= 2)) return setProblem("Elegí qué unidad tiene el descuento (2 = la segunda).");
    if (p.kind === "qty_price" && !(p.minQty && p.minQty > 0 && p.price !== null)) return setProblem("Poné desde cuántas unidades y el precio de cada una.");
    if (p.kind === "payment_pct" && !p.accountId) return setProblem("Elegí el medio de pago.");
    if (["nxm", "nth_pct", "qty_price"].includes(p.kind) && p.productIds.length === 0 && p.categoryIds.length === 0) return setProblem("Elegí los productos o los rubros.");
    if (p.startsOn && p.endsOn && p.endsOn < p.startsOn) return setProblem("La fecha 'hasta' es antes que 'desde'.");
    setProblem("");
    onSave({ ...p, name });
  }

  return (
    <section className="panel">
      <div className="panel-title"><h2>{value.id ? "Editar promoción" : "Nueva promoción"}</h2></div>
      <div className="form-grid no-stack" style={{ alignItems: "end" }}>
        <label>Nombre<input value={p.name} maxLength={80} placeholder="2x1 en gaseosas" onChange={(e) => set({ name: e.target.value })} /></label>
        <label>
          Tipo
          <select value={p.kind} onChange={(e) => set({ kind: e.target.value as PromotionKind })}>
            {(Object.keys(KIND_LABELS) as PromotionKind[]).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
          </select>
        </label>
        {p.kind === "nxm" && (
          <>
            <label>Lleva<input inputMode="numeric" value={numText(p.n)} onChange={(e) => set({ n: Math.round(quantityNumber(e.target.value)) || null })} /></label>
            <label>Paga<input inputMode="numeric" value={numText(p.m)} onChange={(e) => set({ m: Math.round(quantityNumber(e.target.value)) || null })} /></label>
          </>
        )}
        {p.kind === "nth_pct" && (
          <label>La unidad N.º<input inputMode="numeric" value={numText(p.n)} onChange={(e) => set({ n: Math.round(quantityNumber(e.target.value)) || null })} /></label>
        )}
        {(p.kind === "nth_pct" || p.kind === "pct" || p.kind === "payment_pct") && (
          <label>% de descuento<input inputMode="decimal" value={numText(p.pct)} onChange={(e) => set({ pct: quantityNumber(e.target.value) || null })} /></label>
        )}
        {p.kind === "qty_price" && (
          <>
            <label>Desde (unidades o kg)<input inputMode="decimal" value={numText(p.minQty)} onChange={(e) => set({ minQty: quantityNumber(e.target.value) || null })} /></label>
            <label>Precio de cada una<input inputMode="decimal" value={numText(p.price)} onChange={(e) => set({ price: e.target.value.trim() ? parseAmount(e.target.value) : null })} /></label>
          </>
        )}
        {p.kind === "payment_pct" && (
          <>
            <label>
              Pagando con
              <select value={p.accountId ?? ""} onChange={(e) => set({ accountId: e.target.value || null })}>
                <option value="">Elegí…</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            <label>Tope de descuento (opcional)<input inputMode="decimal" value={numText(p.cap)} onChange={(e) => set({ cap: e.target.value.trim() ? parseAmount(e.target.value) : null })} /></label>
          </>
        )}
      </div>

      {p.kind !== "payment_pct" && (
        <div style={{ marginTop: 12 }}>
          <strong>En qué productos</strong>
          <p className="muted" style={{ margin: "4px 0 8px", fontSize: 13 }}>
            {p.kind === "pct" ? "Sin elegir nada: todos los productos." : "Rubros enteros o productos sueltos. Mezclando productos del alcance, el descuento va a los más baratos."}
          </p>
          {categories.length > 0 && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
              {categories.map((c) => (
                <button key={c.id} type="button" className={p.categoryIds.includes(c.id) ? "" : "secondary"} onClick={() => set({ categoryIds: toggleIn(p.categoryIds, c.id) })}>{c.name}</button>
              ))}
            </div>
          )}
          <ProductSearch products={pickable} placeholder="Sumar un producto: buscá por nombre o código" exclude={new Set(p.productIds)} onPick={(x) => set({ productIds: [...p.productIds, x.id] })} />
          {p.productIds.length > 0 && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
              {p.productIds.map((id) => (
                <span key={id} className="badge" style={{ display: "inline-flex", gap: 6 }}>
                  {products.find((x) => x.id === id)?.name ?? "Producto"}
                  <button type="button" className="link-button" aria-label="Sacar" onClick={() => set({ productIds: p.productIds.filter((x) => x !== id) })}>×</button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div style={{ marginTop: 12 }}>
        <strong>Cuándo</strong>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "6px 0" }}>
          {DAYS.map(([d, label]) => (
            <button key={d} type="button" className={p.weekdays.includes(Number(d)) ? "" : "secondary"} onClick={() => set({ weekdays: p.weekdays.includes(Number(d)) ? p.weekdays.filter((x) => x !== Number(d)) : [...p.weekdays, Number(d)].sort() })}>{label}</button>
          ))}
          <span className="muted" style={{ alignSelf: "center", fontSize: 13 }}>{p.weekdays.length === 0 ? "Todos los días" : ""}</span>
        </div>
        <div className="form-grid no-stack">
          <label>Desde (opcional)<input type="date" value={p.startsOn ?? ""} onChange={(e) => set({ startsOn: e.target.value || null })} /></label>
          <label>Hasta (opcional)<input type="date" value={p.endsOn ?? ""} onChange={(e) => set({ endsOn: e.target.value || null })} /></label>
        </div>
        {branches.length > 1 && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
            {branches.map((b) => (
              <button key={b.id} type="button" className={p.branchIds.includes(b.id) ? "" : "secondary"} onClick={() => set({ branchIds: toggleIn(p.branchIds, b.id) })}>{b.name}</button>
            ))}
            <span className="muted" style={{ alignSelf: "center", fontSize: 13 }}>{p.branchIds.length === 0 ? "Todas las sucursales" : ""}</span>
          </div>
        )}
      </div>

      {problem && <div className="message warning" style={{ marginTop: 10 }}>{problem}</div>}
      <div className="form-actions" style={{ marginTop: 12 }}>
        <button type="button" disabled={busy} onClick={submit}>{busy ? "Guardando…" : "Guardar promoción"}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancelar</button>
      </div>
    </section>
  );
}
