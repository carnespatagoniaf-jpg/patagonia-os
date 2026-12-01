import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Apple, Baby, Beef, Megaphone, Candy, Carrot, Check, ChevronLeft, Clock, Cookie, Croissant, CupSoda, Egg, Fish, MessageCircle, Milk, Minus, Package,
  PawPrint, Plus, Sandwich, Search, ShoppingBag, Snowflake, Sparkles, SprayCan, Store as StoreIcon, Truck, Utensils, Wine, X
} from "lucide-react";
import { argentinaToday } from "../pricing/promo-engine";
import { ICON_TINT, categoryIcon, groupForHome, type CategoryIcon } from "./category-look";
import { addToCart, cartTotals, cleanCart, money, orderDays, qtyText, whatsappLink, type Cart, type StoreProduct } from "./storefront-logic";
import { loadPublicStore, placeOrder, type PublicStore as Store } from "./storefront-service";
import "./storefront.css";

// Tienda online pública (migración 266): /tienda/<link>. Sin usuario: el cliente ve los productos por rubro, arma el
// carrito (queda guardado en el celular), elige retiro o envío y manda el pedido. Paga al recibir. Cae en Pedidos.

const ICONS: Record<CategoryIcon, typeof Package> = {
  almacen: Package, bebidas: CupSoda, vinos: Wine, lacteos: Milk, carniceria: Beef, pescaderia: Fish, verduleria: Carrot, frutas: Apple,
  panaderia: Croissant, fiambreria: Sandwich, congelados: Snowflake, limpieza: SprayCan, perfumeria: Sparkles, bebes: Baby,
  mascotas: PawPrint, kiosco: Candy, galletitas: Cookie, huevos: Egg, bazar: Utensils, otros: ShoppingBag
};
const PER_CATEGORY = 12;
const SEARCH_LIMIT = 120;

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
  const [cartOpen, setCartOpen] = useState(false);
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
          document.title = `${s.store.name} · Comprá online`;
          setForm((f) => ({ ...f, delivery: s.store.pickup ? "retiro" : "envio" }));
        }
      })
      .catch((err) => setLoadError(err instanceof Error ? err.message : "No se pudo cargar la tienda."));
  }, [slug]);

  const byId = useMemo(() => new Map((data?.products ?? []).map((p) => [p.id, p])), [data]);
  const catById = useMemo(() => new Map((data?.categories ?? []).map((c) => [c.id, c.name])), [data]);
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
  useEffect(() => {
    document.body.style.overflow = cartOpen ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [cartOpen]);

  if (loadError) return <Shell><Empty title="No se pudo abrir la tienda" text={loadError} /></Shell>;
  if (data === undefined) return <Shell><div className="sf-loading"><span /><span /><span /></div></Shell>;
  if (data === null) return <Shell><Empty title="Esta tienda no está disponible" text="Puede que esté cerrada por ahora. Probá más tarde o escribile al negocio." /></Shell>;

  const { store } = data;
  const totals = cartTotals(store, byId, cart, form.delivery);
  const step = (p: StoreProduct, dir: 1 | -1) => setCart((c) => addToCart(c, p, dir));
  const iconOf = (p: StoreProduct) => categoryIcon(catById.get(p.categoryId ?? "") ?? null);
  const card = (p: StoreProduct) => <ProductCard key={p.id} p={p} icon={iconOf(p)} qty={cart[p.id] ?? 0} onStep={(d) => step(p, d)} />;

  const words = plain(search).split(/\s+/).filter(Boolean);
  const searching = words.length > 0;
  const filtered = data.products.filter((p) => (!category || p.categoryId === category) && words.every((w) => plain(p.name).includes(w)));

  async function send() {
    setError("");
    if (!form.name.trim()) return setError("Poné tu nombre.");
    if (form.phone.replace(/\D/g, "").length < 8) return setError("Poné tu teléfono con característica.");
    if (form.delivery === "envio" && form.address.trim().length < 5) return setError("Poné la dirección de entrega.");
    if (totals.belowMin) return setError(`La compra mínima es ${money(store.minOrder)}.`);
    setSending(true);
    try {
      const r = await placeOrder(slug, { ...form, items: Object.entries(cart).map(([product_id, quantity]) => ({ product_id, quantity })) });
      if (!r.ok) return setError(r.error);
      setDone({ code: r.code, total: r.total || totals.total, day: r.day });
      setCart({});
      setView("done");
      window.scrollTo(0, 0);
    } finally {
      setSending(false);
    }
  }

  const header = <StoreHeader store={store} compact={view !== "shop"} />;

  if (view === "done" && done) {
    const day = orderDays(argentinaToday().date).find((d) => d.value === done.day)?.label ?? done.day;
    return (
      <Shell>
        {header}
        <section className="sf-panel sf-done">
          <div className="sf-done-icon"><Check size={34} strokeWidth={3} /></div>
          <h2>¡Recibimos tu pedido!</h2>
          <p className="sf-muted">Número de pedido</p>
          <p className="sf-code">{done.code}</p>
          <div className="sf-done-facts">
            <div><span>Total aproximado</span><strong>{money(done.total)}</strong></div>
            <div><span>{form.delivery === "envio" ? "Entrega" : "Retiro"}</span><strong>{day}</strong></div>
            <div><span>Pago</span><strong>Al recibir</strong></div>
          </div>
          <p className="sf-muted sf-small">{store.name} lo prepara y te avisa. Lo que va por kilo se pesa al armarlo, así que el total puede cambiar un poco.</p>
          {store.whatsapp && (
            <a className="sf-btn sf-btn-wa" href={whatsappLink(store.whatsapp, `Hola! Hice el pedido ${done.code} en la tienda online.`)} target="_blank" rel="noreferrer">
              <MessageCircle size={18} /> Escribirle por WhatsApp
            </a>
          )}
          <button className="sf-btn sf-btn-ghost" onClick={() => setView("shop")}>Volver a la tienda</button>
        </section>
        <Footer />
      </Shell>
    );
  }

  if (view === "checkout") {
    const days = orderDays(argentinaToday().date);
    return (
      <Shell>
        {header}
        <button className="sf-back" onClick={() => setView("shop")}><ChevronLeft size={18} /> Seguir comprando</button>
        <div className="sf-checkout">
          <section className="sf-panel sf-form">
            <h2>¿Cómo lo recibís?</h2>
            <div className="sf-choice">
              {store.pickup && (
                <button className={form.delivery === "retiro" ? "on" : ""} onClick={() => setForm({ ...form, delivery: "retiro" })}>
                  <StoreIcon size={22} />
                  <strong>Retiro en el local</strong>
                  <span>{store.branch ?? "Sin cargo"}</span>
                </button>
              )}
              {store.delivery && (
                <button className={form.delivery === "envio" ? "on" : ""} onClick={() => setForm({ ...form, delivery: "envio" })}>
                  <Truck size={22} />
                  <strong>Envío a domicilio</strong>
                  <span>{store.deliveryFee > 0 ? money(store.deliveryFee) : "Gratis"}{store.freeDeliveryFrom ? ` · gratis desde ${money(store.freeDeliveryFrom)}` : ""}</span>
                </button>
              )}
            </div>

            <h2>Tus datos</h2>
            <label>Nombre y apellido<input autoComplete="name" value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label>Teléfono (WhatsApp)<input type="tel" autoComplete="tel" inputMode="tel" placeholder="11 5555-1234" value={form.phone} maxLength={20} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
            {form.delivery === "envio" && (
              <label>
                Dirección de entrega
                <input autoComplete="street-address" placeholder="Calle, número, piso, localidad" value={form.address} maxLength={200} onChange={(e) => setForm({ ...form, address: e.target.value })} />
                {store.deliveryZones && <small>Llegamos a: {store.deliveryZones}</small>}
              </label>
            )}
            <label>
              ¿Para cuándo?
              <div className="sf-days">
                {days.slice(0, 5).map((d) => (
                  <button key={d.value} type="button" className={form.day === d.value ? "on" : ""} onClick={() => setForm({ ...form, day: d.value })}>{d.label}</button>
                ))}
              </div>
            </label>
            <label>Aclaraciones (opcional)<textarea rows={2} maxLength={200} placeholder="Ej. la carne en bifes finos, timbre B" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
            <input className="sf-hp" tabIndex={-1} autoComplete="off" aria-hidden="true" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
          </section>

          <aside className="sf-panel sf-summary">
            <h2>Tu pedido</h2>
            <CartLines cart={cart} byId={byId} iconOf={iconOf} onStep={step} />
            <Totals totals={totals} delivery={form.delivery} />
            {totals.hasKg && <p className="sf-note-inline">Lo que va por kilo se pesa al armar el pedido: el total puede variar un poco.</p>}
            <p className="sf-pay">Pagás al recibir: efectivo, transferencia o tarjeta, como prefieras.</p>
            {error && <p className="sf-error">{error}</p>}
            <button className="sf-btn" disabled={sending || totals.items === 0} onClick={() => void send()}>
              {sending ? "Enviando…" : `Confirmar pedido · ${money(totals.total)}`}
            </button>
          </aside>
        </div>
        <Footer />
      </Shell>
    );
  }

  // Tienda --------------------------------------------------------------------------------------------------------------
  const groups = !searching && !category ? groupForHome(filtered, data.categories, PER_CATEGORY) : null;
  return (
    <Shell>
      {header}
      <div className="sf-layout">
        <main>
          <div className="sf-tools">
            <div className="sf-search">
              <Search size={18} />
              <input type="search" placeholder={`Buscar en ${store.name}`} value={search} onChange={(e) => setSearch(e.target.value)} />
              {search && <button aria-label="Borrar búsqueda" onClick={() => setSearch("")}><X size={16} /></button>}
            </div>
            {data.categories.length > 1 && (
              <div className="sf-cats">
                <button className={category === null ? "on" : ""} onClick={() => setCategory(null)}>Todo</button>
                {data.categories.map((c) => {
                  const Icon = ICONS[categoryIcon(c.name)];
                  return (
                    <button key={c.id} className={category === c.id ? "on" : ""} onClick={() => { setCategory(c.id); window.scrollTo({ top: 0 }); }}>
                      <Icon size={16} /> {c.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {filtered.length === 0 ? (
            <Empty title={data.products.length === 0 ? "Todavía no hay productos" : "No encontramos eso"} text={data.products.length === 0 ? "El negocio está cargando la tienda." : "Probá con otra palabra o mirá los rubros."} />
          ) : groups ? (
            groups.map((g) => (
              <section key={g.id || "otros"} className="sf-section">
                <div className="sf-section-head">
                  <h2>{g.name}</h2>
                  {g.id && g.total > 2 && <button onClick={() => { setCategory(g.id); window.scrollTo({ top: 0 }); }}>Ver todo ({g.total})</button>}
                </div>
                <div className="sf-row">{g.items.map(card)}</div>
              </section>
            ))
          ) : (
            <section className="sf-section">
              <div className="sf-section-head">
                <h2>{searching ? `${filtered.length} resultado${filtered.length === 1 ? "" : "s"}` : catById.get(category ?? "") ?? "Productos"}</h2>
              </div>
              <div className="sf-grid">{filtered.slice(0, searching ? SEARCH_LIMIT : 600).map(card)}</div>
              {searching && filtered.length > SEARCH_LIMIT && <p className="sf-muted sf-small">Mostramos los primeros {SEARCH_LIMIT}: escribí algo más para encontrarlo.</p>}
            </section>
          )}
        </main>

        {/* En la computadora el carrito queda a la derecha; en el celular, abajo y se abre como panel. */}
        <aside className="sf-side">
          <CartPanel
            store={store} cart={cart} byId={byId} iconOf={iconOf} onStep={step} totals={totals} delivery={form.delivery}
            onCheckout={() => { setView("checkout"); window.scrollTo(0, 0); }}
          />
        </aside>
      </div>

      {totals.items > 0 && (
        <div className="sf-cartbar">
          <button onClick={() => setCartOpen(true)}>
            <span className="sf-cartbar-icon"><ShoppingBag size={20} /><b>{totals.items}</b></span>
            <span>Ver carrito</span>
            <strong>{money(totals.subtotal)}</strong>
          </button>
        </div>
      )}
      {cartOpen && (
        <div className="sf-sheet-back" onClick={() => setCartOpen(false)}>
          <div className="sf-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Carrito">
            <button className="sf-sheet-close" aria-label="Cerrar" onClick={() => setCartOpen(false)}><X size={20} /></button>
            <CartPanel
              store={store} cart={cart} byId={byId} iconOf={iconOf} onStep={step} totals={totals} delivery={form.delivery}
              onCheckout={() => { setCartOpen(false); setView("checkout"); window.scrollTo(0, 0); }}
            />
          </div>
        </div>
      )}
      <Footer />
    </Shell>
  );
}

function StoreHeader({ store, compact }: { store: Store["store"]; compact: boolean }) {
  const chips: Array<[ReactNode, string]> = [];
  if (store.delivery) chips.push([<Truck size={15} key="t" />, `Envío ${store.deliveryFee > 0 ? money(store.deliveryFee) : "gratis"}${store.freeDeliveryFrom ? ` · gratis desde ${money(store.freeDeliveryFrom)}` : ""}`]);
  if (store.pickup) chips.push([<StoreIcon size={15} key="s" />, `Retiro en ${store.branch ?? "el local"}`]);
  if (store.hours) chips.push([<Clock size={15} key="c" />, store.hours]);
  if (store.minOrder > 0) chips.push([<ShoppingBag size={15} key="b" />, `Mínimo ${money(store.minOrder)}`]);
  return (
    <header className={`sf-hero${compact ? " compact" : ""}`}>
      <div className="sf-hero-top">
        <div className="sf-logo">{store.name.trim().charAt(0).toUpperCase()}</div>
        <div>
          <h1>{store.name}</h1>
          <p>Comprá online · pagás al recibir</p>
        </div>
      </div>
      {!compact && (
        <>
          <div className="sf-chips">{chips.map(([icon, text]) => <span key={text}>{icon}{text}</span>)}</div>
          {store.message && <p className="sf-hero-note"><Megaphone size={16} />{store.message}</p>}
        </>
      )}
    </header>
  );
}

function ProductCard({ p, icon, qty, onStep }: { p: StoreProduct; icon: CategoryIcon; qty: number; onStep: (d: 1 | -1) => void }) {
  const Icon = ICONS[icon];
  return (
    <article className={`sf-card${p.inStock ? "" : " out"}${qty > 0 ? " in-cart" : ""}`}>
      <div className="sf-thumb" style={{ background: ICON_TINT[icon] }}>
        <Icon size={34} strokeWidth={1.6} />
        {!p.inStock && <span className="sf-badge">Sin stock</span>}
        {p.inStock && qty === 0 && (
          <button className="sf-add" aria-label={`Agregar ${p.name}`} onClick={() => onStep(1)}><Plus size={20} strokeWidth={2.6} /></button>
        )}
      </div>
      <div className="sf-card-body">
        <p className="sf-price">{money(p.price)}{p.unit === "kg" && <small> /kg</small>}</p>
        <h3>{p.name}</h3>
        {p.unit === "kg" && <p className="sf-unit">Se pesa al armar</p>}
      </div>
      {qty > 0 && <Stepper qty={qty} unit={p.unit} onStep={onStep} />}
    </article>
  );
}

function Stepper({ qty, unit, onStep }: { qty: number; unit: StoreProduct["unit"]; onStep: (d: 1 | -1) => void }) {
  return (
    <div className="sf-stepper">
      <button onClick={() => onStep(-1)} aria-label="Sacar uno"><Minus size={16} strokeWidth={2.6} /></button>
      <span>{qtyText(qty, unit)}</span>
      <button onClick={() => onStep(1)} aria-label="Sumar uno"><Plus size={16} strokeWidth={2.6} /></button>
    </div>
  );
}

type Totals = ReturnType<typeof cartTotals>;

function CartLines({ cart, byId, iconOf, onStep }: { cart: Cart; byId: ReadonlyMap<string, StoreProduct>; iconOf: (p: StoreProduct) => CategoryIcon; onStep: (p: StoreProduct, d: 1 | -1) => void }) {
  return (
    <ul className="sf-lines">
      {Object.entries(cart).map(([id, qty]) => {
        const p = byId.get(id);
        if (!p) return null;
        const icon = iconOf(p);
        const Icon = ICONS[icon];
        return (
          <li key={id}>
            <span className="sf-line-thumb" style={{ background: ICON_TINT[icon] }}><Icon size={18} strokeWidth={1.8} /></span>
            <div className="sf-line-name">{p.name}<small>{money(p.price)}{p.unit === "kg" ? " el kg" : ""}</small></div>
            <div className="sf-line-right">
              <strong>{money(Math.round(p.price * qty))}</strong>
              <Stepper qty={qty} unit={p.unit} onStep={(d) => onStep(p, d)} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Totals({ totals, delivery }: { totals: Totals; delivery: "retiro" | "envio" }) {
  return (
    <div className="sf-totals">
      <span>Productos</span><span>{money(totals.subtotal)}</span>
      {delivery === "envio" && <><span>Envío</span><span>{totals.fee > 0 ? money(totals.fee) : "Gratis"}</span></>}
      <strong>Total</strong><strong>{money(totals.total)}</strong>
    </div>
  );
}

function CartPanel({ store, cart, byId, iconOf, onStep, totals, delivery, onCheckout }: {
  store: Store["store"]; cart: Cart; byId: ReadonlyMap<string, StoreProduct>; iconOf: (p: StoreProduct) => CategoryIcon;
  onStep: (p: StoreProduct, d: 1 | -1) => void; totals: Totals; delivery: "retiro" | "envio"; onCheckout: () => void;
}) {
  if (totals.items === 0) {
    return (
      <div className="sf-panel sf-cart-empty">
        <ShoppingBag size={30} strokeWidth={1.5} />
        <strong>Tu carrito está vacío</strong>
        <span>Tocá el + de un producto para sumarlo.</span>
      </div>
    );
  }
  const freeGoal = store.delivery && store.freeDeliveryFrom ? store.freeDeliveryFrom : null;
  return (
    <div className="sf-panel sf-cart">
      <h2>Tu carrito <span>{totals.items} producto{totals.items === 1 ? "" : "s"}</span></h2>
      {freeGoal && (
        <div className="sf-progress">
          <div><i style={{ width: `${Math.min(100, (totals.subtotal / freeGoal) * 100)}%` }} /></div>
          <span>{totals.missingForFree > 0 ? <>Te faltan <b>{money(totals.missingForFree)}</b> para el envío gratis</> : <><Check size={14} /> Tenés envío gratis</>}</span>
        </div>
      )}
      <CartLines cart={cart} byId={byId} iconOf={iconOf} onStep={onStep} />
      <Totals totals={totals} delivery={delivery} />
      {totals.belowMin ? (
        <p className="sf-note-inline">La compra mínima es {money(store.minOrder)}: te faltan {money(totals.missingForMin)}.</p>
      ) : null}
      <button className="sf-btn" disabled={totals.belowMin} onClick={onCheckout}>Continuar</button>
    </div>
  );
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="sf-empty">
      <ShoppingBag size={36} strokeWidth={1.4} />
      <strong>{title}</strong>
      <span>{text}</span>
    </div>
  );
}

function Footer() {
  return <footer className="sf-footer">Tienda online hecha con <b>Patagonia OS</b></footer>;
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="sf">{children}</div>;
}
