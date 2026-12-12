import { useEffect, useMemo, useState } from "react";
import type { CarcassBatch, CarcassCut, CarcassCutTemplate, Product } from "@patagonia/domain";
import { allocateCarcassCost, marginPercent } from "@patagonia/domain";
import { carcassYield } from "./carcass-yield";
import { useCarcass } from "./useCarcass";
import { useCarcassTemplates } from "./useCarcassTemplates";
import { applyCarcassCosts, applySuggestedPrices, fillCarcassBatch, listCarcassBatchTotals, listCutControl, markCarcassBatchWeighed, saveCutCount, type CarcassBatchTotals, type CarcassFillResult } from "./carcass-service";
import { countResult, NORMAL_SHRINK_PCT, summarizeControl, type CutFlowRow } from "./carcass-control";
import { checkTemplates, overMessage } from "./carcass-template-check";
import { autoLinks, miDespieceRows, miDespieceSummary } from "./mi-despiece";
import { suggestPrices, supplierYields, yieldGap } from "./carcass-pricing";
import { useAuth } from "../auth/AuthProvider";
import { applyDefaultCarcassCuts, listDefaultCarcassCuts, type DefaultCarcassCut } from "./carcass-templates-service";
import { animalTypeLabel, buildTypeChips, carcassNorm, carcassTypeKey, findSameType, initialType } from "./carcass-types";
import { useSuppliers } from "../purchases/useSuppliers";
import { useActiveBranch } from "../branches/BranchProvider";
import { listProductsForBranch } from "../inventory/inventory-service";
import { todayIso } from "../shifts/format";
import { parseAmount } from "../../lib/money";
import { parseQuantity, quantityNumber } from "../sale/quantity";

function formatMoney(value: number) {
  return new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 }).format(value);
}

function formatKg(value: number) {
  return new Intl.NumberFormat("es-AR", { maximumFractionDigits: 3 }).format(value);
}

function formatKg1(value: number) {
  return new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 }).format(value);
}

function shortDate(iso: string) {
  const [, m, d] = iso.split("-");
  return d && m ? `${d}/${m}` : iso;
}

/** Peso de "uno típico" si el negocio no puso el suyo (solo para mostrar los cortes de siempre en kilos). */
const TYPICAL_WEIGHT: Record<string, number> = { mediares: 110, cerdo: 90, pollo: 20 };

function refWeightStorageKey(type: string) {
  return `patagonia-carcass-ref-weight-${type}`;
}

function readRefWeight(type: string): string {
  try {
    return localStorage.getItem(refWeightStorageKey(type)) ?? "";
  } catch {
    return "";
  }
}

const sameKey = (a: string, b: string) => carcassTypeKey(a) === carcassTypeKey(b);

export function Carcass() {
  const { batches, loading, error, reload: reloadBatches, saveBatch, removeBatch, cuts: loadedCuts, cutsLoading, loadCuts, saveCut, removeCut } = useCarcass();
  const { templates, reload: reloadTemplates, save: saveTemplate, remove: removeTemplate } = useCarcassTemplates();
  const { suppliers } = useSuppliers();
  const { branchId } = useActiveBranch();
  const [products, setProducts] = useState<Product[]>([]);
  const [defaults, setDefaults] = useState<DefaultCarcassCut[]>([]);
  const [totals, setTotals] = useState<Map<string, CarcassBatchTotals>>(new Map());

  const [message, setMessage] = useState("");
  const { profile } = useAuth();
  // 'costo_parejo' (migración 170, se prende desde el panel de plataforma): todos los cortes cuestan lo mismo por kilo.
  const evenCost = Boolean(profile?.features?.includes("costo_parejo"));
  const canApplyCosts = profile?.role === "owner" || profile?.role === "admin";
  const [busy, setBusy] = useState(false);

  // Qué se desposta: los botones de arriba.
  const [selectedType, setSelectedType] = useState("");
  const [extraTypes, setExtraTypes] = useState<string[]>([]);
  const [showMore, setShowMore] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newTypeName, setNewTypeName] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Panel de la derecha en lugar de la res elegida: Mi despiece, precios sugeridos o rinde por proveedor.
  const [panel, setPanel] = useState<"mi" | "precios" | "prov" | "faltan" | null>(null);
  const showTemplates = panel === "mi";
  const [targetMargin, setTargetMargin] = useState(() => Number(localStorage.getItem("despiece-margen-costo")) || 40);
  const [paidKg, setPaidKg] = useState("");
  const [showMoreOptions, setShowMoreOptions] = useState(false);
  // Etapa 4: ¿Dónde está la carne?
  const [controlDays, setControlDays] = useState(30);
  const [controlRows, setControlRows] = useState<CutFlowRow[] | null>(null);
  const [counting, setCounting] = useState(false);
  const [counts, setCounts] = useState<Record<string, string>>({});

  // Res cargada a mano (sin factura): escondida en "Más opciones".
  const [showBatchForm, setShowBatchForm] = useState(false);
  const [editingBatchId, setEditingBatchId] = useState<string | null>(null);
  const [batchDate, setBatchDate] = useState(todayIso());
  const [supplierId, setSupplierId] = useState("");
  const [totalWeight, setTotalWeight] = useState("");
  const [pricePerKg, setPricePerKg] = useState("");

  const [cutName, setCutName] = useState("");
  const [cutWeight, setCutWeight] = useState("");
  const [cutPrice, setCutPrice] = useState("");

  const [refWeight, setRefWeight] = useState("");
  const [tplName, setTplName] = useState("");
  const [tplKg, setTplKg] = useState("");
  const [tplProductId, setTplProductId] = useState("");

  useEffect(() => {
    if (!branchId) return;
    listProductsForBranch(branchId).then(setProducts).catch(() => setProducts([]));
  }, [branchId]);

  useEffect(() => {
    listDefaultCarcassCuts().then(setDefaults).catch(() => setDefaults([]));
  }, []);

  useEffect(() => {
    listCarcassBatchTotals(batches.map((b) => b.id)).then(setTotals).catch(() => setTotals(new Map()));
  }, [batches]);

  const chips = useMemo(
    () => buildTypeChips(batches.map((b) => b.animalType), [...templates.map((t) => t.animalType), ...extraTypes]),
    [batches, templates, extraTypes]
  );

  // Al abrir: el animal de la última res.
  useEffect(() => {
    if (selectedType || loading) return;
    setSelectedType(initialType(chips, batches[0]?.animalType));
  }, [chips, batches, loading, selectedType]);

  const typeBatches = useMemo(() => batches.filter((b) => sameKey(b.animalType, selectedType)), [batches, selectedType]);
  const typeTemplates = useMemo(
    () => templates.filter((t) => sameKey(t.animalType, selectedType)).sort((a, b) => a.sortOrder - b.sortOrder),
    [templates, selectedType]
  );
  const typeDefaults = useMemo(() => defaults.filter((d) => d.typeKey === carcassTypeKey(selectedType)), [defaults, selectedType]);
  const label = animalTypeLabel(selectedType);

  // Al cambiar de animal: la última res de ese animal.
  useEffect(() => {
    setSelectedId(typeBatches[0]?.id ?? null);
    setShowBatchForm(false);
    setRefWeight(readRefWeight(selectedType));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedType]);

  useEffect(() => {
    if (!selectedId && typeBatches.length > 0) setSelectedId(typeBatches[0].id);
  }, [typeBatches, selectedId]);

  useEffect(() => {
    if (selectedId) void loadCuts(selectedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const selectedBatch = typeBatches.find((b) => b.id === selectedId) ?? null;
  // Solo los de la res elegida (al cambiar de res, los de la anterior siguen un momento hasta que llegan los nuevos).
  const cuts = useMemo(() => loadedCuts.filter((c) => c.batchId === selectedId), [loadedCuts, selectedId]);

  // El costo de cada corte pasa solo a Stock (migración 123): se recargan los productos para mostrar el de hoy.
  useEffect(() => {
    if (!branchId || !selectedBatch) return;
    listProductsForBranch(branchId).then(setProducts).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cuts, selectedBatch?.totalCost]);

  const productsByNorm = useMemo(() => {
    const map = new Map<string, Product[]>();
    for (const p of products) {
      const key = carcassNorm(p.name);
      map.set(key, [...(map.get(key) ?? []), p]);
    }
    return map;
  }, [products]);
  const sortedProducts = useMemo(() => [...products].sort((a, b) => a.name.localeCompare(b.name, "es")), [products]);

  /** El producto que se llama igual que el corte, si hay uno solo. */
  function productForName(name: string): Product | undefined {
    const found = productsByNorm.get(carcassNorm(name)) ?? [];
    return found.length === 1 ? found[0] : undefined;
  }

  function totalsFor(batch: CarcassBatch): CarcassBatchTotals | undefined {
    if (batch.id === selectedBatch?.id && !cutsLoading && (cuts.length > 0 || !totals.has(batch.id))) {
      return {
        value: cuts.reduce((s, c) => s + c.lineTotal, 0),
        weight: cuts.reduce((s, c) => s + c.weight, 0),
        cuts: cuts.length,
        unpriced: cuts.filter((c) => c.unitPrice <= 0 && c.weight > 0).length,
        estimated: cuts.filter((c) => c.fromTemplate).length,
        sellableWeight: cuts.reduce((s, c) => (c.unitPrice > 0 ? s + c.weight : s), 0)
      };
    }
    return totals.get(batch.id);
  }

  function supplierName(id?: string) {
    return id ? suppliers.find((s) => s.id === id)?.name : undefined;
  }

  async function refreshTotals() {
    setTotals(await listCarcassBatchTotals(batches.map((b) => b.id)).catch(() => totals));
  }

  // ---------- Qué se desposta ----------

  function chooseType(type: string) {
    setSelectedType(type);
    setShowMore(false);
    setAdding(false);
    setMessage("");
  }

  const sameAsNew = newTypeName.trim() ? findSameType(newTypeName, chips.all) : undefined;

  function addType(useExisting: boolean) {
    const name = newTypeName.trim();
    if (!name) return;
    if (useExisting && sameAsNew) {
      chooseType(sameAsNew);
    } else {
      setExtraTypes((prev) => [...prev, name]);
      chooseType(name);
    }
    setNewTypeName("");
  }

  // ---------- Cortes de una res ----------

  const selectedTotals = selectedBatch ? totalsFor(selectedBatch) : undefined;
  const value = selectedTotals?.value ?? 0;
  const ganancia = selectedBatch ? value - selectedBatch.totalCost : 0;
  const realCosts = useMemo(() => (selectedBatch ? allocateCarcassCost(selectedBatch.totalCost, cuts, evenCost ? "average" : "value") : []), [selectedBatch, cuts, evenCost]);
  const costPerKgByProduct = useMemo(() => new Map(realCosts.map((l) => [l.productId, l.costPerKg])), [realCosts]);
  const unpricedCuts = cuts.filter((c) => c.unitPrice <= 0 && c.weight > 0).length;
  const cutsWeight = cuts.reduce((s, c) => s + c.weight, 0);
  const yieldPct = selectedBatch && selectedBatch.totalWeight > 0 ? Math.round((cutsWeight / selectedBatch.totalWeight) * 1000) / 10 : 0;
  // Cortes que repartió el sistema y nadie corrigió; 0 (con cortes) = pesada de verdad, sirve para aprender.
  const estimatedCuts = cuts.filter((c) => c.fromTemplate).length;
  const yieldInfo = selectedBatch ? carcassYield(selectedBatch.totalCost, selectedBatch.totalWeight, cuts) : null;

  async function updateCut(cut: CarcassCut, changes: Partial<Pick<CarcassCut, "weight" | "unitPrice" | "productId">>) {
    if (!selectedBatch) return;
    try {
      await saveCut({
        id: cut.id,
        batchId: selectedBatch.id,
        cutName: cut.cutName,
        productId: changes.productId ?? cut.productId,
        weight: changes.weight ?? cut.weight,
        unitPrice: changes.unitPrice ?? cut.unitPrice
      });
      setMessage("");
      void refreshTotals();
      void reloadTemplates();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo guardar el corte.");
    }
  }

  function handleWeightBlur(cut: CarcassCut, raw: string) {
    const weight = quantityNumber(raw);
    if (!Number.isFinite(weight) || weight < 0) {
      setMessage("Los kilos no son un número válido.");
      return;
    }
    if (Math.abs(weight - cut.weight) < 0.0005) return;
    // Borrar los kilos de un corte que no salió mandaba 0 y la base lo rechazaba sin explicar nada (59 errores en
    // un día, auditoría 29/10/2026). Un corte no queda en 0 kg: se ofrece quitarlo.
    if (weight === 0) {
      if (selectedBatch && window.confirm(`"${cut.cutName}" quedó en 0 kg. ¿Lo quitamos de esta res?`)) {
        void removeCut(cut.id, selectedBatch.id)
          .then(() => refreshTotals())
          .catch((err) => setMessage(err instanceof Error ? err.message : "No se pudo quitar."));
      } else {
        setMessage(`Un corte no puede quedar en 0 kg: escribí los kilos de "${cut.cutName}" o quitalo con la ✕.`);
      }
      return;
    }
    void updateCut(cut, { weight });
  }

  function handlePriceBlur(cut: CarcassCut, raw: string) {
    const price = parseAmount(raw || "0");
    if (!Number.isFinite(price) || price < 0) {
      setMessage("El precio no es un número válido.");
      return;
    }
    if (Math.abs(price - cut.unitPrice) < 0.005) return;
    void updateCut(cut, { unitPrice: price });
  }

  function handleLinkProduct(cut: CarcassCut, productId: string) {
    const product = products.find((p) => p.id === productId);
    if (!product) return;
    void updateCut(cut, { productId, unitPrice: cut.unitPrice > 0 ? cut.unitPrice : product.priceRetail });
  }

  async function handleDeleteCut(cut: CarcassCut) {
    if (!selectedBatch || !window.confirm(`¿Quitar "${cut.cutName}" de esta res?`)) return;
    try {
      await removeCut(cut.id, selectedBatch.id);
      void refreshTotals();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo quitar.");
    }
  }

  async function handleAddCut() {
    if (!selectedBatch) return;
    try {
      const name = cutName.trim();
      if (!name) throw new Error("Escribí el corte.");
      const weight = quantityNumber(cutWeight);
      if (!Number.isFinite(weight) || weight <= 0) throw new Error("Poné los kilos del corte.");
      const product = productForName(name);
      const price = cutPrice.trim() ? parseAmount(cutPrice) : product?.priceRetail ?? NaN;
      if (!Number.isFinite(price) || price < 0) throw new Error(`Poné el precio de venta de "${name}" (no hay un producto de Stock que se llame así).`);
      await saveCut({ batchId: selectedBatch.id, cutName: name, productId: product?.id, weight, unitPrice: price });
      setCutName("");
      setCutWeight("");
      setCutPrice("");
      setMessage(product ? `"${name}" agregado y sumado al stock.` : `"${name}" agregado.`);
      void refreshTotals();
      void reloadTemplates();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo agregar el corte.");
    }
  }

  // ---------- Res cargada a mano ----------

  /** Reparte una res sin cortes en la base: promedio de las pesadas parecidas o cortes de siempre (con useDefaults,
   * si no hay, primero copia los típicos). */
  async function fillBatch(batchId: string, useDefaults: boolean): Promise<CarcassFillResult> {
    try {
      const result = await fillCarcassBatch(batchId, useDefaults);
      if (useDefaults && typeTemplates.length === 0) await reloadTemplates();
      return result;
    } finally {
      await Promise.all([loadCuts(batchId), reloadBatches()]);
    }
  }

  function fillMessage(result: CarcassFillResult) {
    if (result.problem?.kind === "over") return overMessage(result.problem.pct, result.problem.repeated);
    if (result.cuts === 0) return `Todavía no tenés Mi despiece de ${label.toLowerCase()}: cargá abajo lo que pesó cada corte y se arma solo.`;
    if (result.source?.kind === "learned" && result.source.any) {
      return `Repartida en ${result.cuts} cortes en proporción a tu último despiece de ${formatKg(result.source.max)} kg. Si la pesaste, corregí los kilos.`;
    }
    if (result.source?.kind === "learned") {
      return `Repartida en ${result.cuts} cortes con el promedio de tus ${result.source.batches} pesadas de ${formatKg(result.source.min)} a ${formatKg(result.source.max)} kg.`;
    }
    return `Repartida en ${result.cuts} cortes con Mi despiece. Si la pesaste, corregí los kilos.`;
  }

  /** Escribe en Stock el costo por kilo de esta res (lo mismo que pasa solo al tocar un corte). */
  async function handleApplyCosts() {
    if (!selectedBatch) return;
    setBusy(true);
    try {
      const r = await applyCarcassCosts(selectedBatch.id);
      if (r.blocked) setMessage(r.blocked);
      else setMessage(r.updated > 0 ? `Listo: se actualizó el costo de ${r.updated} ${r.updated === 1 ? "producto" : "productos"} en Stock.` : "Los costos en Stock ya estaban al día.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudieron actualizar los costos.");
    } finally {
      setBusy(false);
    }
  }

  async function handleMarkWeighed() {
    if (!selectedBatch) return;
    setBusy(true);
    try {
      await markCarcassBatchWeighed(selectedBatch.id);
      await Promise.all([loadCuts(selectedBatch.id), reloadTemplates()]);
      void refreshTotals();
      const n = weighedBatches.filter((b) => b.id !== selectedBatch.id).length + 1;
      setMessage(n === 1
        ? `Listo: Mi despiece de ${label.toLowerCase()} quedó con lo que pesaste. Las próximas que cargues en Compras se reparten solas así.`
        : `Listo: Mi despiece de ${label.toLowerCase()} quedó con el promedio de tus ${n} pesadas. Cada una lo hace más exacto.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  function openBatchForm(batch?: CarcassBatch) {
    setEditingBatchId(batch?.id ?? null);
    setBatchDate(batch?.batchDate ?? todayIso());
    setSupplierId(batch?.supplierId ?? "");
    setTotalWeight(batch ? String(batch.totalWeight) : "");
    setPricePerKg(batch && batch.totalWeight > 0 ? String(Math.round((batch.totalCost / batch.totalWeight) * 100) / 100) : "");
    setShowBatchForm(true);
  }

  async function handleSaveBatch() {
    try {
      const weight = quantityNumber(totalWeight || "0");
      const price = parseAmount(pricePerKg || "0");
      if (!Number.isFinite(weight) || weight <= 0) throw new Error("Poné el peso total.");
      if (!Number.isFinite(price) || price <= 0) throw new Error("Poné el precio por kg.");
      setBusy(true);
      const result = await saveBatch({
        id: editingBatchId ?? undefined,
        batchDate,
        animalType: selectedType,
        supplierId: supplierId || undefined,
        totalWeight: weight,
        totalCost: weight * price
      });
      setShowBatchForm(false);
      setShowMoreOptions(false);
      setSelectedId(result.id);
      if (!editingBatchId) {
        // Los típicos solos solo la primera vez (igual que una compra): quien ya cargaba a mano sigue igual.
        setMessage(fillMessage(await fillBatch(result.id, typeBatches.length === 0)));
      } else {
        setMessage("Res corregida.");
      }
      void refreshTotals();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteBatch(batch: CarcassBatch) {
    const question = batch.purchaseItemId
      ? "Esta res vino de una compra. Si la quitás, también se anula esa compra (deja de contar en lo que le debés al proveedor) y se borran sus cortes y su stock. No se puede deshacer. ¿Quitarla?"
      : "¿Quitar esta res y sus cortes? No se puede deshacer.";
    if (!window.confirm(question)) return;
    try {
      await removeBatch(batch.id);
      setSelectedId(null);
      setMessage(batch.purchaseItemId ? "Res quitada y su compra anulada." : "Res quitada.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo quitar.");
    }
  }

  async function handleRefill() {
    if (!selectedBatch) return;
    setBusy(true);
    try {
      setMessage(fillMessage(await fillBatch(selectedBatch.id, true)));
      void refreshTotals();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo repartir.");
    } finally {
      setBusy(false);
    }
  }

  // ---------- Cortes de siempre ----------

  const refKg = quantityNumber(refWeight) > 0 ? quantityNumber(refWeight) : TYPICAL_WEIGHT[carcassTypeKey(selectedType)] ?? (typeBatches[0]?.totalWeight || 100);
  const pctToKg = (pct: number) => Math.round(((pct / 100) * refKg) * 1000) / 1000;
  const templateSum = typeTemplates.reduce((s, t) => s + t.yieldPercent, 0);
  const templateCheck = useMemo(() => checkTemplates(typeTemplates, defaults, selectedType), [typeTemplates, defaults, selectedType]);
  const mdRows = useMemo(() => miDespieceRows(typeTemplates, products, refKg), [typeTemplates, products, refKg]);
  const mdSummary = miDespieceSummary(mdRows, refKg);
  const mdLinks = useMemo(() => autoLinks(typeTemplates, products), [typeTemplates, products]);
  // Las pesadas de verdad de este animal, la más nueva primero: con ellas se arma "Mi despiece" sola (289).
  const weighedBatches = typeBatches.filter((b) => {
    const t = totalsFor(b);
    return !!t && t.cuts > 0 && t.estimated === 0;
  });
  const lastWeighed = weighedBatches[0];

  // ---------- Etapa 3: ¿A cuánto lo vendo? y Rinde por proveedor ----------
  const lastBatch = typeBatches.find((b) => b.totalWeight > 0 && b.totalCost > 0);
  const lastPaidKg = lastBatch ? Math.round(lastBatch.totalCost / lastBatch.totalWeight) : 0;
  const paidKgValue = quantityNumber(paidKg) > 0 ? quantityNumber(paidKg) : lastPaidKg;
  const prices = useMemo(
    () => suggestPrices(mdRows, refKg, paidKgValue, targetMargin, evenCost ? "average" : "value"),
    [mdRows, refKg, paidKgValue, targetMargin, evenCost]
  );
  const canEditPrices = canApplyCosts || profile?.role === "manager";
  const suppliersYield = supplierYields(typeBatches, (b) => totalsFor(b as CarcassBatch), todayIso());

  // ---------- Etapa 4: ¿Dónde está la carne? ----------
  const typeKey = carcassTypeKey(selectedType);
  async function reloadControl() {
    if (!branchId || !selectedType) return;
    try {
      setControlRows(await listCutControl(branchId, typeKey, controlDays));
    } catch {
      setControlRows(null);
    }
  }
  useEffect(() => {
    setCounting(false);
    setCounts({});
    void reloadControl();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId, typeKey, controlDays]);
  const control = useMemo(() => (controlRows ? summarizeControl(controlRows) : null), [controlRows]);
  const countDraft = useMemo(
    () => (controlRows ? countResult(controlRows, counts, (x) => { const n = parseQuantity(x); return Number.isFinite(n) ? n : null; }) : null),
    [controlRows, counts]
  );
  const canCount = ["owner", "admin", "manager", "production"].includes(profile?.role ?? "");
  const lastCountAt = controlRows?.map((r) => r.lastCount).filter((d): d is string => Boolean(d)).sort().pop();

  async function handleSaveCount() {
    if (!branchId || !countDraft || countDraft.items.length === 0) return;
    setBusy(true);
    try {
      await saveCutCount(branchId, countDraft.items.map((i) => ({ productId: i.productId, counted: i.counted })));
      setMessage(`Listo: guardé el conteo de ${countDraft.items.length} ${countDraft.items.length === 1 ? "corte" : "cortes"}. El stock quedó en lo que contaste.`);
      setCounting(false);
      setCounts({});
      await reloadControl();
      setProducts(await listProductsForBranch(branchId));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo guardar el conteo.");
    } finally {
      setBusy(false);
    }
  }

  function chooseMargin(m: number) {
    setTargetMargin(m);
    localStorage.setItem("despiece-margen-costo", String(m));
  }

  async function handleApplyPrices() {
    if (!prices) return;
    const byProduct = new Map<string, number>();
    for (const r of prices.rows) if (r.productId && !byProduct.has(r.productId) && r.suggested !== r.price) byProduct.set(r.productId, r.suggested);
    if (byProduct.size === 0) { setMessage("Los precios de Stock ya son los sugeridos."); return; }
    if (!window.confirm(`¿Cambiar el precio de venta de ${byProduct.size} productos en Stock por los sugeridos? Se ven enseguida en el Mostrador.`)) return;
    setBusy(true);
    try {
      const n = await applySuggestedPrices([...byProduct].map(([productId, price]) => ({ productId, price })));
      if (branchId) setProducts(await listProductsForBranch(branchId));
      setMessage(`Listo: ${n} precios actualizados en Stock.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudieron cambiar los precios.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAutoLink() {
    setBusy(true);
    try {
      for (const link of mdLinks) {
        const t = typeTemplates.find((x) => x.id === link.templateId);
        if (t) await saveTemplate({ id: t.id, animalType: t.animalType, cutName: t.cutName, yieldPercent: t.yieldPercent, productId: link.productId, sortOrder: t.sortOrder });
      }
      setMessage(`Listo: ${mdLinks.length} cortes unidos con su producto de Stock.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo unir.");
    } finally {
      setBusy(false);
    }
  }
  const templatesWithoutProduct = typeTemplates.filter((t) => !t.productId).length;

  function handleRefWeightChange(value: string) {
    setRefWeight(value);
    try {
      localStorage.setItem(refWeightStorageKey(selectedType), value);
    } catch {
      // sin localStorage no se recuerda, no es grave
    }
  }

  function kgToPct(raw: string): number {
    const kg = quantityNumber(raw);
    if (!Number.isFinite(kg) || kg <= 0) throw new Error("Poné los kilos del corte.");
    const pct = Math.round((kg / refKg) * 10000) / 100;
    if (pct > 100) throw new Error(`Ese corte pesaría más que uno entero (${formatKg(refKg)} kg).`);
    return Math.max(pct, 0.01);
  }

  async function updateTemplate(t: CarcassCutTemplate, changes: { kg?: string; productId?: string }) {
    try {
      const yieldPercent = changes.kg !== undefined ? kgToPct(changes.kg) : t.yieldPercent;
      if (changes.kg !== undefined && Math.abs(yieldPercent - t.yieldPercent) < 0.005) return;
      await saveTemplate({
        id: t.id,
        animalType: t.animalType,
        cutName: t.cutName,
        yieldPercent,
        productId: changes.productId !== undefined ? changes.productId || undefined : t.productId,
        sortOrder: t.sortOrder
      });
      setMessage("");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo guardar.");
    }
  }

  async function handleAddTemplate() {
    try {
      const name = tplName.trim();
      if (!name) throw new Error("Escribí el corte.");
      const yieldPercent = kgToPct(tplKg);
      const product = tplProductId ? products.find((p) => p.id === tplProductId) : productForName(name);
      await saveTemplate({
        animalType: typeTemplates[0]?.animalType ?? selectedType,
        cutName: name,
        yieldPercent,
        productId: product?.id,
        sortOrder: (typeTemplates[typeTemplates.length - 1]?.sortOrder ?? 0) + 1
      });
      setTplName("");
      setTplKg("");
      setTplProductId("");
      setMessage("");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo agregar.");
    }
  }

  async function handleDeleteTemplate(t: CarcassCutTemplate) {
    if (!window.confirm(`¿Sacar "${t.cutName}" de Mi despiece?`)) return;
    try {
      await removeTemplate(t.id);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudo sacar.");
    }
  }

  async function handleUseDefaults() {
    setBusy(true);
    try {
      const n = await applyDefaultCarcassCuts(selectedType);
      await reloadTemplates();
      setPanel("mi");
      setMessage(n > 0 ? `Listo: ${n} cortes típicos de ${label}. Corregí los kilos o el producto si en tu negocio es distinto.` : "Ya tenías Mi despiece.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "No se pudieron cargar los cortes típicos.");
    } finally {
      setBusy(false);
    }
  }

  // ---------- Titular ----------

  const hasEarlierCuts = typeBatches.some((b) => b.id !== selectedBatch?.id && (totalsFor(b)?.cuts ?? 0) > 0);
  const latestWithCuts = typeBatches.find((b) => (totalsFor(b)?.cuts ?? 0) > 0);
  const latestTotals = latestWithCuts ? totalsFor(latestWithCuts) : undefined;
  const latestGain = latestWithCuts && latestTotals ? latestTotals.value - latestWithCuts.totalCost : 0;

  const suggestionNames = useMemo(() => {
    const names = new Set<string>();
    typeTemplates.forEach((t) => names.add(t.cutName));
    typeDefaults.forEach((d) => names.add(d.cutName));
    return [...names];
  }, [typeTemplates, typeDefaults]);

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">DESPIECE</p>
          <h1>Despiece</h1>
          {latestWithCuts && latestTotals && (
            <p className="carcass-headline">
              Tu última {label.toLowerCase()} ({shortDate(latestWithCuts.batchDate)}) te dejó{" "}
              <strong className={latestGain < 0 ? "num-negative" : "num-positive"}>{formatMoney(latestGain)}</strong>
              {latestTotals.value > 0 && ` (${marginPercent(latestWithCuts.totalCost, latestTotals.value)}%)`}
              {latestTotals.unpriced > 0 && <span className="muted"> · faltan precios de {latestTotals.unpriced} cortes</span>}
            </p>
          )}
        </div>
      </header>

      {message && <div className="message">{message}</div>}
      {error && <div className="message warning">{error}</div>}

      <p className="carcass-question">¿Qué despostás?</p>
      <div className="type-chips">
        {chips.visible.map((type) => (
          <button key={type} type="button" className={`type-chip${sameKey(type, selectedType) ? " active" : ""}`} onClick={() => chooseType(type)}>
            {animalTypeLabel(type)}
          </button>
        ))}
        {chips.more.length > 0 && (
          <span className="type-chip-more">
            <button
              type="button"
              className={`type-chip${chips.more.some((t) => sameKey(t, selectedType)) ? " active" : ""}`}
              onClick={() => setShowMore((v) => !v)}
            >
              {chips.more.find((t) => sameKey(t, selectedType)) ? animalTypeLabel(chips.more.find((t) => sameKey(t, selectedType))!) : "Más"} ▾
            </button>
            {showMore && (
              <span className="type-chip-menu">
                {chips.more.map((type) => (
                  <button key={type} type="button" onClick={() => chooseType(type)}>{animalTypeLabel(type)}</button>
                ))}
              </span>
            )}
          </span>
        )}
        {!adding && (
          <button type="button" className="type-chip add" onClick={() => setAdding(true)}>+ Agregar</button>
        )}
      </div>
      {adding && (
        <div className="form-box carcass-add-type">
          <div className="row-actions" style={{ justifyContent: "flex-start", flexWrap: "wrap" }}>
            <input
              autoFocus
              autoComplete="off"
              placeholder="Ej. Capón, Cordero"
              value={newTypeName}
              onChange={(e) => setNewTypeName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !sameAsNew) addType(false); }}
              style={{ maxWidth: 260 }}
            />
            {!sameAsNew && <button type="button" disabled={!newTypeName.trim()} onClick={() => addType(false)}>Agregar</button>}
            <button type="button" className="secondary" onClick={() => { setAdding(false); setNewTypeName(""); }}>Cancelar</button>
          </div>
          {sameAsNew && (
            <div className="carcass-same-type">
              Ya tenés <strong>{animalTypeLabel(sameAsNew)}</strong>. ¿Es lo mismo?
              <div className="row-actions" style={{ justifyContent: "flex-start", marginTop: 8 }}>
                <button type="button" onClick={() => addType(true)}>Sí, usar {animalTypeLabel(sameAsNew)}</button>
                <button type="button" className="secondary" onClick={() => addType(false)}>No, es otra cosa</button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="carcass-grid">
        <section className="panel">
          <div className="panel-title">
            <h2>{label} que entró</h2>
          </div>
          {loading && <p className="muted">Cargando…</p>}
          {!loading && typeBatches.length === 0 && (
            <p className="muted">
              Todavía no hay {label.toLowerCase()}. Cargá la factura en <strong>Compras</strong> y marcá el renglón "Para despostar": aparece acá sola.
            </p>
          )}
          <div className="carcass-batches">
            {typeBatches.map((b) => {
              const t = totalsFor(b);
              const gain = t ? t.value - b.totalCost : 0;
              const supplier = supplierName(b.supplierId);
              return (
                <button key={b.id} type="button" className={`carcass-batch${b.id === selectedId ? " selected" : ""}`} onClick={() => { setSelectedId(b.id); setPanel(null); }}>
                  <span>
                    <strong>{shortDate(b.batchDate)} · {formatKg(b.totalWeight)} kg</strong>
                    <span className="carcass-batch-tags">
                      {supplier && <span className="badge brand">{supplier}</span>}
                      {t && t.cuts > 0 && t.estimated === 0 && <span className="badge ok">Pesada</span>}
                    </span>
                  </span>
                  <span className="num">
                    <strong>{formatMoney(b.totalCost)}</strong>
                    {t && t.cuts > 0 ? (
                      <small className={gain < 0 ? "num-negative" : "num-positive"}>ganás {formatMoney(gain)}</small>
                    ) : (
                      <small className="muted">sin cortes</small>
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="carcass-box">
            <div>
              <strong>Mi despiece</strong>
              <small className="muted">
                {typeTemplates.length > 0
                  ? `${typeTemplates.length} cortes · ${weighedBatches.length > 0
                      ? `sale de ${weighedBatches.length === 1 ? "1 media pesada" : `${weighedBatches.length} pesadas`}`
                      : "de ejemplo, falta pesar una"}${mdSummary.missing > 0 ? ` · ${mdSummary.missing} sin producto` : ""}`
                  : "Se arma solo con la primera que despostás y pesás."}
              </small>
            </div>
            <button type="button" className="secondary" onClick={() => setPanel((p) => (p === "mi" ? null : "mi"))}>{showTemplates ? "Cerrar" : "Ver"}</button>
          </div>
          <div className="carcass-box">
            <div>
              <strong>¿A cuánto lo vendo?</strong>
              <small className="muted">
                {prices
                  ? `Hoy ganás ${String(prices.currentMargin).replace(".", ",")} %${prices.losses > 0 ? ` · ${prices.losses} ${prices.losses === 1 ? "corte" : "cortes"} en rojo` : ""}`
                  : "Precios sugeridos para el margen que querés."}
              </small>
            </div>
            <button type="button" className="secondary" onClick={() => setPanel((p) => (p === "precios" ? null : "precios"))}>{panel === "precios" ? "Cerrar" : "Ver"}</button>
          </div>
          <div className="carcass-box">
            <div>
              <strong>Rinde por proveedor</strong>
              <small className="muted">
                {suppliersYield.length > 0
                  ? `${suppliersYield.length === 1 ? "1 proveedor" : `${suppliersYield.length} proveedores`} con medias pesadas`
                  : "¿Te rindió o te cagaron? Sale de las que pesás."}
              </small>
            </div>
            <button type="button" className="secondary" onClick={() => setPanel((p) => (p === "prov" ? null : "prov"))}>{panel === "prov" ? "Cerrar" : "Ver"}</button>
          </div>
          <div className="carcass-box">
            <div>
              <strong>¿Dónde está la carne?</strong>
              <small className={control && control.verdict === "alto" ? "num-negative" : "muted"}>
                {!control || control.verdict === "sin-contar"
                  ? "Contá la heladera y te digo cuánto falta."
                  : control.verdict === "sobra"
                    ? `Al contar sobró carne en ${controlDays} días`
                    : `Faltaron ${formatKg1(control.net)} kg en ${controlDays} días (${String(control.netPct).replace(".", ",")}\u00a0%)`}
              </small>
            </div>
            <button type="button" className="secondary" onClick={() => setPanel((p) => (p === "faltan" ? null : "faltan"))}>{panel === "faltan" ? "Cerrar" : "Ver"}</button>
          </div>

          <button type="button" className="link-button carcass-more" onClick={() => setShowMoreOptions((v) => !v)}>
            Más opciones {showMoreOptions ? "▾" : "▸"}
          </button>
          {showMoreOptions && !showBatchForm && (
            <div className="row-actions" style={{ justifyContent: "flex-start", marginTop: 6 }}>
              <button type="button" className="secondary" onClick={() => openBatchForm()}>Cargar {label.toLowerCase()} sin factura</button>
            </div>
          )}
          {showBatchForm && (
            <div className="form-box" style={{ marginTop: 10 }}>
              <h3 style={{ margin: "0 0 4px" }}>{editingBatchId ? "Corregir" : `${label} sin factura`}</h3>
              <p className="muted" style={{ margin: "0 0 10px", fontSize: 13 }}>No genera deuda con el proveedor. Si tenés factura, cargala en Compras.</p>
              <div className="form-grid">
                <label>Fecha<input type="date" value={batchDate} onChange={(e) => setBatchDate(e.target.value)} /></label>
                <label>
                  Proveedor
                  <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                    <option value="">Sin proveedor</option>
                    {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
                <label>Peso total (kg)<input type="text" inputMode="decimal" value={totalWeight} onChange={(e) => setTotalWeight(e.target.value)} /></label>
                <label>Precio por kg ($)<input type="text" inputMode="decimal" value={pricePerKg} onChange={(e) => setPricePerKg(e.target.value)} /></label>
              </div>
              <div className="form-actions">
                <button type="button" disabled={busy} onClick={handleSaveBatch}>{busy ? "Guardando…" : "Guardar"}</button>
                <button type="button" className="secondary" onClick={() => setShowBatchForm(false)}>Cancelar</button>
              </div>
            </div>
          )}
        </section>

        <div className="carcass-right">
          {showTemplates && (
            <section className="panel">
              <div className="panel-title">
                <h2>Mi despiece · {label}</h2>
                <button type="button" className="secondary" onClick={() => setPanel(null)}>Cerrar</button>
              </div>
              {lastWeighed ? (
                <p className="carcass-note ok carcass-intro">
                  ✓ Sale de {weighedBatches.length === 1 ? "la media" : `tus ${weighedBatches.length} medias`} que pesaste
                  {weighedBatches.length > 1 ? ` (la última, del ${shortDate(lastWeighed.batchDate)})` : ` el ${shortDate(lastWeighed.batchDate)}`}.
                  Cada compra se reparte sola con estos %, en proporción a lo que pesa, y suma al stock. Cada media que pesás lo hace más exacto.
                </p>
              ) : (
                <ol className="carcass-steps">
                  <li><span><strong>La primera vez, despostá y pesá.</strong> Tocá una compra de la izquierda y cargá lo que pesó cada corte.</span></li>
                  <li><span>Tocá <strong>Listo, la pesé</strong>. Esta lista se arma sola con lo que pesaste.</span></li>
                  <li><span><strong>Listo.</strong> Las próximas que cargues en Compras se reparten solas y suman al stock, pesen lo que pesen.</span></li>
                </ol>
              )}

              {typeTemplates.length === 0 && weighedBatches.length === 0 && typeDefaults.length > 0 && (
                <div className="carcass-box" style={{ marginBottom: 12 }}>
                  <div>
                    <strong>¿Todavía no despostaste? Empezá con los cortes típicos</strong>
                    <small className="muted">{typeDefaults.map((d) => d.cutName).join(", ")}</small>
                  </div>
                  <button type="button" className="secondary" disabled={busy} onClick={handleUseDefaults}>Usar estos</button>
                </div>
              )}

              {templateCheck.over && (
                <div className="message warning">
                  Suman {String(templateCheck.sum).replace(".", ",")} % de la res: así no se puede repartir (tiene que ser 100 % o menos).
                  Sacá con la ✕ los repetidos y los típicos que no van, o pesá una media: se arma sola con lo que pesaste.
                </div>
              )}
              {mdSummary.missing > 0 && (
                <div className="message warning">
                  {mdSummary.missing === 1 ? "1 corte no tiene" : `${mdSummary.missing} cortes no tienen`} producto: sus kilos no entran al stock y no tienen precio.
                  {mdLinks.length > 0 && (
                    <> <button type="button" className="secondary" style={{ marginLeft: 8 }} disabled={busy} onClick={() => void handleAutoLink()}>
                      Unir {mdLinks.length} con el producto que se llama igual
                    </button></>
                  )}
                </div>
              )}

              {typeTemplates.length > 0 && (
                <>
                  <label className="carcass-ref">
                    Una típica pesa
                    <input type="text" inputMode="decimal" placeholder={formatKg(refKg)} value={refWeight} onChange={(e) => handleRefWeightChange(e.target.value)} />
                    kg
                  </label>
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr><th>Corte</th><th>Producto de Stock</th><th className="num">%</th><th className="num">Kilos</th><th className="num">Precio</th><th></th></tr>
                      </thead>
                      <tbody>
                        {mdRows.map((r) => {
                          const t = typeTemplates.find((x) => x.id === r.id)!;
                          return (
                            <tr key={`${r.id}-${r.pct}-${r.productId ?? ""}-${refKg}`} className={r.missingProduct ? "carcass-missing" : undefined}>
                              <td>
                                <strong>{r.cutName}</strong>
                                {templateCheck.repeated.has(r.id) && <> <span className="badge" style={{ background: "#fde2e1", color: "#9b1c1c" }}>Repetido</span></>}
                                {templateCheck.over && templateCheck.untouched.has(r.id) && <> <span className="badge">Típico sin revisar</span></>}
                              </td>
                              <td>
                                <select
                                  className={r.missingProduct ? "carcass-link" : undefined}
                                  value={r.productId ?? ""}
                                  onChange={(e) => void updateTemplate(t, { productId: e.target.value })}
                                  aria-label={`Producto de ${r.cutName}`}
                                >
                                  <option value="">Elegí el producto…</option>
                                  {sortedProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                                </select>
                              </td>
                              <td className="num muted">{String(r.pct).replace(".", ",")} %</td>
                              <td className="num">
                                <input
                                  className="carcass-kg"
                                  type="text"
                                  inputMode="decimal"
                                  defaultValue={formatKg(r.kg)}
                                  onFocus={(e) => e.target.select()}
                                  onBlur={(e) => void updateTemplate(t, { kg: e.target.value })}
                                  aria-label={`Kilos de ${r.cutName}`}
                                />
                              </td>
                              <td className="num">{r.price > 0 ? formatMoney(r.price) : <span className="muted">{r.missingProduct ? "—" : "merma"}</span>}</td>
                              <td>
                                <div className="row-actions">
                                  <button type="button" className="danger" aria-label={`Sacar ${r.cutName}`} onClick={() => void handleDeleteTemplate(t)}>✕</button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <p className="muted" style={{ fontSize: 13 }}>
                    Suma {String(mdSummary.sumPct).replace(".", ",")} % ({formatKg(pctToKg(mdSummary.sumPct))} de {formatKg(refKg)} kg); carne con precio {String(mdSummary.pricedPct).replace(".", ",")} %.
                    {mdSummary.restPct > 0 && ` El ${String(mdSummary.restPct).replace(".", ",")} % que falta es sangrado y recorte.`}
                    {mdSummary.value > 0 && <> Vendida entera a los precios de hoy, una de {formatKg(refKg)} kg vale <strong>{formatMoney(mdSummary.value)}</strong> ({formatMoney(mdSummary.valuePerKg)} por kilo de media).</>}
                  </p>
                  {weighedBatches.length > 0 && (
                    <p className="muted" style={{ fontSize: 12.5, marginTop: -4 }}>
                      Podés cambiar el producto o los kilos acá. Los % se vuelven a calcular solos cada vez que pesás otra media.
                    </p>
                  )}
                </>
              )}
              <div className="carcass-add-row">
                <input autoComplete="off" list="carcass-cut-names" placeholder="Corte" value={tplName} onChange={(e) => setTplName(e.target.value)} />
                <input type="text" inputMode="decimal" placeholder="Kilos" value={tplKg} onChange={(e) => setTplKg(e.target.value)} />
                <select value={tplProductId} onChange={(e) => setTplProductId(e.target.value)}>
                  <option value="">Producto (el que se llame igual)</option>
                  {sortedProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <button type="button" onClick={() => void handleAddTemplate()}>Agregar</button>
              </div>
            </section>
          )}
          {panel === "precios" && (
            <section className="panel">
              <div className="panel-title">
                <h2>¿A cuánto lo vendo? · {label}</h2>
                <button type="button" className="secondary" onClick={() => setPanel(null)}>Cerrar</button>
              </div>
              <div className="carcass-price-controls">
                <span>Quiero ganar</span>
                {[30, 40, 50, 60].map((m) => (
                  <button key={m} type="button" className={`type-chip${targetMargin === m ? " active" : ""}`} onClick={() => chooseMargin(m)}>{m} %</button>
                ))}
                <span>sobre lo que me cuesta.</span>
                <label className="carcass-ref">
                  La media me sale $
                  <input type="text" inputMode="decimal" placeholder={lastPaidKg > 0 ? String(lastPaidKg) : ""} value={paidKg} onChange={(e) => setPaidKg(e.target.value)} />
                  el kg
                </label>
              </div>
              {!prices ? (
                <p className="muted">
                  {lastPaidKg <= 0
                    ? `Falta una compra de ${label.toLowerCase()} con precio: cargala en Compras.`
                    : "Falta Mi despiece con productos que tengan precio: abrilo y elegí el producto de cada corte."}
                </p>
              ) : (
                <>
                  <p className={`carcass-note carcass-intro${prices.losses > 0 ? " warn" : prices.currentMargin >= targetMargin ? " ok" : ""}`}>
                    Con los precios de hoy ganás <strong>{String(prices.currentMargin).replace(".", ",")}{" "}%</strong>: una de {formatKg(refKg)} kg te sale {formatMoney(prices.cost)} y vendida entera vale {formatMoney(prices.value)}.{" "}
                    {prices.change > 0
                      ? <>Para ganar {targetMargin}{" "}%, los precios tienen que subir en promedio <strong>{String(prices.change).replace(".", ",")}{" "}%</strong>.</>
                      : prices.change < 0
                        ? <>Ya ganás más del {targetMargin}{" "}%: los podrías bajar hasta {String(-prices.change).replace(".", ",")}{" "}% y seguir ganando eso.</>
                        : <>Estás justo en {targetMargin} %.</>}
                    {prices.losses > 0 && <> Los cortes en rojo los vendés por debajo de lo que te cuestan.</>}
                  </p>
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr><th>Corte</th><th className="num">Te cuesta el kg</th><th className="num">Precio hoy</th><th className="num">Margen hoy</th><th className="num">Sugerido</th></tr>
                      </thead>
                      <tbody>
                        {prices.rows.map((r) => (
                          <tr key={r.id} className={r.loss ? "carcass-missing" : undefined}>
                            <td><strong>{r.cutName}</strong></td>
                            <td className="num">{formatMoney(r.costPerKg)}</td>
                            <td className="num">{formatMoney(r.price)}</td>
                            <td className={`num ${r.margin < 0 ? "num-negative" : "num-positive"}`}>{String(r.margin).replace(".", ",")} %</td>
                            <td className="num"><strong>{formatMoney(r.suggested)}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="muted" style={{ fontSize: 12.5 }}>
                    {evenCost
                      ? "Todos los cortes te cuestan lo mismo por kilo; los sugeridos suben todos en la misma proporción, así se mantiene tu escalera de precios."
                      : "Cada corte paga según lo que vale, así todos dejan el mismo margen. Los sugeridos suben todos en la misma proporción y se redondean a $100."}
                    {" "}Los cortes sin precio (hueso, grasa) no entran.
                  </p>
                  {canEditPrices && prices.change !== 0 && (
                    <div className="form-actions">
                      <button type="button" disabled={busy} onClick={() => void handleApplyPrices()}>{busy ? "Guardando…" : "Pasar los sugeridos a Stock"}</button>
                    </div>
                  )}
                </>
              )}
            </section>
          )}
          {panel === "faltan" && (
            <section className="panel">
              <div className="panel-title">
                <h2>¿Dónde está la carne? · {label}</h2>
                <button type="button" className="secondary" onClick={() => setPanel(null)}>Cerrar</button>
              </div>
              <div className="carcass-price-controls">
                <span>Últimos</span>
                {[7, 30, 90].map((d) => (
                  <button key={d} type="button" className={`type-chip${controlDays === d ? " active" : ""}`} onClick={() => setControlDays(d)}>{d} días</button>
                ))}
                {lastCountAt && <span className="muted">· último conteo {shortDate(lastCountAt.slice(0, 10))}</span>}
              </div>
              {!control ? (
                <p className="muted">Cargando…</p>
              ) : control.rows.length === 0 ? (
                <p className="carcass-note carcass-intro">Todavía no hay cortes de {label.toLowerCase()} con producto de Stock. Abrí <strong>Mi despiece</strong> y elegí el producto de cada corte: desde ahí se sigue cada kilo.</p>
              ) : (
                <>
                  {control.verdict === "sin-contar" && (
                    <p className="carcass-note carcass-intro">
                      {control.entered > 0
                        ? <>En {controlDays} días entraron <strong>{formatKg1(control.entered)} kg</strong>, vendiste {formatKg1(control.sold)} kg{control.wasted > 0 && <> y tiraste {formatKg1(control.wasted)} kg</>}.{" "}</>
                        : <>En {controlDays} días no entró {label.toLowerCase()} en este local.{" "}</>}
                      Para saber si falta carne, contá lo que hay en la heladera: tocá <strong>Contar ahora</strong> y escribí los kilos de cada corte.
                    </p>
                  )}
                  {control.verdict === "normal" && (
                    <p className="carcass-note carcass-intro ok">
                      Faltaron {formatKg1(control.net)} kg, el {String(control.netPct).replace(".", ",")}{"\u00a0"}% de lo que entró: es lo normal que se seca la carne en la cámara (hasta {NORMAL_SHRINK_PCT}{"\u00a0"}%).
                    </p>
                  )}
                  {control.verdict === "alto" && (
                    <p className="carcass-note carcass-intro warn">
                      Faltaron <strong>{formatKg1(control.net)} kg{control.netValue !== null && <> = {formatMoney(control.netValue)}</>}</strong>, el {String(control.netPct).replace(".", ",")}{"\u00a0"}% de lo que entró en {controlDays} días.
                      Lo normal es hasta {NORMAL_SHRINK_PCT}{"\u00a0"}%, lo que se seca. Donde más falta:{" "}
                      {control.worst.map((r, i) => (
                        <span key={r.productId}>{i > 0 && ", "}<strong>{r.name}</strong> ({formatKg1(r.net)} kg{r.netValue !== null && `, ${formatMoney(r.netValue)}`})</span>
                      ))}.
                    </p>
                  )}
                  {control.verdict === "sobra" && (
                    <p className="carcass-note carcass-intro warn">Al contar o corregir a mano sumaste más carne de la que faltó. Suele ser carne que entró sin pasar por Compras, o un corte que se cobra con el nombre de otro.</p>
                  )}
                  {control.negatives.length > 0 && (
                    <p className="carcass-note carcass-intro warn">
                      {control.negatives.map((r) => r.name).join(", ")} {control.negatives.length === 1 ? "da" : "dan"} negativo en el sistema: vendés más de lo que entra.
                      Casi siempre lo cobran con el nombre de otro corte, o entró sin cargar.
                    </p>
                  )}
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Corte</th><th className="num">Entró</th><th className="num">Vendiste</th><th className="num">Tiraste</th><th className="num">Faltó</th><th className="num">Hay</th>
                          {counting && <th className="num">Contaste</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {control.rows.map((r) => {
                          const u = r.unit === "kg" ? "kg" : "u";
                          const d = countDraft?.items.find((i) => i.productId === r.productId);
                          return (
                            <tr key={r.productId} className={r.net > 0 && control.worst.some((w) => w.productId === r.productId) ? "carcass-missing" : undefined}>
                              <td><strong>{r.name}</strong></td>
                              <td className="num">{r.entered > 0 ? `${formatKg1(r.entered)} ${u}` : "—"}</td>
                              <td className="num">{r.sold !== 0 ? `${formatKg1(r.sold)} ${u}` : "—"}</td>
                              <td className="num">{r.wasted !== 0 ? `${formatKg1(r.wasted)} ${u}` : "—"}</td>
                              <td className={`num${r.net > 0 ? " num-negative" : ""}`}>
                                {r.net > 0 ? `${formatKg1(r.net)} ${u}` : r.net < 0 ? <span className="muted">sobró {formatKg1(-r.net)}</span> : "—"}
                              </td>
                              <td className={`num${r.negative ? " num-negative" : ""}`}>{formatKg1(r.stock)} {u}</td>
                              {counting && (
                                <td className="num">
                                  <input className="carcass-count-input" type="text" inputMode="decimal" aria-label={`Contaste de ${r.name}`} value={counts[r.productId] ?? ""}
                                    onChange={(e) => setCounts((c) => ({ ...c, [r.productId]: e.target.value }))} />
                                  {d && d.diff !== 0 && <small className={d.diff < 0 ? "num-negative" : "muted"}>{d.diff < 0 ? `faltan ${formatKg1(-d.diff)} kg` : `sobran ${formatKg1(d.diff)} kg`}</small>}
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {counting && countDraft && countDraft.items.length > 0 && (
                    <p className={`carcass-note carcass-intro${countDraft.missingKg > 0 ? " warn" : " ok"}`}>
                      {countDraft.missingKg > 0
                        ? <>Faltan <strong>{formatKg1(countDraft.missingKg)} kg</strong>{countDraft.extraKg > 0 && <> y sobran {formatKg1(countDraft.extraKg)} kg</>}{countDraft.value !== null && countDraft.value < 0 && <>: {formatMoney(-countDraft.value)} a costo</>}.</>
                        : countDraft.extraKg > 0 ? <>No falta nada; sobran {formatKg1(countDraft.extraKg)} kg.</> : <>Está justo como dice el sistema.</>}
                    </p>
                  )}
                  <p className="muted" style={{ fontSize: 12.5 }}>
                    Entró = del despiece y de compras de ese corte. Faltó = lo que corregiste al contar o a mano. Hay = lo que dice el sistema hoy.
                    {counting && " Escribí solo lo que contaste: los que dejás vacíos no se tocan. Al guardar, el stock queda en lo que contaste."}
                  </p>
                  {canCount && (
                    <div className="form-actions">
                      {!counting ? (
                        <button type="button" onClick={() => setCounting(true)}>Contar ahora</button>
                      ) : (
                        <>
                          <button type="button" disabled={busy || !countDraft || countDraft.items.length === 0} onClick={() => void handleSaveCount()}>
                            {busy ? "Guardando…" : `Guardar conteo${countDraft && countDraft.items.length > 0 ? ` (${countDraft.items.length})` : ""}`}
                          </button>
                          <button type="button" className="secondary" onClick={() => { setCounting(false); setCounts({}); }}>Cancelar</button>
                        </>
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
          )}
          {panel === "prov" && (
            <section className="panel">
              <div className="panel-title">
                <h2>Rinde por proveedor · {label}</h2>
                <button type="button" className="secondary" onClick={() => setPanel(null)}>Cerrar</button>
              </div>
              <p className="muted" style={{ marginTop: -6 }}>Solo cuentan las que pesaste, de los últimos 60 días. Rinde = kilos de carne con precio sobre los kilos que compraste.</p>
              {suppliersYield.length === 0 ? (
                <p className="carcass-note carcass-intro">Todavía no pesaste ninguna con proveedor. Cada vez que despostás y tocás <strong>Listo, la pesé</strong>, suma acá.</p>
              ) : (
                <>
                  <div className="carcass-supplier-grid">
                    {suppliersYield.map((y, i) => (
                      <div key={y.supplierId} className="carcass-supplier">
                        <strong>{supplierName(y.supplierId) ?? "Proveedor"}</strong>
                        <small className="muted">{y.weighed === 1 ? "1 pesada" : `${y.weighed} pesadas`} · pagás {formatMoney(y.pricePerKg)} el kg</small>
                        <span className={`carcass-supplier-pct${suppliersYield.length > 1 && i === 0 ? " best" : suppliersYield.length > 1 && i === suppliersYield.length - 1 ? " worst" : ""}`}>
                          {String(y.yieldPct).replace(".", ",")} %
                        </span>
                        <small>de carne vendible · el kilo aprovechable te sale <strong>{formatMoney(y.usableCostPerKg)}</strong></small>
                      </div>
                    ))}
                  </div>
                  {suppliersYield.length > 1 && (() => {
                    const best = suppliersYield[0];
                    const worst = suppliersYield[suppliersYield.length - 1];
                    const gap = yieldGap(best, worst, refKg);
                    if (gap.kgLess <= 0) return <p className="carcass-note carcass-intro ok">Te rinden igual.</p>;
                    return (
                      <p className="carcass-note carcass-intro warn">
                        Con <strong>{supplierName(worst.supplierId)}</strong> te llevás {formatKg(gap.kgLess)} kg menos de carne por media de {formatKg(refKg)} kg que con {supplierName(best.supplierId)}:
                        son <strong>{formatMoney(gap.perMedia)} por media</strong> que pagás a precio de carne y es hueso o grasa.
                        {gap.perMonth > 0 && <> Con {worst.perMonth} por mes, {formatMoney(gap.perMonth)}.</>}
                      </p>
                    );
                  })()}
                  {suppliersYield.length === 1 && (
                    <p className="muted" style={{ fontSize: 12.5 }}>Cuando peses una de otro proveedor, acá los comparás.</p>
                  )}
                </>
              )}
            </section>
          )}
          {!panel && !selectedBatch && (
            <section className="panel">
              <p className="muted">Tocá una compra de la izquierda para ver cuánto te dejó.</p>
            </section>
          )}

          {!panel && selectedBatch && (
            <section className="panel print-area">
              <div className="panel-title">
                <h2>
                  {label} del {shortDate(selectedBatch.batchDate)} · {formatKg(selectedBatch.totalWeight)} kg
                  {supplierName(selectedBatch.supplierId) && <span className="muted" style={{ fontWeight: 500 }}> · {supplierName(selectedBatch.supplierId)}</span>}
                </h2>
                <div className="row-actions no-print">
                  {!selectedBatch.purchaseItemId && (
                    <button type="button" className="secondary" onClick={() => { setShowMoreOptions(true); openBatchForm(selectedBatch); }}>Corregir</button>
                  )}
                  {/* También la que vino de una compra (171): se anula esa compra y se borra de todos lados. */}
                  <button type="button" className="danger" onClick={() => void handleDeleteBatch(selectedBatch)}>Quitar</button>
                  <button type="button" className="secondary" onClick={() => window.print()}>Imprimir</button>
                </div>
              </div>

              <div className="kpi-grid carcass-kpis">
                <div className="kpi-card"><span>Pagaste</span><strong>{formatMoney(selectedBatch.totalCost)}</strong></div>
                <div className="kpi-card"><span>Vale vendido</span><strong>{cutsLoading ? "…" : formatMoney(value)}</strong></div>
                <div className="kpi-card">
                  <span>Ganás</span>
                  <strong className={ganancia < 0 ? "num-negative" : "num-positive"}>{cutsLoading ? "…" : formatMoney(ganancia)}</strong>
                  {value > 0 && <small>{marginPercent(selectedBatch.totalCost, value)}%</small>}
                </div>
              </div>

              {!cutsLoading && yieldInfo && (
                <p className="muted" style={{ margin: "8px 0" }}>
                  Aprovechás {formatKg(yieldInfo.usableKg)} kg de {formatKg(selectedBatch.totalWeight)} ({String(yieldInfo.usablePct).replace(".", ",")}%):
                  el kilo aprovechable te sale <strong>{formatMoney(yieldInfo.avgCostPerKg)}</strong>{evenCost ? "" : " en promedio"}.
                  {evenCost
                    ? " Todos los cortes te cuestan eso por kilo (el hueso y la grasa sin precio son merma); cada uno deja su margen."
                    : " Cada corte paga según lo que vale (columna \"Te cuesta el kg\"), así todos dejan el mismo margen."}
                </p>
              )}

              {unpricedCuts > 0 && (
                <div className="message warning no-print">
                  {unpricedCuts === 1 ? "1 corte no tiene" : `${unpricedCuts} cortes no tienen`} precio: elegí su producto de Stock en la tabla (o poné el precio), si no "Ganás" queda más bajo de lo real.
                </div>
              )}
              {cuts.length > 0 && estimatedCuts === 0 && (
                <p className="carcass-note ok no-print">✓ Pesada: ya forma parte de Mi despiece. Las próximas se reparten con esto.</p>
              )}
              {estimatedCuts > 0 && (
                <div className="carcass-note no-print">
                  <span>
                    {selectedBatch.fillSource?.kind === "learned" && selectedBatch.fillSource.any
                      ? `Repartida en proporción a tu último despiece de ${formatKg(selectedBatch.fillSource.max)} kg.`
                      : selectedBatch.fillSource?.kind === "learned"
                      ? `Repartida con el promedio de tus ${selectedBatch.fillSource.batches} pesadas de ${formatKg(selectedBatch.fillSource.min)} a ${formatKg(selectedBatch.fillSource.max)} kg.`
                      : "Repartida sola con Mi despiece."}{" "}
                    Si la despostaste, corregí los kilos y tocá <strong>Listo, la pesé</strong>: Mi despiece se ajusta solo.
                  </span>
                  <button type="button" className="secondary" disabled={busy} onClick={() => void handleMarkWeighed()}>Listo, la pesé</button>
                </div>
              )}

              {cuts.length === 0 && !cutsLoading && (
                <div className="carcass-box no-print" style={{ marginBottom: 12 }}>
                  <div>
                    <strong>Sin cortes</strong>
                    <small className="muted">{typeTemplates.length > 0 || typeDefaults.length > 0 || hasEarlierCuts ? "Repartila con Mi despiece o cargá los cortes abajo." : "Cargá abajo lo que pesó cada corte: con eso se arma Mi despiece."}</small>
                  </div>
                  {(typeTemplates.length > 0 || typeDefaults.length > 0 || hasEarlierCuts) && (
                    <button type="button" disabled={busy} onClick={() => void handleRefill()}>{busy ? "Repartiendo…" : "Repartir"}</button>
                  )}
                </div>
              )}

              {cuts.length > 0 && (
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr><th>Corte</th><th className="num">Kilos</th><th className="num">Precio venta</th><th className="num">Te cuesta el kg</th><th className="num">Margen</th><th className="no-print"></th></tr>
                    </thead>
                    <tbody>
                      {cuts.map((cut) => {
                        const costKg = cut.productId ? costPerKgByProduct.get(cut.productId) : undefined;
                        return (
                          <tr key={`${cut.id}-${cut.weight}-${cut.unitPrice}-${cut.productId ?? ""}`}>
                            <td>
                              {cut.cutName}
                              {!cut.productId && (
                                <select className="carcass-link no-print" defaultValue="" onChange={(e) => handleLinkProduct(cut, e.target.value)}>
                                  <option value="" disabled>Elegí el producto…</option>
                                  {sortedProducts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                                </select>
                              )}
                            </td>
                            <td className="num">
                              <input
                                className="carcass-kg"
                                type="text"
                                inputMode="decimal"
                                defaultValue={formatKg(cut.weight)}
                                onFocus={(e) => e.target.select()}
                                onBlur={(e) => handleWeightBlur(cut, e.target.value)}
                              />
                            </td>
                            <td className="num">
                              <input
                                className="carcass-price"
                                type="text"
                                inputMode="decimal"
                                defaultValue={cut.unitPrice > 0 ? String(cut.unitPrice) : ""}
                                placeholder="$"
                                onFocus={(e) => e.target.select()}
                                onBlur={(e) => handlePriceBlur(cut, e.target.value)}
                              />
                            </td>
                            <td className="num">{costKg !== undefined && cut.unitPrice > 0 ? formatMoney(costKg) : <span className="muted">—</span>}</td>
                            <td className="num">
                              {costKg !== undefined && costKg > 0 && cut.unitPrice > 0 ? (
                                <span className={cut.unitPrice < costKg ? "num-negative" : undefined}>{marginPercent(costKg, cut.unitPrice)}%</span>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                            <td className="no-print">
                              <div className="row-actions">
                                <button type="button" className="danger" aria-label={`Quitar ${cut.cutName}`} onClick={() => void handleDeleteCut(cut)}>✕</button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      <tr>
                        <td colSpan={6} className="muted" style={{ fontSize: 13 }}>
                          Rindió {formatKg(cutsWeight)} de {formatKg(selectedBatch.totalWeight)} kg ({yieldPct}%)
                          {canApplyCosts && (
                            <button type="button" className="secondary no-print" style={{ marginLeft: 10 }} disabled={busy} onClick={() => void handleApplyCosts()}>
                              Actualizar costos en Stock
                            </button>
                          )}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}

              <div className="carcass-add-row no-print">
                <input autoComplete="off" list="carcass-cut-names" placeholder="Corte" value={cutName} onChange={(e) => setCutName(e.target.value)} />
                <input type="text" inputMode="decimal" placeholder="Kilos" value={cutWeight} onChange={(e) => setCutWeight(e.target.value)} />
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder={productForName(cutName) ? `$ ${productForName(cutName)!.priceRetail}` : "Precio $/kg"}
                  value={cutPrice}
                  onChange={(e) => setCutPrice(e.target.value)}
                />
                <button type="button" onClick={() => void handleAddCut()}>Agregar corte</button>
              </div>
            </section>
          )}
        </div>
      </div>

      <datalist id="carcass-cut-names">
        {suggestionNames.map((name) => <option key={name} value={name} />)}
      </datalist>
    </>
  );
}
