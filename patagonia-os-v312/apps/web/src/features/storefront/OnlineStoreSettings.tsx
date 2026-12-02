import { useCallback, useEffect, useMemo, useState } from "react";
import type { Product } from "@patagonia/domain";
import { parseAmount } from "../../lib/money";
import { isSupabaseConfigured } from "../../lib/supabase";
import { useActiveBranch } from "../branches/BranchProvider";
import { listProductsForBranch } from "../inventory/inventory-service";
import { listProductCategories, type ProductCategory } from "../inventory/product-categories-service";
import { formatMoney } from "../shifts/format";
import { ProductPhotosPanel } from "./ProductPhotosPanel";
import { ALL_PAYMENTS, PAYMENT_LABELS } from "./storefront-logic";
import { getOnlineStore, listOnlineProductIds, saveOnlineStore, setProductsOnline, slugFrom, storeHasMercadoPago, type OnlineStoreSettings as Settings } from "./online-store-service";

// Tienda online (migración 266, Sistema Supermercado): el dueño o un administrador la configura (link, sucursal que
// recibe los pedidos, retiro/envío, costos, horarios) y elige qué productos se venden online (por rubro o de a uno).
// Los pedidos caen en Pedidos de esa sucursal.

const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : (err as { message?: string })?.message ?? fallback);
const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function OnlineStoreSettings() {
  const { branchId, branches } = useActiveBranch();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [text, setText] = useState({ fee: "", free: "", min: "" });
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [online, setOnline] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [hasMp, setHasMp] = useState(false);

  const load = useCallback(async () => {
    if (!isSupabaseConfigured) {
      setLoaded(true);
      return;
    }
    try {
      const [s, ids, cats, mp] = await Promise.all([getOnlineStore(), listOnlineProductIds(), listProductCategories(), storeHasMercadoPago()]);
      setHasMp(mp);
      setOnline(ids);
      setCategories(cats);
      const first = branches[0];
      const base: Settings = s ?? {
        slug: "", name: "", active: false, branchId: branchId ?? first?.id ?? "", pickup: true, delivery: false, deliveryFee: 0,
        freeDeliveryFrom: null, minOrder: 0, deliveryZones: "", hours: "", whatsapp: "", message: "", hideOutOfStock: true,
        bannerTitle: "", bannerText: "", paymentMethods: [...ALL_PAYMENTS]
      };
      setSettings(base);
      setText({ fee: base.deliveryFee ? String(base.deliveryFee) : "", free: base.freeDeliveryFrom ? String(base.freeDeliveryFrom) : "", min: base.minOrder ? String(base.minOrder) : "" });
    } catch (err) {
      setMessage(errorText(err, "No se pudo cargar la tienda."));
    } finally {
      setLoaded(true);
    }
  }, [branchId, branches]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const b = settings?.branchId || branchId;
    if (b && isSupabaseConfigured) void listProductsForBranch(b).then(setProducts).catch(() => undefined);
  }, [settings?.branchId, branchId]);

  const link = settings?.slug ? `${window.location.origin}/tienda/${settings.slug}` : "";
  const byCategory = useMemo(() => {
    const m = new Map<string, { total: number; on: number }>();
    for (const p of products) {
      if (p.active === false) continue;
      const k = p.categoryId ?? "";
      const x = m.get(k) ?? { total: 0, on: 0 };
      x.total += 1;
      if (online.has(p.id)) x.on += 1;
      m.set(k, x);
    }
    return m;
  }, [products, online]);
  const catName = (id: string) => categories.find((c) => c.id === id)?.name ?? "Sin rubro";
  const words = plain(search).split(/\s+/).filter(Boolean);
  const found = words.length === 0 ? [] : products.filter((p) => p.active !== false && words.every((w) => plain(`${p.name} ${p.code}`).includes(w))).slice(0, 40);

  if (!loaded) return <p className="muted">Cargando…</p>;
  if (!isSupabaseConfigured) return <div className="message warning">Modo demo: la tienda online necesita el servidor. Mirá cómo queda en <a href="/tienda/demo" target="_blank" rel="noreferrer">/tienda/demo</a>.</div>;
  if (!settings) return <div className="message warning">{message || "No se pudo cargar la tienda."}</div>;
  const s = settings;
  const set = (patch: Partial<Settings>) => setSettings({ ...s, ...patch });

  async function save(activeOverride?: boolean) {
    const next: Settings = {
      ...s,
      active: activeOverride ?? s.active,
      slug: s.slug || slugFrom(s.name),
      deliveryFee: parseAmount(text.fee) || 0,
      freeDeliveryFrom: text.free.trim() ? parseAmount(text.free) || null : null,
      minOrder: parseAmount(text.min) || 0
    };
    if (!next.name.trim()) return setMessage("Poné el nombre de la tienda.");
    if (next.paymentMethods.length === 0) return setMessage("Elegí al menos un medio de pago.");
    if (next.active && online.size === 0) return setMessage("Antes de abrir la tienda, elegí qué productos se venden online (abajo).");
    setBusy(true);
    setMessage("");
    try {
      await saveOnlineStore(next);
      setSettings(next);
      setMessage(next.active ? `Listo: la tienda está abierta en ${window.location.origin}/tienda/${next.slug}` : "Listo: guardado. La tienda está cerrada (nadie la ve).");
    } catch (err) {
      setMessage(errorText(err, "No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  }

  async function toggleProducts(input: { productIds?: string[]; categoryId?: string; all?: boolean }, on: boolean) {
    setBusy(true);
    setMessage("");
    try {
      const n = await setProductsOnline({ ...input, on });
      setOnline(await listOnlineProductIds());
      setMessage(`${n} producto${n === 1 ? "" : "s"} ${on ? "agregado" : "sacado"}${n === 1 ? "" : "s"} de la tienda.`);
    } catch (err) {
      setMessage(errorText(err, "No se pudo cambiar."));
    } finally {
      setBusy(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setMessage("Link copiado: pegalo en WhatsApp, Instagram o Google.");
    } catch {
      setMessage(link);
    }
  }

  return (
    <div>
      <header className="page-header">
        <div>
          <p className="eyebrow">VENTAS</p>
          <h1>Tienda online</h1>
          <p className="muted">Tu tienda con link propio, armada con tus productos y precios. El cliente arma el pedido desde el celular, elige retiro o envío y paga al recibir. Los pedidos caen en Pedidos.</p>
        </div>
      </header>
      {message && <div className="message">{message}</div>}

      <section className="panel">
        <div className="panel-title">
          <h2>{s.active ? "Abierta" : "Cerrada"}</h2>
          {s.active ? (
            <button className="secondary" disabled={busy} onClick={() => void save(false)}>Cerrar la tienda</button>
          ) : (
            <button disabled={busy} onClick={() => void save(true)}>Abrir la tienda</button>
          )}
        </div>
        {link && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <code style={{ padding: "6px 10px", background: "#f2f4f7", borderRadius: 8 }}>{link}</code>
            <button type="button" className="secondary" onClick={() => void copyLink()}>Copiar link</button>
            <a className="link-button" href={link} target="_blank" rel="noreferrer">Ver la tienda</a>
          </div>
        )}
        <div className="form-grid no-stack" style={{ alignItems: "end", marginTop: 12 }}>
          <label>Nombre de la tienda<input value={s.name} maxLength={80} placeholder="Ej. Súper Centro" onChange={(e) => set({ name: e.target.value, slug: s.slug || "" })} /></label>
          <label>
            Link (tienda/…)
            <input value={s.slug} maxLength={40} placeholder={slugFrom(s.name) || "super-centro"} onChange={(e) => set({ slug: slugFrom(e.target.value) })} />
          </label>
          <label>
            Recibe los pedidos
            <select value={s.branchId} onChange={(e) => set({ branchId: e.target.value })}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label>WhatsApp del negocio<input inputMode="tel" placeholder="11 5555-1234" value={s.whatsapp} maxLength={20} onChange={(e) => set({ whatsapp: e.target.value })} /></label>
        </div>
        <div className="form-grid no-stack" style={{ alignItems: "end", marginTop: 12 }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" style={{ width: "auto" }} checked={s.pickup} onChange={(e) => set({ pickup: e.target.checked })} /> Retiro en el local</label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" style={{ width: "auto" }} checked={s.delivery} onChange={(e) => set({ delivery: e.target.checked })} /> Envío a domicilio</label>
          {s.delivery && (
            <>
              <label>Costo del envío $<input inputMode="decimal" placeholder="0" value={text.fee} onChange={(e) => setText({ ...text, fee: e.target.value })} /></label>
              <label>Envío gratis desde $ (opcional)<input inputMode="decimal" placeholder="—" value={text.free} onChange={(e) => setText({ ...text, free: e.target.value })} /></label>
              <label>Zonas de envío<input maxLength={300} placeholder="Ej. Haedo, Morón y Ramos Mejía" value={s.deliveryZones} onChange={(e) => set({ deliveryZones: e.target.value })} /></label>
            </>
          )}
        </div>
        <div className="form-grid no-stack" style={{ alignItems: "end", marginTop: 12 }}>
          <label>Compra mínima $<input inputMode="decimal" placeholder="0" value={text.min} onChange={(e) => setText({ ...text, min: e.target.value })} /></label>
          <label>Horarios<input maxLength={200} placeholder="Ej. Lunes a sábado de 8 a 21" value={s.hours} onChange={(e) => set({ hours: e.target.value })} /></label>
          <label>Aviso (opcional)<input maxLength={300} placeholder="Ej. Los pedidos de la mañana salen a la tarde" value={s.message} onChange={(e) => set({ message: e.target.value })} /></label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" style={{ width: "auto" }} checked={s.hideOutOfStock} onChange={(e) => set({ hideOutOfStock: e.target.checked })} /> Esconder lo que no tiene stock</label>
        </div>
        <div className="form-grid no-stack" style={{ alignItems: "end", marginTop: 12 }}>
          <label>Banner: título (opcional)<input maxLength={60} placeholder="Ej. Ofertas de la semana" value={s.bannerTitle} onChange={(e) => set({ bannerTitle: e.target.value })} /></label>
          <label style={{ gridColumn: "span 2" }}>Banner: texto (opcional)<input maxLength={140} placeholder="Ej. Hacé tu compra y recibila en tu casa. Envío gratis desde $30.000." value={s.bannerText} onChange={(e) => set({ bannerText: e.target.value })} /></label>
        </div>
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center", marginTop: 12 }}>
          <strong style={{ fontSize: 14 }}>Medios de pago (al recibir):</strong>
          {ALL_PAYMENTS.map((m) => (
            <label key={m} style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" style={{ width: "auto" }} checked={s.paymentMethods.includes(m)}
                onChange={(e) => set({ paymentMethods: e.target.checked ? [...s.paymentMethods, m] : s.paymentMethods.filter((x) => x !== m) })} />
              {PAYMENT_LABELS[m].title}
            </label>
          ))}
        </div>
        <div style={{ marginTop: 10, padding: "10px 12px", border: "1px solid #d6dce5", borderRadius: 10, background: "#f8fafc" }}>
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 600 }}>
            <input type="checkbox" style={{ width: "auto" }} disabled={!hasMp && !s.paymentMethods.includes("online")} checked={s.paymentMethods.includes("online")}
              onChange={(e) => set({ paymentMethods: e.target.checked ? [...s.paymentMethods, "online"] : s.paymentMethods.filter((x) => x !== "online") })} />
            Cobrar online con Mercado Pago (el cliente paga al hacer el pedido)
          </label>
          <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
            {hasMp
              ? "La plata entra a la cuenta de Mercado Pago del negocio. Lo pagado queda como seña del pedido: si al pesar cambia el total, la diferencia se cobra o se devuelve al entregar."
              : "Primero conectá la cuenta de Mercado Pago del negocio en Caja → Control de caja → Posnet integrado (la misma clave sirve para cobrar online)."}
          </p>
        </div>
        <p className="muted" style={{ fontSize: 12, margin: "6px 0 0" }}>Vacío, la tienda arma el banner sola con el envío y el retiro. Las promociones de Precios → Promociones aparecen solas como "Ofertas".</p>
        <div className="form-actions" style={{ marginTop: 12 }}>
          <button disabled={busy} onClick={() => void save()}>{busy ? "Guardando…" : "Guardar"}</button>
        </div>
      </section>

      <section className="panel" style={{ marginTop: 18 }}>
        <div className="panel-title">
          <h2>Productos en la tienda ({online.size})</h2>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="secondary" disabled={busy} onClick={() => window.confirm("¿Poner TODOS los productos activos en la tienda?") && void toggleProducts({ all: true }, true)}>Poner todos</button>
            <button className="secondary" disabled={busy || online.size === 0} onClick={() => window.confirm("¿Sacar todos los productos de la tienda?") && void toggleProducts({ all: true }, false)}>Sacar todos</button>
          </div>
        </div>
        <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>Se ven con su precio de siempre. Si cambiás un precio en el sistema, cambia en la tienda al instante.</p>
        <table className="data-table">
          <thead><tr><th>Rubro</th><th className="num">En la tienda</th><th></th></tr></thead>
          <tbody>
            {[...byCategory.entries()].sort((a, b) => catName(a[0]).localeCompare(catName(b[0]), "es")).map(([cat, x]) => (
              <tr key={cat || "sin"}>
                <td>{catName(cat)}</td>
                <td className="num">{x.on} de {x.total}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {cat && x.on < x.total && <button type="button" className="link-button" disabled={busy} onClick={() => void toggleProducts({ categoryId: cat }, true)}>Poner todo el rubro</button>}{" "}
                  {cat && x.on > 0 && <button type="button" className="link-button" disabled={busy} onClick={() => void toggleProducts({ categoryId: cat }, false)}>Sacar el rubro</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ marginTop: 12 }}>
          <input placeholder="Buscar un producto para ponerlo o sacarlo" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 420 }} />
          {found.length > 0 && (
            <table className="data-table" style={{ marginTop: 8 }}>
              <tbody>
                {found.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name} <span className="muted">{p.code}</span></td>
                    <td className="num">{formatMoney(p.priceRetail)}</td>
                    <td>
                      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <input type="checkbox" style={{ width: "auto" }} checked={online.has(p.id)} disabled={busy} onChange={(e) => void toggleProducts({ productIds: [p.id] }, e.target.checked)} />
                        En la tienda
                      </label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
      <ProductPhotosPanel products={products} online={online} />
    </div>
  );
}
