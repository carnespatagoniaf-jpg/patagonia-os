import { useEffect, useMemo, useState } from "react";
import { argentinaToday } from "../pricing/promo-engine";
import { addToCart, cartTotals, cleanCart, money, orderDays, qtyText, whatsappLink, type Cart, type StoreProduct } from "./storefront-logic";
import { loadPublicStore, placeOrder, type PublicStore as Store } from "./storefront-service";
import "./storefront.css";

// Tienda online pública (migración 266): /tienda/<link>. Sin usuario: el cliente ve los productos, arma el carrito
// (queda guardado en el celular), elige retiro o envío y manda el pedido. Paga al recibir. El pedido cae en Pedidos.

const cartKey = (slug: string) => `patagonia-tienda-${slug}`;
function readCart(slug: string): Cart {
  try {
    return JSON.parse(localStorage.getItem(cartKey(slug)) ?? "{}") as Cart;
  } catch {
    return {};
  }
}

const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function PublicStore({ slug }: { slug: string }) {
  const [data, setData] = useState<Store | null | undefined>(undefined);
  const [loadError, setLoadError] = useState("");
  const [cart, setCart] = useState<Cart>(() => readCart(slug));
  const [view, setView] = useState<"shop" | "checkout" | "done">("shop");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", phone: "", delivery: "retiro" as "retiro" | "envio", address: "", day: argentinaToday().date, notes: "", website: "" });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ code: string; total: number; day: string } | null>(null);

  useEffect(() => {
    void loadPublicStore(slug)
      .then((s) => {
        setData(s);
        if (s) {
          document.title = `${s.store.name} · Tienda online`;
          setForm((f) => ({ ...f, delivery: s.store.pickup ? "retiro" : "envio" }));
        }
      })
      .catch((err) => setLoadError(err instanceof Error ? err.message : "No se pudo cargar la tienda."));
  }, [slug]);

  const byId = useMemo(() => new Map((data?.products ?? []).map((p) => [p.id, p])), [data]);
  // Lo que quedó en el carrito de otra visita y ya no está en la tienda, se saca.
  useEffect(() => {
    if (data) setCart((c) => cleanCart(c, byId));
  }, [data, byId]);
  useEffect(() => {
    try {
      localStorage.setItem(cartKey(slug), JSON.stringify(cart));
    } catch {
      // sin almacenamiento: el carrito vive mientras la página esté abierta
    }
  }, [slug, cart]);

  if (loadError) return <Shell><p className="sf-empty">{loadError}</p></Shell>;
  if (data === undefined) return <Shell><p className="sf-empty">Cargando…</p></Shell>;
  if (data === null) return <Shell><p className="sf-empty">Esta tienda no está disponible.</p></Shell>;

  const { store } = data;
  const totals = cartTotals(store, byId, cart, form.delivery);
  const words = plain(search).split(/\s+/).filter(Boolean);
  const shown = data.products.filter((p) => (!category || p.categoryId === category) && words.every((w) => plain(p.name).includes(w)));
  const step = (p: StoreProduct, dir: 1 | -1) => setCart((c) => addToCart(c, p, dir));

  async function send() {
    setError("");
    if (!form.name.trim()) return setError("Poné tu nombre.");
    if (form.phone.replace(/\D/g, "").length < 8) return setError("Poné tu teléfono con característica.");
    if (form.delivery === "envio" && form.address.trim().length < 5) return setError("Poné la dirección de entrega.");
    if (totals.belowMin) return setError(`La compra mínima es ${money(store.minOrder)}.`);
    setSending(true);
    try {
      const r = await placeOrder(slug, {
        ...form,
        items: Object.entries(cart).map(([product_id, quantity]) => ({ product_id, quantity }))
      });
      if (!r.ok) return setError(r.error);
      setDone({ code: r.code, total: r.total || totals.total, day: r.day });
      setCart({});
      setView("done");
      window.scrollTo(0, 0);
    } finally {
      setSending(false);
    }
  }

  const header = (
    <header className="sf-header">
      <h1>{store.name}</h1>
      <p>
        {[store.pickup ? `Retiro en ${store.branch ?? "el local"}` : null, store.delivery ? `Envío ${store.deliveryFee > 0 ? money(store.deliveryFee) : "gratis"}${store.freeDeliveryFrom ? ` (gratis desde ${money(store.freeDeliveryFrom)})` : ""}` : null].filter(Boolean).join(" · ")}
      </p>
      {(store.hours || store.minOrder > 0) && <p className="sf-sub">{[store.hours, store.minOrder > 0 ? `Compra mínima ${money(store.minOrder)}` : null].filter(Boolean).join(" · ")}</p>}
      {store.message && <p className="sf-note">{store.message}</p>}
    </header>
  );

  if (view === "done" && done) {
    const day = orderDays(argentinaToday().date).find((d) => d.value === done.day)?.label ?? done.day;
    return (
      <Shell>
        {header}
        <section className="sf-card sf-done">
          <p className="sf-check">✓</p>
          <h2>¡Pedido enviado!</h2>
          <p>Tu número de pedido es <strong className="sf-code">{done.code}</strong></p>
          <p>Total aproximado <strong>{money(done.total)}</strong> · {day} · pagás al recibir.</p>
          <p className="sf-sub">El negocio lo prepara y te avisa. Lo que va por kilo se pesa al armarlo, así que el total puede cambiar un poco.</p>
          {store.whatsapp && (
            <a className="sf-button" href={whatsappLink(store.whatsapp, `Hola! Hice el pedido ${done.code} en la tienda online.`)} target="_blank" rel="noreferrer">
              Escribirle por WhatsApp
            </a>
          )}
          <button className="sf-link" onClick={() => setView("shop")}>Hacer otro pedido</button>
        </section>
      </Shell>
    );
  }

  if (view === "checkout") {
    const days = orderDays(argentinaToday().date);
    return (
      <Shell>
        {header}
        <button className="sf-link" onClick={() => setView("shop")}>← Seguir comprando</button>
        <section className="sf-card">
          <h2>Tu pedido</h2>
          {Object.entries(cart).map(([id, qty]) => {
            const p = byId.get(id);
            if (!p) return null;
            return (
              <div className="sf-line" key={id}>
                <div className="sf-line-name">{p.name}<small>{money(p.price)}{p.unit === "kg" ? " el kg" : ""}</small></div>
                <Stepper qty={qty} unit={p.unit} onStep={(d) => step(p, d)} />
                <strong className="sf-line-total">{money(Math.round(p.price * qty))}</strong>
              </div>
            );
          })}
          <div className="sf-totals">
            <span>Productos</span><span>{money(totals.subtotal)}</span>
            {form.delivery === "envio" && <><span>Envío</span><span>{totals.fee > 0 ? money(totals.fee) : "Gratis"}</span></>}
            <strong>Total</strong><strong>{money(totals.total)}</strong>
          </div>
          {totals.hasKg && <p className="sf-sub">Lo que va por kilo se pesa al armar el pedido: el total puede cambiar un poco.</p>}
          {form.delivery === "envio" && totals.missingForFree > 0 && <p className="sf-sub">Te faltan {money(totals.missingForFree)} para el envío gratis.</p>}
        </section>

        <section className="sf-card sf-form">
          <h2>Tus datos</h2>
          {store.pickup && store.delivery && (
            <div className="sf-toggle">
              <button className={form.delivery === "retiro" ? "on" : ""} onClick={() => setForm({ ...form, delivery: "retiro" })}>Retiro en el local</button>
              <button className={form.delivery === "envio" ? "on" : ""} onClick={() => setForm({ ...form, delivery: "envio" })}>Envío a domicilio</button>
            </div>
          )}
          <label>Nombre y apellido<input autoComplete="name" value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>Teléfono (WhatsApp)<input type="tel" autoComplete="tel" inputMode="tel" placeholder="11 5555-1234" value={form.phone} maxLength={20} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
          {form.delivery === "envio" && (
            <label>
              Dirección de entrega
              <input autoComplete="street-address" placeholder="Calle, número, piso, localidad" value={form.address} maxLength={200} onChange={(e) => setForm({ ...form, address: e.target.value })} />
              {store.deliveryZones && <small>Envíos a: {store.deliveryZones}</small>}
            </label>
          )}
          <label>
            ¿Para cuándo?
            <select value={form.day} onChange={(e) => setForm({ ...form, day: e.target.value })}>
              {days.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </label>
          <label>Aclaraciones (opcional)<textarea rows={2} maxLength={200} placeholder="Ej. la carne bien cortada, tocar timbre B" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
          {/* Campo trampa contra robots: las personas no lo ven. */}
          <input className="sf-hp" tabIndex={-1} autoComplete="off" aria-hidden="true" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
          <p className="sf-sub">Pagás al recibir.</p>
          {error && <p className="sf-error">{error}</p>}
          <button className="sf-button" disabled={sending || totals.items === 0} onClick={() => void send()}>{sending ? "Enviando…" : `Hacer el pedido · ${money(totals.total)}`}</button>
        </section>
      </Shell>
    );
  }

  return (
    <Shell>
      {header}
      <div className="sf-tools">
        <input type="search" placeholder="Buscar producto" value={search} onChange={(e) => setSearch(e.target.value)} />
        {data.categories.length > 1 && (
          <div className="sf-chips">
            <button className={category === null ? "on" : ""} onClick={() => setCategory(null)}>Todo</button>
            {data.categories.map((c) => <button key={c.id} className={category === c.id ? "on" : ""} onClick={() => setCategory(c.id)}>{c.name}</button>)}
          </div>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="sf-empty">{data.products.length === 0 ? "Esta tienda todavía no tiene productos." : "No encontramos eso."}</p>
      ) : (
        <ul className="sf-list">
          {shown.map((p) => (
            <li key={p.id} className={p.inStock ? undefined : "sf-out"}>
              <div className="sf-line-name">{p.name}<small>{p.unit === "kg" ? `${money(p.price)} el kg` : money(p.price)}{p.inStock ? "" : " · sin stock"}</small></div>
              {p.inStock && (cart[p.id] ? <Stepper qty={cart[p.id]} unit={p.unit} onStep={(d) => step(p, d)} /> : <button className="sf-add" onClick={() => step(p, 1)} aria-label={`Agregar ${p.name}`}>Agregar</button>)}
            </li>
          ))}
        </ul>
      )}
      {totals.items > 0 && (
        <div className="sf-bar">
          <button className="sf-button" onClick={() => { setView("checkout"); window.scrollTo(0, 0); }}>
            Ver pedido ({totals.items}) · {money(totals.subtotal)}
          </button>
        </div>
      )}
    </Shell>
  );
}

function Stepper({ qty, unit, onStep }: { qty: number; unit: StoreProduct["unit"]; onStep: (d: 1 | -1) => void }) {
  return (
    <div className="sf-stepper">
      <button onClick={() => onStep(-1)} aria-label="Sacar">−</button>
      <span>{qtyText(qty, unit)}</span>
      <button onClick={() => onStep(1)} aria-label="Sumar">+</button>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="sf">
      {children}
      <footer className="sf-footer">Tienda hecha con Patagonia OS</footer>
    </div>
  );
}
