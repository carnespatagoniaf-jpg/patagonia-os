// Desde patagonia-os-v312: node tests/e2e/scale-standard-demo.local.mjs
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const site = await createServer({
  root: resolve("apps/web"), mode: "demo", envFile: false,
  define: {
    "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(""),
    "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify(""),
    "import.meta.env.VITE_SCALE_BARCODE_BENCH": JSON.stringify("1"),
  },
  server: { host: "127.0.0.1", port: 0, hmr: false },
});
let browser;
try {
  await site.listen();
  const base = new URL(site.resolvedUrls.local[0]).origin;
  const edge = process.env["ProgramFiles(x86)"] && resolve(process.env["ProgramFiles(x86)"], "Microsoft/Edge/Application/msedge.exe");
  browser = await chromium.launch({ headless: true, ...(edge && existsSync(edge) ? { executablePath: edge } : {}) });
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1440, height: 860 } });
  await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => console.error(error.message));
  await page.goto(base);
  await page.getByText("Stock", { exact: true }).filter({ visible: true }).first().click();
  await page.getByRole("button", { name: "Balanza", exact: true }).click();
  const run = page.getByRole("button", { name: "Conectar balanzas simuladas" });
  await run.click();
  const output = page.getByLabel("Código común simulado");
  await output.waitFor();
  const code = (await output.textContent()).trim();
  assert.match(code, /^290005000215\d$/);
  await run.click();
  await page.getByText(/Escrituras acumuladas por equipo: 1 y 1/).waitFor();
  await page.getByRole("button", { name: "Cerrar", exact: true }).click();
  await page.getByText("Mostrador", { exact: true }).filter({ visible: true }).first().click();
  const open = page.getByRole("button", { name: "Abrir turno", exact: true });
  await page.getByRole("heading", { name: "Mostrador", exact: true }).waitFor();
  await open.waitFor();
  await page.getByPlaceholder(/Quién atiende/).fill("Prueba 255");
  await page.getByPlaceholder("0", { exact: true }).fill("0");
  await open.click();
  const scan = page.locator("input.pos-search");
  async function scanCode(raw) { await scan.fill(raw); await scan.press("Enter"); }
  await scanCode(code);
  await page.getByText(/Agregado: Asado de prueba 0,215 kg/).waitFor();

  const cartText = await page.locator("body").innerText();
  assert.match(cartText, /2[.\s]580/);

  // Con el prefijo propio y el verificador mal: no se carga nada. Las etiquetas viejas y los TOTAL ya no los frena este
  // lector: siguen el camino de siempre (formato de la sucursal), para que convivan mientras los locales se pasan.
  for (const serial of [code.slice(0, -1) + ((Number(code.at(-1)) + 1) % 10)]) {
    await scanCode(serial);
    await page.getByText(/no se agregó nada/i).waitFor();
    const current = await page.locator("body").innerText();
    assert.match(current, /2[.\s]580/);
    assert.doesNotMatch(current, /Ticket de balanza cargado/);
  }
  // Segundo corte con PLU de 5 cifras, en otra línea de la misma venta.
  const body = "291234501740";
  const check = (10 - [...body].reduce((sum, digit, i) => sum + Number(digit) * (i % 2 === 0 ? 1 : 3), 0) % 10) % 10;
  await scanCode(body + check);
  await page.getByText(/Agregado: Vacío de prueba 1,740 kg/).waitFor();
  assert.match(await page.locator("body").innerText(), /30[.\s]420/);
  console.log("OK: Mis balanzas → 2 equipos → relectura → Mostrador → 0,215 kg y $2.580; rechaza el verificador mal.");
} finally {
  await browser?.close();
  await site.close();
}