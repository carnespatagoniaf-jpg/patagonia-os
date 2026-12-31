import { cachedScaleConfig, scaleConfigLoaded, scaleConfigOnError, SCALE_CONFIG_UNKNOWN_MESSAGE, type ScaleConfigState } from "./scale-config-cache";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePosSession, usePosSessionValue } from "./PosSessionProvider";
import { posScopeKey } from "./pos-session";
import { Settings } from "lucide-react";
import * as Sentry from "@sentry/react";
import type { TreasuryAccount, Product } from "@patagonia/domain";
import { demoProducts } from "../../lib/demo-data";
import { isSupabaseConfigured } from "../../lib/supabase";
import { useActiveBranch } from "../branches/BranchProvider";
import { useAuth } from "../auth/AuthProvider";
import { hasScaleFlag, SCALE_FLAG } from "../scales/scale-flags";
import { can, canCollectCustomerFromPos, canSellOnAccountFromPos, companySystem, deliveryEnabled, isSupermercado, planAllows } from "../auth/permissions";
import { barcodeMap, type ProductBarcode } from "../products/barcode-scan";
import { listBarcodes } from "../products/barcodes-service";
import { readRegisterNo, saveRegisterNo } from "./register-no";
import { listPromotions } from "../pricing/promotions-service";
import type { Promotion } from "../pricing/promo-engine";
import { ReturnPanel } from "./ReturnPanel";
import { OfflineCajaPanel } from "./OfflineCajaPanel";
import { LoyaltyCajaPanel, type LoyaltySelection } from "../loyalty/LoyaltyCajaPanel";
import { CouponCajaPanel } from "../pricing/CouponCajaPanel";
import { confirmCouponUse, releaseCouponUse, type ReservedCoupon } from "../pricing/coupons-service";
import { DEFAULT_LOYALTY, maxRedeem, pointsEarned, redeemValue, type LoyaltySettings } from "../loyalty/loyalty";
import { getLoyaltySettings, loyaltyApply } from "../loyalty/loyalty-service";
import { getScaleControl, type ScaleControlState } from "./scale-control-service";
import { listProductsForBranch } from "../inventory/inventory-service";
import { listProductCategories, type ProductCategory } from "../inventory/product-categories-service";
import { useTreasury } from "../shifts/useTreasury";
import { useSuppliers } from "../purchases/useSuppliers";
import { useEmployees } from "../employees/useEmployees";
import { valeReceiptDetail, type MerchandiseValeDone } from "./merchandise-vale";
import { deletePosShiftOutflow, getEmployeeDiscount, listPosShiftVales, type PosShiftVale } from "../employees/employees-service";
import { createPosSale, type CreatePosSaleInput } from "./sale-service";
import { createPosAccountSale, listPosAccountCustomers, listPosAccountSales, type PosAccountCustomer } from "./pos-account-sale-service";
import { PosAccountCollection } from "./PosAccountCollection";
import { listPosCustomerCollections, type PosCustomerCollection } from "./pos-account-collection-service";
import { accountItemsFromCart } from "./pos-account-sale-items";
import { repeatedPaperTime } from "../scales/sale/scale-sale-service";
import { authorizeInvoices, getFiscalSettings, getInvoice, invoicePrintFrom, requestInvoice, type FiscalSettings } from "../invoicing/invoicing-service";
import { emptyInvoiceDraft, invoiceDraftError, toOfflineInvoiceDraft, type InvoiceDraft } from "../invoicing/invoicing-view";
import { InvoiceRequestFields } from "../invoicing/InvoiceRequestFields";
import { subscribePendingSales, addPendingSale, getPendingSales, isRetryableError, removePendingSale, type PendingSale } from "./offline-queue";
import { closePosShift, deletePosShiftAdjustment, getConfirmedOpenPosShift, listPosCashiers, listPosShiftAdjustments, listPosShiftSupplierPayments, type PosShiftSupplierPayment, listPosShiftSales, openPosShift, voidPosSale, hasPosVoidPin, type CloseShiftResult, type PosCashier, type PosShift, type PosShiftAdjustment, type PosShiftSale, type SafeDepositResult } from "./pos-shift-service";
import { CashControlPanel } from "./CashControlPanel";
import { formatMoney } from "../shifts/format";
import { amountInputText, parseAmount } from "../../lib/money";
import { deliveryFeeLine, matchOrderItems, onlineDepositAccount, takeOrderToCharge, type OrderToCharge } from "../orders/order-to-charge";
import { deliverOrder } from "../orders/orders-service";
import { deliveryOrderCharged, loadDeliveryBoard } from "../orders/delivery-service";
import { cashOnStreet, cashOnStreetWarning, weightWarnings } from "../orders/delivery-logic";
import { notifyOrdersChanged } from "../orders/useOrdersToday";
import { buildTestTicket, getThermalPrintSettings, isThermalPrinterPaired, printBytes } from "./thermal-printer";
import { pingPrintAgent } from "./printer-agent";
import { DEFAULT_SCALE_CONFIG, getBranchScaleConfig, type ScaleConfig } from "./scale-config-service";
import { CloseSummaryView, MovementReceiptView, ReceiptView } from "./SaleReceipts";
import { useSupervisor } from "./useSupervisor";
import { usePointCharge } from "./usePointCharge";
import { chargeTerminalFor, pointReference } from "./point";
import { linkTerminalOrderSale, listPaymentTerminals, type PaymentTerminal, type PointOrder } from "./point-service";
import { discountNeedsPin, manualDiscountPct, NO_SUPERVISOR_RULES } from "./supervisor";
import { ShiftPanel } from "./ShiftPanel";
import { SaleConfigPanel } from "./SaleConfigPanel";
import { SaleTicketPanel } from "./SaleTicketPanel";
import { useSaleTicket } from "./useSaleTicket";
import { cartDraftKey } from "./cart-draft";
import { applySoldToStock, shouldReloadCatalog } from "./sale-stock";
import { emptyRemitoX, remitoRef, remitoXError, type RemitoXDraft } from "./remito-x";
import { RemitoXFields } from "./RemitoXFields";
import { issueRemitoX } from "./remito-x-service";
import { promoUsage } from "../pricing/promo-engine";
import { recordSalePromotions } from "../pricing/promotions-service";
import { gramsToKg, suspiciousKgLines, suspiciousKgQuestion } from "./kilos-check";
import { getMostradorPin } from "./company-settings-service";
import { PriceListToggle } from "../pricing/PriceListToggle";
import { getBranchZone, listPriceLists } from "../pricing/price-lists-service";
import { sellingLists } from "../pricing/price-lists";
import type { PriceList } from "../pricing/price-lists";
import { buildCloseTicket as buildCloseTicketBytes, buildMovementTicket as buildMovementTicketBytes, buildReceiptTicket as buildReceiptTicketBytes } from "./sale-tickets";
import { type ReceiptLine, type ReceiptState, type MovementReceiptState, STALE_SHIFT_HOURS, formatShiftStart, getAutoPrintEnabled, saveAutoPrintEnabled, loadStoredReceipt, saveStoredReceipt } from "./sale-model";

const LARGE_NUMBERS_KEY = "patagonia-mostrador-large-numbers";

function readLargeNumbers(): boolean {
  try { return localStorage.getItem(LARGE_NUMBERS_KEY) === "1"; } catch { return false; }
}

function saveLargeNumbers(enabled: boolean): void {
  try { localStorage.setItem(LARGE_NUMBERS_KEY, enabled ? "1" : "0"); } catch { /* La preferencia sigue activa hasta cerrar la pantalla. */ }
}

export function Sale() {
  const { branchId } = useActiveBranch();
  const { profile } = useAuth();
  return <SaleForBranch key={`${profile?.id}:${profile?.company_id}:${branchId}`} />;
}

function SaleForBranch() {
  const { branchId, branches } = useActiveBranch();
  const { profile } = useAuth();
  const { session: posSession, sync: syncSession, revision: sessionRevision } = usePosSession();
  const resourceKey = JSON.stringify([profile?.company_id, branchId]);
  const treasury = useTreasury();
  const { adjust } = treasury;
  const [allAccounts, setAllAccounts] = usePosSessionValue<TreasuryAccount[]>(`${resourceKey}:accounts`, treasury.accounts);
  useEffect(() => {
    if (!treasury.loading && !treasury.error) setAllAccounts(treasury.accounts);
  }, [treasury.accounts, treasury.loading, treasury.error]);
  // La caja fuerte (migración 117) no es un medio de cobro: recibe los
  // retiros desde "Guardar en caja fuerte".
  const accounts = useMemo(() => allAccounts.filter((a) => !a.isSafe), [allAccounts]);
  const [cashiers, setCashiers] = usePosSessionValue<PosCashier[]>(`${resourceKey}:cashiers`, []);
  const [openCashierId, setOpenCashierId] = useState("");
  const [openCashierPin, setOpenCashierPin] = useState("");
  // "Inicio de caja" sin cajeras con PIN: nombre de quien atiende, escrito a mano (migración 172).
  const [openCashierName, setOpenCashierName] = useState("");
  const { suppliers, create: createSupplier } = useSuppliers();
  const { employees } = useEmployees();
  // Descuento para empleados en los vales de mercadería (migración 215).
  const [employeeDiscount, setEmployeeDiscountState] = useState(0);
  useEffect(() => {
    if (!profile?.company_id || !isSupabaseConfigured) return;
    void getEmployeeDiscount(profile.company_id).then(setEmployeeDiscountState);
  }, [profile?.company_id]);
  // "treasury.manage" (dueño/admin) da acceso a la pantalla completa de
  // Tesorería; "pos.treasury" es más angosto y solo destraba estos botones
  // de Mostrador (caja/proveedor/vale) para un cajero, sin abrirle Tesorería
  // -- ver el comentario en permissions.ts.
  const canManageTreasury = can(profile, "treasury.manage") || can(profile, "pos.treasury");
  // A diferencia de canManageTreasury (que un cajero también tiene, vía
  // pos.treasury, para poder cargar caja/proveedor/vale), esto es a
  // propósito más angosto: cuánto se lleva vendido en el turno es
  // información que el dueño/admin puede querer no mostrarle a un cajero
  // en pantalla mientras atiende.
  const canSeeShiftTotals = can(profile, "treasury.manage");

  const [products, setProducts] = usePosSessionValue<Product[]>(`${resourceKey}:products`, isSupabaseConfigured ? [] : demoProducts);
  // Sistema Supermercado (migración 252): los códigos de barras de cada producto, guardados también para leerlos sin internet.
  const supermercado = isSupermercado(profile);
  const butcherDisplay = companySystem(profile) === "comercial" && !profile?.features?.includes("sin_carniceria");
  const [barcodeList, setBarcodeList] = usePosSessionValue<ProductBarcode[]>(`${resourceKey}:barcodeList`, []);
  useEffect(() => {
    if (!supermercado) return;
    listBarcodes().then(setBarcodeList).catch(() => undefined);
  }, [supermercado, branchId]);
  const barcodes = useMemo(() => (supermercado ? barcodeMap(barcodeList) : null), [supermercado, barcodeList]);
  // Clave del supervisor (Supermercado, fase 2, migración 261). Las reglas valen solo con el PIN para anular cargado
  // (es la misma clave): si el dueño la saca, la caja sigue como antes en vez de quedar trabada.
  const supervisor = useSupervisor(supermercado, resourceKey);
  // Promociones (migración 255): la caja las aplica sola; la lista queda guardada para usarla sin internet.
  const [promotions, setPromotions] = usePosSessionValue<Promotion[]>(`${resourceKey}:promotions`, []);
  useEffect(() => {
    if (!supermercado) return;
    listPromotions().then(setPromotions).catch(() => undefined);
  }, [supermercado, branchId]);
  // Varias cajas por sucursal (migración 253): el número de caja de esta PC, guardado en el navegador. Solo Supermercado.
  const [registerNo, setRegisterNoState] = useState<number>(() => (branchId ? readRegisterNo(branchId) : 1));
  useEffect(() => {
    if (branchId) setRegisterNoState(readRegisterNo(branchId));
  }, [branchId]);
  const shiftRegister = supermercado ? registerNo : null;
  /** Número de caja para el cobro integrado: sin Supermercado hay una sola caja por sucursal (la 1). */
  const chargeRegister = supermercado ? registerNo : 1;
  // Cobro integrado con Mercado Pago de ESTA caja (sucursal + número de caja): el posnet Point (Supermercado, 261) y
  // el QR con el importe en pantalla (286, todas las empresas).
  const [terminals, setTerminals] = usePosSessionValue<PaymentTerminal[]>(`${resourceKey}:terminals`, []);
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    listPaymentTerminals().then(setTerminals).catch(() => undefined);
  }, [branchId]);
  const myTerminal = useMemo(
    () => (supermercado ? terminals.find((t) => t.active && t.provider === "mp_point" && t.branchId === branchId && t.registerNo === registerNo) ?? null : null),
    [terminals, branchId, registerNo, supermercado]
  );
  /** QR de Mercado Pago (286): a pedido, con companies.features 'qr_mercado_pago' (primero Carnes Patagonia). */
  const qrEnabled = profile?.features?.includes("qr_mercado_pago") ?? false;
  const qrTerminals = useMemo(() => (qrEnabled ? terminals : terminals.filter((t) => t.provider !== "mp_qr")), [terminals, qrEnabled]);
  const myQr = useMemo(
    () => qrTerminals.find((t) => t.active && t.provider === "mp_qr" && t.branchId === branchId && t.registerNo === chargeRegister) ?? null,
    [qrTerminals, branchId, chargeRegister]
  );
  const point = usePointCharge();
  /** Cobro aprobado en el posnet cuya venta todavía no se guardó (si falla el guardado, reintentar no cobra de nuevo). */
  const pointPaidRef = useRef<{ fingerprint: string; order: PointOrder; amount: number } | null>(null);
  const stockById = useMemo(() => (supermercado ? new Map(products.map((p) => [p.id, p.stock])) : null), [supermercado, products]);
  const [showReturn, setShowReturn] = useState(false);
  // Puntos (etapa 7, migración 258): el cliente que se identificó en esta venta y cuántos canjea.
  const [loyaltySettings, setLoyaltySettings] = usePosSessionValue<LoyaltySettings>(`${resourceKey}:loyaltySettings`, DEFAULT_LOYALTY);
  useEffect(() => {
    if (!supermercado) return;
    getLoyaltySettings().then(setLoyaltySettings).catch(() => undefined);
  }, [supermercado]);
  const [loyalty, setLoyalty] = useState<LoyaltySelection | null>(null);
  const loyaltyOn = supermercado && loyaltySettings.active;
  const loyaltyDiscount = loyaltyOn && loyalty ? redeemValue(loyalty.redeem, loyaltySettings) : 0;
  // Cupón (migración 265): reservado en la base para este ticket; se confirma al cobrar y se libera si se saca.
  const [coupon, setCouponState] = useState<ReservedCoupon | null>(null);
  const couponRef = useRef<ReservedCoupon | null>(null);
  couponRef.current = coupon;
  function setCoupon(next: ReservedCoupon | null) {
    const prev = couponRef.current;
    if (prev && prev.useId !== next?.useId) void releaseCouponUse(prev.useId).catch(() => undefined);
    setCouponState(next);
  }
  const [categories, setCategories] = usePosSessionValue<ProductCategory[]>(`${resourceKey}:categories`, []);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const accountSaleEnabled = isSupabaseConfigured && canSellOnAccountFromPos(profile);
  const collectionEnabled = isSupabaseConfigured && canCollectCustomerFromPos(profile);
  const [collectionMode, setCollectionMode] = useState(false);
  const [accountMode, setAccountMode] = useState(false);
  const [accountCustomers, setAccountCustomers] = useState<PosAccountCustomer[]>([]);
  const [accountCustomerId, setAccountCustomerId] = useState("");
  const [accountSearch, setAccountSearch] = useState("");
  const [accountCustomersLoading, setAccountCustomersLoading] = useState(false);
  const [accountCustomersError, setAccountCustomersError] = useState(false);
  const accountSaleBusyRef = useRef(false);
  const accountSaleStorageKey = `pos-account-sale:${profile?.company_id ?? ""}:${profile?.id ?? ""}:${branchId ?? ""}`;
  const accountSaleKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);
  useEffect(() => {
    if (!accountMode || !accountSaleEnabled || !branchId) return;
    let active = true;
    setAccountCustomersLoading(true);
    setAccountCustomersError(false);
    void listPosAccountCustomers(branchId).then((rows) => { if (active) setAccountCustomers(rows); })
      .catch((err) => { if (active) { setAccountCustomersError(true); setMessage(err instanceof Error ? err.message : "No se pudieron cargar los clientes."); } })
      .finally(() => { if (active) setAccountCustomersLoading(false); });
    return () => { active = false; };
  }, [accountMode, accountSaleEnabled, branchId]);
  const accountCustomer = accountCustomers.find((c) => c.id === accountCustomerId) ?? null;
  const accountMatches = accountCustomers.filter((c) => {
    const q = accountSearch.trim().toLocaleLowerCase("es-AR");
    return c.branchId === branchId && (!q || [c.name, String(c.number ?? ""), c.phone ?? ""].some((value) => value.toLocaleLowerCase("es-AR").includes(q)));
  });

  const scope = { companyId: profile?.company_id ?? "", branchId: branchId ?? "", registerNo: shiftRegister ?? 1 };
  const scopeKey = posScopeKey(scope);
  const knownShift = posSession.shift(scope);
  const shift = knownShift ?? null;
  const setShift = (value: PosShift | null) => posSession.confirm(scope, value);
  const [shiftLoading, setShiftLoading] = useState(isSupabaseConfigured && knownShift === undefined);
  const [shiftSales, setShiftSales] = useState<PosShiftSale[]>([]);
  const [accountShiftSales, setAccountShiftSales] = useState({ count: 0, total: 0 });
  const [closedAccountSales, setClosedAccountSales] = useState({ count: 0, total: 0 });
  const [shiftCollections, setShiftCollections] = useState<PosCustomerCollection[]>([]);
  const [closedCollections, setClosedCollections] = useState<PosCustomerCollection[]>([]);
  const [showShiftMovements, setShowShiftMovements] = useState(false);
  // PIN para revelar "Ver movimientos" / "Ver movimientos de caja" -- ver
  // company-settings-service.ts. null = todavía no se cargó o no hay
  // ninguno configurado (en ese caso no se pide nada, como antes).
  const [mostradorPin, setMostradorPinValue] = usePosSessionValue<string | null>(`${resourceKey}:mostradorPin`, null);
  const [voidPinRequired, setVoidPinRequired] = usePosSessionValue(`${resourceKey}:voidPinRequired`, false);
  const [voidPinKnown, setVoidPinKnown] = usePosSessionValue(`${resourceKey}:voidPinKnown`, false);
  const supRules = voidPinRequired ? supervisor.rules : NO_SUPERVISOR_RULES;
  const strictBlindClose = supRules.strictBlindClose;
  const { authorize } = supervisor;
  const guardRemoval = useMemo(() => ({
    line: supRules.removeLine
      ? (name: string, amount: number) => authorize("quitar_producto", `Quitar ${name} (${formatMoney(amount)}) del ticket.`, { producto: name, importe: Math.round(amount * 100) / 100 })
      : undefined,
    ticket: supRules.cancelTicket
      ? (amount: number, lines: number) => authorize("cancelar_ticket", `Cancelar el ticket de ${formatMoney(amount)} (${lines} renglón${lines === 1 ? "" : "es"}).`, { importe: amount, renglones: lines })
      : undefined
  }), [supRules.removeLine, supRules.cancelTicket, authorize]);
  /** Descuento a mano que ya autorizó el supervisor en este ticket (si lo agrandan, la pide de nuevo). */
  const discountAuthRef = useRef(0);
  // Caja a ciegas estricta: el resultado del cierre se ve recién con la clave.
  const [closeRevealed, setCloseRevealed] = useState(false);
  const pendingClosePrintRef = useRef<Uint8Array | null>(null);
  const [pinUnlocked, setPinUnlocked] = useState(false);
  const [pinPromptFor, setPinPromptFor] = useState<null | "movements" | "caja">(null);
  // Arranca siempre oculto, incluso para quien SÍ puede verlo -- la idea no
  // es solo "que el cajero no tenga permiso", sino que el número de ventas
  // no quede pegado en la pantalla todo el tiempo, porque cualquiera que
  // pase por detrás del mostrador (dueño cobrando incluido) lo puede ver
  // de reojo. Hace falta un clic deliberado cada vez.
  const [showShiftTotals, setShowShiftTotals] = useState(false);
  const [openingCashInput, setOpeningCashInput] = useState("");
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  // Delivery: al ir a cerrar, avisa la plata que todavía está con el cadete (viajes sin rendir).
  const [streetWarning, setStreetWarning] = useState<string | null>(null);
  const withDelivery = deliveryEnabled(profile);
  useEffect(() => {
    setStreetWarning(null);
    if (!showCloseConfirm || !withDelivery || !branchId) return;
    let alive = true;
    loadDeliveryBoard(branchId)
      .then((board) => {
        if (alive) setStreetWarning(cashOnStreetWarning(cashOnStreet(board.trips, board.orders), formatMoney));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [showCloseConfirm, withDelivery, branchId]);
  const [closeSummary, setCloseSummary] = useState<CloseShiftResult | null>(null);
  // "Controlar la balanza al cerrar" (migración 164): de la empresa; el dueño lo cambia en "Control de caja".
  const [scaleCloseOverride, setScaleCloseOverride] = useState<boolean | null>(null);
  const scaleCloseControl = scaleCloseOverride ?? (profile?.features?.includes("control_balanza") ?? false);
  /** Cierre sin volver atrás (companies.features 'caja_primer_conteo', migración 281; por ahora solo Carnes Patagonia). */
  const firstCountLocked = profile?.features?.includes("caja_primer_conteo") ?? false;
  // Súper carnes luma (14/12/2026): en el cierre la transferencia viene llena con lo vendido por transferencia.
  const autoFillTransferClose = profile?.features?.includes("cierre_transferencia_sola") ?? false;
  const [closeDetail, setCloseDetail] = useState<PosShiftSale[]>([]);
  /** Foto de los "Movimiento de caja" (egresos a la caja fuerte, ingresos,
   * traspasos) del turno que se acaba de cerrar -- para que el dueño pueda
   * corroborar en el cierre, sin ir a buscarlo a otro lado, que lo que la
   * cajera tiró a la caja fuerte durante el día coincide con lo que
   * declaró (ver discusión: acá no hay una encargada que se lleve la
   * plata como en un supermercado, así que este es el único registro). */
  const [closeAdjustments, setCloseAdjustments] = useState<PosShiftAdjustment[]>([]);
  /** Mismo criterio que closeAdjustments pero para "Vale a empleado" -- el
   * detalle del turno cerrado no tenía ninguna sección de vales, así que
   * al imprimir el cierre esa plata quedaba invisible (bug real
   * reportado: "no se ve el detalle" de los vales en el papel). */
  const [closeVales, setCloseVales] = useState<PosShiftVale[]>([]);
  const [closeScaleControl, setCloseScaleControl] = useState<ScaleControlState | null>(null);
  const [closeSupplierPayments, setCloseSupplierPayments] = useState<PosShiftSupplierPayment[]>([]);
  /** Al cerrar, cada cuenta no efectivo (tarjeta/posnet, transferencias)
   * también se puede corroborar contra el resumen real (el ticket del
   * posnet, el resumen de transferencias del banco) -- solo en pantalla,
   * no se guarda en ningún lado, es nomás para que el dueño vea si algo
   * no cuadra antes de dar el turno por cerrado. */
  const [accountReconcileInput, setAccountReconcileInput] = useState<Record<string, string>>({});

  const [receipt, setReceipt] = usePosSessionValue<ReceiptState | null>("receipt", loadStoredReceipt());
  const [movementReceipt, setMovementReceipt] = useState<MovementReceiptState | null>(null);
  const movementReceiptRef = useRef<HTMLDivElement | null>(null);



  const [showCajaForm, setShowCajaForm] = useState(false);

  const [showMovementsList, setShowMovementsList] = useState(false);
  const [cajaAdjustments, setCajaAdjustments] = useState<PosShiftAdjustment[]>([]);
  const [posShiftVales, setPosShiftVales] = useState<PosShiftVale[]>([]);
  const [deletingMovementId, setDeletingMovementId] = useState<string | null>(null);

  const [showSupplierForm, setShowSupplierForm] = useState(false);

  const [showValeForm, setShowValeForm] = useState(false);

  // Factura electrónica (migración 113): solo si el negocio la tiene activa.
  const [fiscal, setFiscal] = useState<FiscalSettings | null>(null);
  const [invoiceDraft, setInvoiceDraft] = useState<InvoiceDraft>(emptyInvoiceDraft());
  // Remito X (Supermercado, piloto): detalle con el cliente en vez del ticket interno. Con factura, sale la factura.
  const [remitoX, setRemitoX] = useState<RemitoXDraft>(emptyRemitoX());
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    void getFiscalSettings().then(setFiscal);
  }, []);

  const [thermalPrintBusy, setThermalPrintBusy] = useState(false);
  const [thermalConnectBusy, setThermalConnectBusy] = useState(false);
  const [thermalPaired, setThermalPaired] = useState(false);
  const [showConfigPanel, setShowConfigPanel] = useState(false);
  const [autoPrintEnabled, setAutoPrintEnabled] = useState<boolean>(() => getAutoPrintEnabled());
  const [largeNumbers, setLargeNumbers] = useState(readLargeNumbers);
  const [pendingSales, setPendingSales] = useState<PendingSale[]>([]);
  const [syncingOffline, setSyncingOffline] = useState(false);

  /**
   * Clave de la venta que se está confirmando, atada a su contenido. Si el cobro falla y el cajero
   * vuelve a tocar "Cobrar" con la MISMA venta, se reusa la clave: si la primera vez el servidor sí
   * la había guardado (y se perdió la respuesta), devuelve esa misma venta y el stock no se descuenta
   * dos veces. Si la venta cambió, es otra clave.
   */
  const saleKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const [scaleConfig, setScaleConfig] = useState<ScaleConfig>(DEFAULT_SCALE_CONFIG);
  const [scaleConfigCalibrated, setScaleConfigCalibrated] = useState(false);
  // La base contestó si la sucursal tiene formato (no la copia de esta computadora): solo entonces "sin calibrar" es cierto.
  const [scaleConfigFromServer, setScaleConfigFromServer] = useState(false);


  // Listas de precios (Mayorista, migración 167): sin listas, Mostrador queda como siempre.
  const [priceLists, setPriceLists] = usePosSessionValue<PriceList[]>(`${resourceKey}:priceLists`, []);
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    listPriceLists().then((l) => setPriceLists(sellingLists(l).filter((x) => x.active))).catch(() => undefined);
  }, []);
  // Zona de precios del local (plan Empresa, migración 192): Mostrador cobra ese precio sin elegir nada.
  const [zoneListId, setZoneListId] = usePosSessionValue<string | null>(`${resourceKey}:zoneListId`, null);
  useEffect(() => {
    if (!isSupabaseConfigured || !branchId) return;
    let cancelled = false;
    void getBranchZone(branchId).then((z) => !cancelled && setZoneListId(z)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [branchId]);
  const [chargingOrder, setChargingOrder] = useState<OrderToCharge | null>(null);
  const localCartKey = shift && companySystem(profile) === "comercial" && !profile?.features?.includes("sin_carniceria")
    ? isSupabaseConfigured
      ? profile?.id && profile.company_id && branchId
        ? cartDraftKey(profile.company_id, profile.id, branchId, chargeRegister, shift.id) : null
      : cartDraftKey("demo", profile?.id ?? "demo", branchId ?? "demo", chargeRegister, shift.openedAt)
    : null;
  const ticket = useSaleTicket({ cartDraftKey: localCartKey, excludeCartDraft: Boolean(chargingOrder), products, barcodes, supermarketKeys: supermercado, suspendShortcuts: collectionMode, promotions: supermercado ? promotions : null, promoBranchId: branchId ?? null, loyaltyDiscount, categories, scaleConfig, scaleConfigCalibrated: scaleConfigCalibrated || !scaleConfigFromServer, onScaleConfigDetected: (config) => {
    setScaleConfig(config);
    setScaleConfigCalibrated(true);
    if (branchId) scaleConfigLoaded(branchId, config);
  }, accounts, shift, busy, setMessage, setShowShiftTotals, systelTicketPilot: hasScaleFlag(SCALE_FLAG.systelPilot, profile?.features), scaleBranchId: branchId ?? null, zoneListId, boxLabels: Boolean(profile?.features?.includes("etiquetas_caja")), freezer: Boolean(profile?.features?.includes("freezer")), guardRemoval, coupon: supermercado ? coupon : null });

  useEffect(() => {
    if (ticket.cart.length > 0) setCollectionMode(false);
  }, [ticket.cart.length]);

  // Pedido que se cobra (Pedidos → "Cobrar en Mostrador", migración 196): se cargan sus productos una sola vez, con la
  // lista de productos ya cargada, y al cobrar queda entregado.
  useEffect(() => {
    if (products.length === 0 || !branchId) return;
    const order = takeOrderToCharge(branchId);
    if (!order) return;
    const { found, missing } = matchOrderItems(order, products);
    ticket.clearTicket();
    for (const { product, quantity } of found) ticket.quickAdd(product, quantity);
    // Delivery: el costo del envío entra solo como renglón "Envío" (antes había que acordarse de sumarlo a mano).
    const feeLine = deliveryFeeLine(order);
    if (feeLine) ticket.setCart((current) => [...current, feeLine]);
    // La seña es solo un dato del pedido (187): esa plata todavía no entró al sistema, así que se cobra el total y el
    // aviso de arriba pide dividir el pago (seña por donde llegó + el resto). Descontarla la perdería de Tesorería.
    setChargingOrder(order);
    setMessage(missing.length > 0 ? `Del pedido no se encontró: ${missing.join(", ")}. Agregalo a mano si corresponde.` : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo cuando llegan los productos de la sucursal
  }, [products.length > 0, branchId]);
  // Ticket vacío (cobrado o cancelado): la próxima venta arranca sin descuento autorizado.
  useEffect(() => {
    if (ticket.cart.length === 0) discountAuthRef.current = 0;
    // Ticket vacío sin cobrar (cancelado): el cupón vuelve a quedar libre. Al cobrar se saca antes de vaciar el ticket.
    if (ticket.cart.length === 0 && couponRef.current) setCoupon(null);
  }, [ticket.cart.length]);
  // Si se vacía el ticket a mano, ya no es el pedido.
  useEffect(() => {
    if (chargingOrder && ticket.cart.length === 0 && !busy) setChargingOrder(null);
  }, [ticket.cart.length, chargingOrder, busy]);
  // Pedido pagado online (tienda, 269): esa plata ya entró por Mercado Pago. Se deja cargada como primer medio (con el
  // número de pedido como comprobante) y el cajero cobra solo el resto. Una vez por pedido; si no hay cuenta de
  // Mercado Pago, queda el aviso para que la elija él.
  const onlinePrefilledRef = useRef<string | null>(null);
  const onlineAccount = useMemo(() => onlineDepositAccount(accounts), [accounts]);
  useEffect(() => {
    if (!chargingOrder?.paidOnline || chargingOrder.deposit <= 0 || !onlineAccount) return;
    if (onlinePrefilledRef.current === chargingOrder.orderId) return;
    onlinePrefilledRef.current = chargingOrder.orderId;
    ticket.setPayments([
      { accountId: onlineAccount.id, amount: amountInputText(chargingOrder.deposit), reference: `Pedido online ${chargingOrder.code ?? ""}`.trim() },
      { accountId: "", amount: "", reference: "" }
    ]);
    ticket.setFocusRowIndex(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo cuando llega el pedido o la cuenta
  }, [chargingOrder, onlineAccount]);
  // Delivery (278): el peso real se pasa o le falta más de un 10 % contra lo pedido.
  const orderWeightWarnings = useMemo(
    () =>
      chargingOrder
        ? weightWarnings(
            chargingOrder.items,
            ticket.cart.filter((l) => l.productId).map((l) => ({ productId: l.productId as string, quantity: l.quantity, unit: l.unit }))
          )
        : [],
    [chargingOrder, ticket.cart]
  );
  const {
    cart,
    itemDiscounts,
    saleDiscount,
    saleSurcharge,
    payments,
    confirmCharge,
    setConfirmCharge,
    saleSurchargeValue,
    saleDiscountValue,
    total,
    isSplit,
    singleAccount,
    isSingleCash,
    tenderedValue,
    change,
    splitRemaining,
    clearTicket
  } = ticket;

  // Si el ticket bajó, el canje no puede quedar más grande que lo que se cobra.
  useEffect(() => {
    if (!loyalty || loyalty.redeem === 0) return;
    const max = maxRedeem(loyalty.balance, ticket.totalBeforeLoyalty, loyaltySettings);
    if (loyalty.redeem > max) setLoyalty({ ...loyalty, redeem: max });
  }, [loyalty, ticket.totalBeforeLoyalty, loyaltySettings]);

  const activeShiftSales = shiftSales.filter((s) => !s.voidedAt);
  const shiftTotal = activeShiftSales.reduce((sum, s) => sum + s.total, 0);

  // Última vez que se bajó el catálogo entero (con catálogo grande no se baja después de cada venta: shouldReloadCatalog).
  const catalogLoadedAtRef = useRef(0);

  async function reloadProducts() {
    if (!isSupabaseConfigured || !branchId) return;
    setLoading(true);
    try {
      setProducts(await listProductsForBranch(branchId));
      catalogLoadedAtRef.current = Date.now();
    } catch {
      setMessage("No se pudo actualizar el catálogo. Si todavía no tenés productos cargados en esta sesión, conectate para obtener una copia local propia.");
    } finally {
      setLoading(false);
    }
  }

  async function reloadShift() {
    if (!isSupabaseConfigured || !branchId) {
      setShiftLoading(false);
      return;
    }
    setShiftLoading(knownShift === undefined);
    try {
      await posSession.verify(scope, () => getConfirmedOpenPosShift(branchId, scope.registerNo));
      const open = posSession.shift(scope);
      // El turno se muestra aunque después falle traer sus ventas (nunca "Abrir turno" con uno abierto).
      if (open) {
        const [sales, adjustments, vales, accountSales, collections] = await Promise.all([listPosShiftSales(open.id), listPosShiftAdjustments(open.id), listPosShiftVales(open.id), accountSaleEnabled ? listPosAccountSales(open.id) : Promise.resolve({ count: 0, total: 0 }), collectionEnabled ? listPosCustomerCollections(open.id) : Promise.resolve([])]);
        setShiftSales(sales);
        setAccountShiftSales(accountSales);
        setShiftCollections(collections);
        setCajaAdjustments(adjustments);
        setPosShiftVales(vales);
      } else {
        setShiftSales([]);
        setAccountShiftSales({ count: 0, total: 0 });
        setShiftCollections([]);
        setCajaAdjustments([]);
        setPosShiftVales([]);
      }
    } catch {
      // El turno confirmado sigue disponible; undefined indica que nunca se pudo verificar.
    } finally {
      setShiftLoading(false);
    }
  }

  /**
   * Después de cobrar: el stock ya se descontó en pantalla (applySoldToStock)
   * y el botón ya quedó libre, así que esto corre de fondo, todo en paralelo
   * y sin mostrar "cargando". Si mientras tanto empezó otro cobro, el
   * resultado se descarta (traería datos de antes de esa venta); la recarga
   * de esa otra venta lo pone al día.
   */
  const refreshSeqRef = useRef(0);
  async function refreshAfterSale(shiftId: string) {
    if (!branchId) return;
    const seq = ++refreshSeqRef.current;
    const span = Sentry.startInactiveSpan({ name: "Mostrador: recarga después de cobrar", op: "mostrador.recarga", forceTransaction: true });
    try {
      const reloadCatalog = shouldReloadCatalog(products.length, catalogLoadedAtRef.current, Date.now());
      const [freshProducts, open, sales, adjustments, vales] = await Promise.all([
        reloadCatalog ? listProductsForBranch(branchId) : Promise.resolve(null),
        posSession.verify(scope, () => getConfirmedOpenPosShift(branchId, scope.registerNo)).then(() => posSession.shift(scope)),
        listPosShiftSales(shiftId),
        listPosShiftAdjustments(shiftId),
        listPosShiftVales(shiftId)
      ]);
      if (seq !== refreshSeqRef.current) return;
      if (freshProducts) {
        setProducts(freshProducts);
        catalogLoadedAtRef.current = Date.now();
      }
      if (open?.id !== shiftId) {
        // El turno se cerró o cambió desde otra caja: recarga completa.
        await reloadShift();
        return;
      }
      setShiftSales(sales);
      setCajaAdjustments(adjustments);
      setPosShiftVales(vales);
    } catch {
      // no crítico -- la venta y el ticket ya están hechos; se refresca en la próxima venta.
    } finally {
      span.end();
    }
  }

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    void listProductCategories().then(setCategories).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !branchId) return;
    // Nunca el formato de fábrica a ciegas: mientras carga, el último de esta computadora; si falla y no hay, no se
    // leen etiquetas y se avisa (auditoría 28/10: con el de fábrica una etiqueta 1-6-5 se leía como otro producto).
    const apply = (s: ScaleConfigState) => {
      setScaleConfig(s.config);
      setScaleConfigCalibrated(s.calibrated);
    };
    setScaleConfigFromServer(false);
    const cached = cachedScaleConfig(branchId);
    if (cached) apply(cached);
    void getBranchScaleConfig(branchId)
      .then((config) => {
        apply(scaleConfigLoaded(branchId, config));
        setScaleConfigFromServer(true);
      })
      .catch(() => {
        const s = scaleConfigOnError(branchId);
        apply(s);
        if (s.unknown) setMessage(SCALE_CONFIG_UNKNOWN_MESSAGE);
      });
  }, [branchId]);

  useEffect(() => {
    void reloadProducts();
    void reloadShift();
    setCloseSummary(null);
    setCloseScaleControl(null);
    setCloseDetail([]);
    setCloseAdjustments([]);
    setCloseVales([]);
    setCloseSupplierPayments([]);
    setAccountReconcileInput({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId]);

  // Supermercado: al cambiar el número de caja de esta PC se muestra el turno de esa caja.
  const firstRegister = useRef(true);
  useEffect(() => {
    if (firstRegister.current) {
      firstRegister.current = false;
      return;
    }
    void reloadShift();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  useEffect(() => {
    void getMostradorPin().then(setMostradorPinValue).catch(() => undefined);
    void hasPosVoidPin().then((has) => { setVoidPinRequired(has); setVoidPinKnown(true); }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !branchId) return;
    setOpenCashierId("");
    setOpenCashierPin("");
    void listPosCashiers(branchId).then(setCashiers).catch(() => undefined);
  }, [branchId]);


  useEffect(() => {
    saveStoredReceipt(receipt);
  }, [receipt]);

  useEffect(() => {
    if (movementReceipt) movementReceiptRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [movementReceipt]);

  /** Descarta a mano una venta que el servidor rechaza por un motivo real
   * (producto borrado, cuenta de cobro desactivada...), para que no trabe
   * el cierre del turno para siempre. Queda avisado en Sentry. */
  async function discardPendingSale(sale: PendingSale) {
    const when = new Date(sale.createdAt).toLocaleString("es-AR", { hourCycle: "h23" });
    const amount = sale.total != null ? ` de $${sale.total.toLocaleString("es-AR")}` : "";
    if (!window.confirm(`¿Descartar la venta${amount} de las ${when}?\n\nNo va a quedar registrada en el sistema. Si la cobraste, cargala de nuevo a mano para que el stock y la caja den bien.`)) return;
    Sentry.captureMessage("Venta offline descartada a mano", { level: "warning", extra: { sale } });
    try { await removePendingSale(sale.localId); }
    catch { setMessage("No se pudo descartar la venta de este equipo."); }
  }

  /** Reintenta mandar al servidor las ventas que quedaron guardadas
   * localmente por falta de conexión. Se corta apenas vuelve a fallar por
   * red (quedan las demás para el próximo intento); si el servidor
   * rechaza una por un motivo real (no de red) se marca como error y se
   * sigue con el resto, para que una venta rara no trabe a las demás. */
  async function syncPendingSales(manual = false) {
    setSyncingOffline(true);
    try { await syncSession(manual); }
    finally { setSyncingOffline(false); }
  }

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void getPendingSales().then(sales => {
        if (current === revision) setPendingSales(sales);
      }).catch(() => {
        if (current === revision) setMessage("No se pudo leer la cola de ventas de este equipo.");
      });
    };
    const unsubscribe = subscribePendingSales(refresh);
    refresh();
    return () => { revision++; unsubscribe(); };
  }, []);

  useEffect(() => {
    const notice = posSession.read("notice", "");
    if (notice) {
      setMessage(notice);
      posSession.write("notice", "");
    }
  }, [sessionRevision]);

  useEffect(() => {
    // navigator.usb.getDevices() no pide permiso -- solo informa si YA hay
    // una impresora emparejada de una sesión anterior (igual que la
    // balanza), así que se puede chequear solo al entrar a la página.
    void isThermalPrinterPaired().then(setThermalPaired);
  }, []);

  async function reloadShiftMovements() {
    if (!shift || !isSupabaseConfigured) return;
    try {
      const [adjustments, vales] = await Promise.all([listPosShiftAdjustments(shift.id), listPosShiftVales(shift.id)]);
      setCajaAdjustments(adjustments);
      setPosShiftVales(vales);
    } catch {
      // La lista de movimientos es informativa -- si falla no bloquea nada.
    }
  }

  /** Comprobante de un movimiento (caja, pago a proveedor, vale): saca el ticket
   * de venta viejo de pantalla para que no compita al imprimir, muestra este y,
   * si corresponde, lo imprime solo. */
  /** Vale de mercadería (migración 215): el ticket no se cobra, se lo lleva un empleado. Papelito para que firme. */
  async function giveMerchandiseVale(done: MerchandiseValeDone) {
    clearTicket();
    setMessage(`Vale de mercadería de ${done.employeeName} por ${formatMoney(done.amount)}: bajó el stock y se le descuenta del sueldo. No salió plata de la caja.`);
    await publishMovementReceipt({
      title: "VALE DE MERCADERÍA",
      date: new Date().toISOString(),
      amount: done.amount,
      accountName: "Se descuenta del sueldo",
      detail: valeReceiptDetail(done.cart, done.discountPct),
      counterpartLabel: "Empleado",
      counterpartName: done.employeeName
    });
    if (shift) void refreshAfterSale(shift.id);
  }

  async function publishMovementReceipt(data: MovementReceiptState) {
    setReceipt(null);
    setMovementReceipt(data);
    await autoPrintMovementReceipt(data);
  }

  /** Papelito del retiro de dinero: se imprime SIEMPRE (aunque "Imprimir
   * automáticamente" esté apagado), porque va junto con la plata y es lo que
   * el dueño compara al contar los retiros. */
  async function publishSafeDeposit(deposit: SafeDepositResult) {
    const data: MovementReceiptState = {
      title: `RETIRO DE DINERO N.º ${deposit.number}`,
      date: deposit.createdAt,
      amount: deposit.amount,
      accountName: deposit.safeAccountName ? `${deposit.fromAccountName} -> ${deposit.safeAccountName}` : deposit.fromAccountName,
      detail: "Guardar este papel junto con la plata retirada.",
      counterpartLabel: "Cajera",
      // Quien atiende el turno (cajero con PIN o el nombre del inicio de caja), no quien está logueado en la PC.
      counterpartName: deposit.employeeName ?? shift?.cashierName ?? profile?.full_name ?? "-"
    };
    setReceipt(null);
    setMovementReceipt(data);
    setMessage(`Retiro N.º ${deposit.number} anotado: ${formatMoney(deposit.amount)}. Guardá el papelito con la plata.`);
    await autoPrintMovementReceipt(data, true);
  }

  function handlePinSuccess() {
    setPinUnlocked(true);
    if (pinPromptFor === "movements") setShowShiftMovements(true);
    else if (pinPromptFor === "caja") setShowMovementsList(true);
    setPinPromptFor(null);
  }

  /** "Ver movimientos" y "Ver movimientos de caja" -- si hay un PIN
   * configurado y todavía no se destrabó en esta sesión, pide el PIN antes
   * de mostrar. Ocultar (el toggle inverso) nunca pide nada. */
  function requestReveal(kind: "movements" | "caja") {
    const isShown = kind === "movements" ? showShiftMovements : showMovementsList;
    const reveal = kind === "movements" ? () => setShowShiftMovements(true) : () => setShowMovementsList(true);
    if (isShown) {
      if (kind === "movements") setShowShiftMovements(false);
      else setShowMovementsList(false);
      return;
    }
    if (mostradorPin && !pinUnlocked) {
      setPinPromptFor(kind);
      return;
    }
    reveal();
  }

  /** Devuelve el error para mostrar al lado del botón, o null si se borró. */
  async function handleDeleteAdjustment(id: string, authPin: string | null): Promise<string | null> {
    setDeletingMovementId(id);
    try {
      await deletePosShiftAdjustment(id, authPin);
      await reloadShiftMovements();
      setMessage("Movimiento borrado.");
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "No se pudo borrar el movimiento.";
    } finally {
      setDeletingMovementId(null);
    }
  }

  async function handleDeleteVale(id: string, authPin: string | null): Promise<string | null> {
    setDeletingMovementId(id);
    try {
      await deletePosShiftOutflow(id, authPin);
      await reloadShiftMovements();
      setMessage("Vale borrado.");
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "No se pudo borrar el vale.";
    } finally {
      setDeletingMovementId(null);
    }
  }

  // Con un turno abierto no queda en pantalla el resumen del cierre anterior. REAL Granja vital 14/12/2026: el cierre
  // vacío del sábado seguía abajo ("Caja cerrada · No hubo ventas") con el turno del lunes abierto y 29 ventas.
  useEffect(() => {
    if (!shift) return;
    setCloseSummary(null);
    setCloseScaleControl(null);
    setCloseDetail([]);
    setCloseAdjustments([]);
    setCloseVales([]);
    setCloseSupplierPayments([]);
  }, [shift?.id]);

  async function handleOpenShift() {
    setMessage("");
    const openingCash = parseAmount(openingCashInput || "0") || 0;
    if (!isSupabaseConfigured) {
      setShift({ id: "demo-shift", openedAt: new Date().toISOString(), openingCash, cashierName: openCashierName.trim() || null });
      setShiftSales([]);
      setAccountShiftSales({ count: 0, total: 0 });
      setOpeningCashInput("");
      return;
    }
    if (!branchId) return;
    const cashier = cashiers.find((c) => c.employeeId === openCashierId) ?? null;
    if (cashiers.length > 0 && (!cashier || !openCashierPin.trim())) {
      setMessage("Elegí quién atiende la caja y poné su PIN.");
      return;
    }
    setBusy(true);
    try {
      setShift(await openPosShift(
        branchId,
        openingCash,
        cashier ? { employeeId: cashier.employeeId, pin: openCashierPin.trim(), fullName: cashier.fullName } : null,
        cashier ? null : openCashierName,
        shiftRegister
      ));
      setShiftSales([]);
      setOpeningCashInput("");
      setOpenCashierPin("");
      setOpenCashierName("");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo abrir el turno.");
    } finally {
      setBusy(false);
    }
  }

  // Pedido cobrado: si es para retirar queda entregado (196); si es un envío (Delivery, 278) queda listo para salir y
  // se guarda cuánto cobra el cadete en la puerta (total pesado − lo que ya pagó).
  async function afterOrderCharged(order: OrderToCharge, saleId: string | null, saleTotal: number) {
    try {
      if (order.delivery) {
        const r = await deliveryOrderCharged(order.orderId, saleId, saleTotal);
        setMessage(
          r.inFavor > 0
            ? `El pedido de ${order.customerName} quedó listo para salir. Pesó menos de lo que pagó: le quedan ${formatMoney(r.inFavor)} a favor.`
            : `El pedido de ${order.customerName} quedó listo para salir.${r.collect > 0 ? ` El cadete cobra ${formatMoney(r.collect)} en la puerta.` : " No hay que cobrarle nada en la puerta."}`
        );
      } else {
        await deliverOrder(order.orderId, saleId);
      }
      notifyOrdersChanged();
    } catch {
      setMessage(
        order.delivery
          ? `La venta se cobró, pero el pedido de ${order.customerName} no pasó a "Listos para salir": hacelo desde Pedidos → Delivery.`
          : `La venta se cobró, pero el pedido de ${order.customerName} no se pudo marcar entregado: marcalo en Pedidos.`
      );
    }
  }

  async function checkout() {
    if (collectionMode) return;
    if (cart.length === 0 || !shift) return;
    if (accountMode) {
      await checkoutAccountSale();
      return;
    }
    const orderBeingCharged = chargingOrder;
    // Etiquetas de una Systel sin su TOTAL: todavía no se sabe qué precio cobró la balanza.
    if (cart.some((l) => l.scalePending)) {
      setMessage("Falta escanear el código del TOTAL del ticket de la balanza: confirma el importe de cada artículo.");
      return;
    }

    // Kilos absurdos (gramos escritos como kilos): se pregunta antes de cobrar. REAL El corte argentino 24/11/2026.
    const bigKg = suspiciousKgLines(cart);
    if (bigKg.length > 0 && !confirmCharge) {
      if (window.confirm(suspiciousKgQuestion(bigKg))) {
        ticket.setCart((c) => gramsToKg(c, bigKg.map((l) => l.key)));
        setMessage(`Listo, pasé a kilos: ${bigKg.map((l) => `${l.name} ${l.asGrams.toLocaleString("es-AR", { maximumFractionDigits: 3 })} kg`).join(", ")}. Revisá el total y cobrá.`);
        return;
      }
      if (!window.confirm(`¿Seguro que vendés ${bigKg.map((l) => `${l.quantity.toLocaleString("es-AR")} kg de ${l.name}`).join(" y ")}? Total ${formatMoney(total)}.`)) return;
    }

    // Factura pedida: se valida antes de cobrar (CUIT para la A, etc.), así nunca
    // queda una venta cobrada con una factura imposible de pedir.
    const wantsInvoice = Boolean(fiscal?.enabled && invoiceDraft.wanted);
    if (wantsInvoice && fiscal) {
      const invoiceError = invoiceDraftError(fiscal.taxCondition, invoiceDraft, total);
      if (invoiceError) {
        setMessage(invoiceError);
        return;
      }
    }
    const wantsRemito = supermercado && remitoX.wanted && !wantsInvoice;
    if (wantsRemito) {
      const remitoError = remitoXError(remitoX);
      if (remitoError) {
        setMessage(remitoError);
        return;
      }
    }
    const remitoSnapshot = remitoX;
    // Promociones de este ticket (260): se guardan con la venta ya cobrada.
    const promoSnapshot = ticket.promo;

    if (!isSplit) {
      if (!payments[0]?.accountId) {
        setMessage("Elegí de qué cuenta cobrás.");
        return;
      }
      if (isSingleCash && (tenderedValue === null || !Number.isFinite(tenderedValue) || tenderedValue < total)) {
        setMessage("Ingresá cuánto te dio el cliente (tiene que alcanzar para el total).");
        return;
      }
      if (!isSingleCash && !payments[0].reference.trim() && !chargeTerminalFor(qrTerminals, branchId, chargeRegister, payments[0].accountId, supermercado)) {
        setMessage("Cargá el cupón o número de operación de este pago.");
        return;
      }
    } else {
      if (payments.some((p) => !p.accountId)) {
        setMessage("Elegí la cuenta en cada medio de pago.");
        return;
      }
      if (payments.some((p) => accounts.find((a) => a.id === p.accountId)?.paymentMethod !== "cash" && !p.reference.trim())) {
        setMessage("Cargá el cupón o número de operación en cada pago que no sea efectivo.");
        return;
      }
      if (Math.abs(splitRemaining) > 0.5) {
        setMessage(`Los medios de pago no suman el total — falta ${formatMoney(splitRemaining)}.`);
        return;
      }
    }

    // Descuento a mano grande (Supermercado, 261): pide la clave del supervisor antes de cobrar.
    const manualDiscount = cart.reduce((sum, l) => sum + (parseAmount(itemDiscounts[l.key] || "0") || 0), 0) + saleDiscountValue;
    if (discountNeedsPin(supRules, ticket.grossTotal, manualDiscount, discountAuthRef.current)) {
      const pct = Math.round(manualDiscountPct(ticket.grossTotal, manualDiscount) * 10) / 10;
      const ok = await authorize("descuento", `Descuento a mano de ${formatMoney(manualDiscount)} (${pct.toLocaleString("es-AR")}% del ticket de ${formatMoney(ticket.grossTotal)}).`, { descuento: manualDiscount, porcentaje: pct, subtotal: ticket.grossTotal });
      if (!ok) {
        setMessage("Sin la clave del supervisor no se cobra con ese descuento: bajalo o sacalo.");
        return;
      }
      discountAuthRef.current = manualDiscount;
    }

    // El medio de pago ya es válido -- pero todavía no se cobra. Primer
    // Enter/clic solo arma el cartel de confirmación (ver el botón más
    // abajo); recién el segundo, con el cartel ya armado, cobra de
    // verdad. Pensado para el miedo real de cobrar con el medio
    // equivocado (ej. tocar Efectivo siendo Mercado Pago).
    if (!confirmCharge) {
      setMessage("");
      setConfirmCharge(true);
      return;
    }
    setConfirmCharge(false);

    // Cobro integrado (posnet o QR): con la cuenta del posnet o del QR de esta caja, primero se cobra en Mercado Pago y
    // recién aprobado se guarda la venta. Si el guardado falla, el cobro aprobado queda para el reintento con el mismo
    // ticket. Si el QR no anda y el cliente pagó con el QR del mostrador, la cajera lo confirma ("manual").
    let pointOrder: PointOrder | null = null;
    let manualQrReference: string | null = null;
    const chargeTerminal = isSupabaseConfigured && !isSplit ? chargeTerminalFor(qrTerminals, branchId, chargeRegister, payments[0]?.accountId, supermercado) : null;
    if (chargeTerminal) {
      const isQr = chargeTerminal.provider === "mp_qr";
      const fingerprint = JSON.stringify([shift.id, total, cart.map((l) => [l.key, l.quantity])]);
      if (pointPaidRef.current?.fingerprint === fingerprint) {
        pointOrder = pointPaidRef.current.order;
      } else {
        if (pointPaidRef.current && !window.confirm(`Ya se cobró ${formatMoney(pointPaidRef.current.amount)} con Mercado Pago para un ticket que no se guardó y el ticket cambió. ¿Cobrar de NUEVO? (El anterior se devuelve desde Mercado Pago.)`)) return;
        // No restaurar como impago un carrito con un cobro externo en curso.
        ticket.suspendCartDraft();
        setBusy(true);
        setMessage("");
        const result = await point.run(chargeTerminal, total, crypto.randomUUID(), `Venta caja ${registerNo}`);
        setBusy(false);
        if (result === "manual") {
          manualQrReference = "QR del mostrador (confirmado por la cajera)";
        } else if (!result) {
          ticket.resumeCartDraft();
          setMessage(isQr ? "No se cobró con el QR: el ticket sigue abierto." : "No se cobró con el posnet: el ticket sigue abierto.");
          return;
        } else {
          pointOrder = result;
          pointPaidRef.current = { fingerprint, order: pointOrder, amount: total };
        }
      }
    }

    ticket.suspendCartDraft();
    let saleWriteStarted = false;
    let saleSaved = false;
    let saleWriteUncertain = false;
    setBusy(true);
    setMessage("");
    // Una recarga de fondo de la venta anterior traería datos de antes de esta: se descarta.
    refreshSeqRef.current++;
    // Lo que espera la cajera: de "Cobrar" a poder empezar la próxima venta (se ve en Sentry → Performance).
    const chargeSpan = Sentry.startInactiveSpan({ name: "Mostrador: cobrar", op: "mostrador.cobro", forceTransaction: true });
    try {
      const itemDiscountsSnapshot: Record<string, number> = {};
      // Descuento a mano + el de la promoción del renglón (migración 255): viajan juntos como descuento del renglón.
      cart.forEach((l) => { itemDiscountsSnapshot[l.key] = (parseAmount(itemDiscounts[l.key] || "0") || 0) + (ticket.promo.lines[l.key]?.amount ?? 0); });

      const receiptLines: ReceiptLine[] = cart.map((l) => ({
        name: l.name, unit: l.unit, quantity: l.quantity, unitPrice: l.unitPrice, discountAmount: itemDiscountsSnapshot[l.key]
      }));
      const paymentSummary = isSplit
        ? payments.map((p) => accounts.find((a) => a.id === p.accountId)?.name ?? "-").join(" + ")
        : singleAccount?.name ?? "-";

      if (!isSupabaseConfigured) {
        const demoReceipt: ReceiptState = {
          ...(wantsRemito ? { remito: { number: await issueRemitoX(null, remitoSnapshot.name, remitoSnapshot.doc), ref: null, customerName: remitoSnapshot.name, customerDoc: remitoSnapshot.doc } } : {}),
          items: receiptLines,
          saleDiscount: saleDiscountValue + ticket.promoTicketDiscount + ticket.couponDiscountValue + loyaltyDiscount,
          saleSurcharge: saleSurchargeValue,
          total,
          soldAt: new Date().toISOString(),
          paymentSummary,
          amountTendered: tenderedValue,
          change
        };
        setReceipt(demoReceipt);
        setMovementReceipt(null);
        clearTicket();
        setRemitoX(emptyRemitoX());
        setMessage("Venta registrada (modo demo, no se descuenta stock real).");
        if (loyaltyOn && loyalty) {
          const r = await loyaltyApply(null, loyalty.customer.id, loyalty.redeem, pointsEarned(total, loyaltySettings));
          setMessage(`Venta registrada (modo demo). ${loyalty.customer.name} sumó ${r.earned} puntos; tiene ${r.balance}.`);
          setLoyalty(null);
        }
        if (orderBeingCharged) {
          setChargingOrder(null);
          await afterOrderCharged(orderBeingCharged, null, total);
        }
        await autoPrintReceipt(demoReceipt);
        return;
      }
      if (!branchId) throw new Error("Tu usuario no tiene sucursal asignada.");

      const itemsPayload = cart.map((l) => ({
        productId: l.kind === "product" ? l.productId : undefined,
        description: l.kind === "manual" ? l.name : undefined,
        unitPrice: l.kind === "manual" ? l.unitPrice : undefined,
        quantity: l.quantity,
        discountAmount: itemDiscountsSnapshot[l.key],
        source: l.source,
        scaleTickets: l.scaleTickets,
        scaleAmount: l.scaleAmount,
        scaleTicket: l.scaleTicket,
        ...(l.packageCode ? { packageCode: l.packageCode } : {}),
        ...(l.scalePaper ? { scaleCode: l.scaleCode ?? null } : {}),
        ...(l.kind === "product" && l.priceListId ? { priceListId: l.priceListId } : {}),
        // Precio cobrado en pantalla: si cambió mientras no había internet, la venta no se pierde (179).
        ...(l.kind === "product" && !l.priceListId && l.scaleAmount === undefined ? { chargedUnitPrice: l.unitPrice } : {})
      }));
      const paymentsPayload = isSplit
        ? payments.map((p) => ({ accountId: p.accountId, amount: parseAmount(p.amount || "0") || 0, reference: p.reference.trim() || undefined }))
        : [{ accountId: payments[0].accountId, amount: total, reference: pointOrder ? pointReference(pointOrder) : manualQrReference ?? (payments[0].reference.trim() || undefined) }];

      const salePayload: CreatePosSaleInput = {
        branchId,
        posShiftId: shift.id,
        items: itemsPayload,
        payments: paymentsPayload,
        // Descuento del ticket: el de la cajera más el de la promoción por medio de pago (migración 255).
        discountAmount: saleDiscountValue + ticket.promoTicketDiscount + ticket.couponDiscountValue + loyaltyDiscount,
        surchargeAmount: saleSurchargeValue,
        // Generada una sola vez acá -- si esta venta termina en la cola
        // offline, el reintento reusa el mismo payload (con la misma
        // clave), así el servidor puede reconocer un reintento y nunca
        // duplicar la venta aunque la confirmación se haya perdido en el
        // camino de vuelta.
        idempotencyKey: ""
      };
      // Tickets de la balanza "artículos + TOTAL": van con sus papeles (el servidor los valida y evita cobrarlos dos veces).
      const scalePapers = ticket.papers.payload(cart);
      if (scalePapers.error) throw new Error(scalePapers.error);
      if (scalePapers.scale) salePayload.scale = scalePapers.scale;
      const fingerprint = JSON.stringify([salePayload.branchId, salePayload.posShiftId, salePayload.items, salePayload.payments, salePayload.discountAmount, salePayload.surchargeAmount]);
      if (saleKeyRef.current?.fingerprint !== fingerprint) saleKeyRef.current = { fingerprint, key: crypto.randomUUID() };
      salePayload.idempotencyKey = saleKeyRef.current.key;

      // Si no hay conexión, createPosSale rechaza por una falla de red (no
      // un rechazo real del servidor) -- en vez de cortar la venta, queda
      // guardada tal cual para reintentar sola (ver offline-queue.ts) y el
      // cajero sigue como si hubiera salido bien, con el total calculado
      // acá mismo ya que no hay respuesta del servidor todavía.
      let saleTotal = total;
      let queuedOffline = false;
      let saleId: string | null = null;
      const invoiceSnapshot = invoiceDraft;
      const saveInvoiceDraftOffline = wantsInvoice && companySystem(profile) === "comercial" && !profile?.features?.includes("sin_carniceria");
      try {
        let result;
        try {
          saleWriteStarted = true;
          result = await createPosSale(salePayload);
        } catch (err) {
          const repeatedAt = repeatedPaperTime(err);
          if (repeatedAt === null || !salePayload.scale) throw err;
          // El mismo papel ya se cobró hoy: puede ser otro cliente con exactamente lo mismo, o el mismo papel otra vez.
          if (!window.confirm(`Ese mismo ticket de la balanza ya se cobró hoy${repeatedAt ? ` a las ${repeatedAt}` : ""}.

¿Es OTRO ticket igual (otro cliente que llevó exactamente lo mismo)?

Aceptar = sí, cobrar este.
Cancelar = es el mismo papel: no cobrar.`)) {
            // Con `code`: no es una falla de red, así que NO va a la cola sin conexión (isRetryableError).
            throw Object.assign(new Error("No se cobró: ese ticket de la balanza ya estaba cobrado."), { code: "TICKET_BALANZA_REPETIDO" });
          }
          ticket.papers.confirmRepeat();
          salePayload.scale = { ...salePayload.scale, papers: salePayload.scale.papers.map((p) => ({ ...p, repeatConfirmed: true })) };
          result = await createPosSale(salePayload);
        }
        saleTotal = result.total;
        saleId = result.saleId;
        saleSaved = true;
      } catch (err) {
        if (!isRetryableError(err)) throw err;
        saleWriteUncertain = true;
        // Si falla la escritura, sale al catch exterior antes de emitir, limpiar
        // el ticket o descontar stock. Las refs de idempotencia y cobro se conservan.
        const pendingPayload = saveInvoiceDraftOffline
          ? { ...salePayload, offlineInvoiceDraft: toOfflineInvoiceDraft(invoiceSnapshot) }
          : salePayload;
        await addPendingSale(pendingPayload, { companyId: profile?.company_id, total, ...(wantsRemito ? { remito: { name: remitoSnapshot.name, doc: remitoSnapshot.doc } } : {}), ...(supermercado ? { promos: promoUsage(promoSnapshot) } : {}) });
        queuedOffline = true;
        saleSaved = true;
      }

      // Remito X (259): el número se pide con la venta guardada, antes de imprimir. Sin conexión sale "pendiente".
      let remitoNumber: number | null = null;
      let remitoText = "";
      if (wantsRemito && !queuedOffline && saleId) {
        try {
          remitoNumber = await issueRemitoX(saleId, remitoSnapshot.name, remitoSnapshot.doc);
        } catch (err) {
          remitoText = ` El remito salió sin número (${err instanceof Error ? err.message : "error"}).`;
        }
      } else if (wantsRemito) {
        remitoText = " El remito salió con N° pendiente: el número se saca solo cuando vuelva internet (se reimprime en Caja → Remitos X).";
      }
      const newReceipt: ReceiptState = {
        ...(wantsRemito ? { remito: { number: remitoNumber, ref: remitoRef(queuedOffline ? null : saleId), customerName: remitoSnapshot.name, customerDoc: remitoSnapshot.doc } } : {}),
        items: receiptLines,
        saleDiscount: saleDiscountValue + ticket.promoTicketDiscount + ticket.couponDiscountValue + loyaltyDiscount,
        saleSurcharge: saleSurchargeValue,
        total: saleTotal,
        soldAt: new Date().toISOString(),
        paymentSummary,
        amountTendered: tenderedValue,
        change,
        pending: queuedOffline,
        idempotencyKey: salePayload.idempotencyKey
      };
      // Venta guardada (o en la cola con su clave): la próxima es otra venta, con otra clave.
      saleKeyRef.current = null;
      // El cobro del posnet queda unido a su venta (sin conexión no hay número de venta: queda el cupón en el pago).
      if (pointOrder) {
        pointPaidRef.current = null;
        if (saleId && !queuedOffline) void linkTerminalOrderSale(pointOrder.reference, saleId).catch(() => undefined);
      }
      // La factura se pide recién con la venta guardada (necesita su número de venta)
      // y antes de imprimir: si ARCA la autoriza, el papel sale como factura con CAE y QR.
      let invoiceText = "";
      if (wantsInvoice) {
        if (queuedOffline || !saleId) {
          invoiceText = queuedOffline && saveInvoiceDraftOffline
            ? " La factura no se pidió. Guardamos los datos: cuando se suba la venta, buscala en Facturas → Ventas sin factura y elegí Facturar."
            : " La factura NO se pidió (sin conexión): cuando vuelva internet, pedila en Facturas → Ventas sin factura.";
        } else {
          try {
            const inv = await requestInvoice(saleId, invoiceSnapshot);
            const result = (await authorizeInvoices(inv.invoiceId)).find((r) => r.id === inv.invoiceId);
            if (result?.status === "autorizada" && fiscal) {
              const full = await getInvoice(inv.invoiceId);
              const print = full ? invoicePrintFrom(full, fiscal) : null;
              if (print) newReceipt.invoice = print;
              invoiceText = ` Factura ${inv.letter} autorizada por ARCA (CAE ${result.cae}).`;
            } else if (result?.status === "rechazada") {
              invoiceText = ` La venta se cobró, pero ARCA rechazó la factura: ${result.message ?? "sin motivo"} Pedila de nuevo en Facturas → Ventas sin factura.`;
            } else {
              invoiceText = ` Factura ${inv.letter} pedida, pero ARCA todavía no respondió${result?.message ? ` (${result.message})` : ""}. Se reintenta desde Facturas; ahí la reimprimís.`;
            }
          } catch (err) {
            invoiceText = ` La venta se cobró, pero la factura no se pudo pedir (${err instanceof Error ? err.message : "error"}). Pedila en Facturas → Ventas sin factura.`;
          }
        }
      }
      setReceipt(newReceipt);
      // Si quedó un comprobante de caja/proveedor/vale de antes en pantalla,
      // sacarlo -- las dos secciones son .print-area, y si las dos quedan
      // montadas a la vez, imprimir la venta nueva puede terminar sacando
      // el papel viejo en vez del ticket de esta venta (bug real reportado
      // en producción).
      setMovementReceipt(null);
      // Cupón usado en esta venta: sale del ticket SIN liberarse (se confirma más abajo), antes de vaciar el ticket.
      const couponNowSnapshot = couponRef.current ? { useId: couponRef.current.useId, discount: ticket.couponDiscountValue } : null;
      couponRef.current = null;
      setCouponState(null);
      // Los tickets de la balanza Systel de esta venta ya no se pueden volver a cargar en otra.
      ticket.commitScaleTickets();
      ticket.papers.commit();
      clearTicket();
      setInvoiceDraft(emptyInvoiceDraft());
      setRemitoX(emptyRemitoX());
      // El stock se descuenta en pantalla con lo cobrado (también si quedó en
      // la cola sin conexión: se va a descontar cuando suba) y el botón queda
      // libre ya. Stock y turno reales se traen de fondo, sin hacer esperar
      // a la cajera (antes eran ~6 pedidos seguidos con "Cobrando…").
      setProducts((current) => applySoldToStock(current, itemsPayload));
      setBusy(false);
      // Pedido cobrado (196): queda entregado con su venta. Sin conexión no hay número de venta todavía.
      if (orderBeingCharged) {
        setChargingOrder(null);
        void afterOrderCharged(orderBeingCharged, queuedOffline ? null : saleId, total);
      }
      // El ticket sale de fondo: la venta ya está guardada (o en la cola), así
      // que la cajera no espera a la impresora. El programa de impresión
      // tardaba segundos por ticket y el botón seguía en "Cobrando…" todo ese
      // rato (2026-11-03, "el mostrador es lento cuando cobran"). Se manda
      // antes de refrescar stock/turno, y un error de impresión nunca se
      // muestra como "no se pudo registrar la venta".
      void autoPrintReceipt(newReceipt).catch((err) => {
        setMessage(err instanceof Error ? `La venta se cobró, pero el ticket no salió: ${err.message}` : "La venta se cobró, pero el ticket no salió.");
      });
      // Puntos (258): se suman (y se descuenta lo canjeado) con la venta ya guardada. Sin conexión no hay número de
      // venta: no se suman y el canje queda sin descontar (se avisa para cargarlo a mano).
      const loyaltyNow = loyaltyOn ? loyalty : null;
      setLoyalty(null);
      // Cupón (265): se confirma con la venta. Sin conexión queda reservado y vence solo a los 30 minutos.
      const couponNow = couponNowSnapshot;
      if (couponNow) {
        if (queuedOffline || !saleId) {
          setMessage("El cupón no se pudo confirmar (sin conexión): el descuento se hizo igual; si alguien lo vuelve a usar, revisalo en Precios → Cupones.");
        } else {
          void confirmCouponUse(couponNow.useId, saleId, couponNow.discount).catch((err) =>
            setMessage(`La venta se cobró, pero el cupón no se pudo confirmar: ${err instanceof Error ? err.message : "error"}.`)
          );
        }
      }
      if (queuedOffline) {
        const pts = loyaltyNow ? ` Los puntos de ${loyaltyNow.customer.name} NO se sumaron (sin conexión)${loyaltyNow.redeem > 0 ? ` y el canje de ${loyaltyNow.redeem} no se descontó: avisale a un encargado` : ""}.` : "";
        setMessage("Sin conexión: la venta se guardó en este equipo y se sube sola apenas vuelva internet." + invoiceText + remitoText + pts);
      } else {
        if (invoiceText || remitoText) setMessage((invoiceText + remitoText).trim());
        if (supermercado && saleId) void recordSalePromotions(saleId, promoUsage(promoSnapshot)).catch(() => undefined);
        if (loyaltyNow && saleId) {
          void loyaltyApply(saleId, loyaltyNow.customer.id, loyaltyNow.redeem)
            .then((r) => setMessage(`${(invoiceText + remitoText).trim()} ${loyaltyNow.customer.name}: ${r.redeemed ? `canjeó ${r.redeemed}, ` : ""}sumó ${r.earned} puntos; tiene ${r.balance}.`.trim()))
            .catch((err) => setMessage(`${(invoiceText + remitoText).trim()} La venta se cobró, pero los puntos no se cargaron: ${err instanceof Error ? err.message : "error"}.`.trim()));
        }
        void refreshAfterSale(shift.id);
      }
    } catch (err) {
      if (!saleSaved && !saleWriteUncertain && !pointOrder && !manualQrReference && (!saleWriteStarted || !isRetryableError(err))) ticket.resumeCartDraft();
      // Los errores de RPC de Supabase (PostgrestError) sí son instancias de
      // Error, pero por las dudas -- que nunca se le muestre al cajero un
      // mensaje genérico e inútil cuando el motivo real está ahí adentro.
      const raw = err instanceof Error
        ? err.message
        : typeof err === "object" && err !== null && "message" in err && typeof (err as { message?: unknown }).message === "string"
          ? (err as { message: string }).message
          : "";
      const pointNote = pointOrder
        ? ` OJO: Mercado Pago ya cobró ${formatMoney(total)} (${pointReference(pointOrder)}). Corregí y tocá Cobrar de nuevo con el mismo ticket: no se vuelve a cobrar. Si no se puede, devolvé el pago desde Mercado Pago.`
        : "";
      setMessage((raw || "No se pudo registrar la venta.") + pointNote);
    } finally {
      setBusy(false);
      chargeSpan.end();
    }
  }

  async function checkoutAccountSale() {
    if (accountSaleBusyRef.current || !shift || !branchId) return;
    if (!accountSaleEnabled) { setMessage("Venta a cuenta no habilitada para esta empresa."); return; }
    if (!accountCustomer) { setMessage("Elegí un cliente existente para esta venta a cuenta."); return; }
    if (chargingOrder || invoiceDraft.wanted || cart.some((line) => line.packageCode || line.detailOf)) {
      setMessage("La venta a cuenta no admite pedidos, facturas ni paquetes especiales.");
      return;
    }
    const scalePapers = ticket.papers.payload(cart);
    if (scalePapers.error) { setMessage(scalePapers.error); return; }
    if (scalePapers.scale || cart.some((line) => line.scalePaper)) {
      setMessage("El ticket de balanza con código TOTAL todavía no admite venta a cuenta.");
      return;
    }
    if (cart.some((line) => line.scalePending)) {
      setMessage("Falta escanear el código del TOTAL del ticket de la balanza.");
      return;
    }
    if (cart.some((line) => line.scaleAmount !== undefined && !line.scaleTicket)) {
      setMessage("Una etiqueta de balanza quedó sin identificar. Sacala y escaneala de nuevo.");
      return;
    }
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setMessage("La venta a cuenta necesita conexión. El ticket y el cliente siguen seleccionados para reintentar.");
      return;
    }
    if (!confirmCharge) { setMessage(""); setConfirmCharge(true); return; }
    setConfirmCharge(false);
    const items = accountItemsFromCart(cart, itemDiscounts);
    const fingerprint = JSON.stringify([accountCustomer.id, branchId, shift.id, items, saleDiscountValue, saleSurchargeValue, total]);
    if (!accountSaleKeyRef.current && typeof sessionStorage !== "undefined") {
      try { accountSaleKeyRef.current = JSON.parse(sessionStorage.getItem(accountSaleStorageKey) ?? "null"); } catch { accountSaleKeyRef.current = null; }
    }
    if (accountSaleKeyRef.current?.fingerprint !== fingerprint) accountSaleKeyRef.current = { fingerprint, key: crypto.randomUUID() };
    try { sessionStorage.setItem(accountSaleStorageKey, JSON.stringify(accountSaleKeyRef.current)); } catch { /* La clave sigue viva en esta pestaña. */ }
    accountSaleBusyRef.current = true;
    setBusy(true);
    setMessage("");
    try {
      const saved = await createPosAccountSale({
        customerId: accountCustomer.id, branchId, posShiftId: shift.id, items,
        adjustment: saleSurchargeValue - saleDiscountValue, total,
        idempotencyKey: accountSaleKeyRef.current.key
      });
      const receipt: ReceiptState = {
        accountSale: true,
        items: cart.map((line) => ({ name: line.name, unit: line.unit, quantity: line.quantity, unitPrice: line.unitPrice, discountAmount: parseAmount(itemDiscounts[line.key] || "0") || 0 })),
        saleDiscount: saleDiscountValue, saleSurcharge: saleSurchargeValue, total,
        soldAt: new Date().toISOString(), paymentSummary: accountCustomer.name,
        amountTendered: null, change: null
      };
      const customerName = accountCustomer.name;
      accountSaleKeyRef.current = null;
      try { sessionStorage.removeItem(accountSaleStorageKey); } catch { /* La venta ya quedó registrada. */ }
      setReceipt(receipt);
      setMovementReceipt(null);
      ticket.commitScaleTickets();
      ticket.papers.commit();
      clearTicket();
      if (saved.repeated) void reloadProducts();
      else setProducts((current) => applySoldToStock(current, items));
      setAccountMode(false);
      setAccountCustomerId("");
      setAccountSearch("");
      setMessage(`Venta a cuenta registrada para ${customerName}: ${formatMoney(total)} pendientes. No se cobró dinero.`);
      void autoPrintReceipt(receipt).catch(() => setMessage(`Venta a cuenta registrada para ${customerName}: ${formatMoney(total)} pendientes. No se pudo imprimir el ticket.`));
      void refreshAfterSale(shift.id);
      void listPosAccountSales(shift.id).then(setAccountShiftSales).catch(() => undefined);
    } catch (err) {
      setMessage(isRetryableError(err)
        ? "No se pudo confirmar si la venta llegó al servidor. Conservamos ticket y cliente: reintentá con conexión; no se duplicará el cargo."
        : err instanceof Error ? err.message : "No se pudo registrar la venta a cuenta.");
    } finally {
      accountSaleBusyRef.current = false;
      setBusy(false);
    }
  }

  /** Devuelve el error para mostrar en el formulario de anular, o null si anuló. */
  async function handleVoidSale(saleId: string, reason: string, authPin: string | null): Promise<string | null> {
    setMessage("");
    setBusy(true);
    try {
      if (!isSupabaseConfigured) {
        setShiftSales((current) => current.map((s) => (s.id === saleId ? { ...s, voidedAt: new Date().toISOString() } : s)));
        return null;
      }
      const result = await voidPosSale(saleId, reason, authPin);
      if (!result.ok) return result.error ?? "No se pudo anular la venta.";
      setMessage("Venta anulada. El stock volvió y el dueño la ve en Control de caja.");
      // Si estaba facturada, la base dejó su nota de crédito pendiente: se pide ya.
      if (fiscal?.enabled) {
        try {
          const credit = (await authorizeInvoices()).find((r) => r.kind === "nota_credito");
          if (credit?.status === "autorizada") setMessage(`Venta anulada. Nota de crédito ${credit.letter} autorizada por ARCA (CAE ${credit.cae}); se reimprime desde Facturas.`);
          else if (credit) setMessage(`Venta anulada. La nota de crédito quedó ${credit.status}${credit.message ? `: ${credit.message}` : ""}. Revisala en Facturas.`);
        } catch (err) {
          setMessage(`Venta anulada. La nota de crédito no se pudo pedir todavía (${err instanceof Error ? err.message : "error"}); se reintenta desde Facturas.`);
        }
      }
      // Se marca anulada en pantalla ya; turno y stock reales (el stock volvió) se traen de fondo.
      setShiftSales((current) => current.map((s) => (s.id === saleId ? { ...s, voidedAt: new Date().toISOString() } : s)));
      if (shift) void refreshAfterSale(shift.id);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "No se pudo anular la venta.";
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseShift(countedCash: number, declaredAccounts: Record<string, string>) {
    if (!shift) return;
    setBusy(true);
    setMessage("");
    try {
      if (!isSupabaseConfigured) {
        const cashSalesDemo = activeShiftSales.reduce((sum, s) => sum + s.total, 0);
        const expectedCash = shift.openingCash + cashSalesDemo;
        setCloseSummary({
          closedAt: new Date().toISOString(),
          total: shiftTotal,
          byAccount: [],
          expectedCash,
          countedCash,
          difference: countedCash - expectedCash,
          breakdown: null
        });
        setCloseDetail(activeShiftSales);
        setCloseAdjustments(cajaAdjustments);
        setCloseVales(posShiftVales);
        setCloseSupplierPayments([]);
        setAccountReconcileInput({});
        setShift(null);
        setShiftSales([]);
        setShowCloseConfirm(false);
        return;
      }
      const detailSnapshot = activeShiftSales;
      const accountSalesSnapshot = accountSaleEnabled ? await listPosAccountSales(shift.id) : { count: 0, total: 0 };
      const collectionsSnapshot = collectionEnabled ? await listPosCustomerCollections(shift.id) : [];
      const adjustmentsSnapshot = cajaAdjustments;
      const valesSnapshot = posShiftVales;
      const closingShiftId = shift.id;
      if ((await getPendingSales()).length > 0) {
        setMessage("Todavía hay ventas sin subir al servidor. Sincronizalas antes de cerrar el turno.");
        return;
      }
      const result = await closePosShift(shift.id, countedCash);
      setShift(null);
      setCloseSummary(result);
      setClosedAccountSales(accountSalesSnapshot);
      setClosedCollections(collectionsSnapshot);
      // Los dos son informativos y van en paralelo: si fallan no tapan el cierre, que ya está hecho.
      const [control, supplierPayments] = await Promise.all([
        getScaleControl(closingShiftId).catch(() => null), // base sin la migración 104
        listPosShiftSupplierPayments(closingShiftId).catch(() => null)
      ]);
      setCloseScaleControl(control?.saved ? control : null);
      if (supplierPayments) setCloseSupplierPayments(supplierPayments);
      setCloseDetail(detailSnapshot);
      setCloseAdjustments(adjustmentsSnapshot);
      setCloseVales(valesSnapshot);
      // Lo que la cajera declaró por cada posnet/transferencia queda en la tabla del cierre.
      setAccountReconcileInput(declaredAccounts);
      setShowCloseConfirm(false);
      // Ticket del cierre, solo con "Imprimir automáticamente" prendido (igual que el de cada venta). Antes de la 164
      // se veía el detalle y se imprimía con un botón; con el cierre a ciegas la cajera se quedaba sin ticket.
      const closeBytes = buildCloseTicketBytes({ summary: result, branchName: currentBranchName(), accounts, adjustments: adjustmentsSnapshot, vales: valesSnapshot, supplierPayments: supplierPayments ?? [], customerCollections: collectionsSnapshot });
      // Caja a ciegas estricta (261): el ticket del cierre dice cuánto tendría que haber; sale cuando el supervisor lo ve.
      setCloseRevealed(!strictBlindClose);
      pendingClosePrintRef.current = strictBlindClose ? closeBytes : null;
      if (!strictBlindClose) void autoPrintCloseTicket(closeBytes);
      await reloadShift();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo cerrar el turno.");
    } finally {
      setBusy(false);
    }
  }

  /** window.print() abre un diálogo modal en la mayoría de los navegadores
   * -- se queda esperando ahí hasta que el cajero lo cierra -- así que
   * pedirlo dos veces seguidas imprime dos copias, una por diálogo. */
  function handlePrint(copies = 1) {
    for (let i = 0; i < copies; i++) window.print();
  }

  /** "Reimprimir" / "2 copias" de un comprobante: si esta PC tiene la térmica
   * lista (programa de impresión o USB), mismo camino que al cobrar
   * (autoPrintReceipt). Antes iban siempre al diálogo de Windows, y con el
   * driver en una hoja larga cada ticket gastaba un palmo de papel en blanco
   * (El Abastero, 21/11). */
  async function handleReprint(bytes: Uint8Array, copies = 1) {
    setMessage("");
    if (await isThermalPrinterPaired()) {
      setThermalPrintBusy(true);
      try {
        for (let i = 0; i < copies; i++) await printBytes(bytes);
        return;
      } catch (err) {
        if (await pingPrintAgent()) {
          setMessage(err instanceof Error ? err.message : "No se pudo imprimir el ticket.");
          return;
        }
        // térmica emparejada por USB pero falló el envío -- cae al diálogo de abajo.
      } finally {
        setThermalPrintBusy(false);
      }
    }
    handlePrint(copies);
  }

  const currentBranchName = () => branches.find((b) => b.id === branchId)?.name;
  const buildReceiptTicket = (r: ReceiptState) => buildReceiptTicketBytes(r, currentBranchName());
  const buildMovementTicket = (m: MovementReceiptState) => buildMovementTicketBytes(m, currentBranchName());
  const buildCloseTicket = () =>
    buildCloseTicketBytes({
      summary: closeSummary,
      branchName: currentBranchName(),
      accounts,
      adjustments: closeAdjustments,
      vales: closeVales,
      supplierPayments: closeSupplierPayments,
      customerCollections: closedCollections
    });

  async function handleThermalPrint() {
    if (!receipt) return;
    setMessage("");
    setThermalPrintBusy(true);
    try {
      await printBytes(buildReceiptTicket(receipt));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo imprimir en la impresora térmica.");
    } finally {
      setThermalPrintBusy(false);
    }
  }

  /** Emparejar la impresora térmica una sola vez -- mismo mecanismo que
   * "Conectar balanza" en Stock (navigator.usb.requestDevice, recordado por
   * el navegador después). Imprime un ticket de prueba en el momento para
   * confirmar que además de emparejarse, imprime bien -- así no queda
   * "conectada" en el papel pero rota en la práctica. */
  /** El error real de WebUSB cuando Windows ya tiene un driver instalado
   * para esta impresora (el caso más común, ej. la "POS-80C" genérica) es
   * un mensaje técnico en inglés que no le dice nada a un dueño de
   * carnicería -- "Unable to claim interface" o similar. En vez de mostrar
   * eso tal cual, se distingue el caso de "cancelaste el selector sin
   * elegir nada" (NotFoundError, no es un error real) del resto, y a
   * cualquier otro error se le agrega la explicación + el siguiente paso
   * (modo kiosco), en vez de dejar a alguien no técnico con un mensaje en
   * inglés y ningún rumbo. */
  async function handleConnectThermalPrinter() {
    setMessage("");
    setThermalConnectBusy(true);
    try {
      await printBytes(buildTestTicket(getThermalPrintSettings()));
      setThermalPaired(true);
      setMessage("Impresora térmica conectada -- imprimió un ticket de prueba. De ahora en más, el comprobante sale ahí directo al cobrar (si tenés activado \"Imprimir automáticamente\" arriba), sin ningún diálogo.");
    } catch (err) {
      if (err instanceof Error && err.name === "NotFoundError") {
        setMessage("No elegiste ninguna impresora de la lista -- probá de nuevo y seleccioná una.");
      } else {
        const raw = err instanceof Error ? err.message : String(err);
        setMessage(
          `No se pudo conectar directo por USB (detalle técnico: ${raw}). Es normal si Windows ya tiene instalado el driver de esta impresora para el diálogo de impresión normal -- en ese caso este camino 100% automático no va a funcionar para este equipo. No hace falta insistir con este botón: instalá el "programa de impresión" (arriba, en esta misma Configuración, dice "Impresora de tickets") -- funciona con cualquier térmica y cualquier driver de Windows.`
        );
      }
    } finally {
      setThermalConnectBusy(false);
    }
  }

  async function handleCloseTicketPrint() {
    setMessage("");
    setThermalPrintBusy(true);
    try {
      await printBytes(buildCloseTicket());
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo imprimir el ticket de cierre en la térmica.");
    } finally {
      setThermalPrintBusy(false);
    }
  }

  /** Se imprime solo al cobrar -- pero SOLO si el local activó "Imprimir
   * automáticamente" en Config. impresora. Sin ese interruptor, a quien no
   * tiene impresora nunca le aparece un diálogo de impresión de la nada;
   * quien sí imprime lo prende una vez y listo.
   * Si ya hay una térmica emparejada por USB (navigator.usb, el mismo
   * mecanismo de "conectar una vez y listo" que la balanza), se manda ahí
   * directo -- sale el ticket sin ningún diálogo ni clic extra, ideal para
   * un cliente que compra el sistema y solo necesita emparejar la
   * impresora una vez. Si no hay ninguna emparejada (o el envío falla, ej.
   * un hipo de USB puntual), cae al diálogo de impresión normal del
   * navegador como red de seguridad -- ese SÍ requiere un clic en
   * "Imprimir" (ningún navegador permite saltear eso por seguridad), pero
   * nunca deja a alguien sin ticket. */
  async function autoPrintCloseTicket(bytes: Uint8Array) {
    if (!autoPrintEnabled) return;
    if (await isThermalPrinterPaired()) {
      try {
        await printBytes(bytes);
        return;
      } catch (err) {
        if (await pingPrintAgent()) {
          setMessage(err instanceof Error ? err.message : "No se pudo imprimir el ticket de cierre.");
          return;
        }
      }
    }
    setTimeout(() => window.print(), 300);
  }

  async function autoPrintReceipt(receiptToPrint: ReceiptState) {
    if (!autoPrintEnabled) return;
    if (await isThermalPrinterPaired()) {
      try {
        await printBytes(buildReceiptTicket(receiptToPrint));
        return;
      } catch (err) {
        // Con el programa de impresión instalado no se cae al diálogo: si el
        // driver de Windows es el equivocado ese diálogo imprime metros de
        // basura. Se avisa el motivo real y el comprobante queda en pantalla.
        if (await pingPrintAgent()) {
          setMessage(err instanceof Error ? err.message : "No se pudo imprimir el ticket.");
          return;
        }
        // térmica emparejada por USB pero falló el envío -- cae al diálogo de abajo.
      }
    }
    // Pequeña espera para que el DOM termine de pintar el comprobante nuevo
    // antes de que el navegador lo capture para imprimir.
    setTimeout(() => window.print(), 150);
  }

  /** Mismo criterio que autoPrintReceipt, para el comprobante de caja/pago
   * a proveedor/vale a empleado. */
  async function autoPrintMovementReceipt(mov: MovementReceiptState, force = false) {
    if (!autoPrintEnabled && !force) return;
    if (await isThermalPrinterPaired()) {
      try {
        await printBytes(buildMovementTicket(mov));
        return;
      } catch (err) {
        if (await pingPrintAgent()) {
          setMessage(err instanceof Error ? err.message : "No se pudo imprimir el ticket.");
          return;
        }
        // térmica emparejada por USB pero falló el envío -- cae al diálogo de abajo.
      }
    }
    setTimeout(() => window.print(), 150);
  }

  return (
    <>
      <header className={`page-header pos-page-header${butcherDisplay && largeNumbers ? " pos-large-header" : ""}`}>
        <div>
          <p className="eyebrow">VENTA</p>
          <h1>Mostrador</h1>
          <p className="muted">Escaneá la etiqueta de la balanza (carga el peso solo) o buscá por nombre para lo que no tiene código.</p>
          {/* Caja sin internet (etapa 5a): se prende por PC. */}
          {supermercado && branchId && <OfflineCajaPanel branchId={branchId} pendingSales={pendingSales.length} />}
        </div>
        {supermercado && branchId && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginLeft: "auto", marginRight: 8 }}>
            <label className="muted" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
              Esta PC es la
              <select
                value={registerNo}
                aria-label="Número de caja de esta PC"
                onChange={(e) => {
                  const n = Number(e.target.value);
                  saveRegisterNo(branchId, n);
                  setRegisterNoState(n);
                }}
              >
                {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>Caja {n}</option>)}
              </select>
            </label>
            {shift && <button className="secondary" onClick={() => setShowReturn((v) => !v)}>Devolución</button>}
          </div>
        )}
        <button
          className="secondary"
          title="Configuración de Mostrador"
          aria-label="Configuración de Mostrador"
          onClick={() => setShowConfigPanel((v) => !v)}
          style={{ padding: "10px 12px" }}
        >
          <Settings size={18} />
        </button>
      </header>

      {showReturn && shift && branchId && (
        <ReturnPanel
          branchId={branchId}
          shiftId={shift.id}
          accounts={accounts}
          pinRequired={voidPinRequired}
          onClose={() => setShowReturn(false)}
          onDone={async (text, receipt) => {
            setShowReturn(false);
            setMessage(text);
            // El papel de la devolución, con firma y aclaración del cliente (se imprime como un retiro: siempre).
            setReceipt(null);
            setMovementReceipt(receipt);
            await autoPrintMovementReceipt(receipt, true);
            await reloadShift();
            await reloadProducts();
          }}
        />
      )}

      <SaleConfigPanel
        visible={showConfigPanel}
        onClose={() => setShowConfigPanel(false)}
        branchId={branchId}
        canSeeShiftTotals={canSeeShiftTotals}
        autoPrintEnabled={autoPrintEnabled}
        onAutoPrintChange={(enabled) => {
          setAutoPrintEnabled(enabled);
          saveAutoPrintEnabled(enabled);
        }}
        showLargeNumbersOption={butcherDisplay}
        largeNumbers={largeNumbers}
        onLargeNumbersChange={(enabled) => {
          setLargeNumbers(enabled);
          saveLargeNumbers(enabled);
        }}
        thermalPaired={thermalPaired}
        thermalConnectBusy={thermalConnectBusy}
        onConnectThermal={handleConnectThermalPrinter}
        scaleConfigCalibrated={scaleConfigCalibrated}
        onScaleConfigChange={(config) => {
          setScaleConfig(config ?? DEFAULT_SCALE_CONFIG);
          setScaleConfigCalibrated(config !== null);
          if (branchId) scaleConfigLoaded(branchId, config);
        }}
        mostradorPin={mostradorPin}
        onPinChange={setMostradorPinValue}
        onMessage={setMessage}
        products={products}
        boxLabelsEnabled={Boolean(profile?.features?.includes("etiquetas_caja"))}
        canEditBoxFormats={["owner", "admin", "manager"].includes(profile?.role ?? "")}
      />

      {message && <div className="message">{message}</div>}
      {chargingOrder && (
        <div className="message" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span>
            Cobrando el pedido de <strong>{chargingOrder.customerName}</strong>.
            {chargingOrder.delivery ? (
              <>
                {" "}Es un <strong>envío</strong>: pesalo y cobralo como lo va a pagar el cliente en la puerta. Al cobrar queda listo para salir con el cadete.
                {chargingOrder.delivery.fee > 0 && <> El envío ({formatMoney(chargingOrder.delivery.fee)}) ya está en el ticket.</>}
              </>
            ) : (
              " Al cobrar queda entregado."
            )}
            {orderWeightWarnings.length > 0 && (
              <strong style={{ display: "block", marginTop: 4 }}>
                Ojo con el peso: {orderWeightWarnings.map((w) => `${w.productName} pidió ${String(w.ordered).replace(".", ",")} kg y pesa ${String(w.real).replace(".", ",")} kg (${w.change > 0 ? "+" : ""}${Math.round(w.change * 100)}%)`).join(" · ")}. ¿Cortás o le avisás al cliente?
              </strong>
            )}
            {chargingOrder.deposit > 0 && chargingOrder.paidOnline && onlineAccount && (
              <> Ya pagó <strong>{formatMoney(chargingOrder.deposit)} online</strong>: está cargado en {onlineAccount.name}. Cobrá solo el resto (si al pesar dio menos, devolvele la diferencia).</>
            )}
            {chargingOrder.deposit > 0 && chargingOrder.paidOnline && !onlineAccount && (
              <> Ya pagó {formatMoney(chargingOrder.deposit)} online con Mercado Pago: dividí el pago, esa parte en la cuenta de Mercado Pago y el resto como te pague ahora.</>
            )}
            {chargingOrder.deposit > 0 && !chargingOrder.paidOnline && (
              <> Ya te pagó {formatMoney(chargingOrder.deposit)} de seña: dividí el pago, esa parte en la cuenta donde la recibiste (ej. Transferencia) y el resto como te pague ahora.</>
            )}
          </span>
          <button className="secondary" onClick={() => setChargingOrder(null)}>No es un pedido</button>
        </div>
      )}

      {pendingSales.length > 0 && (
        <div className="message warning" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <span>
            <strong>
              {pendingSales.length === 1 ? "1 venta" : `${pendingSales.length} ventas`} guardada{pendingSales.length === 1 ? "" : "s"} solo en esta computadora, pendiente{pendingSales.length === 1 ? "" : "s"} de subir al servidor.
            </strong>{" "}
            Se sube{pendingSales.length === 1 ? "" : "n"} sola{pendingSales.length === 1 ? "" : "s"} cuando hay internet. Hasta entonces no borres los datos del navegador ni cambies de navegador en esta PC.
            {pendingSales
              .filter((s) => s.status === "error" || s.note)
              .map((s) => (
                <span key={s.localId} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: "0.9em", marginTop: 6 }}>
                  <span>
                    Venta de las {new Date(s.createdAt).toLocaleTimeString("es-AR", { hourCycle: "h23" })}
                    {s.total != null && ` ($${s.total.toLocaleString("es-AR")})`}:{" "}
                    {s.status === "error" ? `no se pudo subir — ${s.errorMessage ?? "error desconocido"}. Tocá "Sincronizar ahora" para reintentar.` : s.note}
                  </span>
                  {s.status === "error" && (
                    <button className="secondary" style={{ padding: "2px 8px" }} onClick={() => discardPendingSale(s)}>
                      Descartar
                    </button>
                  )}
                </span>
              ))}
          </span>
          <button className="secondary" disabled={syncingOffline} onClick={() => void syncPendingSales(true)}>
            {syncingOffline ? "Sincronizando…" : "Sincronizar ahora"}
          </button>
        </div>
      )}

      {shift && shift.id !== "demo-shift" && Date.now() - new Date(shift.openedAt).getTime() > STALE_SHIFT_HOURS * 3_600_000 && (
        <div className="message warning">
          <strong>Este turno está abierto desde el {formatShiftStart(shift.openedAt)}.</strong> La plata de estas ventas no llega a Tesorería hasta que lo cierres, y el arqueo de caja pierde sentido. Cerralo con el botón "Cerrar caja" de la derecha y abrí uno nuevo.
        </div>
      )}

      {shiftLoading ? (
        <p className="muted">Cargando turno…</p>
      ) : !shift ? (
        <section className="panel">
          <div className="panel-title">
            <h2>{knownShift === undefined ? "No se pudo verificar el turno" : "No hay un turno abierto"}</h2>
          </div>
          <p className="muted" style={{ marginBottom: 14 }}>
            {knownShift === undefined
              ? "Conectate para verificar si esta caja tiene un turno abierto. Abrir y cerrar una caja requiere confirmación del servidor."
              : "Abrí un turno para empezar a cobrar. Las ventas se van sumando y recién se cargan a Tesorería cuando cerrás el turno."}
          </p>
          <div className="cash-banner-form" style={{ flexWrap: "wrap" }}>
            {cashiers.length > 0 && (
              <>
                <select value={openCashierId} onChange={(e) => setOpenCashierId(e.target.value)}>
                  <option value="">¿Quién atiende la caja?</option>
                  {cashiers.map((c) => (
                    <option key={c.employeeId} value={c.employeeId}>{c.fullName}</option>
                  ))}
                </select>
                <input
                  type="password"
                  name="pin-apertura-caja"
                  autoComplete="new-password"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="PIN"
                  value={openCashierPin}
                  onChange={(e) => setOpenCashierPin(e.target.value.replace(/\D/g, ""))}
                  style={{ width: 80 }}
                />
              </>
            )}
            {cashiers.length === 0 && (
              <input
                type="text"
                placeholder="¿Quién atiende? (nombre)"
                maxLength={60}
                value={openCashierName}
                onChange={(e) => setOpenCashierName(e.target.value)}
                style={{ width: 200 }}
              />
            )}
            <label className="muted">Fondo inicial de caja $</label>
            <input
              type="text"
              inputMode="decimal"
              placeholder="0"
              value={openingCashInput}
              onChange={(e) => setOpeningCashInput(e.target.value)}
              style={{ width: 110 }}
            />
            <button disabled={busy} onClick={handleOpenShift}>{busy ? "Abriendo…" : "Abrir turno"}</button>
          </div>
        </section>
      ) : (
        <div className="pos-grid">
          <SaleTicketPanel
            largeNumbers={butcherDisplay && largeNumbers}
            stockById={stockById}
            loyaltyDiscount={loyaltyDiscount}
            couponSlot={supermercado ? (
              <CouponCajaPanel coupon={coupon} ticketTotal={ticket.totalBeforeLoyalty} branchId={branchId ?? null} disabled={busy} onChange={setCoupon} />
            ) : undefined}
            loyaltySlot={loyaltyOn ? <LoyaltyCajaPanel settings={loyaltySettings} selection={loyalty} ticketTotal={ticket.totalBeforeLoyalty} onChange={setLoyalty} /> : undefined}
            ticket={ticket}
            accountMode={accountMode}
            collectionMode={collectionMode}
            accountCustomerName={accountCustomer?.name}
            accountSlot={accountSaleEnabled ? (
              <>
              {accountSaleEnabled && <div className="panel" style={{ padding: 12, marginBottom: 12 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700 }}>
                  <input type="checkbox" checked={accountMode} disabled={busy} onChange={(event) => {
                    setAccountMode(event.target.checked);
                    if (event.target.checked) setCollectionMode(false);
                    setConfirmCharge(false);
                  }} />
                  Venta a cuenta
                </label>
                {accountMode && (
                  <div style={{ marginTop: 10 }}>
                    <p className="muted" style={{ margin: "0 0 8px" }}>Se suma a la deuda del cliente. No se cobra ahora.</p>
                    {accountCustomer ? (
                      <p><strong>Cliente: {accountCustomer.name}{accountCustomer.number ? ` · N.º ${accountCustomer.number}` : ""}</strong>{" "}
                        <button type="button" className="secondary" disabled={busy} onClick={() => { setAccountCustomerId(""); setConfirmCharge(false); }}>Cambiar o quitar</button>
                      </p>
                    ) : (
                      <>
                        <input aria-label="Buscar cliente para venta a cuenta" placeholder="Buscar por nombre, número o teléfono" value={accountSearch}
                          onChange={(event) => setAccountSearch(event.target.value)} disabled={busy} />
                        {accountCustomersLoading && <p className="muted">Cargando clientes…</p>}
                        {!accountCustomersLoading && !accountCustomersError && (
                          <>
                            <p className="muted" style={{ margin: "8px 0 4px", fontSize: 12 }}>
                              {accountSearch.trim() ? `${accountMatches.length} clientes encontrados` : `Clientes de esta sucursal (${accountMatches.length})`}
                            </p>
                            {accountMatches.length === 0 && <p className="muted">{accountSearch.trim() ? "No se encontraron clientes." : "No hay clientes activos en esta sucursal."}</p>}
                            <div style={{ maxHeight: "min(30vh, 240px)", overflowY: "auto" }}>
                              {accountMatches.map((customer) => (
                                <button type="button" className="secondary" key={customer.id} disabled={busy}
                                  style={{ display: "block", width: "100%", marginTop: 5, textAlign: "left" }}
                                  onClick={() => { setAccountCustomerId(customer.id); setAccountSearch(""); setConfirmCharge(false); }}>
                                  {customer.name}{customer.number ? ` · N.º ${customer.number}` : ""}{customer.phone ? ` · ${customer.phone}` : ""}
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>}
              </>
            ) : undefined}
            collectionSlot={collectionEnabled ? (
              <div className="panel" style={{ padding: 12, marginTop: 12 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700 }}>
                  <input type="checkbox" checked={collectionMode} disabled={busy} onChange={(event) => {
                    setCollectionMode(event.target.checked);
                    if (event.target.checked) setAccountMode(false);
                    setConfirmCharge(false);
                  }} />
                  Cobrar a cuenta en mostrador
                </label>
                {collectionMode && branchId && shift && <PosAccountCollection key={shift.id} branchId={branchId} shiftId={shift.id}
                  accounts={accounts} disabled={busy} onMessage={setMessage}
                  onCollected={(collection) => {
                    setShiftCollections((current) => current.some((c) => c.id === collection.id) ? current : [...current, collection]);
                    void treasury.reload();
                    void publishMovementReceipt({ title: "COBRO A CUENTA", date: new Date().toISOString(),
                      amount: collection.amount, accountName: collection.accountName,
                      counterpartLabel: "Cliente", counterpartName: collection.customerName,
                      detail: "Pago de cuenta corriente · comprobante interno" });
                  }} />}
              </div>
            ) : undefined}
            accounts={accounts}
            busy={busy}
            onCheckout={checkout}
            pointAccountId={myTerminal?.accountId ?? null}
            qrAccountId={myQr?.accountId ?? null}
            priceLists={priceLists}
            priceSlot={
              priceLists.length > 0 ? (
                <>
                  <PriceListToggle lists={priceLists} value={ticket.priceListId} onChange={ticket.setPriceListId} disabled={busy} />
                  {ticket.mixedPrices && (
                    <p className="muted" style={{ fontSize: 13, margin: "-4px 0 10px" }}>
                      Este ticket tiene productos a distinto precio (cada renglón dice el suyo).{" "}
                      <button type="button" className="link-button" disabled={busy} onClick={ticket.applyPriceListToAll}>
                        Cobrar todo a {priceLists.find((l) => l.id === ticket.priceListId)?.name ?? "Minorista"}
                      </button>
                    </p>
                  )}
                </>
              ) : null
            }
            invoiceSlot={
              cart.length > 0 && (fiscal?.enabled || supermercado) ? (
                <>
                  {fiscal?.enabled && <InvoiceRequestFields issuer={fiscal.taxCondition} draft={invoiceDraft} total={total} onChange={setInvoiceDraft} />}
                  {supermercado && <RemitoXFields draft={remitoX} disabled={Boolean(fiscal?.enabled && invoiceDraft.wanted)} onChange={setRemitoX} />}
                </>
              ) : null
            }
          />

          <ShiftPanel
            branchId={branchId ?? null}
            shift={shift}
            canSeeShiftTotals={canSeeShiftTotals}
            strictBlindClose={strictBlindClose}
            canManageTreasury={canManageTreasury}
            canUseEmployees={planAllows(profile, "estandar")}
            products={products}
            scaleConfig={scaleConfig}
            busy={busy}
            accounts={accounts}
            suppliers={suppliers}
            employees={employees}
            adjust={adjust}
            activeSalesCount={activeShiftSales.length}
            shiftTotal={shiftTotal}
            accountSales={accountSaleEnabled ? accountShiftSales : undefined}
            customerCollections={collectionEnabled ? shiftCollections : undefined}
            shiftSales={shiftSales}
            showShiftTotals={showShiftTotals}
            onToggleShiftTotals={() => setShowShiftTotals((v) => !v)}
            showShiftMovements={showShiftMovements}
            showMovementsList={showMovementsList}
            onRequestReveal={requestReveal}
            pinPromptFor={pinPromptFor}
            mostradorPin={mostradorPin}
            onPinSuccess={handlePinSuccess}
            onPinCancel={() => setPinPromptFor(null)}
            cajaAdjustments={cajaAdjustments}
            posShiftVales={posShiftVales}
            deletingMovementId={deletingMovementId}
            onDeleteAdjustment={handleDeleteAdjustment}
            onDeleteVale={handleDeleteVale}
            onVoidSale={handleVoidSale}
            voidPinRequired={voidPinRequired}
            onMovementsChanged={reloadShiftMovements}
            showCajaForm={showCajaForm}
            onToggleCajaForm={() => setShowCajaForm((v) => !v)}
            showSupplierForm={showSupplierForm}
            onToggleSupplierForm={() => setShowSupplierForm((v) => !v)}
            showValeForm={showValeForm}
            onToggleValeForm={() => setShowValeForm((v) => !v)}
            showCloseConfirm={showCloseConfirm}
            cashOnStreetWarning={streetWarning}
            onRequestClose={async () => {
              const queue = isSupabaseConfigured ? await getPendingSales().catch(() => null) : [];
              if (!queue) {
                setMessage("No se pudo verificar la cola local antes de cerrar caja.");
                return;
              }
              if (queue.length > 0) {
                setMessage("Todavía hay ventas sin subir al servidor -- sincronizalas antes de cerrar el turno para que el total esté completo.");
                return;
              }
              setShowCloseConfirm(true);
            }}
            cashiers={cashiers}
            onConfirmClose={(countedCash, declared) => void handleCloseShift(countedCash, declared)}
            onCancelClose={() => setShowCloseConfirm(false)}
            onSalesChanged={async () => {
              if (shift && isSupabaseConfigured) setShiftSales(await listPosShiftSales(shift.id));
            }}
            onSafeDeposit={publishSafeDeposit}
            scaleCloseControl={scaleCloseControl}
            firstCountLocked={firstCountLocked}
            autoFillTransferClose={autoFillTransferClose}
            onCreateSupplier={async (name) => (await createSupplier({ name, category: "" })).id}
            onMessage={setMessage}
            publishReceipt={publishMovementReceipt}
            valeCart={cart}
            employeeDiscount={employeeDiscount}
            onMerchandiseVale={giveMerchandiseVale}
          />
        </div>
      )}

      {canSeeShiftTotals && isSupabaseConfigured && branchId && (
        <CashControlPanel
          branchId={branchId}
          onMessage={setMessage}
          adjust={adjust}
          onVoidPinChange={setVoidPinRequired}
          refreshKey={shiftSales.length - activeShiftSales.length}
          scaleCloseControl={scaleCloseControl}
          onScaleCloseControlChange={setScaleCloseOverride}
          supervisor={supermercado ? { rules: supervisor.rules, hasPin: voidPinKnown ? voidPinRequired : null, onSaved: supervisor.setRules } : undefined}
          requireUnlock={strictBlindClose ? () => authorize("control_caja", "El control de caja muestra cómo cerró cada cajera.") : undefined}
          point={supermercado ? { accounts, onChanged: () => void listPaymentTerminals().then(setTerminals).catch(() => undefined) } : undefined}
          qr={qrEnabled ? { accounts, multiRegister: supermercado, onChanged: () => void listPaymentTerminals().then(setTerminals).catch(() => undefined) } : undefined}
        />
      )}

      {receipt && (
        <ReceiptView
          receipt={receipt}
          branchName={currentBranchName() ?? "Patagonia OS"}
          thermalPrintBusy={thermalPrintBusy}
          onPrint={(copies) => void handleReprint(buildReceiptTicket(receipt), copies)}
          onThermalPrint={handleThermalPrint}
        />
      )}

      {movementReceipt && (
        <MovementReceiptView
          ref={movementReceiptRef}
          movementReceipt={movementReceipt}
          branchName={currentBranchName() ?? "Patagonia OS"}
          onPrint={() => void handleReprint(buildMovementTicket(movementReceipt))}
          onClose={() => setMovementReceipt(null)}
        />
      )}

      {closeSummary && strictBlindClose && !closeRevealed && (
        <section className="panel" style={{ marginTop: 18 }}>
          <h2 style={{ marginTop: 0 }}>Caja cerrada</h2>
          <p style={{ marginTop: 0 }}>Lo que contaste quedó guardado. El resultado del cierre lo ve el supervisor.</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              onClick={async () => {
                if (!(await authorize("ver_cierre", "Ver si la caja dio bien, faltó o sobró."))) return;
                setCloseRevealed(true);
                const bytes = pendingClosePrintRef.current;
                pendingClosePrintRef.current = null;
                if (bytes) void autoPrintCloseTicket(bytes);
              }}
            >
              Ver resultado (clave del supervisor)
            </button>
            <button className="secondary" onClick={() => { setCloseSummary(null); pendingClosePrintRef.current = null; }}>Listo</button>
          </div>
        </section>
      )}

      {closeSummary && !canSeeShiftTotals && (!strictBlindClose || closeRevealed) && (
        <section className="panel" style={{ marginTop: 18 }}>
          <h2 style={{ marginTop: 0 }}>Caja cerrada</h2>
          {closeSummary.difference === null ? (
            <p className="muted">Se cerró sin contar el efectivo.</p>
          ) : Math.abs(closeSummary.difference) < 1 ? (
            <p className="num-positive" style={{ fontSize: 22, fontWeight: 800, margin: 0 }}>Dio bien</p>
          ) : (
            <p className={closeSummary.difference < 0 ? "num-negative" : "num-positive"} style={{ fontSize: 22, fontWeight: 800, margin: 0 }}>
              {closeSummary.difference < 0 ? `Faltan ${formatMoney(-closeSummary.difference)}` : `Sobran ${formatMoney(closeSummary.difference)}`}
            </p>
          )}
        </section>
      )}

      {closeSummary && (!strictBlindClose || closeRevealed) && (
        <CloseSummaryView
          summary={closeSummary}
          accountSales={accountSaleEnabled ? closedAccountSales : undefined}
          customerCollections={collectionEnabled ? closedCollections : undefined}
          accounts={accounts}
          adjustments={closeAdjustments}
          vales={closeVales}
          supplierPayments={closeSupplierPayments}
          scaleControl={closeScaleControl}
          detail={closeDetail}
          reconcileInput={accountReconcileInput}
          onReconcileChange={setAccountReconcileInput}
          thermalPrintBusy={thermalPrintBusy}
          onThermalPrint={handleCloseTicketPrint}
          onPrint={() => handlePrint()}
        />
      )}
      {supervisor.dialog}
      {point.dialog}
    </>
  );
}
