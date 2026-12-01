import { Fragment, useEffect, useMemo, useState } from "react";
import type { Product } from "@patagonia/domain";
import { listProductsForBranch } from "../inventory/inventory-service";
import { listProductCategories, type ProductCategory } from "../inventory/product-categories-service";
import { parseQuantity } from "../sale/quantity";
import { formatQty } from "./transfer-logic";
import { pickingList, planReplenishment, replenishmentPlan, type ReplenishmentLine, type Shortage } from "./replenishment";
import { createReplenishment, replenishmentData, setDistributionCenter } from "./transfers-service";
import type { TransfersContext } from "./Transfers";

// Centro de distribución (migración 264, Supermercado): desde el centro, la reposición de todos los locales de una
// vez (por mínimo y por lo que venden, descontando lo que ya va en camino; si no alcanza, proporcional) y la lista
// para juntar en el depósito lo de todos los envíos que se están preparando.

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

export function ReplenishTab({ ctx, onCreated }: { ctx: TransfersContext; onCreated: () => void }) {
  const center = ctx.branches.find((b) => b.id === ctx.activeBranchId);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [coverInput, setCoverInput] = useState("7");
  const [lines, setLines] = useState<ReplenishmentLine[] | null>(null);
  const [shortages, setShortages] = useState<Shortage[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (!ctx.activeBranchId) return;
    void listProductsForBranch(ctx.activeBranchId).then(setProducts).catch(() => undefined);
    void listProductCategories().then(setCategories).catch(() => undefined);
    setLines(null);
    setShortages([]);
  }, [ctx.activeBranchId]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const categoryName = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const name = (id: string) => productById.get(id)?.name ?? "Producto";
  const unitOf = (id: string) => productById.get(id)?.unit ?? "unit";

  async function toggleCenter(on: boolean) {
    setBusy(true);
    setProblem("");
    try {
      await setDistributionCenter(ctx.activeBranchId, on);
      await ctx.reload();
      ctx.notify(on ? `${ctx.branchName(ctx.activeBranchId)} quedó como centro de distribución.` : `${ctx.branchName(ctx.activeBranchId)} ya no es centro de distribución.`);
    } catch (err) {
      setProblem(errorText(err, "No se pudo cambiar."));
    } finally {
      setBusy(false);
    }
  }

  async function calculate() {
    const cover = Math.round(parseQuantity(coverInput));
    if (!(cover >= 1 && cover <= 60)) return setProblem("Días a cubrir: de 1 a 60.");
    setBusy(true);
    setProblem("");
    try {
      const rows = await replenishmentData(ctx.activeBranchId, 28);
      const units = new Map(products.map((p) => [p.id, p.unit]));
      const plan = planReplenishment(rows, ctx.activeBranchId, units, { salesDays: 28, coverDays: cover });
      setLines(plan.lines);
      setShortages(plan.shortages.sort((a, b) => (b.need - b.available) - (a.need - a.available)));
      setOpen(null);
      if (plan.lines.length === 0) setProblem(plan.shortages.length > 0 ? "A los locales les falta mercadería, pero el centro no tiene stock de eso." : "Ningún local necesita nada para esos días.");
    } catch (err) {
      setProblem(errorText(err, "No se pudo calcular la reposición."));
    } finally {
      setBusy(false);
    }
  }

  const byBranch = useMemo(() => {
    const m = new Map<string, ReplenishmentLine[]>();
    for (const l of lines ?? []) {
      const list = m.get(l.branchId) ?? [];
      list.push(l);
      m.set(l.branchId, list);
    }
    for (const list of m.values()) list.sort((a, b) => name(a.productId).localeCompare(name(b.productId), "es"));
    return [...m.entries()].sort((a, b) => ctx.branchName(a[0]).localeCompare(ctx.branchName(b[0]), "es"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- los nombres cambian con los productos
  }, [lines, products, ctx.branchName]);

  function setQty(branchId: string, productId: string, raw: string) {
    const q = parseQuantity(raw);
    setLines((ls) => (ls ?? []).map((l) => (l.branchId === branchId && l.productId === productId ? { ...l, quantity: Number.isFinite(q) && q >= 0 ? q : 0 } : l)));
  }

  async function create() {
    const plan = replenishmentPlan(lines ?? []);
    if (plan.length === 0) return setProblem("No hay nada para mandar.");
    const units = plan.reduce((t, p) => t + p.items.length, 0);
    if (!window.confirm(`Se arman ${plan.length} envío${plan.length === 1 ? "" : "s"} (${units} renglones) desde ${ctx.branchName(ctx.activeBranchId)}, en "Preparando". Después se despacha cada uno como siempre. ¿Seguir?`)) return;
    setBusy(true);
    setProblem("");
    try {
      const n = await createReplenishment(ctx.activeBranchId, plan);
      setLines(null);
      setShortages([]);
      await ctx.reload();
      ctx.notify(`Listo: ${n} envío${n === 1 ? "" : "s"} preparándose. Abajo está la lista para juntar todo en el depósito.`);
      onCreated();
    } catch (err) {
      setProblem(errorText(err, "No se pudieron armar los envíos."));
    } finally {
      setBusy(false);
    }
  }

  // Lista para juntar: los envíos que se están preparando desde este local.
  const preparing = ctx.transfers.filter((t) => t.fromBranchId === ctx.activeBranchId && t.status === "preparando");
  const picking = useMemo(() => {
    const list = pickingList(preparing);
    return list
      .map((x) => ({ ...x, category: categoryName.get(productById.get(x.productId)?.categoryId ?? "") ?? "Sin rubro" }))
      .sort((a, b) => a.category.localeCompare(b.category, "es") || name(a.productId).localeCompare(name(b.productId), "es"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- se recalcula con los envíos y los productos
  }, [preparing.length, ctx.transfers, products, categories]);

  async function copyPicking() {
    const text = [
      `Para juntar en ${ctx.branchName(ctx.activeBranchId)} · ${preparing.length} envíos`,
      ...picking.map((x) => `${formatQty(x.total, unitOf(x.productId))} × ${name(x.productId)} (${x.byBranch.map((b) => `${ctx.branchName(b.branchId)} ${formatQty(b.quantity, unitOf(x.productId))}`).join(", ")})`)
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      ctx.notify("Lista copiada: pegala donde la quieras imprimir o mandar.");
    } catch {
      ctx.notify("No se pudo copiar.");
    }
  }

  const totalLines = lines?.filter((l) => l.quantity > 0).length ?? 0;

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <section className="panel" style={{ padding: 14 }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <strong style={{ flex: 1 }}>Reponer los locales desde {ctx.branchName(ctx.activeBranchId)}</strong>
          {ctx.admin && (
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" checked={center?.isDistributionCenter === true} disabled={busy} onChange={(e) => void toggleCenter(e.target.checked)} style={{ width: "auto" }} />
              Es el centro de distribución
            </label>
          )}
        </div>
        {!center?.isDistributionCenter && (
          <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>
            Si el depósito central es otro local, elegilo arriba. Marcalo como centro de distribución para que sea el que repone.
          </p>
        )}
        <div className="form-grid no-stack" style={{ alignItems: "end", marginTop: 10 }}>
          <label>Cubrir (días)<input inputMode="numeric" value={coverInput} onChange={(e) => setCoverInput(e.target.value)} style={{ width: 80 }} /></label>
          <div className="form-actions"><button type="button" disabled={busy} onClick={() => void calculate()}>{busy ? "Calculando…" : "Calcular reposición"}</button></div>
        </div>
        <p className="muted" style={{ fontSize: 13, margin: "6px 0 0" }}>
          A cada local: lo que le falta para cubrir esos días con lo que vende (las últimas 4 semanas, pesando más la última) o para su mínimo, menos lo que ya tiene pedido o en camino. Si el centro no tiene para todos, se reparte en proporción.
        </p>
        {problem && <p className="num-negative" style={{ margin: "8px 0 0" }}>{problem}</p>}
      </section>

      {shortages.length > 0 && (
        <section className="panel" style={{ padding: 14 }}>
          <strong>No alcanza en el centro ({shortages.length})</strong>
          <p className="muted" style={{ margin: "4px 0 8px", fontSize: 13 }}>Lo que piden los locales y el centro no tiene (o no tiene todo): conviene comprarlo.</p>
          <table className="data-table">
            <thead><tr><th>Producto</th><th className="num">Piden</th><th className="num">Hay en el centro</th></tr></thead>
            <tbody>
              {shortages.slice(0, 30).map((s) => (
                <tr key={s.productId}><td>{name(s.productId)}</td><td className="num">{formatQty(s.need, unitOf(s.productId))}</td><td className="num num-negative">{formatQty(s.available, unitOf(s.productId))}</td></tr>
              ))}
            </tbody>
          </table>
          {shortages.length > 30 && <p className="muted" style={{ fontSize: 12 }}>Y {shortages.length - 30} más.</p>}
        </section>
      )}

      {lines && lines.length > 0 && (
        <section className="panel" style={{ padding: 14 }}>
          <strong>Para mandar</strong>
          <table className="data-table" style={{ marginTop: 8 }}>
            <thead><tr><th>Local</th><th className="num">Productos</th><th></th></tr></thead>
            <tbody>
              {byBranch.map(([branchId, list]) => (
                <Fragment key={branchId}>
                  <tr>
                    <td>{ctx.branchName(branchId)}</td>
                    <td className="num">{list.filter((l) => l.quantity > 0).length}</td>
                    <td><button type="button" className="link-button" onClick={() => setOpen(open === branchId ? null : branchId)}>{open === branchId ? "Ocultar" : "Ver y cambiar"}</button></td>
                  </tr>
                  {open === branchId && (
                    <tr>
                      <td colSpan={3}>
                        <div className="price-tools-preview">
                          <table className="data-table">
                            <thead><tr><th>Producto</th><th className="num">Le falta</th><th className="num">Mandar</th></tr></thead>
                            <tbody>
                              {list.map((l) => (
                                <tr key={l.productId}>
                                  <td>{name(l.productId)}</td>
                                  <td className="num">{formatQty(l.need, unitOf(l.productId))}</td>
                                  <td className="num"><input inputMode="decimal" style={{ width: 80 }} defaultValue={String(l.quantity).replace(".", ",")} onBlur={(e) => setQty(branchId, l.productId, e.target.value)} /></td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          <div className="form-actions" style={{ marginTop: 10 }}>
            <button type="button" disabled={busy || totalLines === 0} onClick={() => void create()}>{busy ? "Armando…" : `Armar ${byBranch.length} envío${byBranch.length === 1 ? "" : "s"}`}</button>
          </div>
        </section>
      )}

      <section className="panel" style={{ padding: 14 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <strong style={{ flex: 1 }}>Para juntar en el depósito</strong>
          {picking.length > 0 && <button type="button" className="secondary" onClick={() => void copyPicking()}>Copiar lista</button>}
        </div>
        {picking.length === 0 ? (
          <p className="muted" style={{ margin: "6px 0 0" }}>No hay envíos preparándose desde este local.</p>
        ) : (
          <>
            <p className="muted" style={{ margin: "4px 0 8px", fontSize: 13 }}>
              El total de cada producto en los {preparing.length} envíos que se están preparando, por rubro: se junta una sola vez y después se separa por local.
            </p>
            <table className="data-table">
              <thead><tr><th>Rubro</th><th>Producto</th><th className="num">Total</th><th>Va a</th></tr></thead>
              <tbody>
                {picking.map((x, i) => (
                  <tr key={x.productId}>
                    <td className="muted">{i === 0 || picking[i - 1].category !== x.category ? x.category : ""}</td>
                    <td>{name(x.productId)}</td>
                    <td className="num"><strong>{formatQty(x.total, unitOf(x.productId))}</strong></td>
                    <td className="muted" style={{ fontSize: 13 }}>{x.byBranch.map((b) => `${ctx.branchName(b.branchId)} ${formatQty(b.quantity, unitOf(x.productId))}`).join(" · ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
    </div>
  );
}
