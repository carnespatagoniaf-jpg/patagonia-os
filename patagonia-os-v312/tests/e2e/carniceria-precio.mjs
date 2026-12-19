// Ejecutar con Vite local: npx vite --config tests/e2e/carniceria.vite.mjs
// Luego: node tests/e2e/carniceria-precio.mjs. Sin cuentas ni conexión a Supabase.
import assert from "node:assert/strict";
import { chromium } from "playwright";
const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:5197/retail-price.html", { waitUntil: "domcontentloaded" });
  const input = page.getByRole("textbox", { name: "Precio general de Asado" });
  const calls = page.getByTestId("calls");
  const price = page.getByTestId("price");
  const outside = page.getByRole("button", { name: "Fuera de la celda" });
  await input.fill("12.500,50"); await input.press("Enter");
  await page.getByRole("status").filter({ hasText: "Guardado" }).waitFor();
  assert.equal(await calls.textContent(), "1", "Enter y blur no duplican el guardado");
  assert.equal(await price.textContent(), "12500.5");
  await input.fill("999"); await input.press("Escape");
  assert.equal(await input.inputValue(), "12500,5");
  assert.equal(await calls.textContent(), "1");
  for (const value of ["", "-1", "1,2,3", "NaN"]) {
    await input.fill(value); await outside.click();
    await page.getByRole("alert").waitFor();
    assert.equal(await calls.textContent(), "1", value);
  }
  await page.getByRole("checkbox").check();
  await input.fill("200"); await input.press("Enter");
  await page.getByRole("alert").filter({ hasText: "Error simulado" }).waitFor();
  assert.equal(await price.textContent(), "12500.5", "Un fallo conserva el precio confirmado");
  assert.equal(await input.inputValue(), "200", "Conserva el importe para reintentar");
  await page.getByRole("checkbox").uncheck();
  await page.getByRole("button", { name: "Reintentar" }).click();
  await page.getByRole("status").filter({ hasText: "Guardado" }).waitFor();
  assert.equal(await calls.textContent(), "3");
  assert.equal(await price.textContent(), "200");
  await input.fill("0"); await outside.click();
  await page.getByRole("status").filter({ hasText: "Guardado" }).waitFor();
  assert.equal(await price.textContent(), "0");
  console.log("OK: guardar, cancelar, importes locales, inválidos, cero, fallo y reintento; sin guardados duplicados.");
} finally { await browser.close(); }
