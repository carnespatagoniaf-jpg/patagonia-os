import { test } from "node:test";
import assert from "node:assert/strict";
import { addPendingSale, getPendingSales, OfflineQueueStorageError, isAuthError, isNetworkError, isRetryableError, isShiftClosedError } from "./offline-queue";
import type { CreatePosSaleInput } from "./sale-service";

test("el fallo de almacenamiento no confirma la venta y permite reintentar sin perder la cola", (t) => {
  const queueKey = "patagonia-pos-offline-queue";
  const stored = new Map<string, string>();
  let failWrite = false;
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (failWrite) throw new DOMException("Cuota agotada", "QuotaExceededError");
      stored.set(key, value);
    }
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const input: CreatePosSaleInput = {
    branchId: "branch", posShiftId: "shift", items: [],
    payments: [{ accountId: "account", amount: 100, reference: "pago-ya-aprobado" }],
    discountAmount: 0, surchargeAmount: 0, idempotencyKey: "intento-1"
  };
  const previous = addPendingSale({ ...input, idempotencyKey: "venta-anterior" });
  const before = stored.get(queueKey);
  failWrite = true;
  assert.throws(() => addPendingSale(input), (err: unknown) => {
    assert.ok(err instanceof OfflineQueueStorageError);
    assert.match(err.message, /no quedó guardada/);
    assert.equal(isRetryableError(err), false);
    return true;
  });
  assert.equal(stored.get(queueKey), before);
  assert.deepEqual(getPendingSales(), [previous]);

  failWrite = false;
  const saved = addPendingSale(input, { companyId: "company", total: 100 });
  // Lectura desde almacenamiento, sin depender del objeto devuelto ni de estado en memoria.
  const persisted = JSON.parse(stored.get(queueKey)!);
  assert.deepEqual(persisted, [previous, saved]);
  assert.deepEqual(getPendingSales(), persisted);
  assert.equal(persisted[1].status, "pending");
  assert.equal(persisted[1].input.idempotencyKey, "intento-1");
  assert.equal(persisted[1].input.payments[0].reference, "pago-ya-aprobado");
});

test("falla de red (sin code) se reintenta", () => {
  const err = { message: "TypeError: Failed to fetch", code: "" };
  assert.equal(isNetworkError(err), true);
  assert.equal(isRetryableError(err), true);
});

test("sesión vencida (401 anon, caso real 2026-09-30) se reintenta, no queda como error", () => {
  const err = { code: "42501", message: "permission denied for function create_pos_sale" };
  assert.equal(isNetworkError(err), false);
  assert.equal(isAuthError(err), true);
  assert.equal(isRetryableError(err), true);
  assert.equal(isRetryableError({ code: "PGRST301", message: "JWT expired" }), true);
  assert.equal(isRetryableError({ code: "P0001", message: "Usuario no autenticado" }), true);
});

test("rechazo real del servidor no se reintenta solo", () => {
  assert.equal(isRetryableError({ code: "P0001", message: "No hay un turno de mostrador abierto" }), false);
  assert.equal(isRetryableError({ code: "P0001", message: "Los medios de pago no suman el total de la venta" }), false);
});

test("turno cerrado (p. ej. desde otra PC) se reconoce para subirla al turno abierto", () => {
  const err = { code: "P0001", message: "No hay un turno de mostrador abierto" };
  assert.equal(isShiftClosedError(err), true);
  assert.equal(isRetryableError(err), false);
  assert.equal(isShiftClosedError({ code: "P0001", message: "Producto inválido" }), false);
});
