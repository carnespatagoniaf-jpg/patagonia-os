// Solo demo local sin Supabase: VITE_DEMO_FEATURES=freezer npm run dev -- --host 127.0.0.1 --port 5198
import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  await page.goto("http://127.0.0.1:5198/", { waitUntil: "domcontentloaded" });
  await page.getByText("Demo · Dueño", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Clientes", exact: true }).click();
  await page.getByRole("heading", { name: "Clientes y cuenta corriente" }).waitFor();
  await page.getByRole("button", { name: "+ Nuevo", exact: true }).click();
  await page.getByLabel("Nombre", { exact: true }).fill("Cliente de prueba");
  await page.getByLabel("Dirección (opcional)", { exact: true }).fill("Calle original 123");
  await page.getByRole("button", { name: "Agregar cliente", exact: true }).click();
  await page.getByRole("button", { name: "+ Sin código", exact: true }).click();
  await page.getByPlaceholder("Descripción", { exact: true }).fill("Asado de prueba");
  await page.getByPlaceholder("Precio", { exact: true }).fill("100");
  await page.getByRole("button", { name: "Agregar", exact: true }).click();
  const address = page.getByRole("textbox", { name: /Dirección del remito/ });
  assert.equal(await address.inputValue(), "Calle original 123", "Trae la dirección del cliente");
  const longAddress = "Puerta corregida 456, entre calles Norte y Sur. ".repeat(18).trim();
  await address.fill(longAddress);
  await page.getByRole("button", { name: "Registrar venta", exact: true }).click();
  const receipt = page.locator("section.print-area");
  await receipt.getByRole("heading", { name: "Remito", exact: true }).waitFor();
  assert.ok((await receipt.innerText()).includes(longAddress));
  if (process.env.CARNICERIA_SCREENSHOT) await receipt.screenshot({ path: process.env.CARNICERIA_SCREENSHOT });
  await page.emulateMedia({ media: "print" });
  const printedAddress = receipt.locator("p").filter({ hasText: "Dirección:" });
  assert.equal(await printedAddress.isVisible(), true);
  assert.ok(await printedAddress.evaluate((p) => p.scrollWidth <= p.clientWidth + 1), "La dirección larga no desborda");
  if (process.env.CARNICERIA_PDF) await page.pdf({ path: process.env.CARNICERIA_PDF, format: "A4" });
  console.log("OK: ficha, autocompletado, corrección del remito y dirección larga visible en impresión sin desborde.");
} finally { await browser.close(); }
