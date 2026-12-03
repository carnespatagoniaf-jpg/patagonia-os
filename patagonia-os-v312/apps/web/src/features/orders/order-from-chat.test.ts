import test from "node:test";
import assert from "node:assert/strict";
import { ORDER_FROM_CHAT_KEY, saveOrderFromChat, takeOrderFromChat } from "./order-from-chat";

function memory() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), data };
}

test("el chat deja nombre y celular y Pedidos los toma una sola vez", () => {
  const s = memory();
  saveOrderFromChat({ name: "  Ezequiel ", phone: "+54 9 11 3181-8905" }, s);
  assert.deepEqual(takeOrderFromChat(s), { name: "Ezequiel", phone: "+54 9 11 3181-8905" });
  assert.equal(takeOrderFromChat(s), null);
});

test("algo roto o sin celular no arma pedido", () => {
  const s = memory();
  s.setItem(ORDER_FROM_CHAT_KEY, "{roto");
  assert.equal(takeOrderFromChat(s), null);
  s.setItem(ORDER_FROM_CHAT_KEY, JSON.stringify({ name: "Ana" }));
  assert.equal(takeOrderFromChat(s), null);
  assert.equal(s.data.size, 0);
});
