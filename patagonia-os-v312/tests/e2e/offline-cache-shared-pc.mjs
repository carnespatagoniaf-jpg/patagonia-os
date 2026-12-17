import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";

test("PC compartida: reproduce main, aísla lecturas y conserva pendientes", async (t) => {
  const server = await createServer({ configFile: false, envFile: false,
    server: { host: "127.0.0.1", port: 0, hmr: false },
    plugins: [{ name: "shared-pc-test", configureServer(server) {
      server.middlewares.use("/shared-pc-test", (_, res) => { res.setHeader("Content-Type", "text/html"); res.end("<!doctype html><title>Prueba PC compartida</title>"); });
    } }]
  });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  await context.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(base + "/shared-pc-test");
  const result = await page.evaluate(async () => {
    const cache = await import("/apps/web/src/lib/offline-caja.ts");
    const queue = await import("/apps/web/src/features/sale/offline-queue.ts");
    const { PosSession, syncPosSession } = await import("/apps/web/src/features/sale/pos-session.ts");
    localStorage.setItem("patagonia-offline-caja", "1");
    const fail = async () => { throw new Error("Failed to fetch"); };
    const rejected = async task => { try { await task(); return false; } catch { return true; } };
    const manager = { id: "encargado", company_id: "empresa", branch_id: "A", role: "admin", active: true };
    const cashier = { ...manager, id: "cajero", branch_id: "B", role: "cashier" };
    const resources = ["branches", "categories", "products:A:active", "accounts:A", "shift:A:1"];
    // main reutiliza la copia anterior sin conocer la cuenta que hace la consulta.
    await cache.saveSnapshot("branches", ["Sucursal ficticia restringida A"]);
    // Algoritmo anterior de main: la clave del recurso era toda la identidad.
    const legacyRead = async (key, fetcher) => {
      try { return await fetcher(); }
      catch (error) {
        if (!cache.isNetworkError(error)) throw error;
        const snapshot = await cache.readSnapshot(key);
        if (snapshot) return snapshot.value;
        throw error;
      }
    };
    const reproduced = await legacyRead("branches", fail);
    cache.setOfflineReadContext(cashier);
    const legacyRejected = await rejected(() => cache.withOfflineCache("branches", fail));
    cache.setOfflineReadContext(manager);
    for (const key of resources) await cache.withOfflineCache(key, async () => ["dato encargado"]);
    const input = { idempotencyKey: "shared-pc-sale", branchId: "A", posShiftId: "turno-A", items: [], payments: [{ accountId: "efectivo-A", amount: 12347 }], discountAmount: 0, surchargeAmount: 0 };
    await queue.addPendingSale(input, { companyId: "empresa", total: 12347 });
    const before = JSON.stringify(await queue.getPendingSales());
    cache.setOfflineReadContext(null); // Salir sin borrar almacenamiento.
    cache.setOfflineReadContext(cashier);
    const foreignRejected = await Promise.all(resources.map(key => rejected(() => cache.withOfflineCache(key, fail))));
    await cache.withOfflineCache("branches", async () => ["Sucursal B"]);
    const ownB = await cache.withOfflineCache("branches", fail);
    const panelB = (await cache.readCachedSnapshot("branches")).value;
    const preserved = before === JSON.stringify(await queue.getPendingSales());
    cache.setOfflineReadContext(manager);
    const ownA = await cache.withOfflineCache("branches", fail);
    const boundaries = [];
    for (const change of [{ company_id: "otra" }, { role: "cashier" }, { denied_permissions: ["inventory.view"] }, { extra_branch_ids: ["C"] }, { features: ["supermercado"] }, { plan: "basico" }, { branch_id: "B" }]) {
      cache.setOfflineReadContext({ ...manager, ...change });
      boundaries.push(await rejected(() => cache.withOfflineCache("branches", fail)));
    }
    cache.setOfflineReadContext(manager);
    let finish;
    const late = cache.withOfflineCache("categories", () => new Promise(resolve => { finish = resolve; }));
    cache.setOfflineReadContext(null);
    cache.setOfflineReadContext(manager); // Incluso salir y volver a la misma cuenta invalida la consulta.
    finish(["respuesta tardía"]);
    const lateRejected = await rejected(() => late);
    const unchangedA = await cache.withOfflineCache("categories", fail);
    const serverSales = new Map();
    const deps = { queue: queue.getPendingSales, reset: queue.resetPendingSaleErrors,
      authenticated: async () => true, open: async () => null,
      upload: async sale => { serverSales.set(sale.input.idempotencyKey, sale.input.posShiftId); return "venta-unica"; },
      complete: (sale, id) => queue.confirmPendingSaleSynced(sale.localId, sale.input.idempotencyKey, id),
      patch: queue.updatePendingSale, markError: queue.markPendingSaleError,
      retryable: queue.isRetryableError, closed: queue.isShiftClosedError, afterUpload() {} };
    await syncPosSession(new PosSession(), "empresa", deps);
    await syncPosSession(new PosSession(), "empresa", deps);
    return { reproduced, legacyRejected, foreignRejected, ownB, panelB, preserved, ownA, boundaries,
      lateRejected, unchangedA, history: [...serverSales], remaining: (await queue.getPendingSales()).length };
  });
  assert.deepEqual(result.reproduced, ["Sucursal ficticia restringida A"]);
  assert.equal(result.legacyRejected, true);
  assert.ok(result.foreignRejected.every(Boolean));
  assert.deepEqual(result.ownB, ["Sucursal B"]);
  assert.deepEqual(result.panelB, result.ownB);
  assert.equal(result.preserved, true);
  assert.deepEqual(result.ownA, ["dato encargado"]);
  assert.ok(result.boundaries.every(Boolean));
  assert.equal(result.lateRejected, true);
  assert.deepEqual(result.unchangedA, ["dato encargado"]);
  assert.deepEqual(result.history, [["shared-pc-sale", "turno-A"]]);
  assert.equal(result.remaining, 0);
});
