import type { TicketLine } from "./sale-model";

export interface CartDraft {
  baseCart: TicketLine[];
  priceListId: string | null;
  lineLists: Record<string, string | null>;
  itemDiscounts: Record<string, string>;
  saleDiscount: string;
  saleDiscountMode: "amount" | "percent" | "final";
  saleSurcharge: string;
  saleSurchargeMode: "amount" | "percent";
}

export const emptyCartDraft = (): CartDraft => ({
  baseCart: [], priceListId: null, lineLists: {}, itemDiscounts: {},
  saleDiscount: "", saleDiscountMode: "amount", saleSurcharge: "", saleSurchargeMode: "amount",
});

export function cartDraftKey(company: string, user: string, branch: string, register: number, shift: string) {
  return `patagonia:pos-cart:v1:${JSON.stringify([company, user, branch, register, shift])}`;
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function readCartDraft(key: string, storage: DraftStorage): CartDraft {
  try {
    const draft: unknown = JSON.parse(storage.getItem(key) ?? "null");
    if (!isRecord(draft) || !Array.isArray(draft.baseCart) || !draft.baseCart.every((line: unknown) =>
      isRecord(line) && typeof line.key === "string" && typeof line.name === "string" &&
      (line.kind === "manual" || (line.kind === "product" && typeof line.productId === "string")) &&
      (line.unit === "unit" || line.unit === "kg" || line.unit === "box") &&
      typeof line.quantity === "number" && Number.isFinite(line.quantity) && line.quantity > 0 &&
      typeof line.unitPrice === "number" && Number.isFinite(line.unitPrice)
    )) return emptyCartDraft();
    const lineLists = isRecord(draft.lineLists) ? draft.lineLists : {};
    const itemDiscounts = isRecord(draft.itemDiscounts) ? draft.itemDiscounts : {};
    return {
      baseCart: draft.baseCart,
      priceListId: typeof draft.priceListId === "string" ? draft.priceListId : null,
      lineLists: Object.fromEntries(Object.entries(lineLists).filter((e): e is [string, string | null] => e[1] === null || typeof e[1] === "string")),
      itemDiscounts: Object.fromEntries(Object.entries(itemDiscounts).filter((e): e is [string, string] => typeof e[1] === "string")),
      saleDiscount: typeof draft.saleDiscount === "string" ? draft.saleDiscount : "",
      saleDiscountMode: draft.saleDiscountMode === "percent" || draft.saleDiscountMode === "final" ? draft.saleDiscountMode : "amount",
      saleSurcharge: typeof draft.saleSurcharge === "string" ? draft.saleSurcharge : "",
      saleSurchargeMode: draft.saleSurchargeMode === "percent" ? "percent" : "amount",
    };
  } catch {
    return emptyCartDraft();
  }
}

export function writeCartDraft(key: string, storage: DraftStorage, draft: CartDraft | null) {
  try {
    if (draft?.baseCart.length) storage.setItem(key, JSON.stringify(draft));
    else storage.removeItem(key);
  } catch {
    // Si el navegador bloquea el almacenamiento, el carrito sigue funcionando en memoria.
  }
}
