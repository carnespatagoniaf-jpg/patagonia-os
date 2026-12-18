// Ejecutar desde patagonia-os-v312. App real en demo, sin Supabase.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const server = await createServer({
  root: resolve("apps/web"),
  configFile: resolve("apps/web/vite.config.ts"),
  envFile: false,
  define: {
    "import.meta.env.VITE_SUPABASE_URL": '""',
    "import.meta.env.VITE_SUPABASE_ANON_KEY": '""',
    "import.meta.env.VITE_DEMO_FEATURES": '""',
    "import.meta.env.VITE_DEMO_ROLE": '"owner"',
    "import.meta.env.VITE_DEMO_PLAN": '""',
  },
  server: { host: "127.0.0.1", port: 0 },
});
const edge = process.env["ProgramFiles(x86)"] && resolve(process.env["ProgramFiles(x86)"], "Microsoft/Edge/Application/msedge.exe");
let browser;
try {
  await server.listen();
  const app = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({ headless: true, ...(edge && existsSync(edge) ? { executablePath: edge } : {}) });
  const context = await browser.newContext();
  await context.route("**/*", (route) => new URL(route.request().url()).origin === app ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(25000);
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto(app);
  const nav = (name) => page.getByRole("button", { name, exact: true }).first().click();
  await nav("Mostrador");
  await page.getByPlaceholder(/atiende.*nombre/).fill("Cajera de prueba");
  await page.getByRole("button", { name: "Abrir turno", exact: true }).click();

  async function add(name, price, qty) {
    await page.getByRole("button", { name: /Vender algo sin código/ }).click();
    await page.getByPlaceholder("Descripción").fill(name);
    await page.getByPlaceholder("Precio", { exact: true }).fill(price);
    await page.getByPlaceholder("Cant.").fill(qty);
    await page.getByRole("button", { name: "Agregar", exact: true }).click();
  }

  const saved = () => page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((k) => k.startsWith("patagonia:pos-cart:v1:"));
    return key ? JSON.parse(sessionStorage.getItem(key)) : null;
  });
  const empty = page.locator(".pos-cart-empty");
  await add("Corte de prueba A", "1200", "2");
  await add("Corte de prueba B", "1600", "1");
  await page.getByPlaceholder("Desc. $").first().fill("150");
  const total = page.locator(".pos-total-label").locator("..");
  const before = await total.innerText();
  const original = await saved();
  assert.deepEqual(original.baseCart.map(({ name, quantity, unitPrice }) => [name, quantity, unitPrice]), [
    ["Corte de prueba A", 2, 1200], ["Corte de prueba B", 1, 1600],
  ]);
  assert.deepEqual(Object.values(original.itemDiscounts), ["150"]);

  await nav("Inicio");
  await page.getByRole("heading", { name: "Mostrador", exact: true }).waitFor({ state: "hidden" });
  await context.setOffline(true);
  await nav("Mostrador");
  await page.locator(".pos-cart-row").filter({ hasText: "Corte de prueba A" }).waitFor();
  await page.locator(".pos-cart-row").filter({ hasText: "Corte de prueba B" }).waitFor();
  assert.equal(await total.innerText(), before);
  assert.equal(await page.getByPlaceholder("Desc. $").first().inputValue(), "150");

  await page.getByRole("button", { name: "Cancelar ticket", exact: true }).click();
  await empty.waitFor();
  assert.equal(await saved(), null);
  await nav("Inicio");
  await nav("Mostrador");
  await empty.waitFor();

  await context.setOffline(false);
  await add("Corte de prueba C", "1800", "1");
  await page.getByRole("button", { name: /Efectivo/ }).click();
  await page.getByPlaceholder("Recibiste ($)").fill("2000");
  await page.getByRole("button", { name: /^Cobrar/ }).click();
  await page.getByRole("button", { name: /^Confirmar cobro/ }).click();
  await empty.waitFor();
  assert.equal(await saved(), null);
  await nav("Inicio");
  await nav("Mostrador");
  await empty.waitFor();
  console.log("Pasó: navegación sin conexión, cantidades, precio, descuento, cancelar y cobrar en demo.");
} finally {
  await browser?.close();
  await server.close();
}
