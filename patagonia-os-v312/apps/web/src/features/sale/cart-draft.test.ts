import assert from "node:assert/strict";
import { test } from "node:test";
import { cartDraftKey, emptyCartDraft, readCartDraft, writeCartDraft } from "./cart-draft";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

test("conserva el carrito con sus listas y descuentos, separado por pestaña y contexto de caja", () => {
  const storage = memoryStorage();
  const key = cartDraftKey("empresa", "usuario", "centro", 1, "turno");
  const draft = emptyCartDraft();
  draft.baseCart.push({ key: "1", kind: "product", productId: "asado", name: "Asado", unit: "kg", quantity: 0.75, unitPrice: 12000 });
  draft.lineLists["1"] = "mayorista";
  draft.itemDiscounts["1"] = "150";
  draft.saleDiscount = "10";
  draft.saleDiscountMode = "percent";
  writeCartDraft(key, storage, draft);
  assert.deepEqual(readCartDraft(key, storage), draft);
  for (const other of [
    cartDraftKey("otra", "usuario", "centro", 1, "turno"),
    cartDraftKey("empresa", "otro", "centro", 1, "turno"),
    cartDraftKey("empresa", "usuario", "norte", 1, "turno"),
    cartDraftKey("empresa", "usuario", "centro", 2, "turno"),
    cartDraftKey("empresa", "usuario", "centro", 1, "otro"),
  ]) assert.deepEqual(readCartDraft(other, storage), emptyCartDraft());
  assert.deepEqual(readCartDraft(key, memoryStorage()), emptyCartDraft());
  writeCartDraft(key, storage, null);
  assert.equal(storage.getItem(key), null);
});

test("un borrador roto o inexistente no impide arrancar Mostrador", () => {
  const storage = memoryStorage();
  storage.setItem("key", "{");
  assert.deepEqual(readCartDraft("key", storage), emptyCartDraft());
  storage.setItem("key", '{"baseCart":[{}]}');
  assert.deepEqual(readCartDraft("key", storage), emptyCartDraft());
  writeCartDraft("key", storage, emptyCartDraft());
  assert.equal(storage.getItem("key"), null);
});
