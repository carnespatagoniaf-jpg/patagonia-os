import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { Product, TreasuryAccount } from "@patagonia/domain";
import { parseAmount } from "../../lib/money";
import { formatMoney, formatMoneyCents } from "../shifts/format";
import { parseQuantity } from "./quantity";
import { lineGross, UNIT_LABELS } from "./sale-model";
import { productPrice } from "../pricing/price-lists";
import type { SaleTicket } from "./useSaleTicket";
import { useAuth } from "../auth/AuthProvider";
import { isFiambreria } from "../auth/permissions";
import { pricePer100g } from "../products/fiambreria";

// Columna izquierda de Mostrador: buscador, ticket armándose, descuentos,
// medios de pago y barra de cobro. Es solo vista: el estado vive en
// useSaleTicket y el cobro (checkout) en Sale.tsx.

export function SaleTicketPanel({ ticket, accounts, busy, onCheckout, invoiceSlot, priceSlot, loyaltySlot, couponSlot, loyaltyDiscount = 0, priceLists = [], stockById = null, pointAccountId = null, qrAccountId = null }: {
  ticket: SaleTicket;
  accounts: TreasuryAccount[];
  busy: boolean;
  onCheckout: () => void;
  /** Opción "Factura" (solo si la factura electrónica está activa en el negocio). */
  invoiceSlot?: ReactNode;
  /** Botón Minorista / Mayorista (solo si la empresa tiene listas de precios). */
  priceSlot?: ReactNode;
  /** Puntos del cliente (Supermercado, etapa 7). */
  loyaltySlot?: ReactNode;
  /** Cupón (Supermercado, migración 265). */
  couponSlot?: ReactNode;
  loyaltyDiscount?: number;
  /** Listas que se eligen en Mostrador (sin zonas): cada renglón dice la suya y se puede cambiar. */
  priceLists?: Array<{ id: string; name: string }>;
  /** Supermercado (etapa 2): stock de cada producto en la sucursal, para mostrarlo en el renglón. */
  stockById?: ReadonlyMap<string, number> | null;
  /** Posnet integrado (261): la cuenta del posnet de esta caja. Con esa cuenta no se tipea el cupón: lo trae el posnet. */
  pointAccountId?: string | null;
  /** La cuenta del QR de Mercado Pago de esta caja (286): al cobrar con ella, el QR con el importe aparece en pantalla. */
  qrAccountId?: string | null;
}) {
  // Lo que se está tipeando en la cantidad de cada renglón. Sin esto, al borrar
  // la cantidad para escribir los kilos el campo volvía a mostrar "0" y se
  // terminaba escribiendo detrás de ese cero (pedido del dueño, 2026-10-04).
  const [qtyDrafts, setQtyDrafts] = useState<Record<string, string>>({});
  // Sistema Fiambrería (250): el renglón por kilo también dice cuánto son 100 g ("200 de jamón").
  const per100 = isFiambreria(useAuth().profile);
  const {
    search,
    setSearch,
    setHighlightedIndex,
    showProductTable,
    setShowProductTable,
    cart,
    itemDiscounts,
    setItemDiscounts,
    saleDiscount,
    setSaleDiscount,
    saleDiscountMode,
    setSaleDiscountMode,
    saleSurcharge,
    setSaleSurcharge,
    saleSurchargeMode,
    setSaleSurchargeMode,
    showDiscountForm,
    setShowDiscountForm,
    showManualForm,
    setShowManualForm,
    manualDesc,
    setManualDesc,
    manualPrice,
    setManualPrice,
    manualQty,
    setManualQty,
    manualUnit,
    setManualUnit,
    payments,
    confirmCharge,
    cashTendered,
    setCashTendered,
    searchInputRef,
    accountSelectRefs,
    amountInputRefs,
    cashTenderedRef,
    chargeButtonRef,
    grossTotal,
    itemDiscountTotal,
    promo,
    promoTicketDiscount,
    saleSurchargeValue,
    saleDiscountValue,
    total,
    hasAdjustment,
    isSplit,
    singleAccount,
    isSingleCash,
    change,
    splitRemaining,
    filteredProducts,
    productGroups,
    searchMatches,
    activeMatchIndex,
    addProductFromSearch,
    addManualItem,
    handleSearchKeyDown,
    updateCartQuantity,
    addPaymentRow,
    removePaymentRow,
    updatePaymentRow,
    selectSinglePaymentAccount
  } = ticket;

  // Pantalla chica (clienta 09/12): la lista tenía su propio scroll metido debajo de la parte
  // fija de cobro, se veían 2 renglones y "se movía". Ahora la lista crece y scrollea la página;
  // al sumar un producto, si quedó tapado por la parte de cobro, se sube lo justo para verlo.
  const cartRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const prevCartLength = useRef(cart.length);
  useEffect(() => {
    const grew = cart.length > prevCartLength.current;
    prevCartLength.current = cart.length;
    if (!grew) return;
    const last = cartRef.current?.lastElementChild as HTMLElement | null | undefined;
    const dock = dockRef.current;
    if (!last || !dock) return;
    const hidden = last.getBoundingClientRect().bottom - dock.getBoundingClientRect().top + 8;
    if (hidden > 0) window.scrollBy({ top: hidden });
  }, [cart.length]);
  const cartUnits = cart.length;

  return (
  <section className="panel">
    {priceSlot}
    <div className="pos-search-wrap">
      <input
        ref={searchInputRef}
        type="text"
        className="pos-search"
        placeholder="Escaneá o escribí el nombre / código del producto…"
        value={search}
        onChange={(e) => { setSearch(e.target.value); setHighlightedIndex(-1); }}
        onKeyDown={handleSearchKeyDown}
        autoFocus
      />
      {searchMatches.length > 0 && (
        <div className="pos-dropdown">
          {searchMatches.map((product, idx) => (
            <button
              key={product.id}
              type="button"
              className={`pos-dropdown-item${idx === activeMatchIndex ? " active" : ""}`}
              onMouseEnter={() => setHighlightedIndex(idx)}
              onClick={() => void addProductFromSearch(product)}
            >
              <span>{product.name} <span className="muted">({UNIT_LABELS[product.unit]})</span></span>
              <strong>{formatMoney(productPrice(product, ticket.displayListId))}</strong>
            </button>
          ))}
        </div>
      )}
    </div>

    {ticket.papers.picker && <PilotScaleChoices ticket={ticket} />}
    {ticket.scaleTicketChoices && <ScaleTicketChoices ticket={ticket} />}

    <div className="pos-toolbar">
      <button className={`pos-toolbar-btn${showManualForm ? " active" : ""}`} onClick={() => setShowManualForm((v) => !v)}>
        + Vender algo sin código
      </button>
      <button className={`pos-toolbar-btn${showProductTable ? " active" : ""}`} onClick={() => setShowProductTable((v) => !v)}>
        {showProductTable ? "Ocultar tabla de productos" : "Ver tabla de productos"}
      </button>
    </div>

    {showManualForm && (
      <div className="pos-manual-card">
        <input placeholder="Descripción" value={manualDesc} onChange={(e) => setManualDesc(e.target.value)} style={{ flex: 1, minWidth: 160 }} />
        <input
          type="text"
          inputMode="decimal"
          placeholder={manualUnit === "kg" ? "Precio /kg" : "Precio"}
          value={manualPrice}
          onChange={(e) => setManualPrice(e.target.value)}
          style={{ width: 100 }}
        />
        <input
          type="text"
          inputMode="decimal"
          placeholder={manualUnit === "kg" ? "Kilos" : "Cant."}
          value={manualQty}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setManualQty(e.target.value)}
          style={{ width: 70 }}
        />
        <select
          value={manualUnit}
          onChange={(e) => {
            const unit = e.target.value as Product["unit"];
            setManualUnit(unit);
            // Por kilo no tiene sentido arrancar con "1": el campo queda vacío para tipear los kilos.
            if (unit === "kg" && manualQty === "1") setManualQty("");
            if (unit !== "kg" && manualQty === "") setManualQty("1");
          }}
        >
          <option value="unit">Unidad</option>
          <option value="kg">Kg</option>
        </select>
        <button onClick={addManualItem}>Agregar</button>
        <button className="secondary" onClick={() => setShowManualForm(false)}>Cancelar</button>
      </div>
    )}

    {showProductTable && (
      <div className="pos-browse-card">
        <table className="data-table">
          <thead>
            <tr>
              <th>Código</th>
              <th>Producto</th>
              <th className="num">Precio</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {productGroups.map(([categoryLabel, categoryProducts]) => (
              <Fragment key={categoryLabel}>
                <tr>
                  <td colSpan={4} className="pos-category-row">{categoryLabel}</td>
                </tr>
                {categoryProducts.map((product) => (
                  <tr key={product.id}>
                    <td>{product.code}</td>
                    <td>{product.name} <span className="muted">({UNIT_LABELS[product.unit]})</span></td>
                    <td className="num">{formatMoney(productPrice(product, ticket.displayListId))}</td>
                    <td><button className="secondary" onClick={() => void addProductFromSearch(product)}>+ Agregar</button></td>
                  </tr>
                ))}
              </Fragment>
            ))}
            {filteredProducts.length === 0 && (
              <tr><td colSpan={4} className="muted">No hay productos que coincidan.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    )}

    {cart.length === 0 ? (
      <div className="pos-cart-empty">
        Escaneá o buscá un producto para empezar el ticket.
        {stockById && <small style={{ display: "block", marginTop: 6 }}>Atajos: 12*código suma 12 · con el buscador vacío, + y − cambian el último · Supr lo saca · F1–F9 medio de pago · Enter cobra · F12 cancela</small>}
      </div>
    ) : (
      <>
      <div className="pos-cart-count">
        <strong>{cartUnits} {cartUnits === 1 ? "producto" : "productos"}</strong> en el ticket
      </div>
      <div className="pos-cart" ref={cartRef}>
        {cart.map((line) => (
          <div className="pos-cart-row" key={line.key}>
            <div className="name">
              {line.name}
              <small>
                {line.kind === "manual" ? "Manual · " : ""}{line.source === "scale" && (line.scaleTickets ?? 1) > 1 ? `${line.scaleTickets} etiquetas · ` : ""}{line.scalePending ? "Esperando el TOTAL del ticket · " : line.scaleTicket ? "Ticket de la balanza · " : ""}{line.priceListId && line.retailPrice !== undefined && line.retailPrice !== line.unitPrice && <s style={{ marginRight: 4 }}>{formatMoney(line.retailPrice)}</s>}{formatMoney(line.unitPrice)}{line.unit === "kg" ? " /kg" : ` /${UNIT_LABELS[line.unit]}`}{per100 && line.unit === "kg" ? ` · ${formatMoney(pricePer100g(line.unitPrice))} los 100 g` : ""}{stockById && line.productId && stockById.has(line.productId) ? ` · stock ${(stockById.get(line.productId) ?? 0).toLocaleString("es-AR", { maximumFractionDigits: 3 })}` : ""}
              </small>
              {line.kind === "product" && !line.scalePending && priceLists.length > 0 && (() => {
                // Minorista y mayorista en el mismo ticket: cada renglón dice a qué precio va y se cambia acá.
                const own = priceLists.find((p) => p.id === line.priceListId);
                const top = priceLists.find((p) => p.id === ticket.priceListId);
                if (own) {
                  return (
                    <small className="pos-line-list">
                      <span className="badge">{own.name}</span>{" "}
                      <button type="button" className="link-button" disabled={busy} onClick={() => ticket.setLinePriceList(line.key, null)}>Pasar a Minorista</button>
                    </small>
                  );
                }
                if (!top) return null;
                return (
                  <small className="pos-line-list">
                    <span className="badge">Minorista</span>{" "}
                    <button type="button" className="link-button" disabled={busy} onClick={() => ticket.setLinePriceList(line.key, top.id)}>Pasar a {top.name}</button>
                  </small>
                );
              })()}
              {line.kind === "manual" && line.source === "scale_total" && (
                ticket.detailing === line.key ? (
                  <small className="pos-detail-hint">
                    Falta detallar este importe: buscá cada producto del papel.{" "}
                    <button type="button" className="link-button" onClick={ticket.stopTicketDetail}>Terminar después</button>
                  </small>
                ) : (
                  <button type="button" className="link-button" onClick={() => ticket.startTicketDetail(line.key)}>Detallar productos (descuenta stock)</button>
                )
              )}
            </div>
            <input
              type="text"
              inputMode="decimal"
              className="pos-qty-input"
              readOnly={Boolean(line.scaleTicket || line.scalePaper)}
              title={line.scaleTicket || line.scalePaper ? "Cantidad que pesó la balanza (no se cambia a mano)" : undefined}
              value={qtyDrafts[line.key] ?? String(line.quantity).replace(".", ",")}
              onFocus={(e) => e.target.select()}
              onChange={(e) => {
                const raw = e.target.value;
                setQtyDrafts((d) => ({ ...d, [line.key]: raw }));
                const q = parseQuantity(raw);
                // Con la clave del supervisor para quitar, bajar la cantidad se confirma al salir del campo.
                if (q > 0 && (!ticket.guardsQuantity || q >= line.quantity)) updateCartQuantity(line.key, String(q));
              }}
              onBlur={() => {
                const draft = qtyDrafts[line.key];
                const q = draft === undefined ? 0 : parseQuantity(draft);
                setQtyDrafts(({ [line.key]: _done, ...rest }) => rest);
                if (ticket.guardsQuantity && q > 0 && q < line.quantity) void ticket.userLowerQuantity(line.key, q);
              }}
            />
            <input
              type="text"
              inputMode="decimal"
              className="pos-discount-input"
              placeholder="Desc. $"
              disabled={Boolean(line.scalePaper)}
              title={line.scalePaper ? "El descuento de un ticket de la balanza va a la venta entera" : undefined}
              value={itemDiscounts[line.key] ?? ""}
              onChange={(e) => setItemDiscounts({ ...itemDiscounts, [line.key]: e.target.value })}
            />
            <span className="pos-line-total">
              {formatMoneyCents(lineGross(line) - (parseAmount(itemDiscounts[line.key] || "0") || 0) - (promo.lines[line.key]?.amount ?? 0))}
              {promo.lines[line.key] && <small style={{ display: "block", color: "#176329", fontWeight: 600 }}>{promo.lines[line.key].name} −{formatMoney(promo.lines[line.key].amount)}</small>}
            </span>
            <button className="pos-remove-btn" onClick={() => void ticket.userRemoveLine(line.key)} aria-label="Quitar" title="Quitar">×</button>
          </div>
        ))}
      </div>
      </>
    )}

    {cart.length > 0 && (
      <>
        <div className="pos-toolbar" style={{ marginTop: 10 }}>
          <button
            className={`pos-toolbar-btn${showDiscountForm || hasAdjustment ? " active" : ""}`}
            onClick={() => setShowDiscountForm((v) => !v)}
          >
            {hasAdjustment ? "Descuento / recargo" : "+ Descuento o recargo"}
          </button>
          <button className="pos-toolbar-btn" onClick={() => void ticket.userCancelTicket()}>Cancelar ticket</button>
        </div>

        {showDiscountForm && (
          <div className="pos-adjust-card">
            <div className="pos-adjust-row">
              <label>Descuento</label>
              <input
                type="text"
                inputMode="decimal"
                placeholder={saleDiscountMode === "final" ? "Precio final" : "0"}
                value={saleDiscount}
                onChange={(e) => setSaleDiscount(e.target.value)}
              />
              <select value={saleDiscountMode} onChange={(e) => setSaleDiscountMode(e.target.value as "amount" | "percent" | "final")}>
                <option value="amount">$ off</option>
                <option value="percent">% off</option>
                <option value="final">Dejarlo en $</option>
              </select>
              <label>Recargo</label>
              <input
                type="text"
                inputMode="decimal"
                placeholder="0"
                value={saleSurcharge}
                onChange={(e) => setSaleSurcharge(e.target.value)}
              />
              <select value={saleSurchargeMode} onChange={(e) => setSaleSurchargeMode(e.target.value as "amount" | "percent")}>
                <option value="amount">$</option>
                <option value="percent">%</option>
              </select>
            </div>
          </div>
        )}
        {hasAdjustment && (
          <p className="pos-subtotal-line" style={{ marginTop: showDiscountForm ? 0 : 10 }}>
            Subtotal {formatMoneyCents(grossTotal)}
            {(itemDiscountTotal > 0 || saleDiscountValue > 0) && ` · Descuentos -${formatMoney(itemDiscountTotal + saleDiscountValue)}`}
            {promo.ticket && ` · ${promo.ticket.name} -${formatMoney(promoTicketDiscount)}`}
            {loyaltyDiscount > 0 && ` · Puntos -${formatMoney(loyaltyDiscount)}`}
            {saleSurchargeValue > 0 && ` · Recargo +${formatMoney(saleSurchargeValue)}`}
          </p>
        )}
        {couponSlot}
        {loyaltySlot}

        {/* Forma de pago + factura + total quedan fijos abajo (sticky): con muchos
            productos no hace falta bajar para elegir cómo paga ni para cobrar. */}
        <div className="pos-checkout-dock" ref={dockRef}>
        <div className="pos-payment-card">
          {/* "Dividir el pago" va en el mismo renglón que el título: así la parte fija de abajo
              ocupa un renglón menos y le deja lugar al ticket. */}
          <div className="pos-payment-head">
            <p className="pos-section-label">Forma de pago</p>
            {!isSplit && (
              <button type="button" className="pos-link-btn" onClick={addPaymentRow}>+ Dividir el pago en más de un medio</button>
            )}
          </div>
          {!isSplit && (
            <div className="pos-payment-methods">
              {accounts.map((a, i) => (
                <button
                  key={a.id}
                  type="button"
                  className={`pos-payment-method-btn${payments[0]?.accountId === a.id ? " active" : ""}`}
                  onClick={() => selectSinglePaymentAccount(a)}
                >
                  {i < 9 && <kbd>F{i + 1}</kbd>}
                  <span>{a.name}</span>
                </button>
              ))}
            </div>
          )}
          {!isSplit && singleAccount && pointAccountId && singleAccount.id === pointAccountId && (
            <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>Se cobra en el posnet de esta caja: al tocar Cobrar, el importe aparece en el posnet.</p>
          )}
          {!isSplit && singleAccount && qrAccountId && singleAccount.id === qrAccountId && singleAccount.id !== pointAccountId && (
            <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>Se cobra con el QR de Mercado Pago: al tocar Cobrar, el QR con el importe aparece en la pantalla.</p>
          )}
          {!isSplit && singleAccount && singleAccount.paymentMethod !== "cash" && singleAccount.id !== pointAccountId && singleAccount.id !== qrAccountId && (
            <div className="pos-payment-row">
              <input
                type="text"
                placeholder="Cupón / N° de operación"
                value={payments[0].reference}
                onChange={(e) => updatePaymentRow(0, "reference", e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  chargeButtonRef.current?.focus();
                }}
              />
            </div>
          )}
          {isSplit && payments.map((p, i) => (
            <div className="pos-payment-row" key={i}>
              <select
                ref={(el) => { accountSelectRefs.current[i] = el; }}
                value={p.accountId}
                onChange={(e) => {
                  updatePaymentRow(i, "accountId", e.target.value);
                  requestAnimationFrame(() => amountInputRefs.current[i]?.focus());
                }}
              >
                <option value="">¿Con qué te paga?</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
              {isSplit && (
                <input
                  ref={(el) => { amountInputRefs.current[i] = el; }}
                  type="text"
                  inputMode="decimal"
                  placeholder="Monto"
                  value={p.amount}
                  onChange={(e) => updatePaymentRow(i, "amount", e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    const isLast = i === payments.length - 1;
                    if (!isLast) accountSelectRefs.current[i + 1]?.focus();
                    else if (Math.abs(splitRemaining) <= 0.5) chargeButtonRef.current?.focus();
                    else addPaymentRow();
                  }}
                />
              )}
              {accounts.find((a) => a.id === p.accountId)?.paymentMethod !== "cash" && p.accountId && (
                <input
                  type="text"
                  placeholder="Cupón / N° de operación"
                  value={p.reference}
                  onChange={(e) => updatePaymentRow(i, "reference", e.target.value)}
                />
              )}
              {isSplit && payments.length > 1 && (
                <button className="pos-toolbar-btn" onClick={() => removePaymentRow(i)}>Quitar medio</button>
              )}
            </div>
          ))}

          {isSingleCash && (
            <div className="pos-payment-row">
              <input
                ref={cashTenderedRef}
                type="text"
                inputMode="decimal"
                placeholder="Recibiste ($)"
                value={cashTendered}
                onChange={(e) => setCashTendered(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  chargeButtonRef.current?.focus();
                }}
              />
              {change !== null && (
                <strong className={`pos-change ${change < 0 ? "num-negative" : "num-positive"}`}>
                  Vuelto {formatMoney(Math.max(change, 0))}
                </strong>
              )}
            </div>
          )}

          {isSplit && (
            <div style={{ marginTop: 10, textAlign: "right" }}>
              <p className="muted" style={{ margin: "0 0 8px" }}>
                {Math.abs(splitRemaining) <= 0.5 ? "Los medios de pago cubren el total." : `Falta pagar ${formatMoney(splitRemaining)}`}
              </p>
              <button className="pos-toolbar-btn" onClick={addPaymentRow}>+ Agregar otro medio de pago</button>
            </div>
          )}
        </div>

        {invoiceSlot}
        {confirmCharge && (
          <p className="pos-confirm-banner">
            Vas a cobrar {formatMoney(total)} con{" "}
            {isSplit
              ? payments.map((p) => accounts.find((a) => a.id === p.accountId)?.name ?? "-").join(" + ")
              : singleAccount?.name}
            . Apretá Enter de nuevo (o tocá el botón) para confirmar -- Esc para elegir otro medio.
          </p>
        )}
        <div className="pos-total-bar">
          <div>
            <p className="pos-total-label">Total a cobrar</p>
            <strong className="pos-total-value">{formatMoney(total)}</strong>
            {!hasAdjustment && Math.abs(grossTotal - total) >= 0.005 && <p className="pos-total-label">Suma {formatMoneyCents(grossTotal)}, redondeado al peso</p>}
          </div>
          <button
            ref={chargeButtonRef}
            className={`charge-button pos-charge-btn${confirmCharge ? " confirming" : ""}`}
            disabled={busy}
            onClick={onCheckout}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onCheckout(); } }}
          >
            {busy ? "Cobrando…" : confirmCharge ? (<>Confirmar cobro <kbd>Enter</kbd></>) : (<>Cobrar <kbd>Enter</kbd></>)}
          </button>
        </div>
        </div>
      </>
    )}
  </section>
  );
}

/**
 * Hay más de un ticket de la balanza con el total escaneado (y la misma cantidad de artículos): la
 * persona elige el que tiene en la mano mirando la hora y el N.º de operación impresos. Nunca a ciegas.
 */
function PilotScaleChoices({ ticket }: { ticket: SaleTicket }) {
  const selection = ticket.papers.picker!;
  const focusSearch = () => ticket.searchInputRef.current?.focus();
  return (
    <section className="pos-manual-card" aria-label="Elegir balanza del ticket"
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.stopPropagation(); ticket.papers.cancelPilotChoice(); focusSearch(); }
      }}>
      <strong>¿Qué balanza imprimió este código?</strong>
      <p>Compará el producto, la cantidad y el importe con el papel. Todavía no se agregó nada.</p>
      {selection.choices.map(({ setup, effect }) => (
        <button type="button" className="secondary" key={setup.profile.scaleKey} onClick={() => {
          ticket.papers.confirmPilotChoice(setup.profile.scaleKey);
          focusSearch();
        }}>
          <strong>{setup.name}</strong>{" · "}
          {effect.kind === "item"
            ? `${effect.item.name} · ${effect.item.quantity.toLocaleString("es-AR")} ${effect.item.unit === "kg" ? "kg" : "u."} · ${formatMoney(effect.item.quantity * effect.unitPrice)}`
            : `TOTAL ${formatMoney(effect.amount)} · ${setup.totalMode === "items" ? "solo informativo" : "cargar importe"}`}
        </button>
      ))}
      <button type="button" className="secondary" onClick={() => { ticket.papers.cancelPilotChoice(); focusSearch(); }}>Cancelar lectura</button>
    </section>
  );
}

function ScaleTicketChoices({ ticket }: { ticket: SaleTicket }) {
  const choices = ticket.scaleTicketChoices!;
  const qty = (unit: Product["unit"], q: number) => (unit === "kg" ? `${q.toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg` : `${q} u.`);
  return (
    <div className="pos-manual-card" style={{ display: "grid", gap: 8, border: "2px solid #b45309" }}>
      <strong>¿Cuál es el ticket de {formatMoney(choices.amount)}? Fijate la hora y el N.º de operación impresos.</strong>
      {choices.charged.length > 0 && (
        <span className="muted" style={{ fontSize: 13 }}>
          Ya cobrado{choices.charged.length === 1 ? "" : "s"} (si tu papel es este, NO lo cargues de nuevo):{" "}
          {choices.charged.map((t) => `Operación N.º ${Number(t.ticketId)} · ${t.firstTime}`).join(" · ")}
        </span>
      )}
      {choices.candidates.map((c) => (
        <button key={c.key} className="secondary" style={{ textAlign: "left" }} disabled={!c.lines} onClick={() => ticket.addScaleTicket(c)}>
          <b>
            Operación N.º {Number(c.ticket.ticketId)} · {c.ticket.firstTime} · vendedor {c.ticket.seller}
          </b>
          <br />
          {c.lines ? c.lines.map((l) => `${l.product.name} ${qty(l.product.unit, l.quantity)} ${formatMoney(l.amount)}`).join(" + ") : c.problem}
        </button>
      ))}
      <button className="secondary" onClick={() => ticket.setScaleTicketChoices(null)}>{choices.charged.length > 0 ? "Es uno ya cobrado / ninguno: cancelar" : "Ninguno: cancelar"}</button>
    </div>
  );
}
