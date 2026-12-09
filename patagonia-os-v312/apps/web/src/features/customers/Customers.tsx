import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { Product } from "@patagonia/domain";
import { useCustomers } from "./useCustomers";
import { useTreasury } from "../shifts/useTreasury";
import { addDaysIso, todayIso } from "../shifts/format";
import { parseAmount } from "../../lib/money";
import { listProductsForBranch } from "../inventory/inventory-service";
import { deleteCustomer, setCustomerTaxData, type CustomerChargeItem } from "./customers-service";
import { countByStatus, customerStatus, filterAndSortCustomers, type CustomerFilter, type CustomerStatus } from "./customer-list";
import { QuantityInput } from "../../components/QuantityInput";
import { parseQuantity } from "../sale/quantity";
import { useAuth } from "../auth/AuthProvider";
import { listChargeItemsForCharges, type ChargeItemDetail } from "./customers-service";
import { isSupabaseConfigured } from "../../lib/supabase";
import { getCompanyName } from "../products/products-service";
import { downloadCustomerStatementPdf } from "./customer-statement-pdf";
import {
  authorizeInvoices,
  getCustomerTaxData,
  getFiscalSettings,
  invoicePrintFrom,
  listChargeInvoices,
  requestChargeInvoice,
  type FiscalSettings,
  type Invoice
} from "../invoicing/invoicing-service";
import { CUSTOMER_CONDITION_LABEL, emptyInvoiceDraft, invoiceDraftError, invoiceLabel, type CustomerCondition, type InvoiceDraft, type InvoicePrint } from "../invoicing/invoicing-view";
import { InvoiceRequestFields } from "../invoicing/InvoiceRequestFields";
import { InvoicePaperFooter, InvoicePaperHeader } from "../invoicing/InvoicePaper";
import { RemitoRButton, useRemitoREnabled } from "../invoicing/RemitoRButton";
import { RecFromChargeButton, useRecEnabled } from "../invoicing/RecFromChargeButton";
import { can, canAccessPage, planAllows } from "../auth/permissions";
import { ChequeFields, EMPTY_CHEQUE, readChequeForm, type ChequeForm } from "../cheques/ChequeFields";
import { receiveCustomerCheque } from "../cheques/cheques-service";
import { cleanCuit } from "../cheques/cheque-logic";
import { getBranchZone, listPriceLists, setCustomerPriceList } from "../pricing/price-lists-service";
import { activeList, chargePriceListId, productPrice, sellingLists, type PriceList } from "../pricing/price-lists";
import { DEFAULT_SCALE_CONFIG, getBranchScaleConfig, type ScaleConfig } from "../sale/scale-config-service";
import { cachedScaleConfig, scaleConfigLoaded, scaleConfigOnError } from "../sale/scale-config-cache";
import { useBoxLabelFormats } from "../sale/box-label-service";
import { resolveChargeScan } from "./charge-scan";
import { getBasculaConfig, readBasculaWeight, type BasculaConfig } from "./bascula";
import { BasculaSettings } from "./BasculaSettings";

/** Valor del selector "Entra a…" para cobrar con cheque (migración 150). */
const CHEQUE_OPTION = "__cheque";

const STATUS_BADGE: Record<CustomerStatus, { label: string; bg: string; color: string }> = {
  overdue: { label: "Atrasado", bg: "#fdecea", color: "#b3261e" },
  owes: { label: "Debe", bg: "#fff4e0", color: "#8a5300" },
  clear: { label: "Al día", bg: "#e6f4ea", color: "#2e7d32" }
};

function formatShortDate(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y.slice(2)}`;
}

/** Qué parte de la cuenta corriente se ve (la caja tiene su barra; "Todo" muestra todo). */
type LedgerRange = "month" | "quarter" | "all";

const UNIT_LABELS: Record<Product["unit"], string> = { kg: "kg", unit: "unidad", box: "caja" };

interface ChargeCartLine {
  key: string;
  productId?: string;
  name: string;
  unit: Product["unit"];
  quantity: number;
  unitPrice: number;
}

function formatMoney(value: number) {
  return new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 }).format(value);
}

interface LedgerRow {
  key: string;
  type: "charge" | "payment";
  id: string;
  date: string;
  detail: string;
  debit: number;
  credit: number;
  balance: number;
  /** Cantidad y precio de cada renglón (+ descuento o recargo): solo con 'ventas_detalle'. */
  lines?: string[];
  /** Percepción de IIBB de una factura (293): sin remito, factura ni edición; se borra sola con la nota de crédito. */
  perception?: boolean;
}

/** Para los campos de la ficha: "30-71234567-8" → "30712345678"; la alícuota "3,5" → 3.5 (vacío = null). */
function taxRateFromInput(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const n = parseAmount(t);
  if (!Number.isFinite(n) || n < 0 || n > 20) throw new Error("La percepción de IIBB es un porcentaje entre 0 y 20 (vacío = la general).");
  return n;
}

const DETAIL_UNIT: Record<string, string> = { kg: "kg", unit: "u.", box: "caja" };

function formatQty(value: number) {
  return new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 }).format(value);
}

/** Lo que se cobró de más o de menos sobre la suma de los renglones (descuento o recargo, migración 145). */
function chargeAdjustmentOf(amount: number, items: { lineTotal: number }[]) {
  if (items.length === 0) return 0;
  const diff = Math.round(amount - Math.round(items.reduce((sum, i) => sum + i.lineTotal, 0)));
  return Math.abs(diff) >= 1 ? diff : 0;
}

function adjustmentLabel(value: number) {
  return `${value < 0 ? "Descuento" : "Recargo"}: ${value < 0 ? "-" : "+"}${formatMoney(Math.abs(value))}`;
}

export function Customers() {
  const {
    branchId,
    customers,
    loading,
    error,
    reload,
    create,
    update,
    charges,
    payments,
    balance,
    detailLoading,
    loadDetail,
    addCharge,
    addChargeWithItems,
    loadChargeItems,
    registerPayment,
    editCharge,
    removeCharge,
    editPayment,
    removePayment
  } = useCustomers();
  const { accounts } = useTreasury();

  const [products, setProducts] = useState<Product[]>([]);
  const [chargeSearch, setChargeSearch] = useState("");
  const [chargeCart, setChargeCart] = useState<ChargeCartLine[]>([]);
  const [chargeNote, setChargeNote] = useState("");
  const [showManualForm, setShowManualForm] = useState(false);
  // Báscula por cable para las ventas grandes a cuenta (293): configuración de esta PC.
  const [bascula, setBascula] = useState<BasculaConfig | null>(() => getBasculaConfig());
  const [showBascula, setShowBascula] = useState(false);
  const [weighingKey, setWeighingKey] = useState<string | null>(null);
  const [manualDesc, setManualDesc] = useState("");
  const [manualPrice, setManualPrice] = useState("");
  const [manualQty, setManualQty] = useState("1");
  const [manualUnit, setManualUnit] = useState<Product["unit"]>("unit");
  const [printCharge, setPrintCharge] = useState<{ date: string; reason: string; amount: number; items: CustomerChargeItem[]; invoice?: InvoicePrint; adjustment?: number } | null>(null);
  // Descuento o recargo en la venta + cantidad y precio en el detalle (migración 145, solo 'ventas_detalle': Martínez).
  const [chargeAdjKind, setChargeAdjKind] = useState<"descuento" | "recargo">("descuento");
  const [chargeAdjAmount, setChargeAdjAmount] = useState("");
  const [ledgerItems, setLedgerItems] = useState<Record<string, ChargeItemDetail[]>>({});
  // Factura ARCA (migración 136): casi todo sale con remito; si el cliente la pide, también factura.
  const [fiscal, setFiscal] = useState<FiscalSettings | null>(null);
  const [chargeInvoices, setChargeInvoices] = useState<Invoice[]>([]);
  const [newInvoiceDraft, setNewInvoiceDraft] = useState<InvoiceDraft>(emptyInvoiceDraft());
  const [invoicingCharge, setInvoicingCharge] = useState<{ chargeId: string; draft: InvoiceDraft } | null>(null);
  const [remitoBusyId, setRemitoBusyId] = useState<string | null>(null);
  // Saldo anterior: lo que un cliente ya debía antes de empezar a usar el sistema (no toca stock ni caja).
  const [openingBalance, setOpeningBalance] = useState("");
  const [showOpening, setShowOpening] = useState(false);
  const [openingAmount, setOpeningAmount] = useState("");
  const [openingDate, setOpeningDate] = useState(todayIso());
  const printSectionRef = useRef<HTMLDivElement | null>(null);

  // Listas de precios (Mayorista, migración 167): el cliente que tiene una compra a esos precios.
  const [priceLists, setPriceLists] = useState<PriceList[]>([]);
  const [newPriceListId, setNewPriceListId] = useState("");
  const [editPriceListId, setEditPriceListId] = useState("");
  // Datos fiscales de la ficha (293): CUIT/DNI, condición de IVA y alícuota de percepción de IIBB.
  const [newTaxId, setNewTaxId] = useState("");
  const [newTaxCondition, setNewTaxCondition] = useState<CustomerCondition | "">("");
  const [editTaxId, setEditTaxId] = useState("");
  const [editTaxCondition, setEditTaxCondition] = useState<CustomerCondition | "">("");
  const [editIibbRate, setEditIibbRate] = useState("");

  // Lectura de códigos de barra como en Mostrador: formato de etiquetas de la balanza de la sucursal (si falla la
  // carga, el último guardado en esta PC; si no hay, no se leen etiquetas, solo códigos exactos de producto).
  const [scaleConfig, setScaleConfig] = useState<ScaleConfig>(DEFAULT_SCALE_CONFIG);
  useEffect(() => {
    if (!branchId) return;
    const cached = cachedScaleConfig(branchId);
    if (cached) setScaleConfig(cached.config);
    void getBranchScaleConfig(branchId)
      .then((config) => setScaleConfig(scaleConfigLoaded(branchId, config).config))
      .catch(() => setScaleConfig(scaleConfigOnError(branchId).config));
  }, [branchId]);

  // Zona de precios del local (migración 192): sin lista propia, el cliente paga el precio de la zona del local donde
  // se carga la venta, igual que en Mostrador (migración 213, Della Finca 26/11).
  const [branchZone, setBranchZone] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    if (!branchId) return;
    let cancelled = false;
    void listProductsForBranch(branchId).then(setProducts);
    if (isSupabaseConfigured) {
      void Promise.all([listPriceLists().catch(() => [] as PriceList[]), getBranchZone(branchId).catch(() => null)]).then(([lists, zoneId]) => {
        if (cancelled) return;
        setPriceLists(sellingLists(lists));
        setBranchZone(zoneId ? { id: zoneId, name: lists.find((l) => l.id === zoneId)?.name ?? "del local" } : null);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [branchId]);

  useEffect(() => {
    if (printCharge) printSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [printCharge]);

  useEffect(() => {
    void getFiscalSettings().then(setFiscal).catch(() => setFiscal(null));
  }, []);

  useEffect(() => {
    const ids = charges.map((c) => c.id);
    if (ids.length === 0) {
      setChargeInvoices([]);
      return;
    }
    void listChargeInvoices(ids).then(setChargeInvoices).catch(() => setChargeInvoices([]));
  }, [charges]);

  const chargeMatches = chargeSearch.trim()
    ? products
        .filter((p) => {
          const q = chargeSearch.trim().toLowerCase();
          return (p.active ?? true) && (p.name.toLowerCase().includes(q) || p.code.toLowerCase() === q);
        })
        .slice(0, 8)
    : [];

  /** Enter en el buscador (la pistola de códigos manda el código + Enter): igual que Mostrador. */
  function handleChargeSearchEnter() {
    const raw = chargeSearch.trim();
    if (!raw) return;
    const scan = resolveChargeScan(raw, products, scaleConfig, boxFormats);
    if (scan.type === "error") {
      setMessage(scan.message);
      setChargeSearch("");
      return;
    }
    if (scan.type === "add") {
      if (scan.confirm && !window.confirm(scan.confirm)) {
        setChargeSearch("");
        return;
      }
      addProductToCharge(scan.product, scan.quantity);
      setMessage(`Agregado: ${scan.detail}.`);
      return;
    }
    if (chargeMatches.length === 1) {
      addProductToCharge(chargeMatches[0]);
      return;
    }
    if (chargeMatches.length === 0) {
      // Se limpia para que el próximo escaneo no se pegue atrás del código que no se encontró.
      setMessage(`No se encontró ningún producto con el código o nombre "${raw}".`);
      setChargeSearch("");
    }
  }

  function addProductToCharge(product: Product, scannedQty?: number) {
    setChargeCart((current) => {
      // Por kilo, cada vez es un renglón nuevo con su propio peso (ej. dos
      // medias reses de 106 y 98 kg en la misma venta, real Martinez 19/10):
      // sumarle 1 kg al renglón que ya estaba hacía imposible cargar la segunda.
      const qty = scannedQty ?? 1;
      const existing = product.unit === "kg" ? undefined : current.find((l) => l.productId === product.id);
      if (existing) {
        return current.map((l) => (l.key === existing.key ? { ...l, quantity: l.quantity + qty } : l));
      }
      const key = current.some((l) => l.key === product.id) ? `${product.id}-${Date.now()}` : product.id;
      return [...current, { key, productId: product.id, name: product.name, unit: product.unit, quantity: qty, unitPrice: productPrice(product, chargeListId) }];
    });
    setChargeSearch("");
  }

  function addManualItem() {
    setMessage("");
    const desc = manualDesc.trim();
    const price = parseAmount(manualPrice || "0") || 0;
    if (manualUnit === "kg" && !manualQty.trim()) {
      setMessage("Ingresá los kilos.");
      return;
    }
    const qty = manualQty.trim() ? parseQuantity(manualQty) : 1;
    if (!desc) { setMessage("Ingresá una descripción para el artículo."); return; }
    if (!(price >= 0)) { setMessage("Precio inválido."); return; }
    if (!(qty > 0)) { setMessage("Cantidad inválida."); return; }
    const key = `manual-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setChargeCart((current) => [...current, { key, name: desc, unit: manualUnit, quantity: qty, unitPrice: price }]);
    setManualDesc("");
    setManualPrice("");
    setManualQty("1");
    setManualUnit("unit");
    setShowManualForm(false);
  }

  function updateChargeItemQty(key: string, raw: string) {
    const parsed = Number(raw);
    setChargeCart((current) => current.map((l) => (l.key === key ? { ...l, quantity: l.unit === "kg" ? parsed : Math.round(parsed) } : l)));
  }

  /** Pesa el renglón con la báscula: los kilos van directo a la cantidad. */
  async function weighChargeLine(key: string) {
    if (!bascula || weighingKey) return;
    setWeighingKey(key);
    try {
      const kg = await readBasculaWeight(bascula);
      setChargeCart((current) => current.map((l) => (l.key === key ? { ...l, quantity: kg } : l)));
      setMessage(`Báscula: ${kg.toLocaleString("es-AR")} kg.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo leer la báscula.");
    } finally {
      setWeighingKey(null);
    }
  }

  function removeChargeItem(key: string) {
    setChargeCart((current) => current.filter((l) => l.key !== key));
  }

  const chargeTotal = chargeCart.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0);

  const [message, setMessage] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const { profile } = useAuth();
  // Remito R con CAI (migración 147): plan Full y un CAI cargado en Facturas.
  const remitoR = useRemitoREnabled(planAllows(profile, "full"));
  // Remito Electrónico Cárnico (migración 202, plan Full): si la empresa lo tiene activo, uno por venta (Della Finca, 2026-12-01).
  const recEnabled = useRecEnabled(planAllows(profile, "full") && can(profile, "invoicing.manage"));
  const salesDetail = Boolean(profile?.features?.includes("ventas_detalle"));
  // Cajas con etiqueta del frigorífico (migración 198): se leen igual que en Mostrador si la empresa las usa.
  const { formats: boxFormats } = useBoxLabelFormats(Boolean(profile?.features?.includes("etiquetas_caja")));
  const canCheques = isSupabaseConfigured && canAccessPage(profile, "cheques");
  // Sin "customers.payments" (ej. la cajera): carga ventas a cuenta, pero no registra, edita ni borra pagos.
  const canPayments = can(profile, "customers.payments");
  const chargeAdjustment = salesDetail ? Math.round((chargeAdjKind === "descuento" ? -1 : 1) * (parseAmount(chargeAdjAmount || "0") || 0)) : 0;
  const finalChargeTotal = Math.round(chargeTotal) + chargeAdjustment;
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Rediseño 2026-11-02: alta de cliente plegada, una sola acción a la vez (venta / pago / saldo anterior).
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [action, setAction] = useState<"charge" | "payment" | "opening">("charge");
  const [ledgerRange, setLedgerRange] = useState<LedgerRange>("all");

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [locality, setLocality] = useState("");
  const [province, setProvince] = useState("");

  const [editingCustomer, setEditingCustomer] = useState(false);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editNotesField, setEditNotesField] = useState("");
  const [editLocality, setEditLocality] = useState("");
  const [editProvince, setEditProvince] = useState("");
  const [editTermDays, setEditTermDays] = useState("");
  const [editActive, setEditActive] = useState(true);

  const [chargeDate, setChargeDate] = useState(todayIso());

  const [paymentDate, setPaymentDate] = useState(todayIso());
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentAccountId, setPaymentAccountId] = useState("");
  const [paymentCheque, setPaymentCheque] = useState<ChequeForm>(EMPTY_CHEQUE);
  const [paymentNotes, setPaymentNotes] = useState("");

  const [editingRowKey, setEditingRowKey] = useState<string | null>(null);
  const [editDate, setEditDate] = useState("");
  const [editAmount, setEditAmount] = useState("");
  const [editReason, setEditReason] = useState("");
  const [editAccountId, setEditAccountId] = useState("");
  const [editNotes, setEditNotes] = useState("");

  const selectedCustomer = customers.find((c) => c.id === selectedId) ?? null;
  const activePriceLists = priceLists.filter((l) => l.active);
  const customerList = activeList(priceLists, selectedCustomer?.priceListId);
  // Precio de la venta a cuenta: lista del cliente → zona del local → minorista (igual que la base).
  const chargeListId = chargePriceListId(priceLists, selectedCustomer?.priceListId, branchZone?.id);
  const chargePriceName = customerList?.name ?? (branchZone ? `zona ${branchZone.name}` : "Minorista");
  const canSetPriceList = activePriceLists.length > 0 && (profile?.role === "owner" || profile?.role === "admin");
  const canEditTaxData = profile?.role === "owner" || profile?.role === "admin" || profile?.role === "manager";

  // Si cambia el cliente (o su lista, o la zona del local), los productos ya cargados en la venta toman su precio.
  useEffect(() => {
    setChargeCart((current) =>
      current.map((l) => {
        const product = l.productId ? products.find((p) => p.id === l.productId) : undefined;
        return product ? { ...l, unitPrice: productPrice(product, chargeListId) } : l;
      })
    );
  }, [chargeListId, products]);

  // Datos fiscales del cliente (los de su última factura) para no volver a escribirlos.
  useEffect(() => {
    setInvoicingCharge(null);
    if (!selectedId) return;
    const name = customers.find((c) => c.id === selectedId)?.name ?? "";
    setNewInvoiceDraft({ ...emptyInvoiceDraft(), name });
    void getCustomerTaxData(selectedId).then((d) =>
      setNewInvoiceDraft((cur) => ({ ...cur, doc: d.taxId, customerCondition: d.taxCondition ?? cur.customerCondition }))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const [search, setSearch] = useState("");
  const [listFilter, setListFilter] = useState<CustomerFilter>("all");
  const today = todayIso();
  const visibleCustomers = useMemo(() => filterAndSortCustomers(customers, search, listFilter, today), [customers, search, listFilter, today]);
  const statusCounts = useMemo(() => countByStatus(customers, today), [customers, today]);
  // Suma de lo que deben todos (pedido de Martínez, 2026-10-21): solo saldos a cobrar, no los "a favor".
  const totalOwed = useMemo(() => customers.reduce((sum, c) => (c.balance >= 1 ? sum + c.balance : sum), 0), [customers]);

  useEffect(() => {
    if (selectedCustomer) {
      setEditName(selectedCustomer.name);
      setEditPhone(selectedCustomer.phone ?? "");
      setEditNotesField(selectedCustomer.notes ?? "");
      setEditLocality(selectedCustomer.locality ?? "");
      setEditProvince(selectedCustomer.province ?? "");
      setEditTermDays(selectedCustomer.paymentTermDays ? String(selectedCustomer.paymentTermDays) : "");
      setEditActive(selectedCustomer.active);
      setEditPriceListId(selectedCustomer.priceListId ?? "");
      setEditTaxId(selectedCustomer.taxId ?? "");
      setEditTaxCondition((selectedCustomer.taxCondition as CustomerCondition | undefined) ?? "");
      setEditIibbRate(selectedCustomer.iibbPerceptionRate === undefined ? "" : String(selectedCustomer.iibbPerceptionRate).replace(".", ","));
      setEditingCustomer(false);
    }
  }, [selectedCustomer]);

  function selectCustomer(id: string) {
    setSelectedId(id);
    void loadDetail(id);
  }

  // Arranca con el primero de la lista elegido (el que más debe, según el orden): la derecha nunca queda vacía.
  useEffect(() => {
    if (!selectedId && visibleCustomers.length > 0) selectCustomer(visibleCustomers[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, visibleCustomers]);

  /** Sin ventas ni pagos se borra; con historia queda dado de baja (sale de la lista, se guarda todo). */
  async function handleDeleteCustomer() {
    if (busy || !selectedCustomer) return;
    const debt = balance && Math.abs(balance.balance) >= 1 ? ` Ojo: tiene saldo de ${formatMoney(balance.balance)}.` : "";
    if (!window.confirm(`¿Eliminar a ${selectedCustomer.name}?${debt} Si ya tuvo ventas o pagos, no se borra: queda dado de baja y se guarda su historia.`)) return;
    setBusy(true);
    try {
      const name = selectedCustomer.name;
      const result = isSupabaseConfigured ? await deleteCustomer(selectedCustomer.id) : "deleted";
      setEditingCustomer(false);
      setSelectedId(null);
      await reload();
      setMessage(result === "deleted" ? `${name} eliminado.` : `${name} tenía ventas o pagos: quedó dado de baja (ya no aparece en la lista) y su historia se guarda.`);
    } catch (err) {
      const raw = err instanceof Error ? err.message : typeof err === "object" && err !== null && "message" in err ? String((err as { message: unknown }).message) : "";
      setMessage(raw || "No se pudo eliminar el cliente.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateCustomer() {
    if (busy || !selectedCustomer) return;
    setBusy(true);
    try {
      if (!editName.trim()) throw new Error("El nombre es obligatorio.");
      const termDays = editTermDays.trim() ? Number(editTermDays) : undefined;
      if (termDays !== undefined && (!Number.isFinite(termDays) || termDays <= 0)) throw new Error("El plazo tiene que ser un número mayor que cero.");
      await update({
        id: selectedCustomer.id,
        name: editName.trim(),
        phone: editPhone.trim() || undefined,
        notes: editNotesField.trim() || undefined,
        locality: editLocality.trim() || undefined,
        province: editProvince.trim() || undefined,
        paymentTermDays: termDays,
        active: editActive
      });
      if (canSetPriceList && editPriceListId !== (selectedCustomer.priceListId ?? "")) {
        await setCustomerPriceList(selectedCustomer.id, editPriceListId || null);
        await reload();
      }
      if (canEditTaxData) {
        const rate = taxRateFromInput(editIibbRate);
        const changed =
          cleanCuit(editTaxId) !== cleanCuit(selectedCustomer.taxId ?? "") ||
          (editTaxCondition || undefined) !== selectedCustomer.taxCondition ||
          (rate ?? undefined) !== selectedCustomer.iibbPerceptionRate;
        if (changed) {
          await setCustomerTaxData(selectedCustomer.id, cleanCuit(editTaxId), editTaxCondition || null, rate);
          setNewInvoiceDraft((cur) => ({ ...cur, doc: cleanCuit(editTaxId), customerCondition: editTaxCondition || cur.customerCondition }));
          await reload();
        }
      }
      setEditingCustomer(false);
      if (!editActive) setSelectedId(null);
      setMessage(editActive ? "Cliente actualizado." : "Cliente eliminado.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo actualizar el cliente.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!salesDetail || charges.length === 0) {
      setLedgerItems({});
      return;
    }
    void listChargeItemsForCharges(charges.map((c) => c.id))
      .then((list) => {
        const grouped: Record<string, ChargeItemDetail[]> = {};
        for (const item of list) (grouped[item.chargeId] ??= []).push(item);
        setLedgerItems(grouped);
      })
      .catch(() => setLedgerItems({}));
  }, [charges, salesDetail]);

  const ledger = useMemo<LedgerRow[]>(() => {
    const rows: Omit<LedgerRow, "balance">[] = [
      ...charges.map((c) => {
        const items = salesDetail ? ledgerItems[c.id] ?? [] : [];
        const adjustment = chargeAdjustmentOf(c.amount, items);
        const lines = items.map((i) => `${i.name}: ${formatQty(i.quantity)}${i.unit ? ` ${DETAIL_UNIT[i.unit] ?? i.unit}` : ""} × ${formatMoney(i.unitPrice)} = ${formatMoney(i.lineTotal)}`);
        if (adjustment !== 0) lines.push(adjustmentLabel(adjustment));
        return {
          key: `charge-${c.id}`,
          type: "charge" as const,
          id: c.id,
          date: c.chargeDate,
          detail: c.perceptionInvoiceId ? c.reason : `Venta · ${c.reason}`,
          debit: c.amount,
          credit: 0,
          lines: lines.length > 0 ? lines : undefined,
          perception: Boolean(c.perceptionInvoiceId)
        };
      }),
      ...payments.map((p) => ({
        key: `payment-${p.id}`,
        type: "payment" as const,
        id: p.id,
        date: p.paymentDate,
        detail: `Pago · ${p.accountName ?? "-"}${p.notes ? ` · ${p.notes}` : ""}`,
        debit: 0,
        credit: p.amount
      }))
    ].sort((a, b) => a.date.localeCompare(b.date));

    let running = 0;
    return rows.map((row) => {
      running += row.debit - row.credit;
      return { ...row, balance: running };
    });
  }, [charges, payments, ledgerItems, salesDetail]);

  async function handleCreateCustomer() {
    if (busy) return;
    setBusy(true);
    try {
      if (!name.trim()) throw new Error("El nombre es obligatorio.");
      const result = await create({
        name: name.trim(),
        phone: phone.trim() || undefined,
        notes: notes.trim() || undefined,
        locality: locality.trim() || undefined,
        province: province.trim() || undefined
      });
      if (canSetPriceList && newPriceListId) {
        await setCustomerPriceList(result.id, newPriceListId);
        await reload();
      }
      if (canEditTaxData && (cleanCuit(newTaxId) || newTaxCondition)) {
        try {
          await setCustomerTaxData(result.id, cleanCuit(newTaxId), newTaxCondition || null, null);
          await reload();
        } catch (err) {
          setMessage(`Cliente creado, pero el CUIT no se guardó: ${err instanceof Error ? err.message : "error"}. Cargalo en Editar.`);
        }
      }
      const opening = parseAmount(openingBalance || "0") || 0;
      if (opening > 0) {
        await addCharge({ customerId: result.id, chargeDate: todayIso(), amount: opening, reason: "Saldo anterior" });
        await reload();
      }
      setName("");
      setPhone("");
      setNotes("");
      setLocality("");
      setProvince("");
      setOpeningBalance("");
      setShowNewCustomer(false);
      setNewPriceListId("");
      setNewTaxId("");
      setNewTaxCondition("");
      selectCustomer(result.id);
      const created = result.number !== undefined ? `Cliente creado: es el N.º ${result.number}.` : "Cliente creado.";
      setMessage(opening > 0 ? `${created} Arranca debiendo ${formatMoney(opening)} (saldo anterior).` : created);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo crear el cliente.");
    } finally {
      setBusy(false);
    }
  }

  /** La factura viva (pendiente o autorizada) de una venta en cuenta corriente. */
  function invoiceForCharge(chargeId: string): Invoice | undefined {
    return chargeInvoices.find((i) => i.customerChargeId === chargeId && i.kind === "factura" && i.status !== "rechazada");
  }

  /** Pide la factura de una venta ya registrada y, si ARCA la autoriza, la deja lista para imprimir. */
  async function invoiceCharge(chargeId: string, draft: InvoiceDraft, sale: { date: string; reason: string; amount: number; items: CustomerChargeItem[] }): Promise<string> {
    const { invoiceId, letter, iibbPerception } = await requestChargeInvoice(chargeId, draft);
    // Con percepción de IIBB aparece un renglón nuevo en la cuenta: se vuelve a leer.
    if (iibbPerception > 0 && selectedId) await loadDetail(selectedId);
    const perceptionText = iibbPerception > 0 ? ` Lleva ${formatMoney(iibbPerception)} de percepción de IIBB, que quedó en su cuenta.` : "";
    const outcome = (await authorizeInvoices(invoiceId)).find((r) => r.id === invoiceId);
    const list = await listChargeInvoices(charges.map((c) => c.id).concat(chargeId));
    setChargeInvoices(list);
    const inv = list.find((i) => i.id === invoiceId);
    if (outcome?.status === "autorizada" && inv && fiscal) {
      const print = invoicePrintFrom(inv, fiscal);
      if (print) setPrintCharge({ ...sale, invoice: print });
      return `Factura ${letter} autorizada por ARCA (CAE ${outcome.cae}).${perceptionText} El remito sigue en el botón Remito.`;
    }
    if (outcome?.status === "rechazada") {
      if (iibbPerception > 0 && selectedId) await loadDetail(selectedId);
      return `ARCA rechazó la factura: ${outcome.message ?? "sin motivo"}`;
    }
    return `Factura ${letter} pedida, pero ARCA todavía no respondió. Se reintenta desde Facturas.${perceptionText}`;
  }

  async function handleInvoiceExisting(row: LedgerRow) {
    if (!invoicingCharge || !fiscal) return;
    const error = invoiceDraftError(fiscal.taxCondition, invoicingCharge.draft, row.debit);
    if (error) {
      setMessage(error);
      return;
    }
    setBusy(true);
    try {
      const items = await loadChargeItems(row.id);
      const text = await invoiceCharge(row.id, invoicingCharge.draft, { date: row.date, reason: row.detail, amount: row.debit, items });
      setInvoicingCharge(null);
      setMessage(text);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo pedir la factura.");
    } finally {
      setBusy(false);
    }
  }

  async function handleShowInvoice(row: LedgerRow, inv: Invoice) {
    if (!fiscal) return;
    setRemitoBusyId(row.id);
    try {
      const print = invoicePrintFrom(inv, fiscal);
      if (!print) return;
      const items = await loadChargeItems(row.id);
      setPrintCharge({ date: row.date, reason: row.detail, amount: row.debit, items, invoice: print });
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo cargar la factura.");
    } finally {
      setRemitoBusyId(null);
    }
  }

  async function handleAddCharge() {
    if (busy) return;
    const wantsInvoice = Boolean(fiscal?.enabled && newInvoiceDraft.wanted);
    if (wantsInvoice && fiscal) {
      const invoiceError = invoiceDraftError(fiscal.taxCondition, newInvoiceDraft, chargeTotal);
      if (invoiceError) {
        setMessage(invoiceError);
        return;
      }
    }
    setBusy(true);
    try {
      if (!selectedCustomer) return;
      if (chargeCart.length === 0) throw new Error("Agregá al menos un producto.");
      if (salesDetail && finalChargeTotal <= 0) throw new Error("Con ese descuento la venta queda en cero o menos.");
      const cartSnapshot = chargeCart;
      const adjustmentSnapshot = chargeAdjustment;
      const noteSnapshot = chargeNote.trim();
      const result = await addChargeWithItems({
        customerId: selectedCustomer.id,
        chargeDate,
        items: cartSnapshot.map((l) =>
          l.productId
            ? { productId: l.productId, quantity: l.quantity }
            : { description: l.name, unitPrice: l.unitPrice, quantity: l.quantity }
        ),
        reason: noteSnapshot || undefined,
        adjustment: adjustmentSnapshot || undefined
      });
      setChargeCart([]);
      setChargeNote("");
      setChargeAdjAmount("");
      setMessage("Venta registrada -- se descontó el stock, igual que en el Mostrador.");
      // Se muestra el remito de ESTA venta al toque -- la mercadería tiene
      // que salir con la boleta en el momento, no buscarla después en el
      // historial (ahí es fácil confundir la de hoy con una vieja).
      const sale = {
        date: chargeDate,
        reason: noteSnapshot || cartSnapshot.map((l) => l.name).join(", "),
        amount: result.amount,
        items: cartSnapshot.map((l) => ({
          id: l.key,
          productName: l.name,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          lineTotal: l.quantity * l.unitPrice
        })),
        adjustment: adjustmentSnapshot || undefined
      };
      setPrintCharge(sale);
      if (wantsInvoice) {
        const draft = newInvoiceDraft;
        setNewInvoiceDraft((cur) => ({ ...cur, wanted: false }));
        try {
          setMessage(`Venta registrada. ${await invoiceCharge(result.id, draft, sale)}`);
        } catch (err) {
          setMessage(`Venta registrada, pero la factura no se pudo pedir (${err instanceof Error ? err.message : "error"}). Tocá Facturar en el movimiento.`);
        }
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo registrar la venta.");
    } finally {
      setBusy(false);
    }
  }

  /** El remito se arma al toque con lo que ya está guardado (los items de
   * la venta) -- no hace falta cargar nada de nuevo, solo traerlos. */
  async function handleShowRemito(row: LedgerRow) {
    setRemitoBusyId(row.id);
    try {
      const items = await loadChargeItems(row.id);
      if (items.length === 0) {
        setMessage("Esta venta no tiene detalle de productos (se cargó con el formulario viejo de monto + texto).");
        return;
      }
      const adjustment = salesDetail ? chargeAdjustmentOf(row.debit, items) : 0;
      setPrintCharge({ date: row.date, reason: row.detail, amount: row.debit, items, adjustment: adjustment || undefined });
    } catch (err) {
      // Detalle crudo del error -- para diagnosticar sin acceso a la base,
      // ya que el mensaje "lindo" de más abajo no alcanzó para ver la causa
      // real la primera vez que esto falló.
      const raw = err instanceof Error ? err.message : typeof err === "object" && err !== null ? JSON.stringify(err) : String(err);
      const code = (err as { code?: string })?.code;
      setMessage(`No se pudo cargar el detalle de la venta. [detalle: ${raw}${code ? ` · code ${code}` : ""}]`);
    } finally {
      setRemitoBusyId(null);
    }
  }

  /** Lo que el cliente ya debía antes de usar el sistema: un movimiento "Saldo anterior" (sin stock ni caja). */
  async function handleOpeningBalance() {
    if (busy || !selectedCustomer) return;
    const amount = parseAmount(openingAmount || "0") || 0;
    if (amount <= 0) {
      setMessage("Poné cuánto te debía el cliente antes de empezar con el sistema.");
      return;
    }
    setBusy(true);
    try {
      await addCharge({ customerId: selectedCustomer.id, chargeDate: openingDate, amount, reason: "Saldo anterior" });
      await reload();
      setOpeningAmount("");
      setShowOpening(false);
      setMessage(`Saldo anterior de ${formatMoney(amount)} cargado a ${selectedCustomer.name}.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo cargar el saldo anterior.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRegisterPayment() {
    if (busy) return;
    setBusy(true);
    try {
      if (!selectedCustomer) return;
      const amount = parseAmount(paymentAmount);
      if (!Number.isFinite(amount) || amount <= 0) throw new Error("Ingresá un monto válido.");
      if (!paymentAccountId) throw new Error("Elegí a qué cuenta entra el pago.");
      if (paymentAccountId === CHEQUE_OPTION) {
        const read = readChequeForm(paymentCheque, paymentAmount);
        if ("error" in read) throw new Error(read.error);
        if (!branchId) throw new Error("Tu usuario no tiene sucursal asignada.");
        const result = await receiveCustomerCheque({
          customerId: selectedCustomer.id,
          branchId,
          receivedOn: paymentDate,
          amount: read.amount,
          number: paymentCheque.number.trim(),
          bank: paymentCheque.bank.trim() || undefined,
          payDate: paymentCheque.payDate,
          echeq: paymentCheque.echeq,
          drawerName: paymentCheque.drawerName.trim() || undefined,
          drawerCuit: cleanCuit(paymentCheque.drawerCuit) || undefined,
          notes: paymentNotes.trim() || undefined
        });
        await loadDetail(selectedCustomer.id);
        setPaymentAmount("");
        setPaymentAccountId("");
        setPaymentNotes("");
        setPaymentCheque(EMPTY_CHEQUE);
        setMessage(`Cheque cargado (queda en Finanzas → Bancos → Cheques).${result.balance !== null ? ` Saldo restante: ${formatMoney(result.balance)}.` : ""}`);
        return;
      }
      const result = await registerPayment({
        customerId: selectedCustomer.id,
        paymentDate,
        amount,
        accountId: paymentAccountId,
        notes: paymentNotes.trim() || undefined
      });
      setPaymentAmount("");
      setPaymentAccountId("");
      setPaymentNotes("");
      setMessage(`Pago registrado. Saldo restante: ${formatMoney(result.balance)}.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo registrar el pago.");
    } finally {
      setBusy(false);
    }
  }

  function startEditRow(row: LedgerRow) {
    setEditingRowKey(row.key);
    setEditDate(row.date);
    if (row.type === "charge") {
      const charge = charges.find((c) => c.id === row.id);
      setEditAmount(String(charge?.amount ?? ""));
      setEditReason(charge?.reason ?? "");
    } else {
      const payment = payments.find((p) => p.id === row.id);
      setEditAmount(String(payment?.amount ?? ""));
      setEditAccountId(payment?.accountId ?? "");
      setEditNotes(payment?.notes ?? "");
    }
  }

  async function handleSaveRow(row: LedgerRow) {
    if (busy) return;
    setBusy(true);
    try {
      if (!selectedCustomer) return;
      const amount = parseAmount(editAmount);
      if (!Number.isFinite(amount) || amount <= 0) throw new Error("Ingresá un monto válido.");

      if (row.type === "charge") {
        if (!editReason.trim()) throw new Error("Ingresá un detalle.");
        await editCharge(selectedCustomer.id, { id: row.id, chargeDate: editDate, amount, reason: editReason.trim() });
      } else {
        if (!editAccountId) throw new Error("Elegí a qué cuenta entra el pago.");
        await editPayment(selectedCustomer.id, {
          id: row.id,
          paymentDate: editDate,
          amount,
          accountId: editAccountId,
          notes: editNotes.trim() || undefined
        });
      }
      setEditingRowKey(null);
      setMessage(row.type === "charge" ? "Venta actualizada." : "Pago actualizado.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo guardar el cambio.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteRow(row: LedgerRow) {
    if (busy) return;
    const label = row.type === "charge" ? "esta venta" : "este pago";
    if (!window.confirm(`¿Seguro que querés borrar ${label}? No se puede deshacer.`)) return;
    setBusy(true);
    try {
      if (!selectedCustomer) return;
      if (row.type === "charge") {
        await removeCharge(selectedCustomer.id, row.id);
        setMessage("Venta borrada.");
      } else {
        await removePayment(selectedCustomer.id, row.id);
        setMessage("Pago borrado.");
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo borrar.");
    } finally {
      setBusy(false);
    }
  }

  function handlePrint() {
    window.print();
  }

  async function handleDownloadPdf() {
    if (!selectedCustomer || pdfBusy) return;
    setPdfBusy(true);
    setMessage("");
    try {
      const business = await getCompanyName(profile?.company_id).catch(() => "");
      await downloadCustomerStatementPdf({
        business,
        customerName: selectedCustomer.name,
        customerNumber: selectedCustomer.number,
        phone: selectedCustomer.phone,
        location: [selectedCustomer.locality, selectedCustomer.province].filter(Boolean).join(", "),
        issuedAt: todayIso(),
        rows: ledger
      });
    } catch {
      setMessage("No se pudo armar el PDF. Probá de nuevo.");
    } finally {
      setPdfBusy(false);
    }
  }

  const ledgerCutoff = ledgerRange === "all" ? null : addDaysIso(today, ledgerRange === "month" ? -30 : -90);
  const visibleLedger = ledgerCutoff ? ledger.filter((row) => row.date.slice(0, 10) >= ledgerCutoff) : ledger;
  const owed = balance?.balance ?? 0;

  return (
    <>
      <header className="page-header no-print">
        <div>
          <p className="eyebrow">CLIENTES</p>
          <h1>Clientes y cuenta corriente</h1>
          <p className="muted">Clientes a los que les vendés fiado (mayoristas, etc.): elegí uno de la lista y a la derecha le cargás una venta o un pago.</p>
        </div>
      </header>

      {message && <div className="message no-print">{message}</div>}
      {error && <div className="message warning no-print">{error}</div>}

      <div className="ws-layout">
        <section className="panel ws-list no-print">
          <div className="panel-title">
            <h2>Clientes <span className="badge">{customers.length}</span></h2>
            {!showNewCustomer && <button className="secondary" onClick={() => setShowNewCustomer(true)}>+ Nuevo</button>}
          </div>

          {showNewCustomer && (
            <div className="form-box" style={{ marginBottom: 12 }}>
              <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>Cliente nuevo</h3>
              <div className="form-grid">
                <label>Nombre<input value={name} onChange={(e) => setName(e.target.value)} /></label>
                <label>Teléfono (opcional)<input value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
                <label>Localidad (opcional)<input value={locality} onChange={(e) => setLocality(e.target.value)} /></label>
                <label>Provincia (opcional)<input value={province} onChange={(e) => setProvince(e.target.value)} /></label>
                <label>Nota (opcional)<input value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
                <label title="Si el cliente ya te debía antes de usar el sistema, poné cuánto. Queda como primer movimiento de su cuenta.">
                  Saldo anterior (opcional)
                  <input type="text" inputMode="decimal" placeholder="Lo que ya te debe" value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} />
                </label>
                {canEditTaxData && (
                  <>
                    <label title="Para la factura A o B: el sistema elige la letra solo">
                      CUIT o DNI (opcional)
                      <input inputMode="numeric" placeholder="30-71234567-8" value={newTaxId} onChange={(e) => setNewTaxId(e.target.value)} />
                    </label>
                    <label>
                      Condición de IVA
                      <select value={newTaxCondition} onChange={(e) => setNewTaxCondition(e.target.value as CustomerCondition | "")}>
                        <option value="">Sin cargar</option>
                        {(Object.keys(CUSTOMER_CONDITION_LABEL) as CustomerCondition[]).map((k) => (
                          <option key={k} value={k}>{CUSTOMER_CONDITION_LABEL[k]}</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                {canSetPriceList && (
                  <label title="Con una lista, sus ventas salen solas a esos precios">
                    Precio
                    <select value={newPriceListId} onChange={(e) => setNewPriceListId(e.target.value)}>
                      <option value="">Minorista</option>
                      {activePriceLists.map((l) => (
                        <option key={l.id} value={l.id}>{l.name}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <div className="form-actions">
                <button disabled={busy} onClick={handleCreateCustomer}>Agregar cliente</button>
                <button className="secondary" onClick={() => setShowNewCustomer(false)}>Cancelar</button>
              </div>
            </div>
          )}

          {!loading && statusCounts.owes > 0 && (
            <p className="ws-list-total">Te deben <b>{formatMoney(totalOwed)}</b> entre {statusCounts.owes} {statusCounts.owes === 1 ? "cliente" : "clientes"}</p>
          )}
          <input style={{ width: "100%", marginBottom: 8 }} placeholder="Buscar por número, nombre, teléfono o localidad" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="ws-chips">
            {(
              [
                ["all", `Todos (${statusCounts.all})`],
                ["owes", `Deben (${statusCounts.owes})`],
                ["overdue", `Atrasados (${statusCounts.overdue})`],
                ["clear", `Al día (${statusCounts.clear})`]
              ] as [CustomerFilter, string][]
            ).map(([value, label]) => (
              <button key={value} className={listFilter === value ? "ws-chip active" : "ws-chip"} onClick={() => setListFilter(value)}>
                {label}
              </button>
            ))}
          </div>
          {loading && <p className="muted">Cargando…</p>}
          <div className="ws-list-items">
            {visibleCustomers.map((c) => {
              const status = customerStatus(c, today);
              return (
                <button key={c.id} className={c.id === selectedId ? "ws-item active" : "ws-item"} onClick={() => selectCustomer(c.id)}>
                  <span className="ws-item-main">
                    <b>{c.name}</b>
                    <small>
                      {c.number !== undefined ? `N.º ${c.number} · ` : ""}
                      {c.lastActivityDate ? formatShortDate(c.lastActivityDate) : "sin movimientos"}
                      {activeList(priceLists, c.priceListId) ? ` · ${activeList(priceLists, c.priceListId)!.name}` : ""}
                    </small>
                  </span>
                  <span className="ws-item-side">
                    <b className={status === "clear" ? "num-positive" : "num-negative"}>{formatMoney(c.balance)}</b>
                    {status === "overdue" && <span className="badge danger">Atrasado</span>}
                    {status === "clear" && c.balance <= -1 && <span className="badge ok">A favor</span>}
                  </span>
                </button>
              );
            })}
          </div>
          {customers.length === 0 && !loading && <p className="muted">Todavía no cargaste ningún cliente.</p>}
          {customers.length > 0 && visibleCustomers.length === 0 && <p className="muted">Ningún cliente coincide con la búsqueda.</p>}
        </section>

        <section className={`panel ws-main${printCharge ? "" : " print-area"}`}>
          {!selectedCustomer && <p className="muted">Elegí un cliente de la lista para ver su cuenta.</p>}
          {selectedCustomer && (
            <>
              <div className="ws-head">
                <div>
                  <h2>{selectedCustomer.name}</h2>
                  <p className="muted">
                    {[
                      selectedCustomer.number !== undefined ? `N.º ${selectedCustomer.number}` : "",
                      selectedCustomer.phone ?? "",
                      [selectedCustomer.locality, selectedCustomer.province].filter(Boolean).join(", "),
                      activePriceLists.length > 0 || branchZone ? `Precio ${chargePriceName}` : "",
                      selectedCustomer.paymentTermDays ? `Paga a ${selectedCustomer.paymentTermDays} días` : "",
                      selectedCustomer.taxId ? `${selectedCustomer.taxId.length === 11 ? "CUIT" : "DNI"} ${selectedCustomer.taxId}` : "",
                      selectedCustomer.taxCondition ? CUSTOMER_CONDITION_LABEL[selectedCustomer.taxCondition as CustomerCondition] ?? "" : ""
                    ].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="row-actions no-print">
                  <button className="secondary" onClick={() => setEditingCustomer((v) => !v)}>Editar</button>
                  <button className="secondary" disabled={pdfBusy || ledger.length === 0} onClick={handleDownloadPdf}>{pdfBusy ? "Armando PDF…" : "PDF"}</button>
                  <button className="secondary" onClick={handlePrint}>Imprimir</button>
                </div>
              </div>

              {editingCustomer && (
                <div className="form-box no-print" style={{ marginTop: 12 }}>
                  <div className="form-grid">
                    <label>Nombre<input value={editName} onChange={(e) => setEditName(e.target.value)} /></label>
                    <label>Teléfono<input value={editPhone} onChange={(e) => setEditPhone(e.target.value)} /></label>
                    <label>Localidad<input value={editLocality} onChange={(e) => setEditLocality(e.target.value)} /></label>
                    <label>Provincia<input value={editProvince} onChange={(e) => setEditProvince(e.target.value)} /></label>
                    <label>Nota<input value={editNotesField} onChange={(e) => setEditNotesField(e.target.value)} /></label>
                    <label>Plazo de pago (días)<input type="number" value={editTermDays} onChange={(e) => setEditTermDays(e.target.value)} /></label>
                    {canSetPriceList && (
                      <label title="Con una lista, sus ventas salen solas a esos precios">
                        Precio
                        <select value={editPriceListId} onChange={(e) => setEditPriceListId(e.target.value)}>
                          <option value="">Minorista</option>
                          {activePriceLists.map((l) => (
                            <option key={l.id} value={l.id}>{l.name}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    {canEditTaxData && (
                      <>
                        <label title="Para la factura A o B: el sistema elige la letra solo">
                          CUIT o DNI
                          <input inputMode="numeric" placeholder="30-71234567-8" value={editTaxId} onChange={(e) => setEditTaxId(e.target.value)} />
                        </label>
                        <label>
                          Condición de IVA
                          <select value={editTaxCondition} onChange={(e) => setEditTaxCondition(e.target.value as CustomerCondition | "")}>
                            <option value="">Sin cargar</option>
                            {(Object.keys(CUSTOMER_CONDITION_LABEL) as CustomerCondition[]).map((k) => (
                              <option key={k} value={k}>{CUSTOMER_CONDITION_LABEL[k]}</option>
                            ))}
                          </select>
                        </label>
                        <label title="La alícuota del padrón de este cliente. Vacío = la general de Contable → Facturas; 0 = no se le percibe">
                          Percepción IIBB (%)
                          <input inputMode="decimal" placeholder="La general" value={editIibbRate} onChange={(e) => setEditIibbRate(e.target.value)} />
                        </label>
                      </>
                    )}
                    <label>
                      Estado
                      <select value={editActive ? "1" : "0"} onChange={(e) => setEditActive(e.target.value === "1")}>
                        <option value="1">Activo</option>
                        <option value="0">Dado de baja</option>
                      </select>
                    </label>
                  </div>
                  <div className="form-actions">
                    <button disabled={busy} onClick={handleUpdateCustomer}>Guardar</button>
                    <button className="secondary" disabled={busy} onClick={() => setEditingCustomer(false)}>Cancelar</button>
                    <span className="spacer" />
                    <button className="danger" disabled={busy} onClick={() => void handleDeleteCustomer()}>Eliminar cliente</button>
                  </div>
                </div>
              )}

              <div className="ws-summary">
                <div className={owed >= 1 ? "bad" : owed <= -1 ? "good" : ""}>
                  <span>{owed <= -1 ? "Tiene a favor" : "Debe hoy"}</span>
                  <strong>{formatMoney(Math.abs(owed))}</strong>
                </div>
                <div><span>Le vendiste (total)</span><strong>{formatMoney(balance?.totalCharged ?? 0)}</strong></div>
                <div><span>Pagó (total)</span><strong className="num-positive">{formatMoney(balance?.totalPaid ?? 0)}</strong></div>
                <div>
                  <span>Último movimiento</span>
                  <strong>{selectedCustomer.lastActivityDate ? formatShortDate(selectedCustomer.lastActivityDate) : "—"}</strong>
                  {customerStatus(selectedCustomer, today) === "overdue" && <small className="num-negative">Atrasado</small>}
                </div>
              </div>

              <div className="ws-seg no-print">
                <button className={action === "charge" ? "active" : ""} onClick={() => setAction("charge")}>+ Venta a cuenta</button>
                {canPayments && <button className={action === "payment" ? "active" : ""} onClick={() => setAction("payment")}>Registrar pago</button>}
                <button className={action === "opening" ? "active" : ""} onClick={() => setAction("opening")}>Saldo anterior</button>
              </div>

              {action === "charge" && (
                <div className="ws-form no-print">
                  <div className="ws-form-row">
                    <label className="ws-field">Fecha<input type="date" value={chargeDate} onChange={(e) => setChargeDate(e.target.value)} /></label>
                    <div className="pos-search-wrap ws-grow">
                      <label className="ws-field-label">Producto</label>
                      <input
                        type="text"
                        className="pos-search"
                        placeholder="Escaneá o buscá el producto que le vendés…"
                        autoComplete="off"
                        value={chargeSearch}
                        onChange={(e) => setChargeSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleChargeSearchEnter();
                          }
                        }}
                      />
                      {chargeMatches.length > 0 && (
                        <div className="pos-dropdown">
                          {chargeMatches.map((product) => (
                            <button key={product.id} type="button" className="pos-dropdown-item" onClick={() => addProductToCharge(product)}>
                              <span>{product.name} <span className="muted">({UNIT_LABELS[product.unit]})</span></span>
                              <strong>{formatMoney(productPrice(product, chargeListId))}</strong>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <button className={`secondary${showManualForm ? " active" : ""}`} onClick={() => setShowManualForm((v) => !v)}>+ Sin código</button>
                    <button
                      className={`secondary${showBascula ? " active" : ""}`}
                      title={bascula ? "Báscula conectada: cada producto por kilo tiene su botón Pesar" : "Conectar una báscula por cable para pesar las ventas grandes"}
                      onClick={() => setShowBascula((v) => !v)}
                    >
                      {bascula ? "Báscula ✓" : "Báscula"}
                    </button>
                  </div>
                  {showBascula && <BasculaSettings config={bascula} onChange={setBascula} onClose={() => setShowBascula(false)} />}
                  {products.length === 0 && (
                    <p className="muted" style={{ fontSize: 12, margin: "6px 0 0" }}>Todavía no cargaste productos: usá "+ Sin código" para cargar la venta igual.</p>
                  )}

                  {showManualForm && (
                    <div className="pos-manual-card">
                      <input placeholder="Descripción" value={manualDesc} onChange={(e) => setManualDesc(e.target.value)} style={{ flex: 1, minWidth: 160 }} />
                      <input type="text" inputMode="decimal" placeholder={manualUnit === "kg" ? "Precio /kg" : "Precio"} value={manualPrice} onChange={(e) => setManualPrice(e.target.value)} style={{ width: 100 }} />
                      <input type="text" inputMode="decimal" placeholder={manualUnit === "kg" ? "Kilos" : "Cant."} value={manualQty} onFocus={(e) => e.target.select()} onChange={(e) => setManualQty(e.target.value)} style={{ width: 70 }} />
                      <select
                        value={manualUnit}
                        onChange={(e) => {
                          const unit = e.target.value as Product["unit"];
                          setManualUnit(unit);
                          // Por kilo no arranca en "1": queda vacío para tipear los kilos (igual que Mostrador).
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

                  {chargeCart.length > 0 && (
                    <>
                      <div className="pos-cart">
                        {chargeCart.map((line) => (
                          <div className="pos-cart-row" key={line.key} style={{ gridTemplateColumns: bascula ? "1fr 74px 90px 110px 34px" : "1fr 90px 110px 34px" }}>
                            <div className="name">
                              {line.name}
                              <small>{formatMoney(line.unitPrice)} /{UNIT_LABELS[line.unit]}</small>
                            </div>
                            {bascula &&
                              (line.unit === "kg" ? (
                                <button className="secondary" disabled={weighingKey !== null} onClick={() => void weighChargeLine(line.key)}>
                                  {weighingKey === line.key ? "…" : "Pesar"}
                                </button>
                              ) : (
                                <span />
                              ))}
                            <QuantityInput className="pos-qty-input" value={line.quantity} onChange={(q) => updateChargeItemQty(line.key, String(q))} />
                            <span className="pos-line-total">{formatMoney(line.quantity * line.unitPrice)}</span>
                            <button className="pos-remove-btn" onClick={() => removeChargeItem(line.key)} aria-label="Quitar" title="Quitar">×</button>
                          </div>
                        ))}
                      </div>
                      <div className="ws-form-row" style={{ marginTop: 10 }}>
                        <input style={{ flex: "1 1 220px", minWidth: 0 }} placeholder="Nota (opcional, ej. nº de factura)" value={chargeNote} onChange={(e) => setChargeNote(e.target.value)} />
                        {salesDetail && (
                          <>
                            <select value={chargeAdjKind} onChange={(e) => setChargeAdjKind(e.target.value as "descuento" | "recargo")}>
                              <option value="descuento">Descuento</option>
                              <option value="recargo">Recargo</option>
                            </select>
                            <input type="text" inputMode="decimal" placeholder="Monto (opcional)" value={chargeAdjAmount} onChange={(e) => setChargeAdjAmount(e.target.value)} style={{ width: 150 }} />
                          </>
                        )}
                      </div>
                      {salesDetail && chargeAdjustment !== 0 && (
                        <p className="muted" style={{ fontSize: 13, margin: "6px 0 0" }}>
                          Productos {formatMoney(Math.round(chargeTotal))} {chargeAdjustment < 0 ? "−" : "+"} {formatMoney(Math.abs(chargeAdjustment))}
                        </p>
                      )}
                      {fiscal?.enabled && (
                        <InvoiceRequestFields issuer={fiscal.taxCondition} draft={newInvoiceDraft} total={chargeTotal} onChange={setNewInvoiceDraft} />
                      )}
                      <div className="ws-form-total">
                        <span>Total <b>{formatMoney(salesDetail ? finalChargeTotal : chargeTotal)}</b></span>
                        <span className="muted">Va a deber {formatMoney(owed + (salesDetail ? finalChargeTotal : chargeTotal))}</span>
                        <button className="charge-button ws-go" disabled={busy} onClick={handleAddCharge}>{busy ? "Registrando…" : "Registrar venta"}</button>
                      </div>
                    </>
                  )}
                  {chargeCart.length === 0 && <p className="muted" style={{ margin: "10px 0 0", fontSize: 13 }}>Buscá y agregá lo que le vendés. Descuenta stock y suma a su saldo, igual que el Mostrador.</p>}
                </div>
              )}

              {action === "payment" && canPayments && (
                <div className="ws-form no-print">
                  <div className="ws-form-row">
                    <label className="ws-field">Monto<input type="text" inputMode="decimal" value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)} style={{ width: 150 }} /></label>
                    <label className="ws-field">
                      Entra a
                      <select value={paymentAccountId} onChange={(e) => setPaymentAccountId(e.target.value)}>
                        <option value="">Elegí la cuenta…</option>
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>{a.name}</option>
                        ))}
                        {canCheques && <option value={CHEQUE_OPTION}>Cheque / eCheq</option>}
                      </select>
                    </label>
                    <label className="ws-field ws-grow">Nota (opcional)<input value={paymentNotes} onChange={(e) => setPaymentNotes(e.target.value)} /></label>
                    <label className="ws-field">Fecha<input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} /></label>
                    <button disabled={busy} onClick={handleRegisterPayment}>{busy ? "Registrando…" : "Registrar pago"}</button>
                  </div>
                  {paymentAccountId === CHEQUE_OPTION && (
                    <div style={{ marginTop: 10 }}>
                      <ChequeFields value={paymentCheque} onChange={setPaymentCheque} withAmount={false} />
                    </div>
                  )}
                  {(parseAmount(paymentAmount || "0") || 0) > 0 && (
                    <p className="muted" style={{ margin: "8px 0 0", fontSize: 13 }}>
                      Después del pago va a deber <b>{formatMoney(owed - (parseAmount(paymentAmount || "0") || 0))}</b>.
                    </p>
                  )}
                </div>
              )}

              {action === "opening" && (
                <div className="ws-form no-print">
                  <p className="muted" style={{ margin: "0 0 8px", fontSize: 13 }}>Lo que ya te debía antes de usar el sistema. No toca stock ni caja.</p>
                  <div className="ws-form-row">
                    <label className="ws-field">Cuánto te debía<input type="text" inputMode="decimal" value={openingAmount} onChange={(e) => setOpeningAmount(e.target.value)} style={{ width: 160 }} /></label>
                    <label className="ws-field">Fecha<input type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} /></label>
                    <button disabled={busy} onClick={handleOpeningBalance}>Cargar saldo anterior</button>
                  </div>
                </div>
              )}

              <div className="ws-box">
                <h3>
                  Cuenta corriente
                  <span className="ws-chips no-print" style={{ margin: 0 }}>
                    {(
                      [
                        ["month", "Último mes"],
                        ["quarter", "3 meses"],
                        ["all", "Todo"]
                      ] as [LedgerRange, string][]
                    ).map(([value, label]) => (
                      <button key={value} className={ledgerRange === value ? "ws-chip active" : "ws-chip"} onClick={() => setLedgerRange(value)}>{label}</button>
                    ))}
                  </span>
                </h3>
                <div className="ws-scroll">
                  <table className="data-table ws-ledger">
                    <thead>
                      <tr>
                        <th>Fecha</th>
                        <th>Concepto</th>
                        <th className="num">Venta</th>
                        <th className="num">Pago</th>
                        <th className="num">Saldo</th>
                        <th className="no-print"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleLedger.map((row) =>
                        editingRowKey === row.key ? (
                          <tr key={row.key} className="row-editor no-print">
                            <td colSpan={6}>
                              <div className="ws-form-row">
                                <input type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)} />
                                {row.type === "charge" ? (
                                  <input style={{ flex: "1 1 220px", minWidth: 0 }} placeholder="Detalle" value={editReason} onChange={(e) => setEditReason(e.target.value)} />
                                ) : (
                                  <input style={{ flex: "1 1 220px", minWidth: 0 }} placeholder="Nota" value={editNotes} onChange={(e) => setEditNotes(e.target.value)} />
                                )}
                                <input type="text" inputMode="decimal" value={editAmount} onChange={(e) => setEditAmount(e.target.value)} style={{ width: 120 }} />
                                {row.type === "payment" && (
                                  <select value={editAccountId} onChange={(e) => setEditAccountId(e.target.value)}>
                                    <option value="">Entra a…</option>
                                    {accounts.map((a) => (
                                      <option key={a.id} value={a.id}>{a.name}</option>
                                    ))}
                                  </select>
                                )}
                                <button disabled={busy} onClick={() => handleSaveRow(row)}>Guardar</button>
                                <button className="secondary" disabled={busy} onClick={() => setEditingRowKey(null)}>Cancelar</button>
                              </div>
                            </td>
                          </tr>
                        ) : (
                          <Fragment key={row.key}>
                            <tr>
                              <td className="ws-date">{formatShortDate(row.date)}</td>
                              <td className="ws-concept">
                                {row.detail}
                                {row.type === "charge" && invoiceForCharge(row.id) && <span className="badge ok" style={{ marginLeft: 6 }}>{invoiceLabel(invoiceForCharge(row.id)!)}</span>}
                                {row.lines && <small>{row.lines.join(" · ")}</small>}
                              </td>
                              <td className="num">{row.debit > 0 ? formatMoney(row.debit) : ""}</td>
                              <td className="num num-positive">{row.credit > 0 ? formatMoney(row.credit) : ""}</td>
                              <td className="num"><b>{formatMoney(row.balance)}</b></td>
                              <td className="no-print">
                                <div className="ws-row-actions">
                                  {/* El saldo anterior no tiene productos: sin remito ni factura. */}
                                  {row.type === "charge" && !row.perception && !/Saldo anterior$/.test(row.detail) && (
                                    <>
                                      <button className="secondary" disabled={remitoBusyId === row.id} onClick={() => handleShowRemito(row)}>
                                        {remitoBusyId === row.id ? "…" : "Remito"}
                                      </button>
                                      {remitoR && <RemitoRButton chargeId={row.id} customerId={selectedCustomer.id} amount={row.debit} />}
                                      {recEnabled && <RecFromChargeButton charge={{ id: row.id, customerId: selectedCustomer.id, customerName: selectedCustomer.name, date: row.date, detail: row.detail }} />}
                                      {(() => {
                                        const inv = invoiceForCharge(row.id);
                                        if (inv?.status === "autorizada") {
                                          return <button className="secondary" disabled={remitoBusyId === row.id} onClick={() => handleShowInvoice(row, inv)}>Factura</button>;
                                        }
                                        if (inv) return <span className="muted" style={{ fontSize: 12 }}>Factura pendiente</span>;
                                        if (!fiscal?.enabled) return null;
                                        return (
                                          <button
                                            className="secondary"
                                            disabled={busy}
                                            onClick={() => setInvoicingCharge(invoicingCharge?.chargeId === row.id ? null : { chargeId: row.id, draft: { ...newInvoiceDraft, wanted: true } })}
                                          >
                                            Facturar
                                          </button>
                                        );
                                      })()}
                                    </>
                                  )}
                                  {row.perception && <span className="muted" style={{ fontSize: 12 }} title="Se borra sola si anulás la factura con nota de crédito">De la factura</span>}
                                  {!row.perception && (row.type !== "payment" || canPayments) && (
                                    <>
                                      <button className="secondary" disabled={busy} onClick={() => startEditRow(row)}>Editar</button>
                                      <button className="secondary" disabled={busy} onClick={() => handleDeleteRow(row)}>Borrar</button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                            {invoicingCharge?.chargeId === row.id && fiscal && (
                              <tr className="row-editor no-print">
                                <td colSpan={6}>
                                  <InvoiceRequestFields
                                    issuer={fiscal.taxCondition}
                                    draft={invoicingCharge.draft}
                                    total={row.debit}
                                    onChange={(draft) => setInvoicingCharge({ chargeId: row.id, draft: { ...draft, wanted: true } })}
                                  />
                                  <button disabled={busy} onClick={() => void handleInvoiceExisting(row)}>Pedir factura a ARCA</button>{" "}
                                  <button className="secondary" onClick={() => setInvoicingCharge(null)}>Cancelar</button>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        )
                      )}
                    </tbody>
                  </table>
                  {ledger.length === 0 && !detailLoading && <p className="muted ws-empty">Todavía no hay movimientos para este cliente.</p>}
                  {ledger.length > 0 && visibleLedger.length === 0 && <p className="muted ws-empty">No hubo movimientos en este período. Tocá "Todo" para ver los anteriores.</p>}
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {printCharge && (
        <section ref={printSectionRef} className="panel print-area" style={{ marginTop: 18 }}>
          <div className="panel-title">
            <h2>{printCharge.invoice ? "Factura" : "Remito"}</h2>
            <div className="no-print">
              <button className="secondary" onClick={handlePrint}>Imprimir</button>{" "}
              <button className="secondary" onClick={() => setPrintCharge(null)}>Cerrar</button>
            </div>
          </div>
          {printCharge.invoice && <InvoicePaperHeader invoice={printCharge.invoice} />}
          <div className="print-only-header">
            <p className="muted">{selectedCustomer?.number !== undefined ? `Cliente N.º ${selectedCustomer.number} · ` : ""}{selectedCustomer?.name}</p>
            <p className="muted">Fecha de venta: {printCharge.date}</p>
            {printCharge.reason && <p className="muted">{printCharge.reason}</p>}
          </div>
          <table className="data-table">
            <thead>
              <tr>
                <th>Producto</th>
                <th className="num">Cantidad</th>
                <th className="num">Precio unit.</th>
                <th className="num">Subtotal</th>
              </tr>
            </thead>
            <tbody>
              {printCharge.items.map((item) => (
                <tr key={item.id}>
                  <td>{item.productName}</td>
                  <td className="num">{item.quantity}</td>
                  <td className="num">{formatMoney(item.unitPrice)}</td>
                  <td className="num">{formatMoney(item.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="totals" style={{ marginTop: 12 }}>
            {printCharge.adjustment ? (
              <span>{printCharge.adjustment < 0 ? "Descuento" : "Recargo"} <b>{printCharge.adjustment < 0 ? "-" : "+"}{formatMoney(Math.abs(printCharge.adjustment))}</b></span>
            ) : null}
            <strong>Total <b>{formatMoney(printCharge.amount)}</b></strong>
          </div>
          {printCharge.invoice && <InvoicePaperFooter invoice={printCharge.invoice} />}
        </section>
      )}
    </>
  );
}
