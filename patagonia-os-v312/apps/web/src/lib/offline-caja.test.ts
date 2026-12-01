import assert from "node:assert/strict";
import { test } from "node:test";

// Sin navegador: localStorage de mentira y sin IndexedDB (guardar no hace nada, leer no encuentra).
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: () => null,
  length: 0
} as Storage;

test("apagada: lee como siempre y deja pasar los errores", async () => {
  const { isOfflineCaja, withOfflineCache } = await import("./offline-caja");
  assert.equal(isOfflineCaja(), false);
  assert.equal(await withOfflineCache("x", async () => 5), 5);
  await assert.rejects(withOfflineCache("x", async () => { throw new Error("Failed to fetch"); }), /Failed to fetch/);
});

test("prendida: sin red y sin nada guardado, avisa el error; un error del servidor nunca usa lo guardado", async () => {
  const { withOfflineCache } = await import("./offline-caja");
  store.set("patagonia-offline-caja", "1");
  assert.equal(await withOfflineCache("y", async () => 7), 7);
  await assert.rejects(withOfflineCache("y", async () => { throw new Error("TypeError: Failed to fetch"); }), /Failed to fetch/);
  await assert.rejects(withOfflineCache("y", async () => { throw new Error("permission denied"); }), /permission denied/);
  store.clear();
});

test("reconoce los errores de red", async () => {
  const { isNetworkError } = await import("./offline-caja");
  assert.ok(isNetworkError(new Error("TypeError: Failed to fetch")));
  assert.ok(isNetworkError({ message: "NetworkError when attempting to fetch resource." }));
  assert.ok(isNetworkError(new Error("Load failed")));
  assert.ok(!isNetworkError(new Error("Venta inválida")));
});
