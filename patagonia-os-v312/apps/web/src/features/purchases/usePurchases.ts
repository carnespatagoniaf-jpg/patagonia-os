import { useCallback, useState } from "react";
import type { Purchase, PurchaseItem, SupplierPayment } from "@patagonia/domain";
import { purchaseTotal } from "@patagonia/domain";
import { isSupabaseConfigured } from "../../lib/supabase";
import { useActiveBranch } from "../branches/BranchProvider";
import {
  createPurchase,
  deleteSupplierPayment,
  listPurchaseItems,
  listPurchasesForSupplier,
  listSupplierAdjustments,
  listSupplierPayments,
  registerSupplierPayment,
  updatePurchaseDate,
  setPurchaseTaxes,
  updatePurchaseItem,
  updateSupplierPayment,
  voidPurchase,
  type CreatePurchaseInput,
  type SupplierAdjustment,
  type PurchaseLineInput,
  type RegisterSupplierPaymentInput,
  type UpdateSupplierPaymentInput
} from "./purchases-service";
import { fetchSupplierBalance, type SupplierBalance } from "./suppliers-service";

interface DemoLedger {
  purchases: Purchase[];
  items: Record<string, PurchaseItem[]>;
  payments: SupplierPayment[];
}

export function usePurchases() {
  const { branchId } = useActiveBranch();

  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [items, setItems] = useState<Record<string, PurchaseItem[]>>({});
  const [payments, setPayments] = useState<SupplierPayment[]>([]);
  const [adjustments, setAdjustments] = useState<SupplierAdjustment[]>([]);
  const [balance, setBalance] = useState<SupplierBalance | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [demoLedgers, setDemoLedgers] = useState<Record<string, DemoLedger>>({});

  const computeDemoBalance = (ledger: DemoLedger | undefined): SupplierBalance | null => {
    if (!ledger) return null;
    const totalPurchases = ledger.purchases.reduce((sum, p) => sum + p.total, 0);
    const totalPayments = ledger.payments.reduce((sum, p) => sum + p.amount, 0);
    return {
      supplierId: "",
      totalPurchases,
      totalPayments,
      balance: totalPurchases - totalPayments
    };
  };

  const loadSupplier = useCallback(
    async (supplierId: string) => {
      if (!isSupabaseConfigured) {
        const ledger = demoLedgers[supplierId];
        setPurchases(ledger?.purchases ?? []);
        setItems(ledger?.items ?? {});
        setPayments(ledger?.payments ?? []);
        setAdjustments([]);
        setBalance(computeDemoBalance(ledger));
        return;
      }

      setLoading(true);
      setError(null);
      try {
        const [purchaseList, paymentList, supplierBalance, adjustmentList] = await Promise.all([
          listPurchasesForSupplier(supplierId),
          listSupplierPayments(supplierId),
          fetchSupplierBalance(supplierId),
          // Descuentos/recargos (migración 142): si la tabla no está, la cuenta igual carga.
          listSupplierAdjustments(supplierId).catch(() => [] as SupplierAdjustment[])
        ]);
        setPurchases(purchaseList);
        setPayments(paymentList);
        setAdjustments(adjustmentList);
        setBalance(supplierBalance);

        const itemLists = await Promise.all(purchaseList.map((p) => listPurchaseItems(p.id)));
        const itemsByPurchase: Record<string, PurchaseItem[]> = {};
        purchaseList.forEach((p, index) => {
          itemsByPurchase[p.id] = itemLists[index];
        });
        setItems(itemsByPurchase);
      } catch (err) {
        setError(err instanceof Error ? err.message : "No se pudo cargar la cuenta corriente.");
      } finally {
        setLoading(false);
      }
    },
    [demoLedgers]
  );

  const create = useCallback(
    async (
      supplierId: string,
      purchaseDate: string,
      invoiceNumber: string | undefined,
      lines: PurchaseLineInput[],
      taxAmount = 0
    ) => {
      if (!branchId) throw new Error("Tu usuario no tiene sucursal asignada.");

      if (!isSupabaseConfigured) {
        const purchaseId = crypto.randomUUID();
        const total = purchaseTotal(lines) + taxAmount;
        const purchase: Purchase = {
          id: purchaseId,
          branchId,
          supplierId,
          purchaseDate,
          invoiceNumber,
          total,
          status: "active",
          createdBy: "demo",
          createdAt: new Date().toISOString()
        };
        const purchaseItems: PurchaseItem[] = lines.map((line) => ({
          id: crypto.randomUUID(),
          purchaseId,
          productId: line.productId,
          description: line.description,
          quantity: line.quantity,
          unit: line.unit,
          unitPrice: line.unitPrice,
          lineTotal: line.quantity * line.unitPrice
        }));

        setDemoLedgers((current) => {
          const existing = current[supplierId] ?? { purchases: [], items: {}, payments: [] };
          const next: DemoLedger = {
            purchases: [purchase, ...existing.purchases],
            items: { ...existing.items, [purchaseId]: purchaseItems },
            payments: existing.payments
          };
          return { ...current, [supplierId]: next };
        });

        await loadSupplier(supplierId);
        return { id: purchaseId, total, carcass: [] };
      }

      const input: CreatePurchaseInput = { branchId, supplierId, purchaseDate, invoiceNumber, items: lines, taxAmount };
      const result = await createPurchase(input);
      await loadSupplier(supplierId);
      return result;
    },
    [branchId, loadSupplier]
  );

  const editItem = useCallback(
    async (supplierId: string, itemId: string, quantity: number, unitPrice: number) => {
      if (!isSupabaseConfigured) {
        setDemoLedgers((current) => {
          const ledger = current[supplierId];
          if (!ledger) return current;
          const nextItems: Record<string, PurchaseItem[]> = {};
          let purchaseId = "";
          for (const [pid, list] of Object.entries(ledger.items)) {
            nextItems[pid] = list.map((item) => {
              if (item.id !== itemId) return item;
              purchaseId = pid;
              return { ...item, quantity, unitPrice, lineTotal: quantity * unitPrice };
            });
          }
          const sumItems = (list: PurchaseItem[] | undefined) => (list ?? []).reduce((sum, i) => sum + i.lineTotal, 0);
          const nextPurchases = ledger.purchases.map((p) =>
            p.id === purchaseId
              ? { ...p, total: sumItems(nextItems[purchaseId]) + (p.total - sumItems(ledger.items[purchaseId])) }
              : p
          );
          return { ...current, [supplierId]: { ...ledger, purchases: nextPurchases, items: nextItems } };
        });
        await loadSupplier(supplierId);
        return;
      }

      await updatePurchaseItem(itemId, quantity, unitPrice);
      await loadSupplier(supplierId);
    },
    [loadSupplier]
  );

  const editTaxes = useCallback(
    async (supplierId: string, purchaseId: string, taxAmount: number) => {
      if (!isSupabaseConfigured) {
        setDemoLedgers((current) => {
          const ledger = current[supplierId];
          if (!ledger) return current;
          const lines = (ledger.items[purchaseId] ?? []).reduce((sum, i) => sum + i.lineTotal, 0);
          const nextPurchases = ledger.purchases.map((p) => (p.id === purchaseId ? { ...p, total: lines + taxAmount } : p));
          return { ...current, [supplierId]: { ...ledger, purchases: nextPurchases } };
        });
        await loadSupplier(supplierId);
        return;
      }
      await setPurchaseTaxes(purchaseId, taxAmount);
      await loadSupplier(supplierId);
    },
    [loadSupplier]
  );

  const registerPayment = useCallback(
    async (input: Omit<RegisterSupplierPaymentInput, "branchId">) => {
      if (!branchId) throw new Error("Tu usuario no tiene sucursal asignada.");

      if (!isSupabaseConfigured) {
        const payment: SupplierPayment = {
          id: crypto.randomUUID(),
          branchId,
          supplierId: input.supplierId,
          paymentDate: input.paymentDate,
          amount: input.amount,
          paymentMethod: "cash",
          accountId: input.accountId,
          notes: input.notes,
          createdAt: new Date().toISOString()
        };
        setDemoLedgers((current) => {
          const existing = current[input.supplierId] ?? { purchases: [], items: {}, payments: [] };
          return {
            ...current,
            [input.supplierId]: { ...existing, payments: [payment, ...existing.payments] }
          };
        });
        await loadSupplier(input.supplierId);
        return { id: payment.id, balance: null };
      }

      const result = await registerSupplierPayment({ ...input, branchId });
      await loadSupplier(input.supplierId);
      return result;
    },
    [branchId, loadSupplier]
  );

  const updatePayment = useCallback(
    async (supplierId: string, input: UpdateSupplierPaymentInput) => {
      if (!isSupabaseConfigured) {
        setDemoLedgers((current) => {
          const ledger = current[supplierId];
          if (!ledger) return current;
          const nextPayments = ledger.payments.map((p) =>
            p.id === input.id
              ? { ...p, paymentDate: input.paymentDate, amount: input.amount, accountId: input.accountId, notes: input.notes }
              : p
          );
          return { ...current, [supplierId]: { ...ledger, payments: nextPayments } };
        });
        await loadSupplier(supplierId);
        return;
      }

      await updateSupplierPayment(input);
      await loadSupplier(supplierId);
    },
    [loadSupplier]
  );

  const editPurchaseDate = useCallback(
    async (supplierId: string, purchaseId: string, purchaseDate: string) => {
      if (!isSupabaseConfigured) {
        setDemoLedgers((current) => {
          const ledger = current[supplierId];
          if (!ledger) return current;
          const nextPurchases = ledger.purchases.map((p) => (p.id === purchaseId ? { ...p, purchaseDate } : p));
          return { ...current, [supplierId]: { ...ledger, purchases: nextPurchases } };
        });
        await loadSupplier(supplierId);
        return;
      }

      await updatePurchaseDate(purchaseId, purchaseDate);
      await loadSupplier(supplierId);
    },
    [loadSupplier]
  );

  const voidPurchaseEntry = useCallback(
    async (supplierId: string, purchaseId: string) => {
      if (!isSupabaseConfigured) {
        setDemoLedgers((current) => {
          const ledger = current[supplierId];
          if (!ledger) return current;
          const nextPurchases = ledger.purchases.map((p) => (p.id === purchaseId ? { ...p, status: "voided" as const } : p));
          return { ...current, [supplierId]: { ...ledger, purchases: nextPurchases } };
        });
        await loadSupplier(supplierId);
        return;
      }

      await voidPurchase(purchaseId);
      await loadSupplier(supplierId);
    },
    [loadSupplier]
  );

  const removePayment = useCallback(
    async (supplierId: string, paymentId: string) => {
      if (!isSupabaseConfigured) {
        setDemoLedgers((current) => {
          const ledger = current[supplierId];
          if (!ledger) return current;
          return { ...current, [supplierId]: { ...ledger, payments: ledger.payments.filter((p) => p.id !== paymentId) } };
        });
        await loadSupplier(supplierId);
        return;
      }

      await deleteSupplierPayment(paymentId);
      await loadSupplier(supplierId);
    },
    [loadSupplier]
  );

  return { purchases, items, payments, adjustments, balance, loading, error, branchId, loadSupplier, create, editItem, editTaxes, editPurchaseDate, registerPayment, updatePayment, removePayment, voidPurchase: voidPurchaseEntry };
}
