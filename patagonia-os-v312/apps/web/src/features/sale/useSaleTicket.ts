import { useEffect, useMemo, useRef, useState } from "react";
import { applyPromotions, argentinaToday, type PromoLine, type PromoResult, type Promotion } from "../pricing/promo-engine";
import { findByBarcode, splitQuantityPrefix, type ProductBarcode } from "../products/barcode-scan";
import type { Product, TreasuryAccount } from "@patagonia/domain";
import { parseAmount } from "../../lib/money";
import { formatMoney, localDateIso } from "../shifts/format";
import type { ProductCategory } from "../inventory/product-categories-service";
import { DEFAULT_SCALE_CONFIG, parseTicketTotalBarcode, parseWeightBarcode, saveBranchScaleConfig, TICKET_TOTAL_CONFIRM_FROM, type ScaleConfig } from "./scale-config-service";
import { calibrateFromPaperAmount, FACTORY_LABEL_AMOUNT_PROMPT, FACTORY_LABEL_NOT_DETECTED, factoryLabelQuestion } from "./factory-label-check";
import { isWeightScaleEnabled, readScaleWeight } from "./scale-weight";
import { labelWeightProblem, MAX_COUNTER_SCALE_KG, resolveScan } from "./scan-resolve";
import { boxProblem, boxTicket, resolveBoxScan } from "./box-label";
import { useBoxLabelFormats } from "./box-label-service";
import { noteLabelRead } from "../scales/label-read";
import { closeSystelTicketSession, readSystelTicketFromScale, refreshSystelLabelFormat, systelTicketReadConfigured } from "../inventory/systel/systel-ticket-from-scale";
import { loadSystelLabelTemplates, mergedPerPlu, systelConfigForCodeAcross, templatesFromSetups, type SystelLabelTemplates } from "./systel-label-format";
import { settleTicket, type ScalePrices } from "./systel-ticket-settle";
import { sameProductName } from "../inventory/systel/systel-sales";
import { decodeSumCode } from "../inventory/systel/systel-sales";
import type { TicketCandidate } from "../inventory/systel/systel-ticket-detail";
import type { SystelTicket } from "../inventory/systel/systel-sales";
import { chargedScaleTickets } from "./sale-service";
import { useScalePapers } from "./useScalePapers";
import { useCartDraft } from "./useCartDraft";
import { submitScaleSupportReport } from "../scales/support-service";
import type { PosShift } from "./pos-shift-service";
import { keepCurrentLists, lineGross, lineListFor, roundToPeso, withPriceList, type PaymentRow, type TicketLine } from "./sale-model";
import { isSupabaseConfigured } from "../../lib/supabase";
import { findScaleTicketSale, findScaleTicketVoid, undoScaleTicketVoid } from "./scale-control-service";
import { chargedTicketQuestion, detailedTotalKey, SAME_SALE_LABEL_QUESTION, sameLabelNeedsQuestion, type ChargedHit } from "./scale-repeat";
import { hourAr, undoVoidQuestion, voidedTicketQuestion } from "./scale-void-warning";
import { parseQuantity } from "./quantity";
import { couponDiscount, type CouponDef } from "../pricing/coupon-logic";
import { addDetailLine, detailGroupKeys, detailRemaining } from "./ticket-detail";
import { isPackageCode, normalizePackageCode, saleScanProblem } from "../planta/planta-logic";
import { findPackage } from "../planta/planta-service";
import { freezerTicket, matchFreezerScan, type FreezerStored } from "../freezer/freezer-logic";
import { cachedFreezerStored, loadFreezerStored } from "../freezer/freezer-service";

// Estado y acciones del ticket que se está armando en Mostrador: búsqueda,
// carrito, descuentos y recargos, medios de pago y sus totales. Es la parte
// "de la venta en curso" de Sale.tsx; el cobro en sí (checkout) sigue en la
// pantalla porque toca turno, comprobantes y cola sin conexión.

export interface SaleTicketDeps {
  products: Product[];
  /** Sistema Supermercado (migración 252): códigos de barras de cada producto (varios por producto), y "12*código". */
  barcodes?: ReadonlyMap<string, ProductBarcode> | null;
  /** Supermercado (etapa 2): con el buscador vacío, "+" y "-" cambian la cantidad del último renglón, Supr lo saca y
   * F12 cancela el ticket. */
  supermarketKeys?: boolean;
  /** Suspende los atajos de venta mientras se registra un pago de cuenta corriente. */
  suspendShortcuts?: boolean;
  /** Supermercado (etapa 3, migración 255): promociones que la caja aplica sola. */
  promotions?: Promotion[] | null;
  /** Sucursal activa (para las promociones de algunas sucursales). */
  promoBranchId?: string | null;
  /** Supermercado (etapa 7, migración 258): pesos de los puntos que canjea el cliente; van como descuento del ticket. */
  loyaltyDiscount?: number;
  categories: ProductCategory[];
  scaleConfig: ScaleConfig;
  /** La sucursal tiene su formato de etiquetas guardado. Sin él, la primera etiqueta se confirma contra el papel
   * (factory-label-check.ts). */
  scaleConfigCalibrated?: boolean;
  /** Se guardó el formato de etiquetas de la sucursal desde Mostrador (confirmado o detectado con el papel). */
  onScaleConfigDetected?: (config: ScaleConfig) => void;
  accounts: TreasuryAccount[];
  shift: PosShift | null;
  busy: boolean;
  setMessage: (message: string) => void;
  setShowShiftTotals: (show: boolean) => void;
  /** Leer el detalle del TOTAL de una Systel desde la balanza: solo empresas de la prueba piloto. */
  systelTicketPilot?: boolean;
  /** Sucursal activa: para la balanza "artículos + TOTAL" configurada en ella (migración 119). */
  scaleBranchId?: string | null;
  /** Zona de precios del local (plan Empresa, migración 192): el precio de cada renglón si no se eligió otra lista.
   * Las etiquetas de la balanza con importe se cobran por lo que dicen (la balanza ya tiene los precios de la zona). */
  zoneListId?: string | null;
  /** Pantalla a pedido 'etiquetas_caja' (migración 198): leer etiquetas de cajas del frigorífico. */
  boxLabels?: boolean;
  /** Pantalla a pedido 'freezer' (migración 214): una etiqueta guardada en el freezer del local sale de ahí al venderla. */
  freezer?: boolean;
  /** Supermercado, fase 2 (migración 261): la clave del supervisor para quitar un producto o cancelar el ticket. Sin
   * esto (o devolviendo true) se quita como siempre. */
  guardRemoval?: { line?: (name: string, amount: number) => Promise<boolean>; ticket?: (amount: number, lines: number) => Promise<boolean> };
  /** Supermercado (migración 265): el cupón cargado en este ticket. Descuenta sobre el total antes de los puntos. */
  coupon?: CouponDef | null;
  cartDraftKey?: string | null;
  excludeCartDraft?: boolean;
}

export function useSaleTicket({ products, barcodes = null, supermarketKeys = false, suspendShortcuts = false, promotions = null, promoBranchId = null, loyaltyDiscount = 0, categories, scaleConfig, scaleConfigCalibrated = true, onScaleConfigDetected, accounts, shift, busy, setMessage, setShowShiftTotals, systelTicketPilot = false, scaleBranchId = null, zoneListId = null, boxLabels = false, freezer = false, guardRemoval, coupon = null, cartDraftKey = null, excludeCartDraft = false }: SaleTicketDeps) {
  const [search, setSearch] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [showProductTable, setShowProductTable] = useState(false);
  const localCart = useCartDraft(cartDraftKey, excludeCartDraft);
  const { baseCart, priceListId, lineLists, itemDiscounts, saleDiscount, saleDiscountMode, saleSurcharge, saleSurchargeMode } = localCart.draft;
  const setCart = (next: React.SetStateAction<TicketLine[]>) => localCart.setField("baseCart", next);
  /** Lista de precios de lo que se agrega (botón Minorista / Mayorista, migración 167); null = minorista. */
  const setPriceListId = (next: string | null) => localCart.setField("priceListId", next);
  /** Minorista y mayorista en el mismo ticket (dueño, 2026-11-10: "tendría que estar todo junto"): la lista
   * propia de cada línea (null = minorista). Una línea sin entrada sigue al botón de arriba. */
  const setLineLists = (next: React.SetStateAction<Record<string, string | null>>) => localCart.setField("lineLists", next);
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  // El ticket que se ve y se cobra: cada línea con su lista (withPriceList no pierde el precio minorista,
  // así volver a Minorista deja todo como estaba). Minorista en un local con zona = precio de la zona.
  const cart = useMemo(
    () =>
      baseCart.map((l) => {
        const chosen = lineListFor(l.key, lineLists, priceListId);
        return withPriceList(l, l.productId ? productById.get(l.productId) : undefined, chosen ?? (zoneListId && l.scaleAmount === undefined ? zoneListId : null));
      }),
    [baseCart, lineLists, productById, priceListId, zoneListId]
  );
  // Una línea que se quitó no deja su lista guardada (si vuelve a entrar, sigue al botón de arriba).
  useEffect(() => {
    setLineLists((prev) => {
      const keys = new Set(baseCart.map((l) => l.key));
      const kept = Object.entries(prev).filter(([k]) => keys.has(k));
      return kept.length === Object.keys(prev).length ? prev : Object.fromEntries(kept);
    });
  }, [baseCart]);
  /** Botón de arriba: cambia el precio de lo que se agregue desde ahora; lo que ya está en el ticket queda como estaba. */
  function choosePriceList(listId: string | null) {
    if (listId === priceListId) return;
    setLineLists((prev) => keepCurrentLists(prev, baseCart, priceListId));
    setPriceListId(listId);
  }
  /** "Cobrar todo a …": todas las líneas al precio del botón de arriba. */
  function applyPriceListToAll() {
    setLineLists({});
  }
  /** Cambiar una sola línea: a Minorista, o a la lista del botón de arriba. */
  function setLinePriceList(key: string, listId: string | null) {
    setLineLists((prev) => ({ ...prev, [key]: listId }));
  }
  const mixedPrices = baseCart.some((l) => l.kind === "product" && lineListFor(l.key, lineLists, priceListId) !== priceListId);
  /** Varios tickets de la balanza con el mismo total: la persona elige cuál (nunca a ciegas). */
  const [scaleTicketChoices, setScaleTicketChoices] = useState<{ amount: number; candidates: TicketCandidate[]; charged: SystelTicket[] } | null>(null);
  const [readingScaleTicket, setReadingScaleTicket] = useState(false);
  // Cualquier sucursal con una balanza "artículos + TOTAL" sincronizada desde Mi balanza (scale_profiles activo).
  // Sin perfil (todas las Kretz y quien no tiene balanza), useScalePapers no hace nada: Mostrador sigue igual.
  const papers = useScalePapers({ enabled: !!scaleBranchId, branchId: scaleBranchId, products, cart, setCart, setMessage });
  // Formatos de etiqueta de las balanzas Systel ACTIVAS de la sucursal, de la base (por balanza; auditoría 29/10).
  // Sin datos en la base (sucursal sin balanza registrada), la copia guardada en esta PC, como antes.
  const dbSystelTemplates = useMemo(() => templatesFromSetups(papers.setups), [papers.setups]);
  const systelTemplatesList = (): SystelLabelTemplates[] => {
    if (dbSystelTemplates.length > 0) return dbSystelTemplates;
    const local = loadSystelLabelTemplates();
    return local ? [local] : [];
  };
  /** Clave del TOTAL de balanza que se está detallando (ticket-detail.ts), o null. */
  const [detailing, setDetailing] = useState<string | null>(null);
  /** Etiquetas de balanza escaneadas en ESTA venta (para avisar si se escanea dos veces la misma). */
  // Código de etiqueta → cuándo se escaneó por última vez en esta venta (para detectar la doble lectura del lector).
  const scannedLabels = useRef<Map<string, number>>(new Map());
  /** Sucursal sin formato calibrado: la primera etiqueta ya se confirmó contra el papel en esta sesión (factory-label-check.ts). */
  const factoryLabelConfirmed = useRef(false);
  const { formats: boxFormats } = useBoxLabelFormats(boxLabels);
  // Freezer (migración 214): las etiquetas guardadas en el freezer del local. Primero la última lista guardada (así
  // anda sin conexión), después la de la base: al abrir, cada 2 minutos y cuando se vacía el ticket (después de cobrar).
  const [freezerStored, setFreezerStored] = useState<FreezerStored[]>(() => (freezer && scaleBranchId ? cachedFreezerStored(scaleBranchId) : []));
  const cartEmpty = baseCart.length === 0;
  useEffect(() => {
    if (!freezer || !scaleBranchId) {
      setFreezerStored([]);
      return;
    }
    let cancelled = false;
    const load = () => void loadFreezerStored(scaleBranchId).then((list) => !cancelled && setFreezerStored(list)).catch(() => undefined);
    setFreezerStored(cachedFreezerStored(scaleBranchId));
    load();
    const timer = window.setInterval(load, 2 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [freezer, scaleBranchId]);
  useEffect(() => {
    if (!cartEmpty || !freezer || !scaleBranchId) return;
    void loadFreezerStored(scaleBranchId).then(setFreezerStored).catch(() => undefined);
  }, [cartEmpty, freezer, scaleBranchId]);
  const setItemDiscounts = (next: React.SetStateAction<Record<string, string>>) => localCart.setField("itemDiscounts", next);
  const setSaleDiscount = (next: string) => localCart.setField("saleDiscount", next);
  const setSaleDiscountMode = (next: typeof saleDiscountMode) => localCart.setField("saleDiscountMode", next);
  const setSaleSurcharge = (next: string) => localCart.setField("saleSurcharge", next);
  const setSaleSurchargeMode = (next: typeof saleSurchargeMode) => localCart.setField("saleSurchargeMode", next);
  const [showDiscountForm, setShowDiscountForm] = useState(false);

  const [showManualForm, setShowManualForm] = useState(false);
  const [weighing, setWeighing] = useState(false);
  const [manualDesc, setManualDesc] = useState("");
  const [manualPrice, setManualPrice] = useState("");
  const [manualQty, setManualQty] = useState("1");
  const [manualUnit, setManualUnit] = useState<Product["unit"]>("unit");

  const [payments, setPayments] = useState<PaymentRow[]>([{ accountId: "", amount: "", reference: "" }]);
  // Cartel de "confirmá para cobrar" -- se arma con el primer Enter/clic en
  // "Cobrar" (una vez que el medio de pago ya es válido) y recién con un
  // segundo Enter/clic se cobra de verdad. Pensado para el miedo real de
  // cobrar con el medio equivocado (ej. tocar Efectivo siendo Mercado
  // Pago) -- ver checkout().
  const [confirmCharge, setConfirmCharge] = useState(false);
  const [cashTendered, setCashTendered] = useState("");
  const [focusRowIndex, setFocusRowIndex] = useState<number | null>(null);
  const accountSelectRefs = useRef<Array<HTMLSelectElement | null>>([]);
  const amountInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const cashTenderedRef = useRef<HTMLInputElement | null>(null);
  const chargeButtonRef = useRef<HTMLButtonElement | null>(null);

  /** Cuando se agrega una fila de pago (botón "+"), el foco salta directo a
   * su selector de cuenta y la lista se abre sola (showPicker) -- un
   * <select> nativo enfocado no despliega sus opciones por sí solo, así que
   * sin esto "saltar el foco" no se notaba: había que asomarse a que
   * quedaba resaltado. Con la lista ya abierta, las flechas + Enter
   * seleccionan directo. showPicker es relativamente nuevo (Chrome 121+) y
   * puede no existir o tirar error fuera de un gesto del usuario -- por
   * eso el try/catch, el focus solo ya alcanza como respaldo. */
  useEffect(() => {
    if (focusRowIndex === null) return;
    const el = accountSelectRefs.current[focusRowIndex];
    el?.focus();
    try { el?.showPicker?.(); } catch { /* navegador sin soporte, queda solo el foco */ }
    setFocusRowIndex(null);
  }, [focusRowIndex]);

  const grossTotal = cart.reduce((sum, line) => sum + lineGross(line), 0);

  // La conexión con la balanza Systel queda abierta mientras se está en Mostrador; se cierra al salir.
  useEffect(() => {
    // Empresas piloto con la Systel por cable: al entrar se lee con qué formato imprime los códigos.
    if (systelTicketPilot && systelTicketReadConfigured()) void refreshSystelLabelFormat();
    return () => void closeSystelTicketSession();
  }, [systelTicketPilot]);
  const manualDiscountTotal = cart.reduce((sum, line) => sum + (parseAmount(itemDiscounts[line.key] || "0") || 0), 0);
  // Promociones (migración 255): descuento de cada renglón (2x1, segunda al 50 %…) y del ticket por medio de pago.
  const promo = useMemo(() => {
    if (!promotions || promotions.length === 0) return { lines: {}, ticket: null } as PromoResult;
    const today = argentinaToday();
    const lines: PromoLine[] = cart
      .filter((l) => l.kind === "product" && l.productId && !l.scalePending && !l.detailOf)
      .map((l) => ({
        key: l.key,
        productId: l.productId ?? null,
        categoryId: (l.productId && productById.get(l.productId)?.categoryId) || null,
        unit: l.unit,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        manualDiscount: parseAmount(itemDiscounts[l.key] || "0") || 0
      }));
    const single = payments.length === 1 ? payments[0]?.accountId ?? null : null;
    return applyPromotions(lines, promotions, { date: today.date, isoDay: today.isoDay, branchId: promoBranchId, accountId: single || null });
  }, [promotions, cart, productById, itemDiscounts, payments, promoBranchId]);
  const promoLineTotal = Object.values(promo.lines).reduce((t, d) => t + d.amount, 0);
  const promoTicketDiscount = promo.ticket?.amount ?? 0;
  const itemDiscountTotal = manualDiscountTotal + promoLineTotal;
  const saleSurchargeRaw = parseAmount(saleSurcharge || "0") || 0;
  const saleSurchargeValue = saleSurchargeMode === "percent" ? Math.round((grossTotal * saleSurchargeRaw) / 100) : saleSurchargeRaw;
  const saleDiscountRaw = parseAmount(saleDiscount || "0") || 0;
  // "final": en vez de calcular qué % o qué $ de descuento hace falta, se
  // escribe directo el precio final al que hay que dejar la venta (p. ej.
  // "cobrale 4000") y el descuento se calcula solo para llegar justo ahí --
  // así no hay que adivinar el % como pasaba antes.
  const saleDiscountValue =
    saleDiscountMode === "percent"
      ? Math.round((grossTotal * saleDiscountRaw) / 100)
      : saleDiscountMode === "final"
        ? Math.max(grossTotal - itemDiscountTotal + saleSurchargeValue - saleDiscountRaw, 0)
        : saleDiscountRaw;
  // Redondeado a pesos enteros -- el resto de la app no maneja centavos, y
  // si no se redondea acá el total que se ve en pantalla no coincide con el
  // que exige el servidor al dividir el pago a mano.
  // Mismo redondeo que el servidor (roundToPeso): con Math.round, 1,035 kg × $14.300 quedaba $1 abajo.
  const totalBeforeLoyalty = roundToPeso(Math.max(grossTotal - itemDiscountTotal - saleDiscountValue - promoTicketDiscount + saleSurchargeValue, 0));
  const couponDiscountValue = coupon ? couponDiscount(coupon, totalBeforeLoyalty) : 0;
  const total = Math.max(totalBeforeLoyalty - couponDiscountValue - loyaltyDiscount, 0);
  const hasAdjustment = itemDiscountTotal > 0 || saleDiscountValue > 0 || saleSurchargeValue > 0 || promoTicketDiscount > 0 || loyaltyDiscount > 0 || couponDiscountValue > 0;

  const isSplit = payments.length > 1;
  const singleAccount = !isSplit ? accounts.find((a) => a.id === payments[0]?.accountId) ?? null : null;
  const isSingleCash = !isSplit && singleAccount?.paymentMethod === "cash";
  const tenderedValue = cashTendered ? parseAmount(cashTendered) : null;
  const change = isSingleCash && tenderedValue !== null && Number.isFinite(tenderedValue) ? tenderedValue - total : null;
  const splitPaymentsTotal = payments.reduce((sum, p) => sum + (parseAmount(p.amount || "0") || 0), 0);
  const splitRemaining = total - splitPaymentsTotal;

  const filteredProducts = products
    .filter((p) => p.active ?? true)
    .filter((p) => p.name.toLowerCase().includes(search.toLowerCase()) || p.code.toLowerCase() === search.toLowerCase());

  const CATEGORY_LESS_LABEL = "Sin categoría";
  /** Agrupa la tabla de productos por categoría (antes era una sola lista
   * plana con todo mezclado) -- categorías en el orden elegido a mano en
   * Inventario (product_categories.sort_order, ej. "Carne" siempre
   * primero), no alfabético, "Sin categoría" al final. */
  const productGroups = (() => {
    const byId = new Map(categories.map((c) => [c.id, c.name] as const));
    const orderByLabel = new Map(categories.map((c) => [c.name, c.sortOrder] as const));
    const groups = new Map<string, Product[]>();
    for (const product of filteredProducts) {
      const label = (product.categoryId && byId.get(product.categoryId)) || CATEGORY_LESS_LABEL;
      const list = groups.get(label);
      if (list) list.push(product);
      else groups.set(label, [product]);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true, sensitivity: "base" }));
    }
    return [...groups.entries()].sort(([a], [b]) => {
      if (a === CATEGORY_LESS_LABEL) return 1;
      if (b === CATEGORY_LESS_LABEL) return -1;
      return (orderByLabel.get(a) ?? 0) - (orderByLabel.get(b) ?? 0);
    });
  })();

  function quickAdd(product: Product, quantity = 1, source?: "scale") {
    // Detallando un TOTAL de la balanza: el producto elegido sale de ese total (con su importe del papel).
    if (detailing && !source) {
      detailProduct(product);
      return;
    }
    setMessage("");
    if (!Number.isFinite(quantity) || quantity <= 0) {
      setMessage("La cantidad debe ser mayor que cero.");
      return;
    }
    // Lo escaneado de un ticket de la balanza va en su propia línea (no se
    // mezcla con lo buscado a mano) y cuenta cuántos tickets son, para el
    // control de balanza del cierre.
    const key = source ? `${product.id}|scale` : product.id;
    setCart((current) => {
      const existing = current.find((l) => l.key === key);
      if (existing) {
        return current.map((l) =>
          l.key === key ? { ...l, quantity: l.quantity + quantity, ...(source ? { scaleTickets: (l.scaleTickets ?? 1) + 1 } : {}) } : l
        );
      }
      return [
        ...current,
        { key, kind: "product", productId: product.id, name: product.name, unit: product.unit, quantity, unitPrice: product.priceRetail, ...(source ? { source, scaleTickets: 1 } : {}) }
      ];
    });
    setSearch("");
    setHighlightedIndex(-1);
    // Después de agregar (con el mouse o el teclado) el foco vuelve solo al
    // buscador, para poder escanear o tipear el siguiente producto seguido.
    searchInputRef.current?.focus();
  }

  /** Paquete de la planta escaneado: una línea propia (cada paquete es uno) con el código, que la venta guarda y la
   * base usa para marcarlo vendido. Sin conexión no se puede leer: se carga el producto a mano. */
  async function addPackage(code: string) {
    if (cart.some((l) => l.packageCode === code)) {
      setMessage(`El paquete ${code} ya está en esta venta.`);
      return;
    }
    let pkg: Awaited<ReturnType<typeof findPackage>>;
    try {
      pkg = await findPackage(code);
    } catch {
      setMessage("No se pudo leer el paquete (¿sin internet?). Buscá el producto y escribí los kilos de la etiqueta.");
      return;
    }
    const problem = saleScanProblem(pkg ? { code, status: pkg.status } : undefined);
    const product = pkg ? products.find((p) => p.id === pkg.productId) : undefined;
    if (problem || !pkg) {
      setMessage(problem ?? "");
      return;
    }
    if (!product) {
      setMessage(`El producto del paquete ${code} no está a la venta en este local. Revisalo en Stock.`);
      return;
    }
    const quantity = pkg.quantity;
    setCart((current) => current.some((l) => l.packageCode === code)
      ? current
      : [...current, { key: `${product.id}|${code}`, kind: "product", productId: product.id, name: product.name, unit: product.unit, quantity, unitPrice: product.priceRetail, packageCode: code }]);
    setMessage(`Agregado: ${product.name}, ${quantity.toLocaleString("es-AR", { maximumFractionDigits: 3 })} ${product.unit === "kg" ? "kg" : "u."} (paquete ${code}).`);
    searchInputRef.current?.focus();
  }

  /** Agregar un producto elegido por nombre o código. Si hay balanza por cable
   * activada y el producto es por kg, el peso lo trae la balanza; si no se
   * puede leer, NO se agrega nada (mejor que vender 1 kg por error). */
  async function addProductFromSearch(product: Product) {
    if (detailing) {
      detailProduct(product);
      return;
    }
    if (product.unit !== "kg" || !isWeightScaleEnabled()) {
      quickAdd(product);
      return;
    }
    if (weighing) return;
    setWeighing(true);
    setMessage("Leyendo la balanza…");
    try {
      const { frame } = await readScaleWeight();
      quickAdd(product, frame.weightKg);
      setMessage(`${product.name}: ${frame.weightKg.toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg (peso de la balanza).`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No pude leer la balanza.");
    } finally {
      setWeighing(false);
    }
  }

  function addManualItem() {
    setMessage("");
    const desc = manualDesc.trim();
    const price = parseAmount(manualPrice || "0") || 0;
    if (manualUnit === "kg" && !manualQty.trim()) { setMessage("Ingresá los kilos."); return; }
    const qty = manualQty.trim() ? parseQuantity(manualQty) : 1;
    if (!desc) { setMessage("Ingresá una descripción para el artículo."); return; }
    if (!(price >= 0)) { setMessage("Precio inválido."); return; }
    if (!(qty > 0)) { setMessage("Cantidad inválida."); return; }
    const key = `manual-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setCart((current) => [...current, { key, kind: "manual", name: desc, unit: manualUnit, quantity: qty, unitPrice: price }]);
    setManualDesc("");
    setManualPrice("");
    setManualQty("1");
    setManualUnit("unit");
    setShowManualForm(false);
  }

  const searchMatches = search.trim() ? filteredProducts.slice(0, 8) : [];
  // Con texto buscado siempre queda un renglón resaltado (el primero, salvo
  // que se haya navegado con las flechas) para que Enter agregue directo.
  const activeMatchIndex = searchMatches.length === 0 ? -1 : highlightedIndex >= 0 ? highlightedIndex : 0;

  /** El lector de código de barra "tipea" el código y Enter en este mismo
   * buscador. Las flechas ↑↓ navegan la lista de resultados y Enter agrega
   * el resaltado -- todo el alta de productos se puede hacer sin mouse. */
  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (searchMatches.length > 0) setHighlightedIndex((i) => Math.min((i < 0 ? 0 : i) + 1, searchMatches.length - 1));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (searchMatches.length > 0) setHighlightedIndex((i) => Math.max((i < 0 ? 0 : i) - 1, 0));
      return;
    }
    if (e.key === "Escape") {
      setSearch("");
      setHighlightedIndex(-1);
      return;
    }
    // Supermercado: atajos sobre el último renglón con el buscador vacío (la pistola nunca manda "+", "-" ni Supr).
    if (supermarketKeys && search.trim() === "" && (e.key === "+" || e.key === "-" || e.key === "Delete")) {
      const last = [...cart].reverse().find((l) => l.kind === "product" && !l.scaleTicket && !l.packageCode);
      if (!last) return;
      e.preventDefault();
      if (e.key === "Delete") {
        void userRemoveLine(last.key);
        return;
      }
      const step = last.unit === "kg" ? 0 : e.key === "+" ? 1 : -1;
      if (step === 0) {
        setMessage(`${last.name} va por kilo: corregí los kilos en el renglón.`);
        return;
      }
      if (last.quantity + step <= 0) {
        void userRemoveLine(last.key);
        return;
      }
      if (step < 0 && guardRemoval?.line) {
        // Bajar la cantidad también es sacar un producto del ticket.
        void guardRemoval.line(`1 ${last.name}`, last.unitPrice).then((ok) => ok && updateCartQuantity(last.key, String(last.quantity - 1)));
        return;
      }
      updateCartQuantity(last.key, String(last.quantity + step));
      return;
    }
    if (e.key !== "Enter") return;
    const raw = search.trim();
    if (!raw) return;

    // Supermercado (migración 252): "12*código" suma 12 de una vez, y un código de barras cargado (EAN de la unidad, el
    // pack o la caja) es su producto. Solo si el texto no es el código interno de un producto: eso sigue como siempre.
    if (barcodes) {
      const { times, code } = splitQuantityPrefix(raw);
      const own = products.find((p) => (p.active ?? true) && p.code === code);
      const hit = own ? null : findByBarcode(code, barcodes, times);
      const product = own ?? (hit ? productById.get(hit.productId) : undefined);
      if (product && (product.active ?? true) && (times > 1 || hit)) {
        if (times > 1 && product.unit === "kg" && !hit) {
          setMessage(`${product.name} se vende por kilo: escribí los kilos en el renglón en vez de "${times}*".`);
          return;
        }
        quickAdd(product, hit ? hit.quantity : times);
        return;
      }
      if (hit && !product) {
        setMessage(`El código ${code} es de un producto que no está a la venta en esta sucursal. Revisalo en Stock.`);
        setSearch("");
        return;
      }
    }

    // Paquete envasado en la planta (plan Planta, migración 194): su producto con sus kilos, al precio de hoy.
    if (isPackageCode(raw) && !products.some((p) => p.code === raw)) {
      setSearch("");
      setHighlightedIndex(-1);
      void addPackage(normalizePackageCode(raw));
      return;
    }

    // Bolsa del freezer (migración 214): la etiqueta de la balanza que se escaneó al guardarla. Entra en su propia línea
    // con los kilos que se guardaron, al precio de hoy, y viaja como scale_ticket "FRZ-" + código (sin importe): la base
    // la saca del freezer. Cada escaneo de la misma etiqueta es otra bolsa (dos bolsas del mismo peso), hasta que no quedan.
    if (freezerStored.length > 0 && !products.some((p) => (p.active ?? true) && p.code === raw)) {
      const inCart = cart.filter((l) => l.packageCode === freezerTicket(raw)).length;
      const bag = matchFreezerScan(raw, freezerStored, inCart);
      const product = bag ? products.find((p) => p.id === bag.productId) : undefined;
      if (bag && product) {
        // Si la misma etiqueta se vuelve a escanear y ya no quedan bolsas iguales, el camino común pregunta si va de nuevo.
        scannedLabels.current.set(raw, Date.now());
        setSearch("");
        setHighlightedIndex(-1);
        setCart((current) => [
          ...current,
          { key: `${product.id}|freezer:${raw}#${inCart}`, kind: "product", productId: product.id, name: product.name, unit: product.unit, quantity: bag.quantity, unitPrice: product.priceRetail, packageCode: freezerTicket(raw) }
        ]);
        const qty = product.unit === "kg" ? `${bag.quantity.toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg` : `${bag.quantity} u.`;
        setMessage(`Agregado: ${product.name} ${qty} (del freezer).`);
        searchInputRef.current?.focus();
        return;
      }
    }

    // Caja envasada al vacío con etiqueta del frigorífico (migración 198): su producto con los kilos de la caja, en su
    // propia línea (cada caja pesa distinto). Solo si la empresa cargó el formato, el código no es un producto, el
    // número de caja tiene producto (si no, null y sigue como siempre) y no es una etiqueta de la balanza de un
    // producto que existe (con los números del medio libres, una etiqueta "20…" también tiene forma de caja).
    const box = boxFormats.length > 0 && !products.some((p) => (p.active ?? true) && p.code === raw) ? resolveBoxScan(raw, boxFormats, products) : null;
    if (box && resolveScan(raw, products, scaleConfig).type !== "label") {
      setSearch("");
      setHighlightedIndex(-1);
      const key = `${box.product.id}|caja:${box.code}`;
      if (cart.some((l) => l.key === key)) {
        setMessage("Esa caja ya está en esta venta.");
        return;
      }
      setCart((current) => current.some((l) => l.key === key)
        ? current
        // packageCode viaja como pos_sale_items.scale_ticket (como los paquetes de Planta, sin importe): con eso la base
        // sabe que es una caja y le resta 1 a las cajas del producto (migración 201).
        : [...current, { key, kind: "product", productId: box.product.id, name: box.product.name, unit: box.product.unit, quantity: box.quantity, unitPrice: box.product.priceRetail, packageCode: boxTicket(box.code) }]);
      setMessage(`Agregado: ${box.detail}.`);
      searchInputRef.current?.focus();
      return;
    }

    // Balanza "artículos + TOTAL" de la sucursal (si tiene): sus códigos los lee useScalePapers.
    if (!products.some((p) => p.code === raw) && papers.handleScan(raw)) {
      setSearch("");
      setHighlightedIndex(-1);
      return;
    }

    // Qué es el código (producto, ticket de total, etiqueta de balanza o error): scan-resolve.ts,
    // lógica pura y probada con etiquetas reales. Acá solo quedan los avisos y el carrito.
    // Systel piloto: el código de cada producto se lee con el formato que informó la balanza (no con el
    // de la sucursal, que puede haber quedado viejo: real Los gringos 09/10 → 13/10).
    const systelConfig = systelTicketPilot ? systelConfigForCodeAcross(raw, systelTemplatesList()) : null;
    if (systelConfig === "no_soportado") {
      setMessage("La balanza imprime el código de los productos con un formato que Patagonia no puede leer sin riesgo de cargar mal los kilos. No se agregó nada: buscá el producto y escribí los kilos del ticket, y avisá a soporte.");
      setSearch("");
      setHighlightedIndex(-1);
      return;
    }
    // Con el formato de la balanza, un producto sin precio en Patagonia se carga con el precio de lista 1 de la
    // balanza (provisorio: el importe real sale del TOTAL del ticket).
    const scanProducts = systelTicketPilot && systelConfig ? withScalePrices(products, mergedPerPlu(systelTemplatesList())) : products;
    const resolved = resolveScan(raw, scanProducts, systelConfig ?? scaleConfig);
    const done = () => {
      setSearch("");
      setHighlightedIndex(-1);
    };

    if (resolved.type === "error") {
      setMessage(resolved.message);
      done();
      return;
    }
    if (resolved.type === "systel_total") {
      done();
      // Si hay etiquetas de ese ticket esperando, el TOTAL confirma sus importes (no se vuelve a cargar nada).
      // No necesita la balanza conectada.
      if (systelTicketPilot && cart.some((l) => l.scalePending)) {
        void settlePendingWithTotal(raw, resolved.amount);
        return;
      }
      if (!systelTicketPilot || !systelTicketReadConfigured()) {
        setMessage(resolved.message);
        return;
      }
      void loadSystelTicket(raw, resolved.amount);
      return;
    }
    if (resolved.type === "ticket_without_amount") {
      setMessage(resolved.message);
      done();
      return;
    }
    // Paso 5 de la instalación de la balanza: Mostrador leyó bien una etiqueta (producto + cantidad).
    if (resolved.type === "label" && scaleBranchId) noteLabelRead(scaleBranchId, resolved.detail);
    // 125: un papel que ya está anulado en el control de la balanza se pregunta antes de cobrarlo
    // (real Haedo 13/10: anulado 14:14 y cobrado 14:24; el control lo restaba igual).
    if (resolved.type === "ticket_total" || resolved.type === "label") {
    const scan = resolved;
    const applyScaleScan = () => {
    const resolved = scan;
    if (resolved.type === "ticket_total") {
      const ticketTotal = resolved.amount;
      if (cart.some((l) => l.key === resolved.key)) {
        setMessage("Ese ticket de la balanza ya está cargado en esta venta.");
      } else if (
        // Con la balanza imprimiendo un código por producto, el ticket trae también el del total:
        // si ya se escanearon los productos, cargar el total los cobraría dos veces.
        cart.some((l) => l.source === "scale") &&
        !window.confirm("Ya escaneaste productos de la balanza en esta venta. Si son de este mismo ticket, NO cargues también el total (se cobraría dos veces). ¿Cargar el total igual?")
      ) {
        setMessage("No se cargó el total del ticket.");
      } else if (
        ticketTotal >= TICKET_TOTAL_CONFIRM_FROM &&
        !window.confirm(`El ticket de la balanza indica ${formatMoney(ticketTotal)}. ¿Coincide con el TOTAL impreso en el ticket?`)
      ) {
        setMessage("Ticket de la balanza no cargado. Revisá el importe o cargá los productos a mano.");
      } else {
        // Decisión del dueño (15/10): con varios productos se cobra el TOTAL directo, sin pedir el detalle (no baja
        // stock). Un ticket de UN producto trae el código del producto y sí baja stock (etiqueta con importe).
        setCart((current) => [...current, { key: resolved.key, kind: "manual", name: "Ticket de balanza", unit: "unit", quantity: 1, unitPrice: ticketTotal, source: "scale_total", scaleTickets: 1 }]);
        setMessage(`Ticket de balanza cargado: ${formatMoney(ticketTotal)}. Trae varios productos: para que descuente stock, tocá "Detallar productos" en esa línea (es opcional).`);
      }
      done();
      return;
    }
    if (resolved.type === "label") {
      if (sameLabelNeedsQuestion(scannedLabels.current.get(raw), Date.now()) && !window.confirm(SAME_SALE_LABEL_QUESTION)) {
        setMessage("No se agregó: esa etiqueta ya estaba en esta venta.");
        done();
        return;
      }
      scannedLabels.current.set(raw, Date.now());
      if (
        cart.some((l) => l.source === "scale_total") &&
        !window.confirm("En esta venta ya está cargado el TOTAL de un ticket de la balanza. Si este producto es de ese mismo ticket, se cobraría dos veces. ¿Agregarlo igual?")
      ) {
        setMessage("No se agregó el producto.");
        done();
        return;
      }
      if (systelTicketPilot && systelConfig) {
        // Que el producto de la balanza sea el MISMO de Patagonia (nombre y forma de venta): real Los gringos,
        // los códigos 96-103 son otros productos y 29 se venden por unidad en la balanza y figuran por kg.
        const problem = scaleProductMismatch(resolved.product, resolved.plu, mergedPerPlu(systelTemplatesList()));
        if (problem) {
          setMessage(`No se agregó: ${problem}`);
          done();
          return;
        }
        // Una Cuora pesa hasta 31 kg: más que eso es un código mal leído (real El Dorado 29/10: $99.934 leído como 99,934 kg).
        if (resolved.product.unit === "kg" && !(resolved.quantity > 0 && resolved.quantity <= 31)) {
          setMessage(`No se agregó: la etiqueta se leyó como ${resolved.quantity.toLocaleString("es-AR")} kg, que no puede pesar una balanza. Conectá la balanza en "Balanza" para que Mostrador tome el formato de etiqueta que usa hoy, o cargá el producto a mano.`);
          done();
          return;
        }
        addPendingLabel(resolved.product, resolved.quantity);
        return;
      }
      // Sucursal sin formato calibrado (cliente 157, 19/12/2026: su balanza imprime el importe y el formato de fábrica
      // leía $21.565 como 2,156 kg). La primera etiqueta se confirma contra el papel; si no coincide, no se agrega.
      if (!scaleConfigCalibrated && !factoryLabelConfirmed.current && scaleBranchId && scaleConfig.totalLength > 0) {
        const charged = resolved.amount ?? resolved.quantity * resolved.product.priceRetail;
        if (window.confirm(factoryLabelQuestion(resolved.product.name, resolved.quantity, resolved.product.unit, charged))) {
          factoryLabelConfirmed.current = true;
          void saveBranchScaleConfig(scaleBranchId, DEFAULT_SCALE_CONFIG)
            .then(() => onScaleConfigDetected?.(DEFAULT_SCALE_CONFIG))
            .catch(() => undefined);
        } else {
          const typed = window.prompt(FACTORY_LABEL_AMOUNT_PROMPT) ?? "";
          const paperAmount = parseAmount(typed) || Number(typed);
          const detected = typed.trim() ? calibrateFromPaperAmount(raw, paperAmount, products) : null;
          if (!detected) {
            setMessage(typed.trim() ? FACTORY_LABEL_NOT_DETECTED : "No se agregó nada. Buscá el producto por nombre y cargá los kilos del papel, o calibrá la balanza en Configuración (engranaje) → \"Etiquetas de la balanza\".");
            done();
            return;
          }
          const branchId = scaleBranchId;
          void saveBranchScaleConfig(branchId, detected)
            .then(() => {
              onScaleConfigDetected?.(detected);
              setMessage("Listo: se guardó el formato de etiquetas de la balanza para esta sucursal. No se agregó nada todavía: escaneá de nuevo la etiqueta.");
            })
            .catch((err) => setMessage(`No se agregó nada y no se pudo guardar el formato: ${err instanceof Error ? err.message : "error"}. Calibrá la balanza en Configuración → "Etiquetas de la balanza".`));
          done();
          return;
        }
      }
      // Fuera del piloto Systel (Kretz, formato de fábrica, El Dorado): una etiqueta de más de 31 kg casi seguro es un
      // formato mal leído (real El Dorado 29/10: $99.934 leído como 99,934 kg). Se pregunta mostrando el importe.
      const weightProblem = labelWeightProblem(resolved.product.unit, resolved.quantity);
      if (weightProblem === "invalido") {
        setMessage("No se agregó: la etiqueta no trae un peso válido. Cargá el producto a mano.");
        done();
        return;
      }
      if (weightProblem === "excesivo") {
        const charged = resolved.amount ?? resolved.quantity * resolved.product.priceRetail;
        if (!window.confirm(`La etiqueta se leyó como ${resolved.quantity.toLocaleString("es-AR")} kg de ${resolved.product.name} (${formatMoney(charged)}). Una balanza de mostrador pesa hasta ${MAX_COUNTER_SCALE_KG} kg: casi seguro el formato de la etiqueta está mal configurado. ¿Agregarlo igual?`)) {
          setMessage(`No se agregó: revisá que el peso del papel sea ${resolved.quantity.toLocaleString("es-AR")} kg, o cargá el producto a mano.`);
          done();
          return;
        }
      }
      if (resolved.amount !== undefined) {
        // La etiqueta trae el importe (Kretz Aura en Pre-Empaque): se cobra el importe del papel, exacto, en su propia
        // línea (dos papeles del mismo producto son dos líneas). Mismo camino que el ticket leído de una Systel.
        const amount = resolved.amount;
        const product = resolved.product;
        const stamp = `${raw}@${Date.now()}`;
        setCart((current) => [
          ...current,
          { key: `${product.id}|${stamp}`, kind: "product", productId: product.id, name: product.name, unit: product.unit, quantity: resolved.quantity, unitPrice: amount / resolved.quantity, source: "scale", scaleTickets: 1, scaleAmount: amount, scaleTicket: stamp }
        ]);
        setMessage(`Agregado: ${resolved.detail}, ${formatMoney(amount)}.`);
        done();
        return;
      }
      quickAdd(resolved.product, resolved.quantity, "scale");
      setMessage(`Agregado: ${resolved.detail}.`);
      return;
    }
    };
    if (!shift || !isSupabaseConfigured || (scan.type === "label" && systelTicketPilot && systelConfig)) {
      applyScaleScan();
      return;
    }
    done();
    // Las dos consultas (¿anulado? ¿ya cobrado?) salen juntas: escanear no se hace más lento.
    const charged = findAlreadyCharged(shift.id, scan);
    void scanUnlessVoided(shift.id, raw, () => void unlessAlreadyCharged(charged, applyScaleScan));
    return;
    }
    if (resolved.type === "product") {
      void addProductFromSearch(resolved.product);
      return;
    }

    const picked = searchMatches[activeMatchIndex];
    if (picked) {
      void addProductFromSearch(picked);
      return;
    }

    // Una caja cuyo número todavía no tiene producto: se dice cómo asociarlo (en vez de "no se encontró").
    setMessage((boxFormats.length > 0 && boxProblem(raw, boxFormats, products)) || "No se encontró ningún producto con ese código.");
  }

  /**
   * ¿Ese papel de la balanza ya se cobró en los turnos del control (otra venta, otra caja)? Se pregunta, nunca se
   * bloquea (find_scale_ticket_sale, migración 125). Sin conexión o con error, no frena la venta.
   */
  async function findAlreadyCharged(shiftId: string, scan: { type: "label"; product: Product; quantity: number; amount?: number } | { type: "ticket_total"; amount: number; key: string }): Promise<ChargedHit | null> {
    let hit: ChargedHit | null = null;
    try {
      if (scan.type === "label") {
        hit = await findScaleTicketSale(shiftId, { productId: scan.product.id, weightKg: scan.quantity, amount: scan.amount ?? scan.quantity * scan.product.priceRetail });
      } else {
        hit = await findScaleTicketSale(shiftId, { productId: null, weightKg: null, amount: scan.amount });
        // Un TOTAL que se detalló se guarda como productos: se busca por su clave.
        if (!hit) {
          const charged = await chargedScaleTickets([detailedTotalKey(scan.key)]);
          if (charged?.size) hit = { createdAt: null, amount: scan.amount, by: null };
        }
      }
    } catch {
      hit = null;
    }
    return hit;
  }

  async function unlessAlreadyCharged(found: Promise<ChargedHit | null>, apply: () => void) {
    const hit = await found;
    if (hit && !window.confirm(chargedTicketQuestion(hit))) {
      setMessage("No se agregó: ese ticket de la balanza ya estaba cobrado.");
      searchInputRef.current?.focus();
      return;
    }
    apply();
  }

  /** Si el papel ya está anulado en los turnos del control: "¿Cobrarlo igual?" y, si sí, ofrece deshacer
   * la anulación. Sin conexión no frena la venta (findScaleTicketVoid devuelve null enseguida). */
  async function scanUnlessVoided(shiftId: string, barcode: string, apply: () => void) {
    const hit = await findScaleTicketVoid(shiftId, barcode);
    if (!hit) {
      apply();
      return;
    }
    if (!window.confirm(voidedTicketQuestion(hit))) {
      setMessage("No se cargó: ese ticket estaba anulado.");
      searchInputRef.current?.focus();
      return;
    }
    const undo = window.confirm(undoVoidQuestion(hit));
    apply();
    if (!undo) return;
    try {
      await undoScaleTicketVoid(shiftId, hit.id);
      setMessage(`Se deshizo la anulación de las ${hourAr(hit.createdAt)}: el control de la balanza ya no resta ese ticket.`);
    } catch (err) {
      setMessage(`Se cargó el ticket, pero no se pudo deshacer la anulación: ${err instanceof Error ? err.message : "error"}. Avisá al encargado.`);
    }
  }

  function removeFromCart(key: string) {
    // Un ticket de la balanza ya confirmado se saca entero (sus artículos van juntos).
    const keys = new Set(cart.find((l) => l.key === key)?.scalePaper ? papers.keysToRemove(key) : detailGroupKeys(cart, key));
    if (detailing && keys.has(detailing)) setDetailing(null);
    setCart((current) => current.filter((l) => !keys.has(l.key)));
    setItemDiscounts((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  /** Quitar un renglón a pedido de la cajera (botón ×, Supr): con la regla de supervisor, pide la clave antes. */
  async function userRemoveLine(key: string) {
    const line = cart.find((l) => l.key === key);
    if (!line) return;
    if (guardRemoval?.line && !(await guardRemoval.line(line.name, lineGross(line)))) {
      searchInputRef.current?.focus();
      return;
    }
    removeFromCart(key);
    setMessage(`Sacado: ${line.name}.`);
    searchInputRef.current?.focus();
  }

  /** Con la regla de supervisor, bajar la cantidad a mano también pide la clave (es sacar producto del ticket). */
  const guardsQuantity = Boolean(guardRemoval?.line);
  async function userLowerQuantity(key: string, quantity: number) {
    const line = cart.find((l) => l.key === key);
    if (!line || !(quantity > 0) || quantity >= line.quantity) return;
    const qtyText = `${(line.quantity - quantity).toLocaleString("es-AR", { maximumFractionDigits: 3 })}${line.unit === "kg" ? " kg de" : ""} ${line.name}`;
    if (guardRemoval?.line && !(await guardRemoval.line(qtyText, (line.quantity - quantity) * line.unitPrice))) return;
    updateCartQuantity(key, String(quantity));
  }

  /** Cancelar el ticket entero a pedido de la cajera (botón, F12). Después de cobrar se usa clearTicket directo. */
  async function userCancelTicket(confirmFirst = false) {
    if (cart.length === 0) return;
    if (confirmFirst && !window.confirm("¿Cancelar este ticket? Se borran todos los renglones.")) return;
    if (guardRemoval?.ticket && !(await guardRemoval.ticket(total, cart.length))) {
      searchInputRef.current?.focus();
      return;
    }
    clearTicket();
  }

  function updateCartQuantity(key: string, raw: string) {
    const parsed = Number(raw);
    setCart((current) =>
      current.map((l) => {
        if (l.key !== key) return l;
        // Cantidad e importe de un ticket leído de la balanza: no se cambian a mano (sacá la línea si no va).
        if (l.scaleTicket) return l;
        // Los productos por kg se cargan con precisión de gramos (0.001); los
        // que son por unidad o caja no tienen sentido en fracciones.
        const quantity = l.unit === "kg" ? parsed : Math.round(parsed);
        return { ...l, quantity };
      })
    );
  }

  /**
   * TOTAL de una Systel con la balanza conectada por cable: se lee el detalle del ticket de la balanza
   * (función 72, solo lectura) y se carga cada artículo con los gramos o unidades que ella registró.
   * Si no se puede leer o algo no coincide, NO se carga nada (ni el total sin stock).
   */
  /**
   * Systel con código por producto: cada etiqueta trae producto + cantidad, pero no el precio que se cobró
   * (lista 1, lista 2 o manual). El artículo queda "esperando el TOTAL" hasta que se escanea el código del TOTAL
   * del ticket, y ahí se calcula el importe de cada uno (systel-ticket-settle.ts). Sin conexión con la balanza.
   */
  function addPendingLabel(product: Product, quantity: number) {
    const p1 = mergedPerPlu(systelTemplatesList())[product.code]?.p1 ?? 0;
    const unitPrice = product.priceRetail > 0 ? product.priceRetail : p1;
    setCart((current) => [
      ...current,
      { key: `${product.id}|etiqueta|${Date.now()}|${current.length}`, kind: "product", productId: product.id, name: product.name, unit: product.unit, quantity, unitPrice, source: "scale", scaleTickets: 1 }
    ]);
    // Como cualquier etiqueta de balanza: entra con su precio y listo, sin esperar el TOTAL (dueño, 2026-11-03).
    const qty = product.unit === "kg" ? `${quantity.toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg` : `${quantity} u.`;
    setMessage(`Agregado: ${product.name} ${qty}.`);
    setSearch("");
    setHighlightedIndex(-1);
    searchInputRef.current?.focus();
  }

  /** TOTAL escaneado con artículos de etiqueta esperando: se reparte el total entre ellos (precio de la balanza). */
  async function settlePendingWithTotal(code: string, amount: number) {
    const pending = cart.filter((l) => l.scalePending);
    const templateList = systelTemplatesList();
    const perPlu = mergedPerPlu(templateList);
    const decoded = decodeSumCode(code, templateList.find((t) => t.sums)?.sums ?? null);
    const prices = new Map<number, ScalePrices>();
    const settleLines = pending.map((l) => {
      const product = products.find((p) => p.id === l.productId);
      const entry = product ? perPlu[product.code] : undefined;
      const plu = Number(product?.code ?? 0);
      if (entry && (entry.p1 ?? 0) > 0) prices.set(plu, { p1: entry.p1 ?? 0, p2: entry.p2 ?? 0 });
      return { plu, quantity: l.quantity };
    });
    let r = settleTicket(settleLines, amount, prices, decoded.ok ? decoded.articles : null);
    if (!r.ok && r.needsPaper) {
      // No se adivina: el importe de cada artículo se copia del ticket impreso y tiene que sumar el TOTAL.
      const typed: number[] = [];
      for (const l of pending) {
        const qty = l.unit === "kg" ? `${l.quantity.toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg` : `${l.quantity} u.`;
        const v = window.prompt(`No se puede saber con seguridad el precio de cada artículo (${r.reason}).
Escribí el IMPORTE impreso en el ticket para:
${l.name} ${qty}`);
        const n = v === null ? NaN : parseAmount(v);
        if (!(n > 0)) {
          setMessage("No se confirmaron los importes (falta el importe de un artículo).");
          return;
        }
        typed.push(Math.round(n));
      }
      const sum = typed.reduce((x, y) => x + y, 0);
      if (Math.abs(sum - Math.round(amount)) > 1) {
        setMessage(`No se confirmaron los importes: los que escribiste suman ${formatMoney(sum)} y el TOTAL del ticket es ${formatMoney(amount)}.`);
        return;
      }
      r = { ok: true, method: "exacto", amounts: typed, detail: "importes copiados del ticket impreso" };
    }
    if (!r.ok) {
      setMessage(`No se confirmaron los importes: ${r.reason}. Revisá que hayas escaneado todos los artículos de ese ticket (y ninguno de otro).`);
      return;
    }
    const day = localDateIso();
    const keys = pending.map((_, i) => `systel-total:${day}:${code}:${i}`);
    const charged = await chargedScaleTickets(keys).catch(() => null);
    if (charged && charged.size > 0 && !window.confirm(`Hoy ya se cobró un ticket con este mismo TOTAL (${formatMoney(amount)}) y los mismos artículos. ¿Es OTRO ticket igual? (Si es el mismo papel, tocá Cancelar.)`)) {
      setMessage("No se confirmó: ese ticket ya estaba cobrado.");
      return;
    }
    const suffix = charged && charged.size > 0 ? `:${Date.now()}` : "";
    const byKey = new Map(pending.map((l, i) => [l.key, i]));
    setCart((current) =>
      current.map((l) => {
        const i = byKey.get(l.key);
        if (i === undefined) return l;
        return { ...l, scalePending: false, scaleAmount: r.amounts[i], unitPrice: r.amounts[i] / l.quantity, scaleTicket: `${keys[i]}${suffix}` };
      })
    );
    setMessage(`Importes confirmados con el TOTAL (${formatMoney(amount)}): ${r.detail}.`);
  }

  async function loadSystelTicket(code: string, amount: number) {
    if (readingScaleTicket) return;
    setReadingScaleTicket(true);
    setScaleTicketChoices(null);
    setMessage(`Leyendo en la balanza el detalle del ticket de ${formatMoney(amount)}… no desenchufes el cable.`);
    // Tickets ya cargados en esta venta (por identidad) + cobrados en una venta NO anulada (base, cualquier PC).
    // Sin conexión con la base vale lo cobrado en esta computadora.
    const usedKeys = cart.flatMap((l) => (l.scaleTicket ? [l.scaleTicket] : []));
    const charged = async (keys: string[]) => (await chargedScaleTickets(keys)) ?? new Set(loadChargedSystelTickets().filter((k) => keys.includes(k)));
    const read = await readSystelTicketFromScale({ code, amount, products, usedKeys, charged });
    setReadingScaleTicket(false);
    const r = read.result;
    if (!r.ok) {
      setMessage(
        r.stage === "lectura"
          ? `No se cargó nada: no se pudo leer el ticket en la balanza (${r.reason}). Escaneá el TOTAL de nuevo en unos segundos.`
          : r.stage === "sin_ventas"
            ? `No se cargó nada: ${r.reason}. Cargá cada producto buscándolo y escribiendo los kilos que dice el ticket.`
            : `No se cargó nada: ${r.reason}.`
      );
    } else if (r.candidates.length === 1 && r.charged.length === 0) {
      addScaleTicket(r.candidates[0]);
    } else {
      // Mismo total (y misma cantidad de artículos): NO se elige a ciegas. Y si hay uno igual ya cobrado,
      // el papel escaneado puede ser ese mismo (reescaneo): se pide confirmar aunque quede uno solo.
      setScaleTicketChoices({ amount, candidates: r.candidates, charged: r.charged });
      setMessage(
        r.charged.length > 0
          ? `Hay ${r.charged.length === 1 ? "otro ticket" : `${r.charged.length} tickets`} de ${formatMoney(amount)} igual${r.charged.length === 1 ? "" : "es"} ya cobrado${r.charged.length === 1 ? "" : "s"}. Confirmá con la hora y el N.º de operación impresos si el papel que tenés es uno sin cobrar.`
          : `Hoy hay ${r.candidates.length} tickets de ${formatMoney(amount)} sin cobrar en la balanza. Elegí cuál es mirando la hora y el N.º de operación impresos en el ticket.`
      );
    }
    // Todo lo que fue y vino por el cable le llega a soporte (sin pedirle nada al cliente).
    void submitScaleSupportReport({
      note: `Systel · Mostrador: detalle del ticket ${code} ($${amount}) · ${r.ok ? `OK: ${r.candidates.length} ticket(s) posible(s)` : `${r.stage}: ${r.reason}`}`,
      logText: JSON.stringify({ context: read.context, result: r.ok ? r.candidates.map((c) => ({ key: c.key, lines: c.ticket.lines, problem: c.problem })) : r }),
      connections: [{ displayName: "Systel (Mostrador)", driverId: "systel-cuora_max", status: "lectura", settings: {}, confirmedCapabilities: [], pairedAt: "", connectedNow: true, diagnosticRecord: { log: read.log.slice(-200), linkEvents: read.events.slice(-600) } } as never],
      branchId: null
    }).catch(() => {});
  }

  /** Carga los artículos de UN ticket de la balanza: cantidad e importe de la balanza, una línea por artículo. */
  function addScaleTicket(c: TicketCandidate) {
    setScaleTicketChoices(null);
    if (!c.lines) {
      setMessage(`No se cargó nada: ${c.problem}.`);
      return;
    }
    if (c.lines.some((l) => cart.some((x) => x.scaleTicket === l.lineKey))) {
      setMessage("Ese ticket de la balanza ya está cargado en esta venta.");
      return;
    }
    const lines = c.lines;
    setCart((current) => [
      ...current,
      ...lines.map((l, i) => ({
        key: `${l.product.id}|${c.key}|${i}`,
        kind: "product" as const,
        productId: l.product.id,
        name: l.product.name,
        unit: l.product.unit,
        quantity: l.quantity,
        unitPrice: l.amount / l.quantity,
        source: "scale" as const,
        scaleTickets: 1,
        scaleAmount: l.amount,
        scaleTicket: l.lineKey
      }))
    ]);
    const detail = lines.map((l) => `${l.product.name} ${l.product.unit === "kg" ? `${l.quantity.toLocaleString("es-AR", { minimumFractionDigits: 3 })} kg` : `${l.quantity} u.`} ${formatMoney(l.amount)}`).join(" + ");
    setMessage(`Ticket N.º ${Number(c.ticket.ticketId)} de la balanza (${c.ticket.firstTime}): ${detail}.`);
    searchInputRef.current?.focus();
  }

  /** Después de cobrar (o encolar) la venta: esos tickets de la balanza ya no se pueden volver a cargar. */
  function commitScaleTickets() {
    const keys = cart.flatMap((l) => (l.scaleTicket ? [l.scaleTicket] : []));
    if (keys.length) saveChargedSystelTickets([...loadChargedSystelTickets(), ...new Set(keys)]);
  }

  /** Empezar a detallar un TOTAL de balanza: los próximos productos que se elijan salen de ese total. */
  function startTicketDetail(key: string) {
    const left = detailRemaining(cart, key);
    if (left === null) return;
    setDetailing(key);
    setMessage(`Detallando el ticket: buscá cada producto del papel y escribí el importe impreso. Faltan ${formatMoney(left)}.`);
    searchInputRef.current?.focus();
  }

  function stopTicketDetail() {
    setDetailing(null);
    setMessage("Lo que no se detalló se cobra igual dentro del TOTAL, sin descontar stock.");
  }

  function detailProduct(product: Product) {
    if (!detailing) return;
    const left = detailRemaining(cart, detailing);
    if (left === null) {
      setDetailing(null);
      return;
    }
    const typed = window.prompt(`Importe de "${product.name}" impreso en el ticket de la balanza.\nFaltan ${formatMoney(left)}.`);
    setSearch("");
    setHighlightedIndex(-1);
    if (typed === null) return;
    const r = addDetailLine(cart, detailing, product, parseAmount(typed) || 0);
    if (!r.ok) {
      setMessage(`No se agregó: ${r.reason}.`);
      return;
    }
    setCart(r.cart);
    if (r.done) {
      const n = r.cart.filter((l) => l.detailOf === detailing).length;
      setDetailing(null);
      setMessage(`Ticket detallado: ${n} ${n === 1 ? "producto" : "productos"}. Descuentan stock al cobrar.`);
    } else {
      setMessage(`Agregado: ${product.name}, ${formatMoney(r.line.scaleAmount ?? 0)}. Faltan ${formatMoney(r.remaining)}.`);
    }
    searchInputRef.current?.focus();
  }

  function clearTicket() {
    setDetailing(null);
    scannedLabels.current = new Map();
    setScaleTicketChoices(null);
    papers.reset();
    localCart.clear();
    setShowDiscountForm(false);
    setPayments([{ accountId: "", amount: "", reference: "" }]);
    setCashTendered("");
    // Se vuelve a tapar solo después de cada venta -- que no quede
    // "revelado" toda la tarde después de un solo clic.
    setShowShiftTotals(false);
    setMessage("");
    searchInputRef.current?.focus();
  }

  /** Agrega una fila de pago y le pasa el foco a su selector de cuenta --
   * ver el useEffect de focusRowIndex más arriba. */
  function addPaymentRow() {
    setFocusRowIndex(payments.length);
    setPayments((current) => [...current, { accountId: "", amount: "", reference: "" }]);
  }

  function removePaymentRow(index: number) {
    setPayments((current) => (current.length > 1 ? current.filter((_, i) => i !== index) : current));
  }

  function updatePaymentRow(index: number, field: "accountId" | "amount" | "reference", value: string) {
    setPayments((current) => current.map((p, i) => {
      if (i !== index) return p;
      // Cambiar de cuenta borra el cupón que hubiera cargado -- si no, un
      // cupón de una tarjeta podría quedar pegado a otro medio de pago
      // elegido después sin que nadie lo note.
      return field === "accountId" ? { ...p, accountId: value, reference: "" } : { ...p, [field]: value };
    }));
    // Si ya estaba armado el cartel de "confirmá para cobrar", cualquier
    // cambio en el medio/monto lo desarma -- que muestre siempre el medio
    // que realmente está elegido AHORA, no uno viejo.
    setConfirmCharge(false);
  }

  /** Elige la cuenta de la fila 0 (pago único, no dividido) -- mismo efecto
   * que elegirla del <select>, para que F1/F2/etc. y el mouse terminen en
   * el mismo lugar: foco en "Recibiste" si es efectivo, si no en Cobrar. */
  function selectSinglePaymentAccount(account: TreasuryAccount) {
    updatePaymentRow(0, "accountId", account.id);
    requestAnimationFrame(() => {
      if (account.paymentMethod === "cash") cashTenderedRef.current?.focus();
      else chargeButtonRef.current?.focus();
    });
  }

  // Si el carrito cambia (se agrega/saca/edita algo) después de armar el
  // cartel de confirmación, lo desarma -- no tiene sentido confirmar un
  // total que ya no es el que se muestra.
  useEffect(() => {
    setConfirmCharge(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart]);

  // F1..F9 eligen el medio de pago único por orden (el mismo orden que ya
  // tiene la cuenta en Tesorería) sin soltar el teclado -- solo tiene
  // sentido en pago único (no dividido), con turno abierto y carrito con
  // algo cargado. Se frena el comportamiento normal de esas teclas en el
  // navegador (F1 ayuda, F5 recargar, etc.) mientras se usan acá, para no
  // perder el ticket por accidente.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (suspendShortcuts) return;
      if (e.key === "Escape" && confirmCharge) {
        e.preventDefault();
        setConfirmCharge(false);
        return;
      }
      // Supermercado: F12 cancela el ticket (con confirmación).
      if (supermarketKeys && e.key === "F12" && cart.length > 0 && !busy) {
        e.preventDefault();
        void userCancelTicket(true);
        return;
      }
      if (isSplit || busy || cart.length === 0 || !shift) return;
      const match = /^F([1-9])$/.exec(e.key);
      if (!match) return;
      const account = accounts[Number(match[1]) - 1];
      if (!account) return;
      e.preventDefault();
      selectSinglePaymentAccount(account);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSplit, busy, cart.length, shift, accounts, confirmCharge, supermarketKeys, suspendShortcuts]);

  /** Lista con la que se muestran los precios al buscar: la elegida o la zona del local. */
  const displayListId = priceListId ?? zoneListId;
  return { promo, promoTicketDiscount, totalBeforeLoyalty, couponDiscountValue, priceListId, setPriceListId: choosePriceList, applyPriceListToAll, setLinePriceList, mixedPrices, displayListId, search, setSearch, highlightedIndex, setHighlightedIndex, showProductTable, setShowProductTable, cart, setCart, itemDiscounts, setItemDiscounts, saleDiscount, setSaleDiscount, saleDiscountMode, setSaleDiscountMode, saleSurcharge, setSaleSurcharge, saleSurchargeMode, setSaleSurchargeMode, showDiscountForm, setShowDiscountForm, showManualForm, setShowManualForm, weighing, setWeighing, manualDesc, setManualDesc, manualPrice, setManualPrice, manualQty, setManualQty, manualUnit, setManualUnit, payments, setPayments, confirmCharge, setConfirmCharge, cashTendered, setCashTendered, focusRowIndex, setFocusRowIndex, searchInputRef, accountSelectRefs, amountInputRefs, cashTenderedRef, chargeButtonRef, grossTotal, itemDiscountTotal, saleSurchargeRaw, saleSurchargeValue, saleDiscountRaw, saleDiscountValue, total, hasAdjustment, isSplit, singleAccount, isSingleCash, tenderedValue, change, splitPaymentsTotal, splitRemaining, filteredProducts, CATEGORY_LESS_LABEL, productGroups, searchMatches, activeMatchIndex, quickAdd, addProductFromSearch, addManualItem, handleSearchKeyDown, removeFromCart, userRemoveLine, userCancelTicket, guardsQuantity, userLowerQuantity, updateCartQuantity, clearTicket, suspendCartDraft: localCart.suspend, resumeCartDraft: localCart.resume, detailing, startTicketDetail, stopTicketDetail, commitScaleTickets, papers, readingScaleTicket, scaleTicketChoices, setScaleTicketChoices, addScaleTicket, addPaymentRow, removePaymentRow, updatePaymentRow, selectSinglePaymentAccount };
}

export type SaleTicket = ReturnType<typeof useSaleTicket>;

const CHARGED_SYSTEL_TICKETS_KEY = "patagonia-systel-charged-tickets";

function loadChargedSystelTickets(): string[] {
  try {
    const raw = localStorage.getItem(CHARGED_SYSTEL_TICKETS_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

function saveChargedSystelTickets(keys: string[]): void {
  try {
    localStorage.setItem(CHARGED_SYSTEL_TICKETS_KEY, JSON.stringify(keys.slice(-1000)));
  } catch {
    // sin localStorage: el control queda solo dentro de la venta
  }
}

/** Productos con el precio de lista 1 de la balanza donde Patagonia no tiene precio (solo para leer etiquetas). */
function withScalePrices(products: Product[], perPlu: NonNullable<SystelLabelTemplates["perPlu"]>): Product[] {
  return products.map((p) => (p.priceRetail > 0 || !(perPlu[p.code]?.p1 ?? 0) ? p : { ...p, priceRetail: perPlu[p.code]!.p1! }));
}

/** ¿El producto de la etiqueta (según lo leído de la balanza) es el mismo de Patagonia? null si sí; si no, el motivo. */
function scaleProductMismatch(product: Product, plu: string, perPlu: NonNullable<SystelLabelTemplates["perPlu"]>): string | null {
  const e = perPlu[String(Number(plu))];
  if (!e || !e.name || !e.saleType) return `el producto ${plu} todavía no se leyó de la balanza (hacé el "Diagnóstico completo" en Stock → Balanza).`;
  if (!sameProductName(e.name, product.name)) return `en la balanza el producto ${plu} es "${e.name}" y en Patagonia es "${product.name}": son productos distintos.`;
  const weighed = e.saleType === "P" || e.saleType === "C";
  if (weighed !== (product.unit === "kg")) return `"${product.name}" se vende ${weighed ? "por peso" : "por unidad"} en la balanza y ${product.unit === "kg" ? "por kg" : "por unidad"} en Patagonia: hay que corregirlo en Stock.`;
  return null;
}
