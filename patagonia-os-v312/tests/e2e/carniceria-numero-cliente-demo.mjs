// Iniciar Vite en modo demo sin VITE_SUPABASE_URL ni VITE_SUPABASE_ANON_KEY, puerto 5198.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:5198/", { waitUntil: "domcontentloaded" });
  await page.getByText("Demo · Dueño", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Clientes", exact: true }).click();
  await page.getByRole("button", { name: "+ Nuevo", exact: true }).click();
  await page.getByLabel("Nombre", { exact: true }).fill("Cliente número de prueba");
  await page.getByRole("button", { name: "Agregar cliente", exact: true }).click();
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  const number = page.getByLabel("N.º de cliente");
  assert.equal(await number.inputValue(), "1");
  await number.fill("27");
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await page.getByText("N.º 27", { exact: true }).waitFor();
  console.log("OK: el dueño cambia el número del cliente desde su ficha.");
} finally {
  await browser.close();
}
