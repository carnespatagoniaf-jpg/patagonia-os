// Desde patagonia-os-v312: node --test tests/e2e/offline-queue-indexeddb.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";

test("cola real en dos pestañas, migración, fallo de escritura y recuperación del envío", async (t) => {
  const server = await createServer({
    configFile: false, envFile: false,
    server: { host: "127.0.0.1", port: 0, hmr: false },
    plugins: [{
      name: "offline-queue-test-page",
      configureServer(server) {
        server.middlewares.use("/queue-test", (_req, res) => {
          res.setHeader("Content-Type", "text/html");
          res.end("<!doctype html><title>Cola de prueba</title><output id=queue></output><output id=receipt></output>");
        });
      }
    }]
  });
  t.after(() => server.close());
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const serverSales = new Map();
  const requests = [];
  await context.route("**/*", async route => {
    const request = route.request();
    if (request.url() === url + "/fake-sale") {
      const key = request.postDataJSON().key;
      requests.push(key);
      if (!serverSales.has(key)) serverSales.set(key, { id: key });
      await route.fulfill({ json: serverSales.get(key) });
    } else if (new URL(request.url()).origin === url) await route.continue();
    else await route.abort();
  });

  const [first, second] = await Promise.all([context.newPage(), context.newPage()]);
  for (const page of [first, second]) {
    await page.goto(url + "/queue-test");
    await page.evaluate(async () => {
      window.queue = await import("/apps/web/src/features/sale/offline-queue.ts");
      window.sessionModule = await import("/apps/web/src/features/sale/pos-session.ts");
      window.saleModel = await import("/apps/web/src/features/sale/sale-model.ts");
      window.input = key => ({
        idempotencyKey: key, branchId: "local", posShiftId: "turno",
        items: [], payments: [{ accountId: "caja", amount: 100, reference: "pago" }],
        discountAmount: 0, surchargeAmount: 0
      });
    });
  }
  const keys = page => page.evaluate(async () => (await window.queue.getPendingSales()).map(sale => sale.input.idempotencyKey).sort());
  const add = (page, key) => page.evaluate(key => window.queue.addPendingSale(window.input(key), { companyId: "empresa" }), key);
  const legacy = { localId: "identificador-anterior", input: await first.evaluate(() => window.input("legacy")), status: "pending", createdAt: "2026-01-01" };
  const seed = () => first.evaluate(sale => localStorage.setItem("patagonia-pos-offline-queue", JSON.stringify([sale])), legacy);
  await seed();
  await first.evaluate(async () => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () { this.transaction.abort(); };
    try { await window.queue.getPendingSales(); }
    catch {
      if (localStorage.getItem("patagonia-pos-offline-queue")) return;
      throw Error("Se borró la cola anterior antes de confirmar la migración");
    } finally { IDBObjectStore.prototype.put = original; }
    throw Error("Se esperaba el aborto de la migración");
  });
  assert.deepEqual(await Promise.all([keys(first), keys(second)]), [["legacy"], ["legacy"]]);
  await first.evaluate(() => window.queue.removePendingSale("identificador-anterior"));
  await seed();
  assert.deepEqual(await Promise.all([keys(first), keys(second)]), [[], []]);

  for (const page of [first, second]) {
    await page.evaluate(() => {
      const refresh = async () => { document.querySelector("#queue").textContent = String((await window.queue.getPendingSales()).length); };
      window.queue.subscribePendingSales(refresh);
    });
  }
  const at = Date.now() + 200;
  await Promise.all([first, second].map((page, index) => page.evaluate(async ({ at, index }) => {
    while (Date.now() < at) { /* Alinear los dos guardados. */ }
    await window.queue.addPendingSale(window.input(`venta-${index}`), { companyId: "empresa" });
  }, { at, index })));
  for (const page of [first, second]) {
    assert.deepEqual(await keys(page), ["venta-0", "venta-1"]);
    await page.waitForFunction(() => document.querySelector("#queue").textContent === "2");
  }

  const failedConfirmation = await first.evaluate(async () => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () { this.transaction.abort(); };
    try { await window.queue.confirmPendingSaleSynced("venta-0", "venta-0", "servidor-0"); }
    catch { return true; }
    finally { IDBObjectStore.prototype.put = original; }
    return false;
  });
  assert.equal(failedConfirmation, true);
  assert.deepEqual(await keys(first), ["venta-0", "venta-1"]);
  assert.equal(await first.evaluate(() => window.queue.isPendingSaleSynced("venta-0")), false);

  const failed = await first.evaluate(async () => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () { this.transaction.abort(); };
    try { await window.queue.addPendingSale(window.input("rechazada")); }
    catch (error) {
      return error instanceof window.queue.OfflineQueueStorageError && !window.queue.isRetryableError(error);
    } finally { IDBObjectStore.prototype.put = original; }
    return false;
  });
  assert.equal(failed, true);
  assert.deepEqual(await keys(second), ["venta-0", "venta-1"]);
  assert.equal((await add(first, "venta-0")).input.payments[0].reference, "pago");

  const sync = (page, pauseAfterCommit) => page.evaluate(pause => {
    const q = window.queue;
    const { PosSession, syncPosSession } = window.sessionModule;
    return q.withPendingSalesSync(() => syncPosSession(new PosSession(), "empresa", {
      queue: q.getPendingSales, reset: q.resetPendingSaleErrors,
      authenticated: async () => true,
      upload: async sale => {
        const response = await fetch("/fake-sale", { method: "POST", body: JSON.stringify({ key: sale.input.idempotencyKey }) });
        const { id } = await response.json();
        if (pause) {
          window.committed = true;
          await new Promise(() => {});
        }
        return id;
      },
      complete: (sale, saleId) => q.confirmPendingSaleSynced(sale.localId, sale.input.idempotencyKey, saleId),
      patch: q.updatePendingSale, markError: q.markPendingSaleError,
      retryable: q.isRetryableError, closed: q.isShiftClosedError, afterUpload() {}
    }));
  }, pauseAfterCommit);
  const interrupted = sync(first, true).catch(error => error);
  await first.waitForFunction(() => window.committed);
  const recovered = sync(second, false);
  await first.close();
  await interrupted;
  await recovered;
  assert.deepEqual(await keys(second), []);
  await second.waitForFunction(() => document.querySelector("#queue").textContent === "0");
  assert.deepEqual([...serverSales.keys()].sort(), ["venta-0", "venta-1"]);
  assert.equal(requests.length, 3);

  await add(second, "venta-aviso");
  await second.evaluate(() => {
    window.receipt = { pending: true, idempotencyKey: "venta-aviso" };
    document.querySelector("#receipt").textContent = "pendiente";
    window.queue.subscribePendingSales(async () => {
      await window.saleModel.reconcileReceiptFromSync(
        () => window.receipt,
        window.queue.isPendingSaleSynced,
        receipt => { window.receipt = receipt; document.querySelector("#receipt").textContent = receipt.pending ? "pendiente" : "subida"; }
      );
    });
  });
  const third = await context.newPage();
  await third.goto(url + "/queue-test");
  await third.evaluate(async () => {
    window.queue = await import("/apps/web/src/features/sale/offline-queue.ts");
    window.sessionModule = await import("/apps/web/src/features/sale/pos-session.ts");
    window.input = key => ({
      idempotencyKey: key, branchId: "local", posShiftId: "turno",
      items: [], payments: [{ accountId: "caja", amount: 100, reference: "pago" }],
      discountAmount: 0, surchargeAmount: 0
    });
  });
  await sync(third, false);
  await second.waitForFunction(() => document.querySelector("#receipt").textContent === "subida");
  assert.equal(await second.evaluate(() => window.receipt.pending), false);
  assert.equal(await second.evaluate(() => window.queue.isPendingSaleSynced("venta-aviso")), true);
  assert.deepEqual([...serverSales.keys()].sort(), ["venta-0", "venta-1", "venta-aviso"]);
  assert.equal(requests.length, 4);
});
