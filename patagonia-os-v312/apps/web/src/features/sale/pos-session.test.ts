import { test } from "node:test";
import assert from "node:assert/strict";
import { PosSession, posScopeKey, syncPosSession, type PosScope, type PosSyncDependencies } from "./pos-session";
import type { PendingSale } from "./offline-queue";
import { reconcileReceiptFromSync, syncReceipt, type ReceiptState } from "./sale-model";

const scope: PosScope = { companyId: "empresa", branchId: "local", registerNo: 2 };
const shift = { id: "turno", openedAt: "2026-12-14", openingCash: 1000 };
const network = new Error("Failed to fetch");
function dependencies(overrides: Partial<PosSyncDependencies> = {}): PosSyncDependencies {
  return {
    queue: () => [], reset: () => {}, open: async () => shift, origin: async () => scope,
    upload: async () => "venta", patch: () => {}, complete: () => {}, markError: () => {},
    retryable: (error) => error === network, closed: () => false,
    afterUpload: () => {}, authenticated: async () => true, ...overrides
  };
}
function pending(id: string): PendingSale {
  return { localId: id, status: "pending", companyId: "empresa", createdAt: "2026-12-14", input: {
    branchId: "local", posShiftId: "turno", idempotencyKey: id, items: [], payments: [], discountAmount: 0, surchargeAmount: 0
  } };
}

test("el comprobante se actualiza solo al confirmar su propia venta, incluso fuera de Mostrador", async () => {
  const session = new PosSession();
  const receipt: ReceiptState = {
    items: [], saleDiscount: 0, saleSurcharge: 0, total: 100,
    soldAt: "2026-12-14", paymentSummary: "Efectivo", amountTendered: 100, change: 0,
    pending: true, idempotencyKey: "ultima"
  };
  session.write("receipt", receipt);
  const afterUpload = (sale: PendingSale) => {
    session.write("receipt", syncReceipt(session.read<ReceiptState | null>("receipt", null), sale.input.idempotencyKey));
  };
  await syncPosSession(session, scope.companyId, dependencies({
    queue: () => [pending("ultima")], upload: async () => { throw network; }, afterUpload
  }));
  assert.equal(session.read("receipt", null), receipt);
  await syncPosSession(session, scope.companyId, dependencies({ queue: () => [pending("anterior")], afterUpload }));
  assert.equal(session.read("receipt", null), receipt);
  await syncPosSession(session, scope.companyId, dependencies({ queue: () => [pending("ultima")], afterUpload }));
  assert.deepEqual(session.read("receipt", null), { ...receipt, pending: false });
  assert.equal(syncReceipt(null, "ultima"), null);
  const legacy = { ...receipt, idempotencyKey: undefined };
  assert.equal(syncReceipt(legacy, "ultima"), legacy);
});

test("un comprobante de otra pestaña se reconcilia solo con la clave confirmada", async () => {
  const receipt: ReceiptState = {
    items: [], saleDiscount: 0, saleSurcharge: 0, total: 100,
    soldAt: "2026-12-14", paymentSummary: "Transferencia", amountTendered: 100, change: 0,
    pending: true, idempotencyKey: "venta-confirmada-en-otra-pestaña"
  };
  let current: ReceiptState | null = receipt;
  await reconcileReceiptFromSync(() => current, async (key) => key === receipt.idempotencyKey, (next) => { current = next; });
  assert.deepEqual(current, { ...receipt, pending: false });

  const unrelated = { ...receipt, idempotencyKey: "otra-venta" };
  current = unrelated;
  await reconcileReceiptFromSync(() => current, async (key) => key === receipt.idempotencyKey, (next) => { current = next; });
  assert.equal(current, unrelated);
});

test("turno y datos cargados sobreviven a navegar; una falla de red no confirma un cierre", async () => {
  const session = new PosSession();
  assert.equal(session.shift(scope), undefined);
  session.confirm(scope, shift); // Respuesta de abrir turno, antes de cualquier recarga.
  const resources = `${posScopeKey(scope)}:catalogo`;
  session.write(resources, { products: ["asado"], accounts: ["efectivo"] });
  await assert.rejects(session.verify(scope, async () => { throw network; }));
  assert.deepEqual(session.shift(scope), shift);
  assert.deepEqual(session.read(resources, {}), { products: ["asado"], accounts: ["efectivo"] });
  await session.verify(scope, async () => null);
  assert.equal(session.shift(scope), null);
});

test("sin turno conocido no inventa uno; aísla empresa, sucursal y caja", async () => {
  const session = new PosSession();
  session.confirm(scope, shift);
  for (const other of [{ ...scope, companyId: "otra" }, { ...scope, branchId: "otro" }, { ...scope, registerNo: 1 }]) {
    await assert.rejects(session.verify(other, async () => { throw network; }));
    assert.equal(session.shift(other), undefined);
  }
  assert.equal(session.shift(scope)?.id, shift.id);
});

test("una consulta vieja no pisa la apertura recién confirmada", async () => {
  const session = new PosSession();
  let resolve!: (value: null) => void;
  const check = session.verify(scope, () => new Promise((done) => { resolve = done; }));
  session.confirm(scope, shift);
  resolve(null);
  await check;
  assert.deepEqual(session.shift(scope), shift);
});

test("reconexión fuera de Mostrador verifica cierres aunque no haya cola", async () => {
  const session = new PosSession();
  session.confirm(scope, shift);
  let checks = 0;
  await syncPosSession(session, scope.companyId, dependencies({ open: async (requested) => {
    assert.deepEqual(requested, scope); checks++; return null;
  } }));
  assert.equal(checks, 1);
  assert.equal(session.shift(scope), null);
});

test("dos ventas se suben una sola vez en su turno con reconexiones simultáneas", async () => {
  const session = new PosSession();
  session.confirm(scope, shift);
  let queue = [pending("primera"), pending("segunda")];
  const uploaded: string[] = [];
  const deps = dependencies({ queue: () => queue, upload: async (sale) => {
    assert.equal(sale.input.posShiftId, shift.id);
    uploaded.push(sale.input.idempotencyKey); return sale.localId;
  }, complete: (sale) => { queue = queue.filter((queued) => queued.localId !== sale.localId); } });
  await Promise.all([syncPosSession(session, scope.companyId, deps), syncPosSession(session, scope.companyId, deps)]);
  await syncPosSession(session, scope.companyId, deps);
  assert.deepEqual(uploaded, ["primera", "segunda"]);
  assert.deepEqual(queue, []);
});

test("la venta offline conserva la intención fiscal en el reintento y acepta registros viejos", async () => {
  const session = new PosSession();
  const fiscal = pending("con-factura");
  fiscal.input.fiscalIntent = { wanted: true, customerCondition: "monotributo", doc: "20123456789", name: "Ana" };
  const legacy = pending("anterior");
  const received: PendingSale[] = [];
  await syncPosSession(session, scope.companyId, dependencies({
    queue: () => [fiscal, legacy],
    upload: async (sale) => { received.push(sale); return sale.localId; }
  }));
  assert.deepEqual(received[0].input.fiscalIntent, fiscal.input.fiscalIntent);
  assert.equal(received[0].input.idempotencyKey, "con-factura");
  assert.equal(received[1].input.fiscalIntent, undefined);
});

test("turno cerrado: reubica solo en la caja de origen y mantiene idempotencia", async () => {
  const session = new PosSession();
  session.confirm({ ...scope, registerNo: 1, branchId: "pantalla-actual" }, shift);
  const sale = pending("clave-original");
  let calls = 0;
  let patched: unknown;
  const closed = new Error("turno cerrado");
  await syncPosSession(session, scope.companyId, dependencies({ queue: () => [sale], closed: (err) => err === closed,
    open: async (requested) => requested.branchId === scope.branchId ? { ...shift, id: "nuevo-caja-2" } : shift,
    origin: async () => scope,
    patch: (_id, patch) => { patched = patch; },
    upload: async (value) => {
      if (++calls === 1) throw closed;
      assert.equal(value.input.idempotencyKey, "clave-original");
      assert.equal(value.input.posShiftId, "nuevo-caja-2"); return "venta";
    }
  }));
  assert.equal(calls, 2);
  assert.equal((patched as PendingSale).originalShiftId, "turno");
});

test("caja de origen cerrada queda pendiente; no procesa otra empresa ni descarta rechazos", async () => {
  const session = new PosSession();
  const closed = new Error("cerrado");
  let uploads = 0;
  let notes = 0;
  let errors = 0;
  await syncPosSession(session, scope.companyId, dependencies({
    queue: () => [pending("sin-turno"), { ...pending("otra"), companyId: "otra" }, pending("rechazo")],
    upload: async (sale) => { uploads++; throw sale.localId === "rechazo" ? new Error("producto inválido") : closed; },
    closed: (err) => err === closed, open: async () => null,
    patch: () => { notes++; }, markError: () => { errors++; },
    complete: () => assert.fail("No debe quitar pendientes sin confirmar el envío")
  }));
  assert.equal(uploads, 2); assert.equal(notes, 1); assert.equal(errors, 1);
});
