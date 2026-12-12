import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Apple, Baby, Banknote, Beef, CalendarDays, Candy, Carrot, Check, CreditCard, Landmark, QrCode, Wallet, Loader2, AlertCircle, ChevronLeft, ChevronRight, Clock, Cookie, Croissant, CupSoda, Egg, Fish, MapPin, Megaphone,
  MessageCircle, Milk, Minus, Trash2, Package, PawPrint, Plus, Sandwich, Search, ShoppingBag, ShoppingCart, Snowflake, Sparkles, SprayCan,
  Store as StoreIcon, Tag, Truck, Utensils, Wine, X
} from "lucide-react";
import { argentinaToday } from "../pricing/promo-engine";
import { ICON_TINT, categoryIcon, groupForHome, type CategoryIcon } from "./category-look";
import {
  ALL_PAYMENTS, PAYMENT_LABELS, paymentOrder, addToCart, cartTotals, cleanCart, money, orderDays, promoBadge, promoFor, promoLineSavings, promoSavings, qtyText, whatsappLink,
  type Cart, type PaymentMethod, type StoreProduct, type StorePromotion
} from "./storefront-logic";
import { isOffImage } from "./product-photos";
import { checkOnlinePayment, loadPublicStore, placeOrder, startOnlinePayment, type PublicStore as Store } from "./storefront-service";
import type { OnlinePayStatus } from "./storefront-logic";
import "./storefront.css";

// Tienda online pública (migraciones 266 y 267): /tienda/<link>, con el formato de las tiendas de los súper grandes:
// encabezado blanco con buscador y carrito, barra de rubros, banner, ofertas y filas por rubro. Sin usuario: el cliente
// arma el carrito (queda guardado en el celular), elige retiro o envío y manda el pedido. Paga al recibir o, si la tienda
// lo activó, online con Mercado Pago (269): va a pagar y vuelve a /tienda/<link>?pedido=<código>. Cae en Pedidos.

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
  const [onlyOffers, setOnlyOffers] = useState(false);
  const [form, setForm] = useState({
    name: "", phone: "", delivery: "retiro" as "retiro" | "envio", address: "", day: argentinaToday().date, slot: "" as "" | "manana" | "tarde",
    payment: "" as PaymentMethod | "", cashWith: "", notes: "", website: ""
  });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ code: string; total: number; day: string } | null>(null);
  // Vuelta de Mercado Pago (o un pago que no se pudo abrir): el código del pedido a mirar.
  const [payCode, setPayCode] = useState<string | null>(() => new URLSearchParams(window.location.search).get("pedido")?.toUpperCase() ?? null);
  // La clave del pago (275): viaja solo en el link del propio cliente.
  const [payToken, setPayToken] = useState<string>(() => new URLSearchParams(window.location.search).get("t")?.toLowerCase() ?? "");
  const [autoPay, setAutoPay] = useState(false);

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
  const promos = useMemo(() => (data?.promotions ?? []).filter((p) => p.kind !== "payment_pct"), [data]);
  const paymentPromos = useMemo(() => (data?.promotions ?? []).filter((p) => p.kind === "payment_pct"), [data]);
  const promoOf = useMemo(() => {
    const m = new Map<string, StorePromotion | null>();
    for (const p of data?.products ?? []) m.set(p.id, promoFor(p, promos));
    return m;
  }, [data, promos]);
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
  const offPhotos = data.products.some((p) => isOffImage(p.image));
  const totals = cartTotals(store, byId, cart, form.delivery);
  const savings = promoSavings(cart, byId, promos);
  const lineSavings = promoLineSavings(cart, byId, promos);
  const badgeOf = (p: StoreProduct) => promoBadge(p, promoOf.get(p.id) ?? null);
  const removeLine = (p: StoreProduct) => setCart((c) => {
    const next = { ...c };
    delete next[p.id];
    return next;
  });
  const step = (p: StoreProduct, dir: 1 | -1) => setCart((c) => addToCart(c, p, dir));
  const iconOf = (p: StoreProduct) => categoryIcon(catById.get(p.categoryId ?? "") ?? null);
  const card = (p: StoreProduct) => (
    <ProductCard key={p.id} p={p} icon={iconOf(p)} qty={cart[p.id] ?? 0} badge={promoBadge(p, promoOf.get(p.id) ?? null)} onStep={(d) => step(p, d)} />
  );
  const goShop = (patch: { category?: string | null; offers?: boolean; search?: string }) => {
    setView("shop");
    setCategory(patch.category ?? null);
    setOnlyOffers(patch.offers ?? false);
    if (patch.search !== undefined) setSearch(patch.search);
    window.scrollTo({ top: 0 });
  };

  async function send() {
    setError("");
    if (!form.name.trim()) return setError("Poné tu nombre.");
    if (form.phone.replace(/\D/g, "").length < 8) return setError("Poné tu teléfono con característica.");
    if (form.delivery === "envio" && form.address.trim().length < 5) return setError("Poné la dirección de entrega.");
    if (totals.belowMin) return setError(`La compra mínima es ${money(store.minOrder)}.`);
    if (!form.payment) return setError("Elegí cómo vas a pagar.");
    const cashWith = form.payment === "efectivo" && form.cashWith.trim() ? Number(form.cashWith.replace(/\./g, "").replace(",", ".")) : null;
    if (cashWith !== null && !(cashWith > 0)) return setError("Revisá con cuánto pagás.");
    setSending(true);
    try {
      const shown = Math.max(0, totals.total - savings);
      const r = await placeOrder(slug, {
        name: form.name, phone: form.phone, delivery: form.delivery, address: form.address, day: form.day, slot: form.slot,
        payment: form.payment, cash_with: cashWith, notes: form.notes, website: form.website,
        ...(form.payment === "online" ? { expected_total: Math.round(shown) } : {}),
        items: Object.entries(cart).map(([product_id, quantity]) => ({ product_id, quantity }))
      });
      if (!r.ok) return setError(r.error);
      if (form.payment === "online") {
        setCart({});
        const token = r.payToken ?? "";
        window.history.replaceState(null, "", `${window.location.pathname}?pedido=${r.code}${token ? `&t=${token}` : ""}`);
        setAutoPay(true);
        setPayToken(token);
        setPayCode(r.code);
        window.scrollTo(0, 0);
        return;
      }
      setDone({ code: r.code, total: Math.max(0, (r.total || totals.total) - savings), day: r.day });
      setCart({});
      setView("done");
      window.scrollTo(0, 0);
    } finally {
      setSending(false);
    }
  }

  const header = (
    <TopBar
      store={store} categories={data.categories} category={category} onlyOffers={onlyOffers} hasOffers={promos.length > 0}
      search={search} onSearch={(v) => { setSearch(v); if (view !== "shop") setView("shop"); }}
      onCategory={(c) => goShop({ category: c })} onOffers={() => goShop({ offers: true })} onHome={() => goShop({ search: "" })}
      items={totals.items} subtotal={Math.max(0, totals.subtotal - savings)} onCart={() => setCartOpen(true)} showSearch={view === "shop"}
    />
  );
  const drawer = cartOpen && (
    <div className="sf-drawer-back" onClick={() => setCartOpen(false)}>
      <div className="sf-drawer" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Carrito">
        <div className="sf-drawer-head">
          <strong>Tu carrito</strong>
          <button className="sf-icon-btn" aria-label="Cerrar" onClick={() => setCartOpen(false)}><X size={20} /></button>
        </div>
        <CartPanel
          store={store} cart={cart} byId={byId} iconOf={iconOf} onStep={step} totals={totals} savings={savings} delivery={form.delivery}
          lineSavings={lineSavings} badgeOf={badgeOf} onRemove={removeLine}
          onClear={() => { if (window.confirm("¿Vaciar el carrito?")) setCart({}); }} onClose={() => setCartOpen(false)}
          onCheckout={() => { setCartOpen(false); setView("checkout"); window.scrollTo(0, 0); }}
        />
      </div>
    </div>
  );

  if (payCode) {
    return (
      <Shell>
        {header}
        <div className="sf-wrap">
          <OnlinePayment slug={slug} code={payCode} token={payToken} autoPay={autoPay} whatsapp={store.whatsapp} storeName={store.name}
            onBack={() => { window.history.replaceState(null, "", window.location.pathname); setPayCode(null); goShop({}); }} />
        </div>
        <StoreFooter store={store} offPhotos={offPhotos} />
      </Shell>
    );
  }

  if (view === "done" && done) {
    const day = orderDays(argentinaToday().date).find((d) => d.value === done.day)?.label ?? done.day;
    return (
      <Shell>
        {header}
        <div className="sf-wrap">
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
            <button className="sf-btn sf-btn-ghost" onClick={() => goShop({})}>Volver a la tienda</button>
          </section>
        </div>
        <StoreFooter store={store} offPhotos={offPhotos} />
      </Shell>
    );
  }

  if (view === "checkout") {
    const days = orderDays(argentinaToday().date);
    return (
      <Shell>
        {header}
        <div className="sf-wrap">
          <button className="sf-back" onClick={() => setView("shop")}><ChevronLeft size={18} /> Seguir comprando</button>
          <h1 className="sf-page-title">Finalizar compra</h1>
          <div className="sf-checkout">
            <section className="sf-panel sf-form">
              <h2><span className="sf-step">1</span> ¿Cómo lo recibís?</h2>
              <div className="sf-choice">
                {store.pickup && (
                  <button className={`sf-opt${form.delivery === "retiro" ? " on" : ""}`} onClick={() => setForm({ ...form, delivery: "retiro" })}>
                    <StoreIcon size={22} />
                    <strong>Retiro en el local</strong>
                    <span>{store.branch ?? "En el local"} · sin cargo</span>
                  </button>
                )}
                {store.delivery && (
                  <button className={`sf-opt${form.delivery === "envio" ? " on" : ""}`} onClick={() => setForm({ ...form, delivery: "envio" })}>
                    <Truck size={22} />
                    <strong>Envío a domicilio</strong>
                    <span>{store.deliveryFee > 0 ? money(store.deliveryFee) : "Gratis"}{store.freeDeliveryFrom ? ` · gratis desde ${money(store.freeDeliveryFrom)}` : ""}</span>
                  </button>
                )}
              </div>

              <h2><span className="sf-step">2</span> Tus datos</h2>
              <div className="sf-fields">
                <label>Nombre y apellido<input autoComplete="name" value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
                <label>Teléfono (WhatsApp)<input type="tel" autoComplete="tel" inputMode="tel" placeholder="11 5555-1234" value={form.phone} maxLength={20} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
              </div>
              {form.delivery === "envio" && (
                <label>
                  Dirección de entrega
                  <input autoComplete="street-address" placeholder="Calle, número, piso, localidad" value={form.address} maxLength={200} onChange={(e) => setForm({ ...form, address: e.target.value })} />
                  {store.deliveryZones && <small>Llegamos a: {store.deliveryZones}</small>}
                </label>
              )}

              <h2><span className="sf-step">3</span> ¿Para cuándo?</h2>
              <div className="sf-days">
                {days.slice(0, 3).map((d) => (
                  <button key={d.value} type="button" className={`sf-opt${form.day === d.value ? " on" : ""}`} onClick={() => setForm({ ...form, day: d.value })}>{d.label}</button>
                ))}
                <label className={`sf-opt sf-date${days.slice(0, 3).some((d) => d.value === form.day) ? "" : " on"}`}>
                  <CalendarDays size={16} />
                  <input type="date" aria-label="Elegir otra fecha" min={days[0].value} max={days[days.length - 1].value} value={form.day}
                    onChange={(e) => e.target.value && setForm({ ...form, day: e.target.value })} />
                </label>
              </div>
              <div className="sf-days">
                {([["", "Me da igual"], ["manana", "Por la mañana"], ["tarde", "Por la tarde"]] as const).map(([v, label]) => (
                  <button key={v || "igual"} type="button" className={`sf-opt${form.slot === v ? " on" : ""}`} onClick={() => setForm({ ...form, slot: v })}>{label}</button>
                ))}
              </div>

              <h2><span className="sf-step">4</span> ¿Cómo pagás?</h2>
              <div className="sf-choice sf-pay-choice">
                {paymentOrder(store.paymentMethods ?? ALL_PAYMENTS).map((m) => {
                  const Icon = { efectivo: Banknote, transferencia: Landmark, tarjeta: CreditCard, mercadopago: QrCode, online: Wallet }[m];
                  const promo = m === "mercadopago" ? paymentPromos.find((p) => p.accountName && /mercado\s*pago/i.test(p.accountName)) : undefined;
                  return (
                    <button key={m} className={`sf-opt${form.payment === m ? " on" : ""}`} onClick={() => setForm({ ...form, payment: m })}>
                      <Icon size={22} />
                      <strong>{PAYMENT_LABELS[m].title}</strong>
                      <span>{promo?.pct ? `${promo.pct}% off · ` : ""}{PAYMENT_LABELS[m].help}</span>
                    </button>
                  );
                })}
              </div>
              {form.payment === "efectivo" && (
                <label>
                  ¿Con cuánto pagás? (opcional)
                  <input inputMode="numeric" placeholder={`Ej. ${money(Math.ceil(Math.max(0, totals.total - savings) / 1000) * 1000 + 1000)}`} value={form.cashWith}
                    onChange={(e) => setForm({ ...form, cashWith: e.target.value.replace(/[^\d.,]/g, "") })} />
                  <small>Así te llevamos el vuelto justo.</small>
                </label>
              )}
              <label>Aclaraciones (opcional)<textarea rows={2} maxLength={200} placeholder="Ej. la carne en bifes finos, timbre B" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
              <input className="sf-hp" tabIndex={-1} autoComplete="off" aria-hidden="true" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
            </section>

            <aside className="sf-panel sf-summary">
              <h2>Resumen</h2>
              <CartLines cart={cart} byId={byId} iconOf={iconOf} onStep={step} lineSavings={lineSavings} badgeOf={badgeOf} onRemove={removeLine} />
              <Totals totals={totals} savings={savings} delivery={form.delivery} />
              {totals.hasKg && <p className="sf-note-inline">Lo que va por kilo se pesa al armar el pedido: el total puede variar un poco.</p>}
              <p className="sf-pay">{form.payment === "online" ? "Pagás ahora con Mercado Pago. Si al pesar cambia el total, la diferencia se arregla al entregar." : form.payment ? `${PAYMENT_LABELS[form.payment].title}: pagás al recibir.` : "Pagás al recibir."}</p>
              {error && <p className="sf-error">{error}</p>}
              <button className="sf-btn" disabled={sending || totals.items === 0} onClick={() => void send()}>
                {sending ? "Enviando…" : `Confirmar pedido · ${money(Math.max(0, totals.total - savings))}`}
              </button>
            </aside>
          </div>
        </div>
        <StoreFooter store={store} offPhotos={offPhotos} />
      </Shell>
    );
  }

  // Tienda --------------------------------------------------------------------------------------------------------------
  const words = plain(search).split(/\s+/).filter(Boolean);
  const searching = words.length > 0;
  const filtered = data.products.filter(
    (p) => (!category || p.categoryId === category) && (!onlyOffers || promoOf.get(p.id)) && words.every((w) => plain(p.name).includes(w))
  );
  const home = !searching && !category && !onlyOffers;
  const offerItems = home ? data.products.filter((p) => p.inStock && promoOf.get(p.id)).slice(0, PER_CATEGORY) : [];
  const groups = home ? groupForHome(filtered, data.categories, PER_CATEGORY) : null;
  const title = searching ? `Resultados para “${search.trim()}”` : onlyOffers ? "Ofertas" : catById.get(category ?? "") ?? "Productos";

  return (
    <Shell>
      {header}
      <div className="sf-wrap">
        {home && <Banner store={store} paymentPromo={paymentPromos[0] ?? null} />}

        {filtered.length === 0 ? (
          <Empty title={data.products.length === 0 ? "Todavía no hay productos" : "No encontramos eso"} text={data.products.length === 0 ? "El negocio está cargando la tienda." : "Probá con otra palabra o mirá los rubros."} />
        ) : home && groups ? (
          <>
            {offerItems.length > 0 && (
              <section className="sf-section">
                <div className="sf-section-head">
                  <h2><Tag size={20} /> Ofertas</h2>
                  <button onClick={() => goShop({ offers: true })}>Ver todas <ChevronRight size={16} /></button>
                </div>
                <div className="sf-row">{offerItems.map(card)}</div>
              </section>
            )}
            {groups.map((g) => (
              <section key={g.id || "otros"} className="sf-section">
                <div className="sf-section-head">
                  <h2>{g.name}</h2>
                  {g.id && g.total > 2 && <button onClick={() => goShop({ category: g.id })}>Ver todo ({g.total}) <ChevronRight size={16} /></button>}
                </div>
                <div className="sf-row">{g.items.map(card)}</div>
              </section>
            ))}
          </>
        ) : (
          <section className="sf-section">
            <nav className="sf-crumbs">
              <button onClick={() => goShop({ search: "" })}>Inicio</button><ChevronRight size={14} /><span>{title}</span>
            </nav>
            <div className="sf-section-head">
              <h2>{title}</h2>
              <span className="sf-muted">{filtered.length} producto{filtered.length === 1 ? "" : "s"}</span>
            </div>
            <div className="sf-grid">{filtered.slice(0, searching ? SEARCH_LIMIT : 600).map(card)}</div>
            {searching && filtered.length > SEARCH_LIMIT && <p className="sf-muted sf-small">Mostramos los primeros {SEARCH_LIMIT}: escribí algo más para encontrarlo.</p>}
          </section>
        )}
      </div>

      {totals.items > 0 && (
        <div className="sf-cartbar">
          <button onClick={() => setCartOpen(true)}>
            <span className="sf-cartbar-icon"><ShoppingCart size={20} /><b>{totals.items}</b></span>
            <span>Ver carrito</span>
            <strong>{money(Math.max(0, totals.subtotal - savings))}</strong>
          </button>
        </div>
      )}
      {drawer}
      <StoreFooter store={store} offPhotos={offPhotos} />
    </Shell>
  );
}

function TopBar({ store, categories, category, onlyOffers, hasOffers, search, onSearch, onCategory, onOffers, onHome, items, subtotal, onCart, showSearch }: {
  store: Store["store"]; categories: Array<{ id: string; name: string }>; category: string | null; onlyOffers: boolean; hasOffers: boolean;
  search: string; onSearch: (v: string) => void; onCategory: (c: string | null) => void; onOffers: () => void; onHome: () => void;
  items: number; subtotal: number; onCart: () => void; showSearch: boolean;
}) {
  const chips: Array<[ReactNode, string]> = [];
  if (store.delivery) chips.push([<Truck size={15} key="t" />, `Envío ${store.deliveryFee > 0 ? money(store.deliveryFee) : "gratis"}${store.freeDeliveryFrom ? ` · gratis desde ${money(store.freeDeliveryFrom)}` : ""}`]);
  if (store.pickup) chips.push([<StoreIcon size={15} key="s" />, `Retiro en ${store.branch ?? "el local"}`]);
  if (store.hours) chips.push([<Clock size={15} key="c" />, store.hours]);
  if (store.minOrder > 0) chips.push([<ShoppingBag size={15} key="b" />, `Compra mínima ${money(store.minOrder)}`]);
  return (
    <header className="sf-top">
      <div className="sf-info">
        <div className="sf-wrap sf-info-row">
          {chips.map(([icon, text]) => <span key={text}>{icon}{text}</span>)}
          {store.message && <span className="sf-info-msg"><Megaphone size={15} />{store.message}</span>}
        </div>
      </div>
      <div className="sf-bar">
        <div className="sf-wrap sf-bar-row">
          <button className="sf-brand" onClick={onHome} aria-label={`Inicio de ${store.name}`}>
            <span className="sf-logo">{store.name.trim().charAt(0).toUpperCase()}</span>
            <span className="sf-brand-name">{store.name}</span>
          </button>
          {showSearch && (
            <div className="sf-search">
              <Search size={18} />
              <input type="search" placeholder="¿Qué estás buscando?" value={search} onChange={(e) => onSearch(e.target.value)} />
              {search && <button className="sf-icon-btn" aria-label="Borrar búsqueda" onClick={() => onSearch("")}><X size={16} /></button>}
            </div>
          )}
          <button className="sf-cart-btn" onClick={onCart} aria-label="Ver carrito">
            <span className="sf-cart-ico"><ShoppingCart size={22} />{items > 0 && <b>{items}</b>}</span>
            <span className="sf-cart-txt"><small>Mi carrito</small><strong>{money(subtotal)}</strong></span>
          </button>
        </div>
      </div>
      {showSearch && categories.length > 1 && (
        <nav className="sf-nav">
          <div className="sf-wrap sf-nav-row">
            <button className={`sf-nav-btn${!category && !onlyOffers ? " on" : ""}`} onClick={() => onCategory(null)}>Inicio</button>
            {hasOffers && <button className={`sf-nav-btn sf-nav-offers${onlyOffers ? " on" : ""}`} onClick={onOffers}><Tag size={15} /> Ofertas</button>}
            {categories.map((c) => {
              const Icon = ICONS[categoryIcon(c.name)];
              return <button key={c.id} className={`sf-nav-btn${category === c.id ? " on" : ""}`} onClick={() => onCategory(c.id)}><Icon size={15} /> {c.name}</button>;
            })}
          </div>
        </nav>
      )}
    </header>
  );
}

function Banner({ store, paymentPromo }: { store: Store["store"]; paymentPromo: StorePromotion | null }) {
  const title = store.bannerTitle || (store.delivery ? "Hacé tu compra y te la llevamos" : "Hacé tu pedido y retiralo listo");
  const text = store.bannerText
    || [store.delivery && store.freeDeliveryFrom ? `Envío gratis desde ${money(store.freeDeliveryFrom)}.` : null, store.pickup ? `Retiro sin cargo en ${store.branch ?? "el local"}.` : null, "Pagás al recibir."].filter(Boolean).join(" ");
  return (
    <section className="sf-banner">
      <div className="sf-banner-text">
        <span className="sf-banner-kicker">{store.name}</span>
        <h2>{title}</h2>
        <p>{text}</p>
        {paymentPromo?.pct && paymentPromo.accountName && <span className="sf-banner-pill"><Tag size={14} /> {paymentPromo.pct}% off pagando con {paymentPromo.accountName}</span>}
      </div>
      <div className="sf-banner-art" aria-hidden="true">
        <ShoppingBag size={120} strokeWidth={1.2} />
      </div>
    </section>
  );
}

function ProductCard({ p, icon, qty, badge, onStep }: { p: StoreProduct; icon: CategoryIcon; qty: number; badge: { label: string; offerPrice: number | null } | null; onStep: (d: 1 | -1) => void }) {
  const Icon = ICONS[icon];
  return (
    <article className={`sf-card${p.inStock ? "" : " out"}${qty > 0 ? " in-cart" : ""}`}>
      <div className={`sf-thumb${p.image ? " photo" : ""}`} style={p.image ? undefined : { background: ICON_TINT[icon] }}>
        {p.image ? <Photo src={p.image} alt={p.name} fallback={<Icon size={40} strokeWidth={1.4} />} /> : <Icon size={40} strokeWidth={1.4} />}
        {badge && <span className="sf-promo">{badge.label}</span>}
        {!p.inStock && <span className="sf-badge">Sin stock</span>}
      </div>
      <div className="sf-card-body">
        <h3>{p.name}</h3>
        {badge?.offerPrice ? (
          <p className="sf-price"><s>{money(p.price)}</s>{money(badge.offerPrice)}{p.unit === "kg" && <small> /kg</small>}</p>
        ) : (
          <p className="sf-price">{money(p.price)}{p.unit === "kg" && <small> /kg</small>}</p>
        )}
        {p.unit === "kg" && <p className="sf-unit">Precio por kilo · se pesa al armar</p>}
      </div>
      <div className="sf-card-foot">
        {!p.inStock ? (
          <button className="sf-add" disabled>Sin stock</button>
        ) : qty > 0 ? (
          <Stepper qty={qty} unit={p.unit} onStep={onStep} />
        ) : (
          <button className="sf-add" onClick={() => onStep(1)} aria-label={`Agregar ${p.name}`}><Plus size={17} strokeWidth={2.6} /> Agregar</button>
        )}
      </div>
    </article>
  );
}

function Stepper({ qty, unit, onStep }: { qty: number; unit: StoreProduct["unit"]; onStep: (d: 1 | -1) => void }) {
  return (
    <div className="sf-stepper">
      <button className="sf-step-btn" onClick={() => onStep(-1)} aria-label="Sacar uno"><Minus size={16} strokeWidth={2.6} /></button>
      <span>{qtyText(qty, unit)}</span>
      <button className="sf-step-btn" onClick={() => onStep(1)} aria-label="Sumar uno"><Plus size={16} strokeWidth={2.6} /></button>
    </div>
  );
}

type Totals = ReturnType<typeof cartTotals>;

type Badge = ReturnType<typeof promoBadge>;
function CartLines({ cart, byId, iconOf, onStep, lineSavings = {}, badgeOf, onRemove }: {
  cart: Cart; byId: ReadonlyMap<string, StoreProduct>; iconOf: (p: StoreProduct) => CategoryIcon; onStep: (p: StoreProduct, d: 1 | -1) => void;
  lineSavings?: Record<string, number>; badgeOf?: (p: StoreProduct) => Badge; onRemove?: (p: StoreProduct) => void;
}) {
  return (
    <ul className="sf-lines">
      {Object.entries(cart).map(([id, qty]) => {
        const p = byId.get(id);
        if (!p) return null;
        const icon = iconOf(p);
        const Icon = ICONS[icon];
        const gross = Math.round(p.price * qty);
        const saved = Math.round(lineSavings[id] ?? 0);
        const badge = badgeOf?.(p) ?? null;
        return (
          <li key={id} className="sf-line">
            <span className={`sf-line-thumb${p.image ? " photo" : ""}`} style={p.image ? undefined : { background: ICON_TINT[icon] }}>
              {p.image ? <Photo src={p.image} alt="" fallback={<Icon size={24} strokeWidth={1.6} />} /> : <Icon size={24} strokeWidth={1.6} />}
            </span>
            <div className="sf-line-main">
              <div className="sf-line-top">
                <span className="sf-line-title">{p.name}</span>
                {onRemove && (
                  <button className="sf-line-remove" aria-label={`Sacar ${p.name}`} onClick={() => onRemove(p)}><Trash2 size={16} /></button>
                )}
              </div>
              <span className="sf-line-unit">{money(p.price)}{p.unit === "kg" ? " el kg" : " c/u"}</span>
              {badge && (
                <span className={`sf-line-promo${saved > 0 ? " on" : ""}`}>
                  <Tag size={12} /> {saved > 0 ? `Oferta ${badge.label}: ahorrás ${money(saved)}` : `Oferta ${badge.label}: sumá más para aprovecharla`}
                </span>
              )}
              <div className="sf-line-bottom">
                <Stepper qty={qty} unit={p.unit} onStep={(d) => onStep(p, d)} />
                <span className="sf-line-price">
                  {saved > 0 && <s>{money(gross)}</s>}
                  <strong>{money(gross - saved)}</strong>
                </span>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Totals({ totals, savings, delivery }: { totals: Totals; savings: number; delivery: "retiro" | "envio" }) {
  return (
    <div className="sf-totals">
      <span>Productos</span><span>{money(totals.subtotal)}</span>
      {savings > 0 && <><span className="sf-save">Ofertas</span><span className="sf-save">−{money(savings)}</span></>}
      {delivery === "envio" && <><span>Envío</span><span>{totals.fee > 0 ? money(totals.fee) : "Gratis"}</span></>}
      <strong>Total</strong><strong>{money(Math.max(0, totals.total - savings))}</strong>
    </div>
  );
}

function CartPanel({ store, cart, byId, iconOf, onStep, totals, savings, delivery, onCheckout, lineSavings, badgeOf, onRemove, onClear, onClose }: {
  store: Store["store"]; cart: Cart; byId: ReadonlyMap<string, StoreProduct>; iconOf: (p: StoreProduct) => CategoryIcon;
  onStep: (p: StoreProduct, d: 1 | -1) => void; totals: Totals; savings: number; delivery: "retiro" | "envio"; onCheckout: () => void;
  lineSavings: Record<string, number>; badgeOf: (p: StoreProduct) => Badge; onRemove: (p: StoreProduct) => void; onClear: () => void; onClose: () => void;
}) {
  if (totals.items === 0) {
    return (
      <div className="sf-cart-empty">
        <ShoppingCart size={34} strokeWidth={1.5} />
        <strong>Tu carrito está vacío</strong>
        <span>Tocá “Agregar” en un producto para sumarlo.</span>
        <button className="sf-btn sf-btn-ghost" onClick={onClose}>Ver productos</button>
      </div>
    );
  }
  const freeGoal = store.delivery && store.freeDeliveryFrom ? store.freeDeliveryFrom : null;
  return (
    <div className="sf-cart">
      <div className="sf-cart-scroll">
        {freeGoal && (
          <div className={`sf-progress${totals.missingForFree > 0 ? "" : " done"}`}>
            <span>{totals.missingForFree > 0 ? <><Truck size={15} /> Te faltan <b>{money(totals.missingForFree)}</b> para el envío gratis</> : <><Check size={15} /> ¡Tenés envío gratis!</>}</span>
            <div><i style={{ width: `${Math.min(100, (totals.subtotal / freeGoal) * 100)}%` }} /></div>
          </div>
        )}
        <CartLines cart={cart} byId={byId} iconOf={iconOf} onStep={onStep} lineSavings={lineSavings} badgeOf={badgeOf} onRemove={onRemove} />
        <div className="sf-cart-actions">
          <button className="sf-link" onClick={onClose}><ChevronLeft size={16} /> Seguir comprando</button>
          <button className="sf-link sf-link-muted" onClick={onClear}><Trash2 size={15} /> Vaciar carrito</button>
        </div>
      </div>
      <div className="sf-cart-foot">
        <Totals totals={totals} savings={savings} delivery={delivery} />
        {totals.belowMin && <p className="sf-note-inline">La compra mínima es {money(store.minOrder)}: te faltan {money(totals.missingForMin)}.</p>}
        <button className="sf-btn sf-btn-go" disabled={totals.belowMin} onClick={onCheckout}>
          <span>Continuar compra</span><strong>{money(Math.max(0, totals.total - savings))}</strong>
        </button>
        {savings > 0 && <p className="sf-cart-hint">Las ofertas ya están descontadas. Lo que va por kilo se pesa al armar el pedido.</p>}
      </div>
    </div>
  );
}

function StoreFooter({ store, offPhotos = false }: { store: Store["store"]; offPhotos?: boolean }) {
  return (
    <footer className="sf-foot">
      <div className="sf-wrap sf-foot-grid">
        <div>
          <strong>{store.name}</strong>
          {store.branch && <p><MapPin size={14} /> {store.branch}</p>}
          {store.hours && <p><Clock size={14} /> {store.hours}</p>}
        </div>
        <div>
          <strong>Entregas</strong>
          {store.pickup && <p><StoreIcon size={14} /> Retiro sin cargo</p>}
          {store.delivery && <p><Truck size={14} /> Envío {store.deliveryFee > 0 ? money(store.deliveryFee) : "gratis"}{store.deliveryZones ? ` · ${store.deliveryZones}` : ""}</p>}
        </div>
        <div>
          <strong>Ayuda</strong>
          {store.whatsapp ? (
            <p><a href={whatsappLink(store.whatsapp, "Hola! Tengo una consulta sobre la tienda online.")} target="_blank" rel="noreferrer"><MessageCircle size={14} /> Escribinos por WhatsApp</a></p>
          ) : <p>Pagás al recibir.</p>}
        </div>
      </div>
      <p className="sf-foot-by">Tienda online hecha con <b>Patagonia OS</b></p>
      {offPhotos && <p className="sf-foot-by">Algunas fotos de productos: <a href="https://world.openfoodfacts.org" target="_blank" rel="noreferrer">Open Food Facts</a> (CC BY-SA)</p>}
    </footer>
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

function Shell({ children }: { children: ReactNode }) {
  return <div className="sf">{children}</div>;
}

/** Foto del producto; si no carga, el ícono del rubro. */
function Photo({ src, alt, fallback }: { src: string; alt: string; fallback: ReactNode }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <>{fallback}</>;
  return <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setBroken(true)} />;
}

/** Después de pedir con pago online: va a Mercado Pago y, a la vuelta, muestra cómo quedó el pago. */
function OnlinePayment({ slug, code, token, autoPay, whatsapp, storeName, onBack }: {
  slug: string; code: string; token: string; autoPay: boolean; whatsapp: string | null; storeName: string; onBack: () => void;
}) {
  const [state, setState] = useState<{ status: OnlinePayStatus | "cargando" | "error"; amount: number; message: string }>({ status: "cargando", amount: 0, message: "" });
  const [going, setGoing] = useState(false);

  async function look() {
    setState((s) => ({ ...s, status: "cargando", message: "" }));
    try {
      const r = await checkOnlinePayment(slug, code, token);
      setState({ status: r.status, amount: r.amount, message: "" });
      return r.status;
    } catch (err) {
      setState({ status: "error", amount: 0, message: err instanceof Error ? err.message : "No se pudo revisar el pago." });
      return "error";
    }
  }
  async function pay() {
    setGoing(true);
    try {
      const url = await startOnlinePayment(slug, code, token);
      if (url) window.location.assign(url);
      else await look();
    } catch (err) {
      setState((s) => ({ ...s, status: "error", message: err instanceof Error ? err.message : "No se pudo abrir el pago." }));
    } finally {
      setGoing(false);
    }
  }
  useEffect(() => {
    // Recién hecho el pedido o vuelta de Mercado Pago: si todavía no está pagado, se revisa unas veces más (el aviso de
    // Mercado Pago puede tardar unos segundos).
    let stop = false;
    const fromMp = /[?&](collection_status|status|payment_id)=/.test(window.location.search);
    void (async () => {
      for (let i = 0; i < (fromMp ? 4 : 1) && !stop; i++) {
        if (i > 0) await new Promise((r) => window.setTimeout(r, 2500));
        if (stop) return;
        const s = await look();
        if (s !== "pendiente") return;
      }
      // Recién hecho el pedido: directo a pagar (volviendo con "atrás" desde Mercado Pago, no: ahí elige él).
      if (autoPay && !stop) void pay();
    })();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, code, token]);

  const s = state.status;
  return (
    <section className="sf-panel sf-done">
      <div className={`sf-done-icon${s === "aprobado" ? "" : " sf-done-wait"}`}>
        {s === "aprobado" ? <Check size={34} strokeWidth={3} /> : s === "cargando" || going ? <Loader2 size={30} className="sf-spin" /> : <AlertCircle size={32} />}
      </div>
      <h2>
        {s === "aprobado" ? "¡Pago aprobado! Recibimos tu pedido" : going ? "Te llevamos a Mercado Pago…" : s === "cargando" ? "Revisando el pago…"
          : s === "rechazado" ? "El pago no se aprobó" : s === "devuelto" ? "Este pago se devolvió" : s === "error" ? "No pudimos revisar el pago" : "Falta pagar el pedido"}
      </h2>
      <p className="sf-muted">Número de pedido</p>
      <p className="sf-code">{code}</p>
      {state.amount > 0 && (
        <div className="sf-done-facts">
          <div><span>{s === "aprobado" ? "Pagaste" : "A pagar"}</span><strong>{money(state.amount)}</strong></div>
          <div><span>Pago</span><strong>{s === "aprobado" ? "Online, listo" : "Online con Mercado Pago"}</strong></div>
        </div>
      )}
      {state.message && <p className="sf-error">{state.message}</p>}
      {s === "aprobado" && <p className="sf-muted sf-small">{storeName} lo prepara y te avisa. Lo que va por kilo se pesa al armarlo: si el total cambia, la diferencia se arregla al entregar.</p>}
      {(s === "rechazado" || s === "pendiente" || s === "error") && (
        <>
          <p className="sf-muted sf-small">{s === "rechazado" ? "Podés probar con otra tarjeta o con dinero en cuenta." : "El pedido está guardado: solo falta el pago."}</p>
          <button className="sf-btn" disabled={going} onClick={() => void pay()}>{going ? "Abriendo…" : s === "rechazado" ? "Probar de nuevo" : "Pagar con Mercado Pago"}</button>
          {s !== "rechazado" && <button className="sf-btn sf-btn-ghost" disabled={going} onClick={() => void look()}>Ya pagué: revisar de nuevo</button>}
        </>
      )}
      {whatsapp && (
        <a className="sf-btn sf-btn-wa" href={whatsappLink(whatsapp, `Hola! Hice el pedido ${code} en la tienda online.`)} target="_blank" rel="noreferrer">
          <MessageCircle size={18} /> Escribirle por WhatsApp
        </a>
      )}
      <button className="sf-btn sf-btn-ghost" onClick={onBack}>Volver a la tienda</button>
    </section>
  );
}
