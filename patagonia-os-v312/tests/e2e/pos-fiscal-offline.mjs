// Ejecutar desde patagonia-os-v312: node --test tests/e2e/pos-fiscal-offline.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";

test("la cola del navegador conserva la intención fiscal y admite una venta vieja", async (t) => {
  const server = await createServer({
    configFile: false, envFile: false,
    server: { host: "127.0.0.1", port: 0, hmr: false },
    plugins: [{ name: "pagina-cola", configureServer(vite) {
      vite.middlewares.use("/cola-fiscal", (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end("<!doctype html><title>Cola fiscal</title>");
      });
    } }]
  });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const base = `http://127.0.0.1:${server.httpServer.address().port}/cola-fiscal`;
  const page = await context.newPage();
  await page.goto(base);
  await page.evaluate(async () => {
    const queue = await import("/apps/web/src/features/sale/offline-queue.ts");
    const base = {
      branchId: "sucursal", posShiftId: "turno", items: [],
      payments: [{ accountId: "efectivo", amount: 100 }],
      discountAmount: 0, surchargeAmount: 0
    };
    await queue.addPendingSale({ ...base, idempotencyKey: "fiscal-1", fiscalIntent: {
      wanted: true, customerCondition: "consumidor_final", doc: "12345678", name: "Ana"
    } }, { companyId: "carniceria" });
    await queue.addPendingSale({ ...base, idempotencyKey: "vieja-1" }, { companyId: "carniceria" });
  });
  await page.reload();
  const saved = await page.evaluate(async () => {
    const queue = await import("/apps/web/src/features/sale/offline-queue.ts");
    return (await queue.getPendingSales()).map((sale) => sale.input).sort((a, b) => a.idempotencyKey.localeCompare(b.idempotencyKey));
  });
  assert.equal(saved.length, 2);
  assert.deepEqual(saved[0].fiscalIntent, {
    wanted: true, customerCondition: "consumidor_final", doc: "12345678", name: "Ana"
  });
  assert.equal(saved[0].payments[0].amount, 100);
  assert.equal(saved[1].fiscalIntent, undefined);
});
